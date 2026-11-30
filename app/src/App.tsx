import { useCallback, useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { bridge, invoke, preview, type Brand, type CatalogMeta, type Progress, type Recipe, type Settings, type UpdateState } from './bridge';
import { shellCopy } from './copy/shell';
import { computeStepDone } from './lib/setupState';
import catalogData from '../../recipes/catalog.json';
import type { Page } from './types';
import { Icon } from './components/Icon';
import { Drawer } from './components/Drawer';
import { Guide } from './components/Guide';
import { LivingBackground } from './components/LivingBackground';
import { Stepper, isSetupPage } from './components/Stepper';
import { Button } from './components/Button';
import { Toast } from './components/Feedback';
import { ModelDetails } from './features/models/ModelDetails';
import { featureGroups, featureOverlays, features, featuresIn } from './features/registry';
import { ShellProvider, type ShellValue } from './features/shell';
import { page as pageMotion } from './theme/motion';
import { paintForTheme } from './theme/contrast';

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
  const [settings, setSettings] = useState<Settings>({ modelsDir: '', routerPort: 9930, engineDir: '', theme: 'dark', updateChannel: 'stable', lastUpdateCheckAt: null, copilotConnected: false });
  const [checkRan, setCheckRan] = useState(false);
  const [wingetInstalled, setWingetInstalled] = useState<Record<string, boolean>>({});
  const [enginePresent, setEnginePresent] = useState(false);
  const [catalogMeta, setCatalogMeta] = useState<CatalogMeta>({ source: 'bundled', updatedAt: null });
  const [updateState, setUpdateState] = useState<UpdateState | null>(null);
  const [toastDismissed, setToastDismissed] = useState(false);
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

  useEffect(() => { document.documentElement.dataset.theme = settings.theme; }, [settings.theme]);
  useEffect(() => {
    const paint = paintForTheme(settings.theme, brand);
    const r = document.documentElement.style;
    r.setProperty('--accent', paint.accent); r.setProperty('--a2', paint.accent2); r.setProperty('--a3', paint.accent3);
  }, [brand, settings.theme]);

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
  }, []);

  useEffect(() => {
    if (preview) { setRecipes((catalogData as { recipes: Recipe[] }).recipes ?? []); return; }
    invoke<Brand>('brand').then(setBrand).catch(() => undefined);
    invoke<Settings>('settings:get').then(setSettings).catch(() => undefined);
    invoke<unknown>('catalog').then((rows) => setRecipes(Array.isArray(rows) ? rows as Recipe[] : [])).catch(() => setRecipes([]));
    invoke<CatalogMeta>('catalog:meta').then(setCatalogMeta).catch(() => undefined);
    invoke<UpdateState>('updates:get').then(setUpdateState).catch(() => undefined);
    refreshFiles();
    refreshSetup();
    const offLog = bridge!.onLog((l) => setLogs((x) => [...x.slice(-400), l]));
    const offP = bridge!.onProgress((p) => { setProgress((x) => ({ ...x, [`${p.recipeId}:${p.saveAs}`]: p })); if (p.state === 'done') refreshFiles(); });
    const offU = bridge!.onUpdate((s) => { setUpdateState(s); if (s.status === 'downloaded') setToastDismissed(false); });
    const offC = bridge!.onCatalog((m) => { setCatalogMeta(m); invoke<unknown>('catalog').then((rows) => setRecipes(Array.isArray(rows) ? rows as Recipe[] : [])).catch(() => undefined); });
    return () => { offLog(); offP(); offU(); offC(); };
  }, [refreshFiles, refreshSetup]);

  useEffect(() => { if (!preview) refreshSetup(); }, [page, refreshSetup]);
  useEffect(() => { void refreshCustom(); }, [page, refreshCustom]);

  const run = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(label);
    setLogOpen(true);
    try { await fn(); }
    catch (err) { setLogs((x) => [...x.slice(-400), err instanceof Error ? err.message : String(err)]); }
    finally { setBusy(''); }
  };
  const downloaded = recipes.filter((r) => r.files.length > 0 && r.files.every((f) => fileState[f.saveAs]?.present));
  const stepDone = computeStepDone({ preview, checkRan, wingetInstalled, enginePresent, modelsPresent: downloaded.length > 0, copilotConnected: settings.copilotConnected });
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
    onChecked: () => setCheckRan(true),
    recipes,
    downloaded,
    progress,
    fileState,
    freeBytes,
    refreshFiles,
    setDetail,
    catalogMeta,
    markCopilotConnected: () => {
      const next = { ...settings, copilotConnected: true };
      setSettings(next);
      if (!preview) invoke('settings:save', next).catch(() => undefined);
    },
  }), [brand, settings, busy, page, customRecipes, recipes, downloaded, progress, fileState, freeBytes, refreshFiles, catalogMeta]);

  return (
    <ShellProvider value={shell}>
      <LivingBackground />
      <div className="shell">
        <header className="titlebar">
          <div className="tb-brand"><img src="./logo.svg" alt="" /><span>{brand.productName}</span></div>
          <div className="tb-drag" />
          {!preview && <div className="tb-btns">
            <button onClick={() => bridge!.window('min')} aria-label={shellCopy.minimise}><Icon name="minus" size={16} /></button>
            <button onClick={() => bridge!.window('max')} aria-label={shellCopy.maximise}><Icon name="maximise" size={14} /></button>
            <button className="close" onClick={() => bridge!.window('close')} aria-label={shellCopy.close}><Icon name="x" size={16} /></button>
          </div>}
        </header>
        {preview && <div className="preview-banner">{shellCopy.preview}</div>}
        <div className="body">
          <nav className="side" aria-label="Main">
            <div className="side-scroll">
              {featureGroups.map((group) => (
                <div key={group}>
                  <div className="nav-group">{shellCopy.groups[group]}</div>
                  {featuresIn(group).map((feature) => (
                    <button key={feature.id} className={`nav ${page === feature.id ? 'on' : ''}`} onClick={() => setPage(feature.id)} aria-current={page === feature.id ? 'page' : undefined}>
                      <Icon name={feature.icon} size={19} /><span className="nav-label">{feature.title}</span>
                    </button>
                  ))}
                </div>
              ))}
            </div>
            <div className="side-foot">
              <button className="nav" onClick={() => setGuideOpen(true)}><Icon name="guide" size={19} /><span className="nav-label">{shellCopy.guide}</span></button>
              <button className="nav" onClick={() => setLogOpen(true)}><Icon name="logs" size={19} /><span className="nav-label">{shellCopy.logs}</span></button>
            </div>
          </nav>
          <main className="main">
            {isSetupPage(page) && <Stepper current={page} go={setPage} done={stepDone} />}
            <AnimatePresence mode="wait">
              <motion.div key={page} initial={pageMotion.initial} animate={pageMotion.animate} exit={pageMotion.exit} transition={pageMotion.transition}>
                {Current && <Current />}
              </motion.div>
            </AnimatePresence>
          </main>
        </div>
        <AnimatePresence>{logOpen && <Drawer key="logs" title={shellCopy.logs} close={() => setLogOpen(false)}><pre className="log">{logs.length ? logs.join('\n') : shellCopy.logsEmpty}</pre></Drawer>}</AnimatePresence>
        <AnimatePresence>{guideOpen && <Drawer key="guide" title={shellCopy.guide} close={() => setGuideOpen(false)}><Guide /></Drawer>}</AnimatePresence>
        <AnimatePresence>{detail && <Drawer key="detail" title={detail.title} close={() => setDetail(null)}><ModelDetails recipe={detail} fileState={fileState} brand={brand} /></Drawer>}</AnimatePresence>
        <AnimatePresence>{showUpdateToast && (
          <Toast key="update-toast" title={shellCopy.updateTitle} body={`${shellCopy.updateDownloaded(updateState?.availableVersion ?? null)}${updateState && updateState.signed !== true ? shellCopy.unsigned : ''}`}>
            <div className="row">
              <Button variant="primary" onClick={() => { if (!preview) invoke('updates:install').catch(() => undefined); }}>{shellCopy.restart}</Button>
              <Button variant="ghost" onClick={() => setToastDismissed(true)}>{shellCopy.later}</Button>
            </div>
          </Toast>
        )}</AnimatePresence>
      </div>
      {featureOverlays().map(({ id, Overlay }) => <Overlay key={id} />)}
    </ShellProvider>
  );
}
