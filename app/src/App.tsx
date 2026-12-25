import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { SETTINGS_CHANGED, bridge, invoke, preview, type Brand, type CatalogMeta, type Progress, type Recipe, type Settings, type UpdateState } from './bridge';
import { busyLabel, shellCopy } from './copy/shell';
import { computeStepDone, copilotLinked, copilotStepDone, PC_CHECKED_KEY } from './lib/setupState';
import catalogData from '../../recipes/catalog.json';
import type { Page } from './types';
import { Icon } from './components/Icon';
import { Drawer } from './components/Drawer';
import { Guide } from './components/Guide';
import { Sidebar, type RouterState } from './components/Sidebar';
import { SETUP_STEPS, Stepper, isSetupPage } from './components/Stepper';
import { Button } from './components/Button';
import { Toast } from './components/Feedback';
import { ModelDetails } from './features/models/ModelDetails';
import { featureOverlays, features } from './features/registry';
import { ShellProvider, type ShellValue } from './features/shell';
import { page as pageMotion } from './theme/motion';

const FALLBACK_BRAND: Brand = {
  productName: 'Super Ultra',
  tagline: 'Fast private AI on your Surface Laptop Ultra.',
  accent: '#6E4BFF',
  accent2: '#22E0FF',
  accent3: '#FF4FA3',
  repoUrl: '',
  engineUrl: '',
  engineSha256: '',
};

