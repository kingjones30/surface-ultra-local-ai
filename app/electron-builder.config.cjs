// electron-builder configuration. Every setting that used to live in the
// `build` section of package.json lives here unchanged. Azure Artifact
// Signing is enabled only when AZURE_SIGNING_ENDPOINT, AZURE_SIGNING_ACCOUNT
// and AZURE_SIGNING_PROFILE are all set; with them unset local builds stay
// unsigned and still succeed. Credentials (AZURE_TENANT_ID, AZURE_CLIENT_ID,
// AZURE_CLIENT_SECRET) are read by Microsoft's signing module, never here.
const fs = require('fs');
const path = require('path');

const brand = JSON.parse(fs.readFileSync(path.join(__dirname, 'brand.json'), 'utf8'));

const signingEndpoint = process.env.AZURE_SIGNING_ENDPOINT;
const signingAccount = process.env.AZURE_SIGNING_ACCOUNT;
const signingProfile = process.env.AZURE_SIGNING_PROFILE;
const signingConfigured = Boolean(signingEndpoint && signingAccount && signingProfile);

// Executables that ship inside the staged builder's packages belong to their authors (Microsoft's MXC and
// ConPTY binaries are already signed by Microsoft). They are never signed as Myron Jones: signExts excludes
// each one by its path ending.
function thirdPartyExecutables() {
  const root = path.join(__dirname, '.builder-stage', 'node_modules');
  const names = new Set();
  const walk = (dir) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.exe$/i.test(entry.name)) names.add(entry.name);
    }
  };
  walk(root);
  return [...names].sort().flatMap((name) => [`!\\${name}`, `!/${name}`]);
}

// The repo folders ship only files git would track, so a local build ships what a clean CI checkout ships.
// Never Python caches (each .pyc records the full path of the PC that compiled it, user name included),
// virtual environments, logs, process ids, model weights or secrets. Mirrors .gitignore.
const repoFiles = [
  '**/*',
  '!**/__pycache__{,/**}',
  '!**/*.{pyc,pyo}',
  '!**/.venv{,/**}',
  '!**/{logs,cache,weights,.source}{,/**}',
  '!**/*.{log,pid,part,gguf,dla}',
  '!**/.env',
  '!**/*.env',
  '!**/.env.*',
  '!**/*.{pfx,p12,pem,key,snk}',
];

const repoMatch =/^https?:\/\/github\.com\/([^/\s]+)\/([^/\s#?]+?)(?:\.git)?\/?$/.exec(String(brand.repoUrl || '').trim());
const updateChannel = process.env.UPDATE_CHANNEL === 'nightly' ? 'nightly' : 'latest';

/** @type {import('electron-builder').Configuration} */
const config = {
  appId: 'com.kingjones.superultra',
  productName: 'Super Ultra',
  asar: true,
  // No native-module rebuild at package time: nothing the app ships needs one, and in release builds this step
  // runs with the signing credentials in the environment, so it must not run dependency install scripts.
  npmRebuild: false,
  asarUnpack: ['**/node_modules/pdfjs-dist/**'],
  // Electron fuses, flipped in the executable before it is signed. runAsNode stays on because Build Mode and
  // Doctor run the builder CLI as this binary with ELECTRON_RUN_AS_NODE=1. Everything else that lets another
  // program run code as the signed app is off: no NODE_OPTIONS, no --inspect, the app loads only from app.asar,
  // and app.asar must match the hash electron-builder embeds in the executable (Authenticode does not cover
  // app.asar, and a per-user install folder is writable by any program the user runs).
  electronFuses: {
    runAsNode: true,
    enableCookieEncryption: true,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    enableEmbeddedAsarIntegrityValidation: true,
    onlyLoadAppFromAsar: true,
  },
  directories: { output: 'dist', buildResources: 'build' },
  // dist/ holds the renderer build and is also electron-builder's output folder: never pack a previous
  // build (the unpacked app, installers, update files) into the next one.
  files: [
    'dist/**',
    '!dist/win-*-unpacked{,/**}',
    '!dist/*.{exe,blockmap,yml,yaml,7z,zip,msi,appx}',
    '!dist/builder-*',
    '!dist/.icon-*{,/**}',
    'dist-electron/**',
    'brand.json',
    'package.json',
    'build/icon.ico',
  ],
  extraResources: [
    { from: '../scripts', to: 'repo/scripts', filter: repoFiles },
    { from: '../recipes', to: 'repo/recipes', filter: repoFiles },
    { from: '../services', to: 'repo/services', filter: repoFiles },
    { from: '../npu', to: 'repo/npu', filter: repoFiles },
    { from: '../config/settings.example.json', to: 'repo/config/settings.example.json' },
    { from: '.builder-stage/dist', to: 'repo/builder/dist', filter: ['**/*'] },
    { from: '.builder-stage/package.json', to: 'repo/builder/package.json' },
    { from: '.builder-stage/node_modules', to: 'repo/builder/node_modules', filter: ['**/*'] },
    // The quality gate's vision check reads builder/assets/heron-6274.png from the user's copy of the repo.
    { from: '../builder/assets', to: 'repo/builder/assets', filter: repoFiles },
    { from: '../standards', to: 'repo/standards', filter: repoFiles },
    { from: '../docs/examples', to: 'repo/docs/examples', filter: repoFiles },
  ],
  win: {
    target: [{ target: 'nsis', arch: ['arm64'] }],
    icon: 'build/icon.ico',
    signExts: thirdPartyExecutables(),
    ...(signingConfigured
      ? {
          azureSignOptions: {
            publisherName: 'Myron Jones',
            endpoint: signingEndpoint,
            codeSigningAccountName: signingAccount,
            certificateProfileName: signingProfile,
          },
        }
      : {}),
  },
  nsis: {
    // No spaces: GitHub turns spaces in release asset names into dots, and latest.yml / nightly.yml name the
    // installer (and its .blockmap) with dashes. The uploaded file must have exactly the name the update file gives.
    artifactName: 'Super-Ultra-Setup-${version}.${ext}',
    // Three screens, Welcome > Installing > Finish, drawn with the app's own logo and colours. build/installer.nsh
    // adds the welcome page, installs for this Windows account without asking (no administrator prompt) and
    // keeps the installer crisp at high display scaling. scripts/make-installer-art.ps1 draws the two bitmaps.
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: false,
    include: 'build/installer.nsh',
    installerSidebar: 'build/installerSidebar.bmp',
    uninstallerSidebar: 'build/installerSidebar.bmp',
    installerHeader: 'build/installerHeader.bmp',
    runAfterFinish: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    shortcutName: 'Super Ultra',
  },
  publish: repoMatch
    ? [{ provider: 'github', owner: repoMatch[1], repo: repoMatch[2], channel: updateChannel }]
    : undefined,
};

module.exports = config;
