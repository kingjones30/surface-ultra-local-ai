import { useCallback, useEffect, useState } from 'react';
import { bridge, invoke, preview, settingsChanged } from '../../bridge';
import { engineCopy } from '../../copy/engine';

/**
 * host.ts engineStatus. installedTag: the release in the folder, when known. installedByApp: false for an engine the
 * user built or brought. update: the newer release this app ships with, when the engine is one it installed.
 */
export interface EngineStatus {
  engineDir: string;
  present: boolean;
  published: boolean;
  recommendedDir?: string;
  installedTag?: string | null;
  installedByApp?: boolean;
  update?: { tag: string | null; sha256: string } | null;
}
/** electron/engineInstall.ts EngineProgress, sent on 'engine:progress'. */
export interface EngineProgress { phase: 'download' | 'check' | 'unpack' | 'switch' | 'done' | 'failed'; percent: number | null; totalMB: number | null }
/** electron/engineInstall.ts EngineUpdateResult. */
export interface EngineUpdateResult { ok: boolean; error?: string; version?: string | null; tag?: string | null; routerRestarted?: boolean; restartFailed?: boolean; current?: boolean }

/** One sentence for the result of an engine update. */
export function engineUpdateWords(r: EngineUpdateResult | null): string {
  if (!r) return engineCopy.updateFailed;
  if (!r.ok) return r.error === 'not-published' ? engineCopy.unpublished : r.error ? engineCopy.updateFailedWhy(r.error) : engineCopy.updateFailed;
  if (r.current) return engineCopy.current;
  const tag = r.tag ?? null;
  if (r.restartFailed) return engineCopy.updatedNotRestarted(tag);
  return r.routerRestarted ? engineCopy.updatedRestarted(tag) : engineCopy.updated(tag);
}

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
  if (p.phase === 'switch') return { text: engineCopy.switching, value: 100 };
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
    settingsChanged();  // the engine folder setting moved back, even when the install then failed
    return finish(r);
  }, [finish]);

  /** Replaces the engine with the one this app ships with. Resolves the result; error holds the words when it failed. */
  const update = useCallback(async (): Promise<EngineUpdateResult | null> => {
    if (preview) return null;
    setError('');
    setInstalling(true);
    const r = await invoke<EngineUpdateResult>('engine:update').catch(() => null);
    setInstalling(false);
    setProgress(null);
    setError(r?.ok ? '' : engineUpdateWords(r));
    await refresh();
    return r;
  }, [refresh]);

  return { status, progress, installing, error, refresh, download, useRecommended, update };
}