export default function App() {
  const [brand, setBrand] = useState<Brand>(FALLBACK_BRAND);
  const [page, setPage] = useState<Page>('welcome');
  const [settings, setSettings] = useState<Settings>({ modelsDir: '', routerPort: 9930, engineDir: '', theme: 'dark', updateChannel: 'stable', lastUpdateCheckAt: null, copilotConnected: false, modelModes: {}, keepInTray: true });
  const [checkRan, setCheckRan] = useState(() => { try { return localStorage.getItem(PC_CHECKED_KEY) === '1'; } catch { return false; } });
  const [copilotLive, setCopilotLive] = useState<boolean | null>(null);
  const copilotAskedAt = useRef(0);
  const [wingetInstalled, setWingetInstalled] = useState<Record<string, boolean>>({});
  const [enginePresent, setEnginePresent] = useState(false);
  const [catalogMeta, setCatalogMeta] = useState<CatalogMeta>({ source: 'bundled', updatedAt: null });
  const [updateState, setUpdateState] = useState<UpdateState | null>(null);
  const [toastDismissed, setToastDismissed] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [recipes, setRecipes] = useState<Recipe[]>([]);
  const [logs, setLogs] = useState<string[]>([]);
  const [logOpen, setLogOpen] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [detail, setDetail] = useState<Recipe | null>(null);
  const [progress, setProgress] = useState<Record<string, Progress>>({});
  const [fileState, setFileState] = useState<Record<string, { present: boolean; partBytes: number; size: number }>>({});
  const [freeBytes, setFreeBytes] = useState<number | null>(null);
  const [customRecipes, setCustomRecipes] = useState<Recipe[]>([]);
  const [busy, setBusy] = useState('');
  const [router, setRouter] = useState<RouterState | null>(null);

  // The palette lives in theme/tokens.css (calm neutrals, one accent); the brand colours stay in the logo.
  useEffect(() => { document.documentElement.dataset.theme = settings.theme; }, [settings.theme]);

  // Live router status for the sidebar: what is loaded right now. Polls only while the window is visible.
  useEffect(() => {
    if (preview) return;
    let alive = true;
    const tick = () => {
      if (document.hidden) return;
      invoke<{ running?: boolean; loaded?: unknown }>('router:status')
        .then((r) => { if (alive) setRouter({ running: r?.running === true, loaded: Array.isArray(r?.loaded) ? r.loaded.map(String) : [] }); })
        .catch(() => { if (alive) setRouter({ running: false, loaded: [] }); });
    };
    tick();
    const timer = window.setInterval(tick, 5000);
    document.addEventListener('visibilitychange', tick);
    return () => { alive = false; window.clearInterval(timer); document.removeEventListener('visibilitychange', tick); };
  }, []);

  const refreshCustom = useCallback(async () => {
    if (preview) { setCustomRecipes([]); return; }
    try {
      const sources = await invoke<{ recipes: Recipe[] }>('library:sources');
      setCustomRecipes(Array.isArray(sources.recipes) ? sources.recipes : []);
    } catch { setCustomRecipes([]); }
  }, []);

  const refreshFiles = useCallback(async () => {
    if (preview) return;
    try { const s = await invoke<{ files: typeof fileState; freeBytes: number | null }>('models:state'); setFileState(s.files); setFreeBytes(s.freeBytes); } catch { /* honest unknown */ }
    await refreshCustom();
  }, [refreshCustom]);

  const refreshSetup = useCallback(async () => {
    if (preview) return;
    try {
      const r = await invoke<unknown>('winget:status');
      if (Array.isArray(r)) setWingetInstalled(Object.fromEntries(r.map((x: { id: string; installed: boolean }) => [x.id, x.installed])));
    } catch { /* honest unknown */ }
    try { const e = await invoke<{ present: boolean }>('engine:status'); setEnginePresent(e.present); } catch { /* honest unknown */ }
    try { setCatalogMeta(await invoke<CatalogMeta>('catalog:meta')); } catch { /* honest unknown */ }
    // Copilot's provider list (a Python read of its database): at most every 20 s, since this runs on every page change.
    if (Date.now() - copilotAskedAt.current > 20_000) {
      copilotAskedAt.current = Date.now();
      try { setCopilotLive(copilotLinked(await invoke<unknown>('copilot-center:providers'))); } catch { setCopilotLive(null); }
    }
  }, []);

  useEffect(() => {
    if (preview) { setRecipes((catalogData as { recipes: Recipe[] }).recipes ?? []); return; }
    invoke<Brand>('brand').then(setBrand).catch(() => undefined);
    invoke<Settings>('settings:get').then(setSettings).catch(() => undefined);
    // The main process changes settings too (engine folder picked or reset): re-read them so a later save from this
    // window never writes an older copy back.
    const reloadSettings = () => { invoke<Settings>('settings:get').then(setSettings).catch(() => undefined); };
    window.addEventListener(SETTINGS_CHANGED, reloadSettings);
    invoke<unknown>('catalog').then((rows) => setRecipes(Array.isArray(rows) ? rows as Recipe[] : [])).catch(() => setRecipes([]));
    invoke<CatalogMeta>('catalog:meta').then(setCatalogMeta).catch(() => undefined);
    invoke<UpdateState>('updates:get').then(setUpdateState).catch(() => undefined);
    refreshFiles();
    refreshSetup();
    const offLog = bridge!.onLog((l) => setLogs((x) => [...x.slice(-400), l]));
    const offP = bridge!.onProgress((p) => { setProgress((x) => ({ ...x, [`${p.recipeId}:${p.saveAs}`]: p })); if (p.state === 'done') refreshFiles(); });
    const offU = bridge!.onUpdate((s) => { setUpdateState(s); if (s.status === 'downloaded') setToastDismissed(false); });
    const offC = bridge!.onCatalog((m) => { setCatalogMeta(m); invoke<unknown>('catalog').then((rows) => setRecipes(Array.isArray(rows) ? rows as Recipe[] : [])).catch(() => undefined); });
    return () => { offLog(); offP(); offU(); offC(); window.removeEventListener(SETTINGS_CHANGED, reloadSettings); };
  }, [refreshFiles, refreshSetup]);

  useEffect(() => { if (!preview) refreshSetup(); }, [page, refreshSetup]);
  useEffect(() => { void refreshCustom(); }, [page, refreshCustom]);

  const running = useRef(new Set<string>());
  const run = async (label: string, fn: () => Promise<unknown>, options?: { log?: boolean }) => {
    // A double-click used to start the same script twice and clear the busy label early: the same action is ignored
    // while it runs (a different one, started on purpose from inside an action, still runs).
    if (running.current.has(label)) return;
    running.current.add(label);
    setBusy(label);
    if (options?.log) setLogOpen(true);
    try { await fn(); }
    catch (err) { setLogs((x) => [...x.slice(-400), err instanceof Error ? err.message : String(err)]); }
    finally { running.current.delete(label); setBusy((now) => (now === label ? '' : now)); }
  };
  const downloaded = useMemo(() => recipes.filter((r) => r.files.length > 0 && r.files.every((f) => fileState[f.saveAs]?.present)), [recipes, fileState]);
  const copilotDone = copilotStepDone(copilotLive, settings.copilotConnected);
  const stepDone = useMemo(() => computeStepDone({ preview, checkRan, wingetInstalled, enginePresent, modelsPresent: downloaded.length > 0, copilotConnected: copilotDone }),
    [checkRan, wingetInstalled, enginePresent, downloaded, copilotDone]);
  const onChecked = useCallback(() => { setCheckRan(true); try { localStorage.setItem(PC_CHECKED_KEY, '1'); } catch { /* kept for this session only */ } }, []);
  // Once every setup step is really done, setup pages stop showing the progress strip.
  const setupComplete = SETUP_STEPS.every((s) => stepDone[s.id]);
  const showUpdateToast = updateState?.status === 'downloaded' && !toastDismissed;
  const Current = features.find((feature) => feature.id === page)?.component;

  const shell = useMemo<ShellValue>(() => ({
    brand,
    settings,
    setSettings,
    run,
    busy,
    page,
    customRecipes,
    go: setPage,
    openGuide: () => setGuideOpen(true),
    onChecked,
    recipes,
    downloaded,
    progress,
    fileState,
    freeBytes,
    refreshFiles,
    refreshSetup,
    setDetail,
    catalogMeta,
    markCopilotConnected: () => {
      if (preview) { setSettings({ ...settings, copilotConnected: true }); return; }
      // Start from the saved settings, not this window's copy, which may predate an engine folder change.
      invoke<Settings>('settings:get')
        .then((fresh) => invoke<Settings>('settings:save', { ...fresh, copilotConnected: true }))
        .then((saved) => {
          if (saved && typeof saved === 'object' && !('ok' in saved)) setSettings(saved as Settings);
          else setLogs((x) => [...x.slice(-400), 'Could not save that Copilot is connected.']);
        })
        .catch((err) => setLogs((x) => [...x.slice(-400), `Could not save that Copilot is connected: ${err instanceof Error ? err.message : String(err)}`]));
      copilotAskedAt.current = 0;
      void refreshSetup();
    },
    stepDone,
  }), [brand, settings, busy, page, customRecipes, recipes, downloaded, progress, fileState, freeBytes, refreshFiles, refreshSetup, catalogMeta, stepDone, onChecked]);

  return (
    <ShellProvider value={shell}>
      <div className="shell">
        <header className="titlebar">
          <div className="tb-brand"><img src="./logo.svg" alt="" /><span>{brand.productName}</span></div>
          <div className="tb-drag" />
          {busy && <div className="tb-busy" role="status"><Icon name="retry" size={13} className="spin" />{busyLabel(busy)}</div>}
          {!preview && <div className="tb-btns">
            <button onClick={() => bridge!.window('min')} aria-label={shellCopy.minimise}><Icon name="minus" size={16} /></button>
            <button onClick={() => bridge!.window('max')} aria-label={shellCopy.maximise}><Icon name="maximise" size={14} /></button>
            <button className="close" onClick={() => bridge!.window('close')} aria-label={shellCopy.close}><Icon name="x" size={16} /></button>
          </div>}
        </header>
        {preview && <div className="preview-banner">{shellCopy.preview}</div>}
        <div className="body">
          <Sidebar page={page} go={setPage} done={stepDone} router={router} preview={preview}
            openGuide={() => setGuideOpen(true)} openLogs={() => setLogOpen(true)} />
          <main className="main">
            <div className="main-inner">
              {isSetupPage(page) && !setupComplete && <Stepper current={page} go={setPage} done={stepDone} />}
              <AnimatePresence mode="wait">
                <motion.div key={page} className="page" initial={pageMotion.initial} animate={pageMotion.animate} exit={pageMotion.exit} transition={pageMotion.transition}>
                  {Current && <Current />}
                </motion.div>
              </AnimatePresence>
            </div>
          </main>
        </div>
        <AnimatePresence>{logOpen && <Drawer key="logs" title={shellCopy.logs} close={() => setLogOpen(false)}><pre className="log">{logs.length ? logs.join('\n') : shellCopy.logsEmpty}</pre></Drawer>}</AnimatePresence>
        <AnimatePresence>{guideOpen && <Drawer key="guide" title={shellCopy.guide} close={() => setGuideOpen(false)}><Guide /></Drawer>}</AnimatePresence>
        <AnimatePresence>{detail && <Drawer key="detail" wide title={detail.title} close={() => setDetail(null)}><ModelDetails recipe={detail} fileState={fileState} brand={brand} progress={progress}
          deploy={{ recipes, downloaded, onStarted: () => { setDetail(null); setPage('build'); }, openBuild: () => { setDetail(null); setPage('build'); } }} /></Drawer>}</AnimatePresence>
        <AnimatePresence>{showUpdateToast && (
          <Toast key="update-toast" title={shellCopy.updateTitle} body={`${shellCopy.updateDownloaded(updateState?.availableVersion ?? null)}${updateState && updateState.signed !== true ? shellCopy.unsigned : ''}`}>
            <div className="row">
              <Button variant="primary" loading={restarting} disabled={restarting} onClick={() => {
                if (preview) return;
                setRestarting(true);
                invoke<{ ok: boolean }>('updates:install').then((r) => { if (!r?.ok) setRestarting(false); }).catch(() => setRestarting(false));
              }}>{restarting ? shellCopy.restarting : shellCopy.restart}</Button>
              <Button variant="ghost" disabled={restarting} onClick={() => setToastDismissed(true)}>{shellCopy.later}</Button>
            </div>
          </Toast>
        )}</AnimatePresence>
      </div>
      {featureOverlays().map(({ id, Overlay }) => <Overlay key={id} />)}
    </ShellProvider>
  );
}
