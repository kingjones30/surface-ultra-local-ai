import { app, BrowserWindow, ipcMain, dialog, shell } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import * as http from 'http';
import { execFile, spawn } from 'child_process';
import { Downloader, CatalogFile, sha256File } from './downloader';
import { isCatalogNewer, parseGitHubRepo, rawCatalogUrl, validateCatalogShape } from './catalog';
import { autoUpdater } from 'electron-updater';
import { registerBuild } from './buildRun';

interface Brand { productName: string; tagline: string; accent: string; accent2: string; accent3: string; repoUrl: string; engineUrl: string; engineSha256: string }
interface Settings { modelsDir: string; routerPort: number; engineDir: string; theme: 'dark' | 'light'; updateChannel: 'stable' | 'nightly'; lastUpdateCheckAt: string | null; copilotConnected: boolean }
interface UpdateState { currentVersion: string; channel: 'stable' | 'nightly'; lastCheckedAt: string | null; status: 'idle' | 'checking' | 'available' | 'downloading' | 'downloaded' | 'none' | 'error'; availableVersion: string | null; signed: boolean | null; publisherName: string; error: string | null }

let win: BrowserWindow | null = null;
const brand: Brand = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'brand.json'), 'utf8'));
const expand = (p: string) => p.replace(/%([^%]+)%/g, (_m, k) => process.env[k] ?? `%${k}%`);
function defaultSettings(): Settings {
  return { modelsDir: expand('%USERPROFILE%\\models\\surface-ultra'), routerPort: 9930, engineDir: path.join(expand('%LOCALAPPDATA%'), brand.productName, 'engine'), theme: 'dark', updateChannel: 'stable', lastUpdateCheckAt: null, copilotConnected: false };
}
function loadSettings(): Settings {
  try { return { ...defaultSettings(), ...JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'settings.json'), 'utf8')) }; } catch { return defaultSettings(); }
}
function saveSettings(s: Settings) { fs.mkdirSync(app.getPath('userData'), { recursive: true }); fs.writeFileSync(path.join(app.getPath('userData'), 'settings.json'), JSON.stringify(s, null, 2)); }

function repoRoot(): string {
  if (!app.isPackaged) return path.resolve(__dirname, '..', '..');
  const dest = path.join(app.getPath('userData'), 'repo');
  const src = path.join(process.resourcesPath, 'repo');
  const marker = path.join(dest, '.copied');
  if (!fs.existsSync(marker)) {
    fs.mkdirSync(dest, { recursive: true });
    fs.cpSync(src, dest, { recursive: true });
    fs.writeFileSync(marker, '1');
  }
  ensureBuilderBundle(dest);
  return dest;
}
function builderBundleReady(dest: string): boolean {
  return fs.existsSync(path.join(dest, 'builder', 'dist', 'cli.js'))
    && fs.existsSync(path.join(dest, 'builder', 'package.json'))
    && fs.existsSync(path.join(dest, 'builder', 'node_modules', 'zod', 'package.json'))
    && fs.existsSync(path.join(dest, 'standards', 'default.json'));
}
/** Older installs copied the repo once, before the builder was bundled. Fill those pieces in. */
function ensureBuilderBundle(dest: string) {
  if (builderBundleReady(dest)) return;
  const src = path.join(process.resourcesPath, 'repo');
  const builderSrc = path.join(src, 'builder');
  const standardsSrc = path.join(src, 'standards');
  if (fs.existsSync(builderSrc)) fs.cpSync(builderSrc, path.join(dest, 'builder'), { recursive: true });
  if (fs.existsSync(standardsSrc)) fs.cpSync(standardsSrc, path.join(dest, 'standards'), { recursive: true });
}
function bundledCatalog() { return JSON.parse(fs.readFileSync(path.join(repoRoot(), 'recipes', 'catalog.json'), 'utf8')); }
function liveCatalogFile() { return path.join(app.getPath('userData'), 'live-catalog.json'); }
function liveCatalogMetaFile() { return path.join(app.getPath('userData'), 'live-catalog-meta.json'); }
function catalogMeta(): { source: 'live' | 'bundled'; updatedAt: string | null } {
  try { const meta = JSON.parse(fs.readFileSync(liveCatalogMetaFile(), 'utf8')); if (meta && typeof meta.fetchedAt === 'string') return { source: 'live', updatedAt: meta.fetchedAt }; } catch { /* no live copy */ }
  return { source: 'bundled', updatedAt: null };
}
function catalog() {
  try {
    const live = JSON.parse(fs.readFileSync(liveCatalogFile(), 'utf8'));
    if (validateCatalogShape(live).ok) return live;
  } catch { /* fall back to bundled */ }
  return bundledCatalog();
}
function fetchJson(url: string, redirects = 0): Promise<unknown> {
  return new Promise((resolve, reject) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const https = require('https') as typeof import('https');
    https.get(url, { headers: { 'User-Agent': 'Super-Ultra' } }, (res) => {
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) { res.resume(); if (redirects > 5) return reject(new Error('Too many redirects')); return resolve(fetchJson(res.headers.location, redirects + 1)); }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`Catalog fetch failed (HTTP ${res.statusCode})`)); }
      let data = ''; res.on('data', (c) => data += c); res.on('end', () => { try { resolve(JSON.parse(data)); } catch { reject(new Error('Catalog response was not valid JSON')); } });
    }).on('error', reject);
  });
}
/** Fetch the live catalog from main; keep the bundled copy as the fallback. */
async function refreshLiveCatalog(): Promise<{ updated: boolean; source: 'live' | 'bundled'; updatedAt: string | null }> {
  const url = rawCatalogUrl(brand.repoUrl);
  if (!url) return { updated: false, ...catalogMeta() };
  try {
    const remote = await fetchJson(url);
    if (!validateCatalogShape(remote).ok) return { updated: false, ...catalogMeta() };
    if (!isCatalogNewer(remote, bundledCatalog())) return { updated: false, ...catalogMeta() };
    fs.mkdirSync(app.getPath('userData'), { recursive: true });
    const fetchedAt = new Date().toISOString();
    fs.writeFileSync(liveCatalogFile(), JSON.stringify(remote, null, 2));
    fs.writeFileSync(liveCatalogMetaFile(), JSON.stringify({ fetchedAt }, null, 2));
    win?.webContents.send('catalog-updated', { source: 'live', updatedAt: fetchedAt });
    return { updated: true, source: 'live', updatedAt: fetchedAt };
  } catch { return { updated: false, ...catalogMeta() }; }
}

