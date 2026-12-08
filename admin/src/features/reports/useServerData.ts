import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';

/** Loads one or more server paths and loads them again whenever the paths change (e.g. a new month). */
export function useServerData<T extends unknown[]>(paths: string[]) {
  const key = paths.join('|');
  const [state, setState] = useState<{ key: string; data?: T; error?: string; loading: boolean }>({ key, loading: true });
  const reload = useCallback(() => {
    let live = true;
    setState((s) => ({ ...s, loading: true, error: undefined }));
    Promise.all(key.split('|').map((p) => api<unknown>(p))).then(
      (data) => live && setState({ key, data: data as T, loading: false }),
      (e: Error) => live && setState({ key, error: e.message, loading: false })
    );
    return () => {
      live = false;
    };
  }, [key]);
  useEffect(reload, [reload]);
  return { data: state.key === key ? state.data : undefined, error: state.error, loading: state.loading || state.key !== key, reload };
}
