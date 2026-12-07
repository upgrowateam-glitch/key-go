import { useEffect, useRef, useSyncExternalStore } from 'react';
import { API_URL, readToken, subscribeToken } from '../lib/api';

export type SyncScope = 'vehicles' | 'bookings' | 'customers' | 'customer' | 'records' | 'notifications' | 'settings' | 'session';

const SYNC_DEBOUNCE_MS = 150;
const INITIAL_RETRY_MS = 1_000;
const MAX_RETRY_MS = 15_000;

export const useAdminToken = () =>
  useSyncExternalStore(
    subscribeToken,
    () => (typeof window === 'undefined' ? null : readToken()),
    () => null,
  );

/**
 * Keeps a live WebSocket connection open to KeyGo `/ws` while a staff member is signed in.
 * Whenever a customer signs up, books, pays, uploads documents, or another staff member updates
 * a vehicle or record, `onSync` fires immediately without requiring a manual page refresh.
 */
export function useRealtimeSync(token: string | null, onSync: (scopes: SyncScope[]) => void) {
  const onSyncRef = useRef(onSync);
  useEffect(() => {
    onSyncRef.current = onSync;
  }, [onSync]);

  useEffect(() => {
    if (!token || typeof window === 'undefined' || typeof WebSocket === 'undefined') return;

    let disposed = false;
    let ws: WebSocket | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let syncTimer: ReturnType<typeof setTimeout> | null = null;
    const pendingScopes = new Set<SyncScope>();
    let retryMs = INITIAL_RETRY_MS;

    const flushScopes = () => {
      syncTimer = null;
      if (disposed || pendingScopes.size === 0) return;
      const scopes = Array.from(pendingScopes);
      pendingScopes.clear();
      onSyncRef.current(scopes);
    };

    const queueSync = (scopes: SyncScope[]) => {
      if (disposed) return;
      scopes.forEach((s) => pendingScopes.add(s));
      if (syncTimer) clearTimeout(syncTimer);
      syncTimer = setTimeout(flushScopes, SYNC_DEBOUNCE_MS);
    };

    const connect = () => {
      if (disposed) return;
      if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;

      const url = `${API_URL.replace(/^http/, 'ws')}/ws?token=${encodeURIComponent(token)}`;
      let socket: WebSocket;
      try {
        socket = new WebSocket(url);
      } catch {
        scheduleReconnect();
        return;
      }
      ws = socket;

      socket.onopen = () => {
        if (disposed || ws !== socket) return;
        retryMs = INITIAL_RETRY_MS;
      };

      socket.onmessage = (event) => {
        if (disposed || ws !== socket) return;
        try {
          const msg = JSON.parse(String(event.data)) as { type?: string; scopes?: SyncScope[] };
          if (msg.type === 'sync') queueSync(msg.scopes ?? ['bookings', 'vehicles', 'customers', 'records']);
        } catch {
          // Ignore malformed frames
        }
      };

      socket.onerror = () => {
        // `onclose` handles reconnection
      };

      socket.onclose = (event) => {
        if (ws === socket) ws = null;
        if (disposed || event.code === 4001) return;
        scheduleReconnect();
      };
    };

    const scheduleReconnect = () => {
      if (disposed || retryTimer) return;
      const wait = retryMs;
      retryMs = Math.min(MAX_RETRY_MS, retryMs * 2);
      retryTimer = setTimeout(() => {
        retryTimer = null;
        connect();
      }, wait);
    };

    const ensureConnectedAndSync = () => {
      if (disposed) return;
      if (!ws || ws.readyState === WebSocket.CLOSED) connect();
      queueSync(['bookings', 'vehicles', 'customers', 'records', 'notifications']);
    };

    const onVisible = () => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        ensureConnectedAndSync();
      }
    };

    connect();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', ensureConnectedAndSync);

    return () => {
      disposed = true;
      if (retryTimer) clearTimeout(retryTimer);
      if (syncTimer) clearTimeout(syncTimer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', ensureConnectedAndSync);
      if (ws) {
        try {
          ws.close(1000, 'Signed out');
        } catch {
          // ignore
        }
        ws = null;
      }
    };
  }, [token]);
}
