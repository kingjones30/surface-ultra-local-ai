import { useCallback, useEffect, useState } from 'react';
import { bridge, invoke, preview } from '../../bridge';
import {
  HERMES_SCRIPT, downloadedKey, hermesPublishArgs, readKeepHermesUpdated, savePublishedFor, type HermesStatus,
} from '../../lib/hermes';

export type HermesRead = 'reading' | 'ready' | 'failed' | 'preview';

/** Hermes Agent's real state (read through its CLI by the app), and the publish / remove actions. */
export function useHermes() {
  const [status, setStatus] = useState<HermesStatus | null>(null);
  const [read, setRead] = useState<HermesRead>(() => (preview || !bridge ? 'preview' : 'reading'));

  const refresh = useCallback(async () => {
    if (preview || !bridge) return null;
    setRead('reading');
    try {
      const next = await invoke<HermesStatus>('hermes:status');
      setStatus(next);
      setRead('ready');
      return next;
    } catch {
      setRead('failed');
      return null;
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  /**
   * Runs scripts\Add-Hermes-Provider.ps1, then reads Hermes again. `downloadedIds` is what was on disk, so the
   * keep-up-to-date watcher knows what this publish covered. `ok` is true when Hermes took the models; `status` is
   * Hermes' state read afterwards.
   */
  const publish = useCallback(async (defaultId: string | null, downloadedIds: readonly string[]) => {
    if (preview || !bridge) return { ok: false, status: null };
    const code = await invoke<number>('script:run', HERMES_SCRIPT, hermesPublishArgs(defaultId)).catch(() => 1);
    if (code === 0) savePublishedFor(downloadedKey(downloadedIds));
    return { ok: code === 0, status: await refresh() };
  }, [refresh]);

  const remove = useCallback(async () => {
    if (preview || !bridge) return { ok: false, status: null };
    const code = await invoke<number>('script:run', HERMES_SCRIPT, ['-Remove']).catch(() => 1);
    if (code === 0) savePublishedFor(null);
    return { ok: code === 0, status: await refresh() };
  }, [refresh]);

  const open = useCallback(async () => {
    if (preview || !bridge) return { ok: false };
    return invoke<{ ok: boolean; error?: string }>('hermes:open').catch(() => ({ ok: false }));
  }, []);

  return { status, read, refresh, publish, remove, open, keepUpdated: readKeepHermesUpdated };
}
