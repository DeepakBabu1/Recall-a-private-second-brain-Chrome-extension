import { useCallback, useEffect, useState } from 'react';
import { getSettings } from '../shared/settings';
import type { AppSettings } from '../shared/settings';

/** Calls `fn` on mount and whenever the background broadcasts that data changed. */
export function useRefresh(fn: () => void | Promise<void>): void {
  useEffect(() => {
    void fn();
    const l = (m: { target?: string; type?: string }) => {
      if (m?.target === 'broadcast' && m.type === 'data-changed') void fn();
    };
    chrome.runtime.onMessage.addListener(l);
    return () => chrome.runtime.onMessage.removeListener(l);
  }, []);
}

export function useSettings(): [AppSettings | null, () => Promise<void>] {
  const [s, setS] = useState<AppSettings | null>(null);
  const reload = useCallback(async () => setS(await getSettings()), []);
  useEffect(() => {
    void reload();
  }, [reload]);
  return [s, reload];
}
