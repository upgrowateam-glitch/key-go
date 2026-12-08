import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import type { Request } from 'express';
import { Observable, tap } from 'rxjs';
import type { AuthPayload } from '../auth/auth.decorators';
import { RealtimeService } from './realtime.service';

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/**
 * Emits scoped WebSocket `sync` notifications whenever a mutating API call succeeds, so open admin portals
 * and customer apps update immediately without manual refresh.
 */
@Injectable()
export class RealtimeInterceptor implements NestInterceptor {
  constructor(private readonly realtime: RealtimeService) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (ctx.getType() !== 'http') return next.handle();
    const req = ctx.switchToHttp().getRequest<Request & { auth?: AuthPayload }>();
    if (!MUTATING.has(req.method)) return next.handle();

    const path = (req.path || req.originalUrl || '').split('?')[0];
    const auth = req.auth;

    return next.handle().pipe(
      tap((res) => {
        this.dispatch(path, auth, res);
      }),
    );
  }

  private dispatch(path: string, auth: AuthPayload | undefined, res: unknown) {
    const body = obj(res);

    if (path === '/auth/customer/register') {
      this.realtime.notifyStaff('customers');
      return;
    }

    if (path === '/auth/sign-out-everywhere' && auth) {
      this.realtime.disconnectSubject(auth.kind, auth.sub);
      return;
    }

    if (path.startsWith('/admin/vehicles') || path.startsWith('/admin/vehicle-photo-links') || path.startsWith('/public/vehicle-photo-links')) {
      this.realtime.notifyAll('vehicles');
      return;
    }

    if (path.startsWith('/admin/bookings')) {
      // Closing and charges after closing also write the finance book (settings) and toll records
      this.realtime.notifyStaff('bookings', 'vehicles', 'settings', 'records');
      this.realtime.notifyAllCustomers('vehicles');
      const cid = typeof body?.customerId === 'string' ? body.customerId : undefined;
      if (cid) this.realtime.notifyCustomer(cid, 'bookings');
      else this.realtime.notifyAllCustomers('bookings');
      return;
    }

    if (path.startsWith('/admin/customers')) {
      this.realtime.notifyStaff('customers');
      const match = path.match(/^\/admin\/customers\/([^/]+)/);
      if (match) this.realtime.notifyCustomer(decodeURIComponent(match[1]), 'customer');
      return;
    }

    if (path.startsWith('/admin/identity') || path.startsWith('/public/identity-links')) {
      this.realtime.notifyStaff('customers', 'records');
      const cid =
        (typeof body?.customerId === 'string' && body.customerId) ||
        (body?.ownerType === 'customer' && typeof body?.ownerId === 'string' ? body.ownerId : undefined);
      if (cid) this.realtime.notifyCustomer(cid, 'customer');
      else this.realtime.notifyAllCustomers('customer');
      return;
    }

    if (path.startsWith('/admin/driver-pay')) {
      this.realtime.notifyStaff('records');
      return;
    }

    if (path.startsWith('/driver')) {
      this.realtime.notifyStaff('bookings', 'vehicles', 'records');
      this.realtime.notifyAllCustomers('vehicles', 'bookings');
      return;
    }

    if (path.startsWith('/admin/records/')) {
      const match = path.match(/^\/admin\/records\/([^/]+)/);
      const collection = match ? decodeURIComponent(match[1]) : '';
      if (collection === 'notifications') {
        this.realtime.notifyStaff('notifications');
        const cid = typeof body?.customerId === 'string' ? body.customerId : undefined;
        if (cid) this.realtime.notifyCustomer(cid, 'notifications');
        else this.realtime.notifyAllCustomers('notifications');
      } else if (collection === 'agreements' || collection === 'inspections' || collection === 'fastagLogs') {
        this.realtime.notifyStaff('records');
        this.realtime.notifyAllCustomers('bookings');
      } else {
        this.realtime.notifyStaff('records');
      }
      return;
    }

    if (path.startsWith('/admin/messages')) {
      this.realtime.notifyStaff('records', 'settings', 'notifications', 'bookings');
      const cid = typeof body?.customerId === 'string' ? body.customerId : undefined;
      if (cid) this.realtime.notifyCustomer(cid, 'notifications');
      else this.realtime.notifyAllCustomers('notifications', 'bookings');
      return;
    }

    if (path.startsWith('/admin/marketing')) {
      this.realtime.notifyStaff('customers', 'records', 'settings', 'notifications');
      return;
    }

    if (path.startsWith('/admin/fastag') || path.startsWith('/admin/maintenance')) {
      this.realtime.notifyStaff('records', 'vehicles', 'bookings', 'settings', 'notifications');
      const cid = typeof body?.customerId === 'string' ? body.customerId : undefined;
      if (cid) this.realtime.notifyCustomer(cid, 'bookings', 'notifications');
      return;
    }

    if (path.startsWith('/admin/settings')) {
      this.realtime.notifyAll('settings');
      return;
    }

    if (path.startsWith('/admin/users') || path.startsWith('/auth/permissions')) {
      this.realtime.notifyStaff('session');
      return;
    }

    if (path.startsWith('/me/bookings')) {
      this.realtime.notifyStaff('bookings', 'vehicles', 'records', 'notifications');
      if (auth?.sub) this.realtime.notifyCustomer(auth.sub, 'bookings');
      this.realtime.notifyAllCustomers('vehicles');
      return;
    }

    if (path === '/me' || path.startsWith('/me/documents')) {
      this.realtime.notifyStaff('customers', 'records', 'notifications');
      if (auth?.sub) this.realtime.notifyCustomer(auth.sub, 'customer');
      return;
    }

    if (path.startsWith('/me/notifications') && auth?.sub) {
      this.realtime.notifyCustomer(auth.sub, 'notifications');
    }
  }
}
