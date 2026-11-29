# Super Ultra brand

The working product name is Super Ultra. The symbol has to stand on its own, without the wordmark.

Tagline: Fast private AI on your Surface Laptop Ultra.

`brand.json` is the single source for the name, tagline, and the three accent colours the app paints at runtime.

## Concepts

Three original marks live in `concepts/`. None of them use a laptop, a window, or another company's logo.

| Concept | File | Idea |
| --- | --- | --- |
| Surge | `concepts/surge.svg` | Two forward blades. The shape reads as speed. Flat tails keep it from looking like a media fast-forward icon. |
| Orbit | `concepts/orbit.svg` | A broken ring with a diamond head. It suggests a private loop, but the gap closes up at 16 px. |
| Signal | `concepts/signal.svg` | Three bars of increasing length and a leading point. It reads as energy, and it also reads as a generic signal icon. |

## Chosen mark

Surge is the mark. It stays two separate blades at 16 px and still looks precise at 512 px. It works as a flat shape on dark and light, and it does not need the word "Super Ultra" beside it.

Shipped files:

- `logo-mark.svg` — symbol, violet to cyan to magenta.
- `logo-mark-mono.svg` — the same paths in `currentColor`.
- `logo-full.svg` — symbol plus the Super Ultra wordmark, set in Space Grotesk.
- `../public/logo.svg` — the symbol used in the window.
- `../build/icon-16.png` through `icon-1024.png`, `icon.png`, and `icon.ico` — window, taskbar, installer, and favicon. Regenerate with `npm run icons`.

## Usage

- Clear space around the symbol is one blade width on every side.
- Do not redraw it as a laptop, a letter S, or a rounded app tile with a bolt.
- Do not add Microsoft, Surface, Windows, NVIDIA, or GitHub Copilot marks.
- Use the gradient mark on the deep navy base and on light surfaces. Use the monochrome mark when the colour has to follow the text colour, including a 16 px favicon drawn by the system.
- Do not rotate the blades, outline them, or add a drop shadow in the icon itself. The app may add a soft shadow behind the hero lockup.
- Minimum size is 16 px. Below that, use the monochrome mark only.

## Colour

The palette lives in `src/theme/tokens.css`, with a TypeScript mirror in `src/theme/tokens.ts`.

Dark base is `#070914`. Primary is electric violet `#6E4BFF`. Secondary is cyan `#22E0FF`. Accent is magenta `#FF4FA3`. Success, warn, and error are `#3EE6A4`, `#FFC14D`, and `#FF5D7A`.

Light text is `#14182C` on `#F3F5FC`. Muted text is `#3E4768`. Links are `#086E86`, because the raw cyan fails contrast on white. Success, warn, and error on light are `#06784A`, `#8A5800`, and `#B42318`.

`brand.json` may override `--accent`, `--a2`, and `--a3`. Gradients are built from those variables.

## Type

Headlines use Space Grotesk Variable, bundled with `@fontsource-variable/space-grotesk`. The SIL Open Font License is in `src/theme/fonts/OFL.txt`. Body text uses Segoe UI Variable Text, then Segoe UI, then the system UI font.
