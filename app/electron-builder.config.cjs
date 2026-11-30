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
// ConPTY binaries are already signed by Microsoft). They are never signed as King Jones: signExts excludes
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
    { from: '../scripts', to: 'repo/scripts', filter: ['**/*'] },
    { from: '../recipes', to: 'repo/recipes', filter: ['**/*'] },
    { from: '../services', to: 'repo/services', filter: ['**/*', '!**/__pycache__/**', '!.venv/**'] },
    { from: '../npu', to: 'repo/npu', filter: ['**/*', '!**/__pycache__/**'] },
    { from: '../config/settings.example.json', to: 'repo/config/settings.example.json' },
    { from: '.builder-stage/dist', to: 'repo/builder/dist', filter: ['**/*'] },
    { from: '.builder-stage/package.json', to: 'repo/builder/package.json' },
    { from: '.builder-stage/node_modules', to: 'repo/builder/node_modules', filter: ['**/*'] },
    { from: '../standards', to: 'repo/standards', filter: ['**/*'] },
    { from: '../docs/examples', to: 'repo/docs/examples', filter: ['**/*'] },
  ],
  win: {
    target: [{ target: 'nsis', arch: ['arm64'] }],
    icon: 'build/icon.ico',
    signExts: thirdPartyExecutables(),
    ...(signingConfigured
      ? {
          azureSignOptions: {
            publisherName: 'King Jones',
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
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    shortcutName: 'Super Ultra',
  },
  publish: repoMatch
    ? [{ provider: 'github', owner: repoMatch[1], repo: repoMatch[2], channel: updateChannel }]
    : undefined,
};

module.exports = config;
