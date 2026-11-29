"""Regenerate the app icon set from the Surge mark. Run: python scripts/make-icons.py"""
from __future__ import annotations

import math
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "build"
PUBLIC = ROOT / "public"
PNG_SIZES = [16, 24, 32, 48, 64, 128, 256, 512, 1024]
ICO_SIZES = [16, 24, 32, 48, 64, 128, 256]

# Same 64-grid blades as brand/logo-mark.svg
BACK = [(2, 8), (20, 8), (32, 32), (20, 56), (2, 56), (14, 32)]
FRONT = [(36, 8), (52, 8), (62, 32), (52, 56), (36, 56), (48, 32)]


def mix(a: tuple[int, int, int], b: tuple[int, int, int], t: float) -> tuple[int, int, int]:
    t = max(0.0, min(1.0, t))
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3))  # type: ignore[return-value]


def gradient(size: int) -> Image.Image:
    seed = Image.new("RGBA", (48, 48))
    px = seed.load()
    navy = (8, 10, 32)
    violet = (92, 58, 240)
    cyan = (34, 210, 255)
    magenta = (255, 72, 162)
    for y in range(48):
        for x in range(48):
            tx = x / 47
            ty = y / 47
            col = mix(navy, violet, tx * 0.55 + ty * 0.5)
            col = mix(col, cyan, max(0.0, 1 - math.hypot(tx - 0.92, ty - 0.06)) * 0.62)
            col = mix(col, magenta, max(0.0, 1 - math.hypot(tx - 0.05, ty - 0.96)) * 0.5)
            px[x, y] = (*col, 255)
    scaled = seed.resize((size, size), Image.Resampling.BICUBIC)
    mask = Image.new("L", (size, size), 0)
    radius = max(2, int(round(size * 0.22)))
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, size - 1, size - 1), radius=radius, fill=255)
    scaled.putalpha(mask)
    return scaled


def blades(size: int) -> list[list[tuple[float, float]]]:
    scale = 0.74

    def place(pts: list[tuple[int, int]]) -> list[tuple[float, float]]:
        out = []
        for x, y in pts:
            px = (x / 64 - 0.5) * scale + 0.5
            py = (y / 64 - 0.5) * scale + 0.5
            out.append((px * (size - 1), py * (size - 1)))
        return out

    return [place(BACK), place(FRONT)]


def draw(size: int) -> Image.Image:
    img = gradient(size)
    pen = ImageDraw.Draw(img)
    for shape in blades(size):
        pen.polygon(shape, fill=(255, 255, 255, 255))
    return img


def save_ico(path: Path, images: list[Image.Image]) -> None:
    ordered = sorted(images, key=lambda im: im.size[0], reverse=True)
    ordered[0].save(path, format="ICO", append_images=ordered[1:])


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    PUBLIC.mkdir(parents=True, exist_ok=True)
    pngs: dict[int, Image.Image] = {}
    for size in PNG_SIZES:
        im = draw(size)
        im.save(OUT / f"icon-{size}.png")
        pngs[size] = im
        print(f"icon-{size}.png")
    pngs[256].save(OUT / "icon.png")
    ico_images = [pngs[size] for size in ICO_SIZES]
    save_ico(OUT / "icon.ico", ico_images)
    save_ico(PUBLIC / "favicon.ico", ico_images)
    print("icon.ico")
    print("favicon.ico")


if __name__ == "__main__":
    main()