function exec(cmd: string, args: string[], timeout = 30000): Promise<string> {
  return new Promise((resolve) => { execFile(cmd, args, { timeout, windowsHide: true }, (e, out, err) => resolve(`${out ?? ''}${err ?? ''}${e && !(out) ? '' : ''}`)); });
}
function log(line: string) { win?.webContents.send('log', line); }

registerBuild({
  repoRoot,
  settings: () => {
    const s = loadSettings();
    return { modelsDir: s.modelsDir, routerPort: s.routerPort, engineDir: s.engineDir };
  },
  recipeIds: () => {
    const recipes = catalog().recipes;
    if (!Array.isArray(recipes)) return [];
    return recipes.map((r: { id?: string }) => String(r?.id ?? '')).filter((id: string) => id.length > 0);
  },
  send: (channel, payload) => { win?.webContents.send(channel, payload); },
  log,
});

function runScript(name: string, args: string[] = []): Promise<number> {
  const s = loadSettings();
  const script = path.join(repoRoot(), 'scripts', name);
  const engineExe = path.join(s.engineDir, 'llama-server.exe');
  const env = { ...process.env, SURFACE_ULTRA_MODELSDIR: s.modelsDir, SURFACE_ULTRA_LLAMASERVER: engineExe, SURFACE_ULTRA_ROUTERPORT: String(s.routerPort) };
  log(`> ${name} ${args.join(' ')}`);
  return new Promise((resolve) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, ...args], { env, cwd: repoRoot(), windowsHide: true });
    child.stdout.on('data', (d) => String(d).split(/\r?\n/).forEach((l) => l && log(l)));
    child.stderr.on('data', (d) => String(d).split(/\r?\n/).forEach((l) => l && log(l)));
    child.on('error', (e) => { log(String(e)); resolve(1); });
    child.on('close', (c) => { log(`Finished with code ${c ?? 1}`); resolve(c ?? 1); });
  });
}

const downloader = new Downloader((p) => win?.webContents.send('download-progress', p));
const activeRecipes = new Set<string>();

function httpGet(url: string): Promise<any> {
  return new Promise((resolve, reject) => { http.get(url, (res) => { let d = ''; res.on('data', (c) => d += c); res.on('end', () => { try { resolve(JSON.parse(d)); } catch { reject(new Error('bad json')); } }); }).on('error', reject); });
}

