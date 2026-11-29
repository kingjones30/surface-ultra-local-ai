// Renders the logo mark (brand/logo-mark.svg) into every icon the app ships: build/icon-<size>.png, build/icon.png,
// build/icon.ico (window, taskbar, installer), public/favicon.ico and public/logo.svg. Re-run after changing the mark:
//   node scripts/make-icons.mjs
import { Resvg } from '@resvg/resvg-js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const svg = fs.readFileSync(path.join(root, 'brand', 'logo-mark.svg'), 'utf8');

function png(size) {
  return Buffer.from(new Resvg(svg, { fitTo: { mode: 'width', value: size }, background: 'rgba(0,0,0,0)' }).render().asPng());
}

// ICO container with PNG-compressed entries (supported by Windows Vista and later).
function ico(sizes) {
  const images = sizes.map((s) => ({ size: s, data: png(s) }));
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(images.length, 4);
  const dir = Buffer.alloc(16 * images.length);
  let offset = 6 + dir.length;
  images.forEach((img, i) => {
    const b = i * 16;
    dir.writeUInt8(img.size >= 256 ? 0 : img.size, b);
    dir.writeUInt8(img.size >= 256 ? 0 : img.size, b + 1);
    dir.writeUInt8(0, b + 2); dir.writeUInt8(0, b + 3);
    dir.writeUInt16LE(1, b + 4); dir.writeUInt16LE(32, b + 6);
    dir.writeUInt32LE(img.data.length, b + 8); dir.writeUInt32LE(offset, b + 12);
    offset += img.data.length;
  });
  return Buffer.concat([header, dir, ...images.map((i) => i.data)]);
}

const build = path.join(root, 'build');
fs.mkdirSync(build, { recursive: true });
for (const s of [16, 24, 32, 48, 64, 128, 256, 512, 1024]) fs.writeFileSync(path.join(build, `icon-${s}.png`), png(s));
fs.writeFileSync(path.join(build, 'icon.png'), png(512));
fs.writeFileSync(path.join(build, 'icon.ico'), ico([16, 24, 32, 48, 64, 128, 256]));
fs.writeFileSync(path.join(root, 'public', 'favicon.ico'), ico([16, 32, 48]));
fs.copyFileSync(path.join(root, 'brand', 'logo-mark.svg'), path.join(root, 'public', 'logo.svg'));
console.log('icons written from brand/logo-mark.svg');
