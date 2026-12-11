import { useCallback, useEffect, useState } from 'react';
import { bridge, invoke, preview } from '../../bridge';
import { engineCopy } from '../../copy/engine';

export interface EngineStatus { engineDir: string; present: boolean; published: boolean; recommendedDir?: string }
/** electron/engineInstall.ts EngineProgress, sent on 'engine:progress'. */
export interface EngineProgress { phase: 'download' | 'check' | 'unpack' | 'done' | 'failed'; percent: number | null; totalMB: number | null }

/** Words and a bar value for the install progress. */
export function engineProgressText(p: EngineProgress | null): { text: string; value: number } | null {
  if (!p) return null;
  if (p.phase === 'download') {
    return {
      text: p.percent === null ? engineCopy.downloadingUnknown : engineCopy.downloading(p.percent, p.totalMB),
      value: p.percent ?? 5,
    };
  }
  if (p.phase === 'check') return { text: engineCopy.checking, value: 100 };
  if (p.phase === 'unpack') return { text: engineCopy.unpacking, value: 100 };
  return null;
}

/** The engine's state, its install progress, and the download action, shared by Essentials and the Engine page. */
export function useEngine() {
  const [status, setStatus] = useState<EngineStatus | null>(null);
  const [progress, setProgress] = useState<EngineProgress | null>(null);
  const [installing, setInstalling] = useState(false);
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    if (preview) return;
    try { setStatus(await invoke<EngineStatus>('engine:status')); } catch { /* honest unknown */ }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    if (!bridge) return undefined;
    return bridge.on('engine:progress', (payload) => {
      const p = payload as EngineProgress;
      if (!p || typeof p.phase !== 'string') return;
      setProgress(p.phase === 'done' || p.phase === 'failed' ? null : p);
      if (p.phase !== 'done' && p.phase !== 'failed') setInstalling(true);
    });
  }, []);

  const finish = useCallback(async (r: { ok: boolean; error?: string } | null) => {
    setInstalling(false);
    setProgress(null);
    setError(r?.ok ? '' : (r?.error && r.error !== 'not-published' ? engineCopy.downloadFailedWhy(r.error) : engineCopy.downloadFailed));
    await refresh();
    return r?.ok === true;
  }, [refresh]);

  /** Downloads into the current engine folder. Resolves true when the engine is installed. */
  const download = useCallback(async () => {
    if (preview) return false;
    setError('');
    setInstalling(true);
    const r = await invoke<{ ok: boolean; error?: string }>('engine:download').catch(() => null);
    return finish(r);
  }, [finish]);

  /** Moves the engine setting back to the recommended folder and installs it there when missing. */
  const useRecommended = useCallback(async () => {
    if (preview) return false;
    setError('');
    setInstalling(true);
    const r = await invoke<{ ok: boolean; error?: string }>('engine:use-recommended').catch(() => null);
    return finish(r);
  }, [finish]);

  return { status, progress, installing, error, refresh, download, useRecommended };
}