/* ---- Voice & Search (NPU) services: same paths/settings as scripts/common.ps1 ---- */
function expandWinEnv(p: string): string {
  return p.replace(/%([^%]+)%/g, (_m, k) => process.env[k] ?? `%${k}%`);
}
function toAbsolute(p: string, base: string): string {
  const expanded = expandWinEnv(p);
  return path.isAbsolute(expanded) ? expanded : path.join(base, expanded);
}
interface ServicesSettings { servicesDir: string; servicesPort: number; tensorRtDir: string; servicesPython: string; cudlaDll: string }
function servicesSettings(): ServicesSettings {
  const root = repoRoot();
  const values: Record<string, string | number> = { ServicesDir: '%USERPROFILE%\\models\\surface-ultra\\services', ServicesPort: 9940 };
  for (const name of ['settings.example.json', 'settings.json']) {
    try {
      const json = JSON.parse(fs.readFileSync(path.join(root, 'config', name), 'utf8'));
      for (const k of Object.keys(values)) if (json[k] !== undefined) values[k] = json[k];
    } catch { /* defaults stand */ }
  }
  for (const k of Object.keys(values)) {
    const envValue = process.env[`SURFACE_ULTRA_${k.toUpperCase()}`];
    if (envValue && envValue.trim()) values[k] = k === 'ServicesPort' ? Number(envValue) || 9940 : envValue;
  }
  return {
    servicesDir: toAbsolute(String(values.ServicesDir), root),
    servicesPort: Number(values.ServicesPort) || 9940,
    tensorRtDir: path.join(root, 'bin', 'tensorrt'),
    servicesPython: path.join(root, 'services', '.venv', 'Scripts', 'python.exe'),
    cudlaDll: path.join(root, 'bin', 'cudla', 'bin', 'arm64', 'cudla.dll'),
  };
}
const NPU_WEIGHTS = [
  { repo: 'ibm-granite/granite-speech-5.0-470m-turboctc', slug: 'ibm-granite--granite-speech-5.0-470m-turboctc', marker: 'model.safetensors' },
  { repo: 'Supertone/supertonic-3', slug: 'Supertone--supertonic-3', marker: path.join('onnx', 'tts.json') },
  { repo: 'nvidia/Nemotron-3-Embed-1B-BF16', slug: 'nvidia--Nemotron-3-Embed-1B-BF16', marker: 'model.safetensors' },
  { repo: 'BAAI/bge-reranker-v2-m3', slug: 'BAAI--bge-reranker-v2-m3', marker: 'model.safetensors' },
];
function npuFileState() {
  const s = servicesSettings();
  let wheel: string | null = null;
  try { wheel = fs.readdirSync(s.tensorRtDir).find((f) => f.toLowerCase().endsWith('.whl')) ?? null; } catch { wheel = null; }
  const weights = NPU_WEIGHTS.map((w) => ({
    label: w.repo,
    present: fs.existsSync(path.join(s.servicesDir, 'weights', w.slug, w.marker)),
  }));
  return {
    servicesDir: s.servicesDir,
    servicesPort: s.servicesPort,
    tensorRtDir: s.tensorRtDir,
    tensorRtUnpacked: fs.existsSync(path.join(s.tensorRtDir, 'nvdla_compiler.dll')) && wheel !== null,
    tensorRtWheel: wheel,
    cudlaPresent: fs.existsSync(s.cudlaDll),
    venvPresent: fs.existsSync(s.servicesPython),
    weights,
    weightsPresent: weights.every((w) => w.present),
    compiledPresent: fs.existsSync(path.join(s.servicesDir, 'cache', 'services.json')),
  };
}
function servicesBase(): string { return `http://127.0.0.1:${servicesSettings().servicesPort}`; }

interface RawResponse { status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }
function rawRequest(method: string, urlStr: string, body?: Buffer, headers: Record<string, string> = {}, timeoutMs = 300000): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const url = new URL(urlStr);
    const req = http.request({ hostname: url.hostname, port: url.port, path: url.pathname + url.search, method, headers, timeout: timeoutMs }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c as Buffer));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('timeout', () => { req.destroy(new Error('The services did not answer in time.')); });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}
