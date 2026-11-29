"""Regenerate the app icon set from the logo drawing. Run: python scripts/make-icons.py"""
from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "build"
SIZES = [16, 24, 32, 48, 64, 128, 256, 512]

def draw(size: int) -> Image.Image:
    s = size / 96.0
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    # gradient rounded square (diagonal blend of the brand accents)
    for y in range(size):
        t = y / max(size - 1, 1)
        r = int(124 + (255 - 124) * t * 0.6); g = int(92 + (92 - 92) * t); b = int(255 - (255 - 168) * t)
        d.line([(0, y), (size, y)], fill=(r, g, b, 255))
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, size - 1, size - 1], radius=int(22 * s), fill=255)
    img.putalpha(mask)
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([22*s, 28*s, 74*s, 62*s], radius=int(6*s), outline="white", width=max(2, int(5*s)))
    d.polygon([(16*s, 70*s), (80*s, 70*s), (74*s, 78*s), (22*s, 78*s)], fill="white")
    d.polygon([(52*s, 32*s), (38*s, 50*s), (48*s, 50*s), (44*s, 62*s), (60*s, 42*s), (50*s, 42*s)], fill="white")
    return img

def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    imgs = []
    for size in SIZES:
        im = draw(size)
        im.save(OUT / f"icon-{size}.png")
        imgs.append(im)
        print(f"icon-{size}.png")
    imgs[4].save(OUT / "icon.png")
    draw(256).save(OUT / "icon.ico", sizes=[(s, s) for s in SIZES if s <= 256])
    print("icon.ico")

if __name__ == "__main__":
    main()
