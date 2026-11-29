import { useCallback, useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { bridge, invoke, preview, type Brand, type CatalogMeta, type Progress, type Recipe, type Settings, type UpdateState } from './bridge';
import { computeStepDone } from './lib/setupState';
import catalogData from '../../recipes/catalog.json';
import type { Page } from './types';
import { Icon, type IconName } from './components/Icon';
import { Drawer } from './components/Drawer';
import { Guide } from './components/Guide';
import { Stepper, isSetupPage } from './components/Stepper';
import { Welcome } from './screens/Welcome';
import { Check } from './screens/Check';
import { Essentials } from './screens/Essentials';
import { Engine } from './screens/Engine';
import { Models } from './screens/Models';
import { ModelDetails } from './screens/ModelDetails';
import { Copilot } from './screens/Copilot';
import { Home } from './screens/Home';
import { SettingsPage } from './screens/SettingsPage';
import { VoiceSearch } from './screens/VoiceSearch';
import { BuildWithCopilot } from './screens/Build';

const NAV: { id: Page; label: string; icon: IconName }[] = [
  { id: 'home', label: 'Home', icon: 'home' }, { id: 'check', label: 'Check this PC', icon: 'check' },
  { id: 'essentials', label: 'Essentials', icon: 'essentials' }, { id: 'engine', label: 'AI engine', icon: 'engine' },
  { id: 'models', label: 'Models', icon: 'models' }, { id: 'copilot', label: 'Connect to Copilot', icon: 'copilot' },
  { id: 'build', label: 'Build with Copilot', icon: 'wand' },
  { id: 'voice', label: 'Voice & Search', icon: 'voice' },
  { id: 'settings', label: 'Settings', icon: 'settings' },
];
const FALLBACK_BRAND: Brand = { productName: 'Super Ultra', tagline: 'Local AI for the Surface Laptop Ultra', accent: '#7c5cff', accent2: '#00c2ff', accent3: '#ff5ca8', repoUrl: '', engineUrl: '', engineSha256: '' };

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
  const [busy, setBusy] = useState('');

  useEffect(() => { document.documentElement.dataset.theme = settings.theme; }, [settings.theme]);
  useEffect(() => {
    const r = document.documentElement.style;
    r.setProperty('--accent', brand.accent); r.setProperty('--a2', brand.accent2); r.setProperty('--a3', brand.accent3);
  }, [brand]);

  const refreshFiles = useCallback(async () => {
    if (preview) return;
    try { const s = await invoke<{ files: typeof fileState; freeBytes: number | null }>('models:state'); setFileState(s.files); setFreeBytes(s.freeBytes); } catch { /* honest unknown */ }
  }, []);

  const refreshSetup = useCallback(async () => {
    if (preview) return;
    try { const r = await invoke<any[]>('winget:status'); setWingetInstalled(Object.fromEntries(r.map((x) => [x.id, x.installed]))); } catch { /* honest unknown */ }
    try { const e = await invoke<{ present: boolean }>('engine:status'); setEnginePresent(e.present); } catch { /* honest unknown */ }
    try { setCatalogMeta(await invoke<CatalogMeta>('catalog:meta')); } catch { /* honest unknown */ }
  }, []);

  useEffect(() => {
    if (preview) { setRecipes((catalogData as { recipes: Recipe[] }).recipes ?? []); return; }
    invoke<Brand>('brand').then(setBrand).catch(() => undefined);
    invoke<Settings>('settings:get').then(setSettings).catch(() => undefined);
    invoke<Recipe[]>('catalog').then(setRecipes).catch(() => setRecipes([]));
    invoke<CatalogMeta>('catalog:meta').then(setCatalogMeta).catch(() => undefined);
    invoke<UpdateState>('updates:get').then(setUpdateState).catch(() => undefined);
    refreshFiles();
    refreshSetup();
    const offLog = bridge!.onLog((l) => setLogs((x) => [...x.slice(-400), l]));
    const offP = bridge!.onProgress((p) => { setProgress((x) => ({ ...x, [`${p.recipeId}:${p.saveAs}`]: p })); if (p.state === 'done') refreshFiles(); });
    const offU = bridge!.onUpdate((s) => { setUpdateState(s); if (s.status === 'downloaded') setToastDismissed(false); });
    const offC = bridge!.onCatalog((m) => { setCatalogMeta(m); invoke<Recipe[]>('catalog').then(setRecipes).catch(() => undefined); });
    return () => { offLog(); offP(); offU(); offC(); };
  }, [refreshFiles, refreshSetup]);

  useEffect(() => { if (!preview) refreshSetup(); }, [page, refreshSetup]);

  const run = async (label: string, fn: () => Promise<unknown>) => { setBusy(label); setLogOpen(true); try { await fn(); } finally { setBusy(''); } };
  const downloaded = recipes.filter((r) => r.files.length > 0 && r.files.every((f) => fileState[f.saveAs]?.present));
  const stepDone = computeStepDone({ preview, checkRan, wingetInstalled, enginePresent, modelsPresent: downloaded.length > 0, copilotConnected: settings.copilotConnected });
  const showUpdateToast = updateState?.status === 'downloaded' && !toastDismissed;

  return (
    <div className="shell">
      <header className="titlebar">
        <div className="tb-brand"><img src="./logo.svg" alt="" /><span>{brand.productName}</span></div>
        <div className="tb-drag" />
        {!preview && <div className="tb-btns">
          <button onClick={() => bridge!.window('min')} aria-label="Minimise"><Icon name="minus" size={16} /></button>
          <button onClick={() => bridge!.window('max')} aria-label="Maximise"><Icon name="maximise" size={14} /></button>
          <button className="close" onClick={() => bridge!.window('close')} aria-label="Close"><Icon name="x" size={16} /></button>
        </div>}
      </header>
      {preview && <div className="preview-banner">Preview mode — system actions are unavailable here</div>}
      <div className="body">
        <nav className="side" aria-label="Main">
          <button className={`nav ${page === 'welcome' ? 'on' : ''}`} onClick={() => setPage('welcome')}><Icon name="welcome" size={19} /><span className="nav-label">Welcome</span></button>
          {NAV.map((n) => (
            <button key={n.id} className={`nav ${page === n.id ? 'on' : ''}`} onClick={() => setPage(n.id)} aria-current={page === n.id ? 'page' : undefined}>
              <Icon name={n.icon} size={19} /><span className="nav-label">{n.label}</span>
            </button>
          ))}
          <div className="side-foot">
            <button className="nav" onClick={() => setGuideOpen(true)}><Icon name="guide" size={19} /><span className="nav-label">Easy guide</span></button>
            <button className="nav" onClick={() => setLogOpen(true)}><Icon name="logs" size={19} /><span className="nav-label">Logs</span></button>
          </div>
        </nav>
        <main className="main">
          {isSetupPage(page) && <Stepper current={page} go={setPage} done={stepDone} />}
          <AnimatePresence mode="wait">
            <motion.div key={page} initial={{ opacity: 0, x: 24 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -24 }} transition={{ duration: 0.28 }}>
              {page === 'welcome' && <Welcome brand={brand} go={() => setPage('check')} guide={() => setGuideOpen(true)} />}
              {page === 'check' && <Check go={() => setPage('essentials')} onChecked={() => setCheckRan(true)} />}
              {page === 'essentials' && <Essentials run={run} busy={busy} go={() => setPage('engine')} />}
              {page === 'engine' && <Engine brand={brand} run={run} go={() => setPage('models')} />}
              {page === 'models' && <Models recipes={recipes} progress={progress} fileState={fileState} freeBytes={freeBytes} refresh={refreshFiles} setDetail={setDetail} brand={brand} catalogMeta={catalogMeta} />}
              {page === 'copilot' && <Copilot recipes={downloaded} run={run} onConnected={() => { const next = { ...settings, copilotConnected: true }; setSettings(next); if (!preview) invoke('settings:save', next).catch(() => undefined); }} />}
              {page === 'build' && <BuildWithCopilot recipes={recipes} />}
              {page === 'home' && <Home settings={settings} downloaded={downloaded} run={run} go={setPage} />}
              {page === 'voice' && <VoiceSearch run={run} busy={busy} />}
              {page === 'settings' && <SettingsPage settings={settings} setSettings={setSettings} brand={brand} />}
            </motion.div>
          </AnimatePresence>
        </main>
      </div>
      <AnimatePresence>{logOpen && <Drawer key="logs" title="Logs" close={() => setLogOpen(false)}><pre className="log">{logs.length ? logs.join('\n') : 'Nothing yet. Actions you start will write here.'}</pre></Drawer>}</AnimatePresence>
      <AnimatePresence>{guideOpen && <Drawer key="guide" title="Easy guide" close={() => setGuideOpen(false)}><Guide /></Drawer>}</AnimatePresence>
      <AnimatePresence>{detail && <Drawer key="detail" title={detail.title} close={() => setDetail(null)}><ModelDetails recipe={detail} fileState={fileState} brand={brand} /></Drawer>}</AnimatePresence>
      <AnimatePresence>{showUpdateToast && (
        <motion.div key="update-toast" className="update-toast" role="status" initial={{ x: 420, opacity: 0 }} animate={{ x: 0, opacity: 1 }} exit={{ x: 420, opacity: 0 }} transition={{ type: 'spring', stiffness: 260, damping: 28 }}>
          <div><b>Update ready — restart to install</b><p>{updateState?.availableVersion ? `Version ${updateState.availableVersion} has downloaded.` : 'A new version has downloaded.'}{updateState?.signed === false ? ' This update is unsigned.' : ''}</p></div>
          <div className="row">
            <button className="primary" onClick={() => { if (!preview) invoke('updates:install').catch(() => undefined); }}>Restart</button>
            <button className="ghost" onClick={() => setToastDismissed(true)}>Later</button>
          </div>
        </motion.div>
      )}</AnimatePresence>
    </div>
  );
}
