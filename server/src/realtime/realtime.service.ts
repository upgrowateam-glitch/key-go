import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { JwtService } from '@nestjs/jwt';
import { roleEnum } from '../common/enums';
import type { AuthPayload } from '../auth/auth.decorators';
import { PrismaService } from '../prisma/prisma.service';

export type SyncScope = 'vehicles' | 'bookings' | 'customers' | 'customer' | 'records' | 'notifications' | 'settings' | 'session';

interface WsLike {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  terminate(): void;
  ping(): void;
  on(event: 'pong' | 'close' | 'error', listener: (...args: unknown[]) => void): void;
}

interface WsServerLike {
  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer, cb: (ws: WsLike) => void): void;
  close(cb?: () => void): void;
}

interface ClientInfo {
  kind: 'staff' | 'customer';
  sub: string;
  alive: boolean;
}

// `ws` is installed via package-lock (dependency of baileys); loaded dynamically so no extra @types package is needed.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { WebSocketServer } = require('ws') as { WebSocketServer: new (opts: { noServer: boolean }) => WsServerLike };

const WS_OPEN = 1;
const HEARTBEAT_MS = 30_000;

/**
 * Real-time WebSocket hub on `/ws`: keeps admin portals and customer apps updated live whenever bookings,
 * vehicles, customer profiles, documents, notifications, or settings change on the server.
 */
@Injectable()
export class RealtimeService implements OnModuleDestroy {
  private readonly log = new Logger('Realtime');
  private readonly wss: WsServerLike = new WebSocketServer({ noServer: true });
  private readonly clients = new Map<WsLike, ClientInfo>();
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private attachedServer: Server | null = null;

  constructor(
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
  ) {}

  attach(server: Server) {
    if (this.attachedServer === server) return;
    this.attachedServer = server;

    server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      const path = new URL(req.url ?? '/', 'http://localhost').pathname;
      if (path !== '/ws') return;
      void this.handleUpgrade(req, socket, head);
    });

    this.heartbeat = setInterval(() => {
      for (const [ws, info] of this.clients) {
        if (!info.alive) {
          this.clients.delete(ws);
          ws.terminate();
          continue;
        }
        info.alive = false;
        try {
          ws.ping();
        } catch {
          this.clients.delete(ws);
          ws.terminate();
        }
      }
    }, HEARTBEAT_MS);
  }

  onModuleDestroy() {
    if (this.heartbeat) clearInterval(this.heartbeat);
    for (const ws of this.clients.keys()) {
      try {
        ws.close(1001, 'Server shutting down');
      } catch {
        ws.terminate();
      }
    }
    this.clients.clear();
    this.wss.close();
  }

  private async handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    const token = this.extractToken(req);
    const client = token ? await this.authenticate(token) : null;
    if (!client) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    this.wss.handleUpgrade(req, socket, head, (ws) => {
      this.clients.set(ws, { ...client, alive: true });
      ws.on('pong', () => {
        const entry = this.clients.get(ws);
        if (entry) entry.alive = true;
      });
      ws.on('close', () => {
        this.clients.delete(ws);
      });
      ws.on('error', () => {
        this.clients.delete(ws);
      });
      try {
        ws.send(JSON.stringify({ type: 'ready', kind: client.kind }));
      } catch {
        this.clients.delete(ws);
      }
    });
  }

  private extractToken(req: IncomingMessage): string {
    const auth = req.headers.authorization;
    if (typeof auth === 'string' && auth.startsWith('Bearer ')) return auth.slice(7).trim();
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      return (url.searchParams.get('token') ?? '').trim();
    } catch {
      return '';
    }
  }

  private async authenticate(token: string): Promise<Omit<ClientInfo, 'alive'> | null> {
    let payload: AuthPayload;
    try {
      payload = await this.jwt.verifyAsync<AuthPayload>(token);
    } catch {
      return null;
    }
    try {
      if (payload.kind === 'staff') {
        const user = await this.prisma.user.findUnique({ where: { id: payload.sub }, select: { active: true, tokenVersion: true, role: true } });
        if (!user || !user.active) return null;
        if ((payload.ver ?? 0) !== user.tokenVersion) return null;
        roleEnum.fromDb(user.role);
        return { kind: 'staff', sub: payload.sub };
      }
      if (payload.kind === 'customer') {
        const customer = await this.prisma.customer.findUnique({ where: { id: payload.sub }, select: { tokenVersion: true } });
        if (!customer || (payload.ver ?? 0) !== customer.tokenVersion) return null;
        return { kind: 'customer', sub: payload.sub };
      }
      return null;
    } catch (e) {
      this.log.warn(`WebSocket auth failed: ${(e as Error).message}`);
      return null;
    }
  }

  private send(ws: WsLike, payload: string) {
    if (ws.readyState !== WS_OPEN) return;
    try {
      ws.send(payload);
    } catch {
      this.clients.delete(ws);
    }
  }

  /** How many staff and customers have the portal / app open right now (each person counted once). */
  online() {
    const staff = new Set<string>();
    const customers = new Set<string>();
    for (const info of this.clients.values()) (info.kind === 'staff' ? staff : customers).add(info.sub);
    return { staff: staff.size, customers: customers.size };
  }

  /** Broadcasts a sync event to all connected admin/staff sockets. */
  notifyStaff(...scopes: SyncScope[]) {
    if (scopes.length === 0) return;
    const msg = JSON.stringify({ type: 'sync', scopes });
    for (const [ws, info] of this.clients) {
      if (info.kind === 'staff') this.send(ws, msg);
    }
  }

  /** Broadcasts a sync event to sockets belonging to one customer. */
  notifyCustomer(customerId: string, ...scopes: SyncScope[]) {
    if (!customerId || scopes.length === 0) return;
    const msg = JSON.stringify({ type: 'sync', scopes });
    for (const [ws, info] of this.clients) {
      if (info.kind === 'customer' && info.sub === customerId) this.send(ws, msg);
    }
  }

  /** Broadcasts a sync event to every connected customer app. */
  notifyAllCustomers(...scopes: SyncScope[]) {
    if (scopes.length === 0) return;
    const msg = JSON.stringify({ type: 'sync', scopes });
    for (const [ws, info] of this.clients) {
      if (info.kind === 'customer') this.send(ws, msg);
    }
  }

  /** Broadcasts a sync event to all connected staff portals and customer apps. */
  notifyAll(...scopes: SyncScope[]) {
    if (scopes.length === 0) return;
    const msg = JSON.stringify({ type: 'sync', scopes });
    for (const ws of this.clients.keys()) this.send(ws, msg);
  }

  /** Closes active sockets for an account whose tokens were revoked (e.g. password reset or sign-out everywhere). */
  disconnectSubject(kind: 'staff' | 'customer', sub: string) {
    for (const [ws, info] of this.clients) {
      if (info.kind === kind && info.sub === sub) {
        this.clients.delete(ws);
        try {
          ws.close(4001, 'Session ended');
        } catch {
          ws.terminate();
        }
      }
    }
  }
}