function serviceError(status: number, body: Buffer): string {
  try {
    const j = JSON.parse(body.toString('utf8'));
    if (typeof j?.detail === 'string') return j.detail;
    if (j?.detail) return JSON.stringify(j.detail);
  } catch { /* plain text below */ }
  const text = body.toString('utf8').trim();
  return text ? `The services answered ${status}: ${text.slice(0, 300)}` : `The services answered ${status}.`;
}
async function servicesHealth() {
  try {
    const r = await rawRequest('GET', `${servicesBase()}/health`, undefined, {}, 4000);
    if (r.status !== 200) return { running: false, error: serviceError(r.status, r.body), servicesPort: servicesSettings().servicesPort };
    const j = JSON.parse(r.body.toString('utf8'));
    return {
      running: j.status === 'ok',
      status: j.status ?? null,
      npuReady: Boolean(j.npu?.ready),
      npuError: typeof j.npu?.error === 'string' ? j.npu.error : null,
      npuEnabled: Boolean(j.npu?.enabled),
      servicesPort: servicesSettings().servicesPort,
      raw: j,
    };
  } catch (e) {
    return { running: false, error: `Not reachable: ${e instanceof Error ? e.message : String(e)}`, servicesPort: servicesSettings().servicesPort };
  }
}
function servicesStartupLink(): string {
  return path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'Surface Ultra AI Services.lnk');
}

const WINGET = [
  { id: 'GitHub.CopilotApp', label: 'GitHub Copilot app' },
  { id: 'GitHub.Copilot', label: 'GitHub Copilot CLI' },
  { id: 'Git.Git', label: 'Git' },
  { id: 'Python.Python.3.13', label: 'Python 3.13' },
];

const PUBLISHER_NAME = 'King Jones';
let updateState: UpdateState = { currentVersion: app.getVersion(), channel: 'stable', lastCheckedAt: null, status: 'idle', availableVersion: null, signed: null, publisherName: PUBLISHER_NAME, error: null };
let ownSignatureChecked = false;
async function ownSignatureSigned(): Promise<boolean | null> {
  if (ownSignatureChecked) return updateState.signed;
  ownSignatureChecked = true;
  try {
    const out = await exec('powershell.exe', ['-NoProfile', '-Command', `$s = Get-AuthenticodeSignature -FilePath '${process.execPath.replace(/'/g, "''")}'; "$($s.Status)|$($s.SignerCertificate.Subject)"`], 15000);
    const [status, subject] = out.trim().split('|');
    return status === 'Valid' && (subject ?? '').includes(PUBLISHER_NAME);
  } catch { return null; }
}
function sendUpdateState() { win?.webContents.send('update-status', updateState); }
function configureUpdater() {
  const settings = loadSettings();
  updateState = { ...updateState, currentVersion: app.getVersion(), channel: settings.updateChannel, lastCheckedAt: settings.lastUpdateCheckAt };
  const repo = parseGitHubRepo(brand.repoUrl);
  if (!repo || !app.isPackaged) return;
  autoUpdater.channel = settings.updateChannel === 'nightly' ? 'nightly' : 'latest';
  autoUpdater.allowPrerelease = settings.updateChannel === 'nightly';
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = false;
  // The default Windows verifier enforces the publisher recorded at build
  // time (King Jones once Azure signing is on, none while unsigned).
  autoUpdater.setFeedURL({ provider: 'github', owner: repo.owner, repo: repo.repo, channel: autoUpdater.channel ?? undefined });
}
async function checkForUpdates(): Promise<UpdateState> {
  configureUpdater();
  await ownSignatureSigned().then((signed) => { updateState = { ...updateState, signed }; });
  const repo = parseGitHubRepo(brand.repoUrl);
  if (!repo || !app.isPackaged) {
    updateState = { ...updateState, status: 'none', error: app.isPackaged ? null : 'Updates run in the installed app.' };
    sendUpdateState();
    return updateState;
  }
  updateState = { ...updateState, status: 'checking', error: null };
  sendUpdateState();
  const checkedAt = new Date().toISOString();
  const settings = loadSettings(); settings.lastUpdateCheckAt = checkedAt; saveSettings(settings);
  updateState = { ...updateState, lastCheckedAt: checkedAt };
  try { await autoUpdater.checkForUpdates(); } catch (e) { updateState = { ...updateState, status: 'error', error: String(e) }; }
  sendUpdateState();
  return updateState;
}
autoUpdater.on('checking-for-update', () => { updateState = { ...updateState, status: 'checking' }; sendUpdateState(); });
autoUpdater.on('update-available', (info) => { updateState = { ...updateState, status: 'available', availableVersion: info.version }; sendUpdateState(); });
autoUpdater.on('update-not-available', () => { updateState = { ...updateState, status: 'none' }; sendUpdateState(); });
autoUpdater.on('download-progress', () => { updateState = { ...updateState, status: 'downloading' }; sendUpdateState(); });
autoUpdater.on('update-downloaded', (info) => { updateState = { ...updateState, status: 'downloaded', availableVersion: info.version }; sendUpdateState(); });
autoUpdater.on('error', (e) => { updateState = { ...updateState, status: 'error', error: String(e) }; sendUpdateState(); });

