import { api } from './api';

/**
 * Portal settings and lists that are stored on the server as one document each (app_settings).
 * All documents arrive with the workspace when the portal loads, so services can read them synchronously.
 * A save updates the local copy at once and then writes it to the server.
 */
const cache = new Map<string, unknown>();
const listeners = new Set<(message: string) => void>();

export function hydrateServerState(settings: Record<string, unknown>) {
  cache.clear();
  Object.entries(settings).forEach(([k, v]) => cache.set(k, v));
}

/** Notified when a background save fails, so the portal can show it. */
export function onServerStateError(fn: (message: string) => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

const MERGED_DOC = 'finance.book';
/** The ids of every list in a document (what this copy of the portal knew). */
function knownIds(doc: unknown): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  if (!doc || typeof doc !== 'object') return out;
  for (const [k, v] of Object.entries(doc as Record<string, unknown>)) {
    if (Array.isArray(v)) out[k] = v.map((x) => (x && typeof x === 'object' ? String((x as { id?: unknown }).id ?? '') : '')).filter(Boolean);
  }
  return out;
}

export interface ServerDoc<T> {
  get: () => T;
  /** Saves the whole document; resolves once the server has it. */
  set: (value: T) => Promise<T>;
}

export function serverDoc<T>(key: string, defaultValue: T): ServerDoc<T> {
  return {
    get: () => (cache.has(key) && cache.get(key) !== null ? (cache.get(key) as T) : defaultValue),
    set: async (value: T) => {
      // The finance book is also written by the server (online payments). Send the ids this copy knew, so the server
      // keeps entries added since the portal loaded instead of losing them, and take back its merged copy.
      const known = key === MERGED_DOC ? knownIds(cache.get(key)) : undefined;
      cache.set(key, value);
      try {
        const res = await api<{ value?: T }>(`/admin/settings/${encodeURIComponent(key)}`, { method: 'PUT', body: known ? { value, known } : { value } });
        if (key === MERGED_DOC && res?.value) {
          cache.set(key, res.value);
          return res.value;
        }
      } catch (e) {
        listeners.forEach((l) => l(`Could not save: ${(e as Error).message}`));
        throw e;
      }
      return value;
    },
  };
}
