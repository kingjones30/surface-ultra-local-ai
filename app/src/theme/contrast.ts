export interface BrandPaint {
  accent: string;
  accent2: string;
  accent3: string;
}

function channel(hex: string, index: number): number {
  return parseInt(hex.slice(index, index + 2), 16);
}

function linear(value: number): number {
  const s = value / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

export function contrastRatio(foreground: string, background: string): number {
  const lum = (hex: string) => {
    const r = linear(channel(hex, 1));
    const g = linear(channel(hex, 3));
    const b = linear(channel(hex, 5));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const lighter = Math.max(lum(foreground), lum(background));
  const darker = Math.min(lum(foreground), lum(background));
  return (lighter + 0.05) / (darker + 0.05);
}

function hex(r: number, g: number, b: number): string {
  const part = (n: number) => Math.max(0, Math.min(255, n)).toString(16).padStart(2, '0');
  return `#${part(r)}${part(g)}${part(b)}`;
}

/** Darken until text on white, and white text on the color, both clear 4.5:1. */
function readableOnWhite(color: string): string {
  if (!/^#[0-9a-fA-F]{6}$/.test(color)) return color;
  if (contrastRatio(color, '#ffffff') >= 4.5) return color;
  const r = channel(color, 1);
  const g = channel(color, 3);
  const b = channel(color, 5);
  let current = color;
  for (let step = 1; step <= 24; step += 1) {
    const factor = 1 - step * 0.04;
    current = hex(Math.round(r * factor), Math.round(g * factor), Math.round(b * factor));
    if (contrastRatio(current, '#ffffff') >= 4.5) return current;
  }
  return current;
}

export function paintForTheme(theme: 'dark' | 'light', brand: BrandPaint): BrandPaint {
  if (theme !== 'light') return { accent: brand.accent, accent2: brand.accent2, accent3: brand.accent3 };
  return {
    accent: readableOnWhite(brand.accent),
    accent2: readableOnWhite(brand.accent2),
    accent3: readableOnWhite(brand.accent3),
  };
}