ipcMain.handle('brand', () => brand);
ipcMain.handle('settings:get', () => loadSettings());
ipcMain.handle('settings:save', (_e, s: Settings) => { saveSettings(s); return s; });
ipcMain.handle('catalog', () => catalog().recipes);
ipcMain.handle('catalog:meta', () => catalogMeta());
ipcMain.handle('catalog:refresh', async () => { await refreshLiveCatalog(); return { recipes: catalog().recipes, meta: catalogMeta() }; });
ipcMain.handle('updates:get', async () => { configureUpdater(); const signed = await ownSignatureSigned(); return { ...updateState, signed }; });
ipcMain.handle('updates:check', async () => { const recipes = await refreshLiveCatalog(); const state = await checkForUpdates(); return { state, recipesUpdated: recipes.updated, catalogMeta: catalogMeta() }; });
ipcMain.handle('updates:setChannel', async (_e, channel: 'stable' | 'nightly') => { const s = loadSettings(); s.updateChannel = channel === 'nightly' ? 'nightly' : 'stable'; saveSettings(s); configureUpdater(); return checkForUpdates(); });
ipcMain.handle('updates:install', () => { autoUpdater.quitAndInstall(false, true); return { ok: true }; });
ipcMain.handle('system', async () => {
  const s = loadSettings();
  const smi = await exec('nvidia-smi', ['--query-gpu=name,driver_version,memory.total', '--format=csv,noheader'], 15000);
  const first = smi.trim().split(/\r?\n/)[0] ?? '';
  const parts = first.split(',').map((x) => x.trim());
  let freeBytes: number | null = null;
  try { const st = await fs.promises.statfs(path.parse(s.modelsDir).root); freeBytes = st.bavail * st.bsize; } catch { freeBytes = null; }
  return { arch: process.arch, osArch: os.arch(), gpuName: parts[0] || null, driver: parts[1] || null, gpuMem: parts[2] || null, totalMemGB: Math.round(os.totalmem() / 1e9 * 10) / 10, freeMemGB: Math.round(os.freemem() / 1e9 * 10) / 10, freeDiskGB: freeBytes === null ? null : Math.round(freeBytes / 1e9 * 10) / 10, modelsDir: s.modelsDir };
});
ipcMain.handle('winget:status', async () => {
  const out = await Promise.all(WINGET.map(async (w) => { const r = await exec('winget', ['list', '--id', w.id, '-e'], 60000); return { ...w, installed: r.includes(w.id) }; }));
  return out;
});
ipcMain.handle('winget:install', async (_e, id: string) => {
  log(`> winget install --id ${id} -e --silent --accept-package-agreements --accept-source-agreements`);
  return new Promise<number>((resolve) => {
    const c = spawn('winget', ['install', '--id', id, '-e', '--silent', '--accept-package-agreements', '--accept-source-agreements'], { windowsHide: false });
    c.stdout?.on('data', (d) => String(d).split(/\r?\n/).forEach((l) => l && log(l)));
    c.stderr?.on('data', (d) => String(d).split(/\r?\n/).forEach((l) => l && log(l)));
    c.on('error', (e) => { log(String(e)); resolve(1); }); c.on('close', (code) => resolve(code ?? 1));
  });
});
ipcMain.handle('engine:status', () => { const s = loadSettings(); return { engineDir: s.engineDir, present: fs.existsSync(path.join(s.engineDir, 'llama-server.exe')), published: !!brand.engineUrl }; });
ipcMain.handle('engine:pick', async () => {
  const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory'] });
  if (r.canceled || !r.filePaths[0]) return { ok: false };
  const dir = r.filePaths[0];
  if (!fs.existsSync(path.join(dir, 'llama-server.exe'))) return { ok: false, error: 'That folder does not contain llama-server.exe.' };
  const s = loadSettings(); s.engineDir = dir; saveSettings(s); return { ok: true, engineDir: dir };
});
ipcMain.handle('engine:build', () => runScript('Build-LlamaCpp.ps1'));
ipcMain.handle('engine:download', async () => {
  if (!brand.engineUrl) return { ok: false, error: 'not-published' };
  const s = loadSettings(); fs.mkdirSync(s.engineDir, { recursive: true });
  const zip = path.join(s.engineDir, 'engine.zip');
  // Resumable fetch to engine.zip.part (Range), then SHA-256 verify + unpack.
  await new Promise<void>((resolve, reject) => {
    const part = zip + '.part'; const have = fs.existsSync(part) ? fs.statSync(part).size : 0;
    const req = httpsGet(brand.engineUrl, have, part, resolve, reject);
    void req;
  });
  if (brand.engineSha256) { const got = await sha256File(zip + '.part'); if (got.toLowerCase() !== brand.engineSha256.toLowerCase()) throw new Error('Engine SHA-256 mismatch.'); }
  fs.renameSync(zip + '.part', zip);
  await exec('powershell.exe', ['-NoProfile', '-Command', `Expand-Archive -Force -Path '${zip.replace(/'/g, "''")}' -DestinationPath '${s.engineDir.replace(/'/g, "''")}'`], 300000);
  return { ok: fs.existsSync(path.join(s.engineDir, 'llama-server.exe')), engineDir: s.engineDir };
});
function httpsGet(url: string, have: number, part: string, resolve: () => void, reject: (e: Error) => void, redirects = 0): void {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const https = require('https') as typeof import('https');
  https.get(url, { headers: have ? { Range: `bytes=${have}-` } : {} }, (res) => {
    if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) { res.resume(); if (redirects > 5) return reject(new Error('Too many redirects')); return httpsGet(res.headers.location, have, part, resolve, reject, redirects + 1); }
    if (res.statusCode !== 200 && res.statusCode !== 206) { res.resume(); return reject(new Error(`Engine download failed (HTTP ${res.statusCode})`)); }
    const out = fs.createWriteStream(part, { flags: have && res.statusCode === 206 ? 'a' : 'w' });
    res.pipe(out); out.on('finish', () => out.close(() => resolve())); res.on('error', reject);
  }).on('error', reject);
}
ipcMain.handle('models:state', () => {
  const s = loadSettings(); const cat = catalog();
  const files: Record<string, { present: boolean; partBytes: number; size: number }> = {};
  for (const r of cat.recipes) for (const f of r.files) {
    const dst = path.join(s.modelsDir, f.saveAs);
    files[f.saveAs] = { present: fs.existsSync(dst) && fs.statSync(dst).size === f.size, partBytes: fs.existsSync(dst + '.part') ? fs.statSync(dst + '.part').size : 0, size: f.size };
  }
  let freeBytes: number | null = null;
  try { const st = fs.statfsSync(path.parse(s.modelsDir).root); freeBytes = st.bavail * st.bsize; } catch { freeBytes = null; }
  return { files, freeBytes, modelsDir: s.modelsDir };
});
ipcMain.handle('models:download', async (_e, recipeId: string) => {
  if (activeRecipes.has(recipeId)) return { ok: false, error: 'already' };
  const s = loadSettings(); const recipe = catalog().recipes.find((r: any) => r.id === recipeId);
  if (!recipe) return { ok: false, error: 'unknown recipe' };
  const needed = recipe.files.filter((f: CatalogFile) => { const d = path.join(s.modelsDir, f.saveAs); return !(fs.existsSync(d) && fs.statSync(d).size === f.size); });
  const bytes = needed.reduce((a: number, f: CatalogFile) => a + Math.max(0, f.size - (fs.existsSync(path.join(s.modelsDir, f.saveAs + '.part')) ? fs.statSync(path.join(s.modelsDir, f.saveAs + '.part')).size : 0)), 0);
  try { const st = await fs.promises.statfs(path.parse(s.modelsDir).root); if (st.bavail * st.bsize < bytes) return { ok: false, error: 'Not enough free space for this download. Free some space, then try again.' }; } catch { /* unknown free space: continue */ }
  activeRecipes.add(recipeId);
  try { for (const f of recipe.files as CatalogFile[]) await downloader.downloadFile(recipeId, f, s.modelsDir); return { ok: true }; }
  catch (e) { log(String(e)); return { ok: false, error: String(e) }; }
  finally { activeRecipes.delete(recipeId); }
});
ipcMain.handle('models:pause', (_e, recipeId: string, saveAs: string) => downloader.pause(recipeId, saveAs));
ipcMain.handle('models:cancel', (_e, recipeId: string, saveAs: string) => downloader.cancel(recipeId, saveAs));
ipcMain.handle('models:delete', (_e, recipeId: string) => {
  const s = loadSettings(); const recipe = catalog().recipes.find((r: any) => r.id === recipeId); if (!recipe) return { ok: false };
  // Delete only files no other downloaded recipe still needs is not assumed: shared files are removed only if this is the sole user is handled by checking other recipes' presence is left to re-download; shared saveAs files shared with other recipes are kept.
  const others = catalog().recipes.filter((r: any) => r.id !== recipeId);
  for (const f of recipe.files as CatalogFile[]) {
    const shared = others.some((r: any) => (r.files as CatalogFile[]).some((x) => x.saveAs === f.saveAs));
    if (shared) continue;
    for (const suffix of ['', '.part']) { try { fs.unlinkSync(path.join(s.modelsDir, f.saveAs + suffix)); } catch { /* already gone */ } }
  }
  return { ok: true };
});
ipcMain.handle('script:run', (_e, name: string, args: string[]) => {
  const allowed: Record<string, string[]> = {
    'Start-Local-Models.ps1': [], 'Stop-Local-Models.ps1': [], 'Build-LlamaCpp.ps1': [], 'Install-Startup.ps1': ['-Remove'], 'Add-Copilot-Provider.ps1': ['-Recipe'],
    'Setup-NPU.ps1': ['-TensorRtZip', '-AllModels'], 'Start-AI-Services.ps1': [], 'Stop-AI-Services.ps1': [],
  };
  if (!(name in allowed)) return 1;
  return runScript(name, args ?? []);
});
ipcMain.handle('npu:state', () => npuFileState());
ipcMain.handle('npu:pickZip', async () => {
  const r = await dialog.showOpenDialog(win!, { properties: ['openFile'], filters: [{ name: 'TensorRT zip', extensions: ['zip'] }] });
  return r.canceled || !r.filePaths[0] ? { ok: false } : { ok: true, path: r.filePaths[0] };
});
ipcMain.handle('npu:openTensorRt', async () => { await shell.openExternal('https://developer.nvidia.com/tensorrt/download'); return { ok: true }; });
ipcMain.handle('services:health', () => servicesHealth());
ipcMain.handle('services:speech', async (_e, input: string, voice?: string) => {
  try {
    const payload = Buffer.from(JSON.stringify({ input, ...(voice ? { voice } : {}) }), 'utf8');
    const r = await rawRequest('POST', `${servicesBase()}/v1/audio/speech`, payload, { 'Content-Type': 'application/json', 'Content-Length': String(payload.length) });
    if (r.status !== 200) return { ok: false, error: serviceError(r.status, r.body) };
    const h = (k: string) => { const v = r.headers[k]; return Array.isArray(v) ? v[0] : v ?? null; };
    return {
      ok: true,
      audioBase64: r.body.toString('base64'),
      mime: h('content-type') ?? 'audio/wav',
      audioSeconds: h('x-audio-seconds') ? Number(h('x-audio-seconds')) : null,
      processingSeconds: h('x-processing-seconds') ? Number(h('x-processing-seconds')) : null,
      model: h('x-model'), backend: h('x-backend'),
    };
  } catch (e) { return { ok: false, error: `Could not reach the services: ${e instanceof Error ? e.message : String(e)}` }; }
});
ipcMain.handle('services:transcribe', async (_e, audioBase64: string, filename = 'recording.wav') => {
  try {
    const audio = Buffer.from(audioBase64, 'base64');
    const boundary = `----super-ultra-${Date.now().toString(16)}`;
    const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: audio/wav\r\n\r\n`, 'utf8');
    const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
    const body = Buffer.concat([head, audio, tail]);
    const r = await rawRequest('POST', `${servicesBase()}/v1/audio/transcriptions`, body, { 'Content-Type': `multipart/form-data; boundary=${boundary}`, 'Content-Length': String(body.length) });
    if (r.status !== 200) return { ok: false, error: serviceError(r.status, r.body) };
    const j = JSON.parse(r.body.toString('utf8'));
    return { ok: true, text: String(j.text ?? ''), model: j.model ?? null, backend: j.backend ?? null, durationSeconds: j.duration_seconds ?? null, processingSeconds: j.processing_seconds ?? null };
  } catch (e) { return { ok: false, error: `Could not reach the services: ${e instanceof Error ? e.message : String(e)}` }; }
});
ipcMain.handle('services:rerank', async (_e, query: string, documents: string[]) => {
  try {
    const payload = Buffer.from(JSON.stringify({ query, documents }), 'utf8');
    const r = await rawRequest('POST', `${servicesBase()}/v1/rerank`, payload, { 'Content-Type': 'application/json', 'Content-Length': String(payload.length) });
    if (r.status !== 200) return { ok: false, error: serviceError(r.status, r.body) };
    const j = JSON.parse(r.body.toString('utf8'));
    return { ok: true, model: j.model ?? null, backend: j.backend ?? null, results: (j.results ?? []).map((x: any) => ({ index: Number(x.index), score: Number(x.relevance_score) })) };
  } catch (e) { return { ok: false, error: `Could not reach the services: ${e instanceof Error ? e.message : String(e)}` }; }
});
ipcMain.handle('npu:startupStatus', () => ({ on: fs.existsSync(servicesStartupLink()) }));
ipcMain.handle('npu:setStartup', async (_e, on: boolean) => {
  const link = servicesStartupLink();
  if (!on) { try { fs.unlinkSync(link); } catch { /* already gone */ } return { ok: true, on: false }; }
  const script = path.join(repoRoot(), 'scripts', 'Start-AI-Services.ps1');
  const root = repoRoot().replace(/'/g, "''");
  const linkPs = link.replace(/'/g, "''");
  const scriptPs = script.replace(/'/g, "''");
  const cmd = `$s = (New-Object -ComObject WScript.Shell).CreateShortcut('${linkPs}'); $s.TargetPath = 'powershell.exe'; $s.Arguments = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "${scriptPs}"'; $s.WorkingDirectory = '${root}'; $s.WindowStyle = 7; $s.Description = 'Start the local AI services at sign-in'; $s.Save()`;
  await exec('powershell.exe', ['-NoProfile', '-Command', cmd], 30000);
  return { ok: fs.existsSync(link), on: fs.existsSync(link) };
});
ipcMain.handle('router:status', async () => {
  const s = loadSettings(); const base = `http://127.0.0.1:${s.routerPort}`;
  try { const h = await httpGet(`${base}/health`); const m = await httpGet(`${base}/models`); const loaded = (m.data ?? []).filter((x: any) => x.status?.value === 'loaded').map((x: any) => x.id); return { running: h.status === 'ok', loaded, models: (m.data ?? []).map((x: any) => x.id) }; }
  catch { return { running: false, loaded: [], models: [] }; }
});
ipcMain.handle('startup:status', () => fs.existsSync(path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'Surface Ultra Local Models Router.lnk')));
ipcMain.handle('copilot:status', async () => {
  const out = await exec('powershell.exe', ['-NoProfile', '-Command', "Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path -like '*\\GitHub Copilot\\*' } | Select-Object -First 1 -ExpandProperty Id"], 15000);
  return { running: /^\d+/.test(out.trim()) };
});
ipcMain.handle('copilot:close', async () => {
  await exec('powershell.exe', ['-NoProfile', '-Command', "Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path -like '*\\GitHub Copilot\\*' } | ForEach-Object { $_.CloseMainWindow() | Out-Null }"], 15000);
  return { ok: true };
});
ipcMain.handle('copilot:open', async () => {
  const candidates = [path.join(expand('%LOCALAPPDATA%'), 'Programs', 'GitHub Copilot', 'GitHub Copilot.exe'), path.join(expand('%LOCALAPPDATA%'), 'Programs', 'GitHub Copilot', 'github.exe')];
  const exe = candidates.find((c) => fs.existsSync(c));
  if (exe) { await shell.openPath(exe); return { ok: true }; }
  await exec('powershell.exe', ['-NoProfile', '-Command', "Start-Process 'shell:AppsFolder' -ErrorAction SilentlyContinue"], 15000);
  return { ok: false, error: 'Could not find the GitHub Copilot app. Open it from the Start menu.' };
});
ipcMain.handle('dialog:modelsDir', async () => { const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory'] }); return r.canceled ? null : r.filePaths[0]; });
ipcMain.on('window', (_e, action: string) => { if (!win) return; if (action === 'min') win.minimize(); else if (action === 'max') { if (win.isMaximized()) win.unmaximize(); else win.maximize(); } else if (action === 'close') win.close(); });

function createWindow() {
  win = new BrowserWindow({
    width: 1180, height: 780, minWidth: 940, minHeight: 620, frame: false, backgroundColor: '#0b0e1a', show: false,
    icon: path.join(__dirname, '..', 'build', 'icon.ico'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.once('ready-to-show', () => win?.show());
  if (!app.isPackaged) win.loadURL('http://127.0.0.1:5173'); else win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
}
app.whenReady().then(() => {
  createWindow();
  configureUpdater();
  void refreshLiveCatalog();
  if (app.isPackaged) void checkForUpdates();
});
app.on('window-all-closed', () => app.quit());
