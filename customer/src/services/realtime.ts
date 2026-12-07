import { useEffect, useRef } from 'react';
import { AppState, Platform } from 'react-native';
import { API_URL } from '../lib/api';

const SYNC_DEBOUNCE_MS = 150;
const INITIAL_RETRY_MS = 1_000;
const MAX_RETRY_MS = 15_000;

/**
 * Keeps a live WebSocket connection open to KeyGo `/ws` while the customer is signed in.
 * Whenever the server pushes a `sync` event (e.g. a car goes into Maintenance, a booking is updated,
 * or KYC is verified), `onSync` runs immediately without manual refresh.
 */
export function useRealtimeSync(token: string | null, onSync: () => void) {
  const onSyncRef = useRef(onSync);
  useEffect(() => {
    onSyncRef.current = onSync;
  }, [onSync]);

  useEffect(() => {
    if (!token || typeof WebSocket === 'undefined') return;

    let disposed = false;
    let ws: WebSocket | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let syncTimer: ReturnType<typeof setTimeout> | null = null;
    let retryMs = INITIAL_RETRY_MS;

    const triggerSync = () => {
      if (disposed) return;
      if (syncTimer) clearTimeout(syncTimer);
      syncTimer = setTimeout(() => {
        syncTimer = null;
        if (!disposed) onSyncRef.current();
      }, SYNC_DEBOUNCE_MS);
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
          const msg = JSON.parse(String(event.data)) as { type?: string };
          if (msg.type === 'sync') triggerSync();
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
      triggerSync();
    };

    connect();

    const appSub =
      Platform.OS === 'web'
        ? null
        : AppState.addEventListener('change', (state) => {
            if (state === 'active') ensureConnectedAndSync();
          });

    const onVisible = () => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        ensureConnectedAndSync();
      }
    };
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisible);
      window.addEventListener('online', ensureConnectedAndSync);
    }

    return () => {
      disposed = true;
      if (retryTimer) clearTimeout(retryTimer);
      if (syncTimer) clearTimeout(syncTimer);
      appSub?.remove();
      if (Platform.OS === 'web' && typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisible);
        window.removeEventListener('online', ensureConnectedAndSync);
      }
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
