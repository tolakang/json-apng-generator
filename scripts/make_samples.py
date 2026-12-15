#!/usr/bin/env python3
"""Generate demo sequences for FrameCraft benchmarks and UI tests.

samples/ball/   48 x 256x256 RGBA: bouncing ball with a soft alpha shadow (transparent)
samples/scene/  36 x 320x240 RGB : opaque photo-like noisy scene with a moving object
samples/svg/    24 x SVG         : vector frames (rotating, colour-shifting shapes)

Requires Pillow (pip install pillow). Deterministic output (fixed seeds).
"""
import math
import os
import random
import sys

from PIL import Image, ImageDraw, ImageFilter

OUT = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(__file__), "..", "samples")


def ball(n=48, size=256):
    d = os.path.join(OUT, "ball")
    os.makedirs(d, exist_ok=True)
    s = 4  # supersample for anti-aliasing
    for i in range(n):
        t = i / n
        h = abs(math.sin(t * math.pi))  # 0 on the floor, 1 at the top
        cy = size * (0.72 - 0.5 * h)
        cx = size * 0.5
        r = size * 0.13
        squash = 1.0 + 0.18 * max(0.0, 0.15 - h) / 0.15
        big = Image.new("RGBA", (size * s, size * s), (0, 0, 0, 0))
        # soft shadow: blurred ellipse whose size/opacity depend on height
        sh = Image.new("L", (size * s, size * s), 0)
        sd = ImageDraw.Draw(sh)
        sw, shh = r * (1.5 - 0.6 * h) * s, r * 0.32 * s
        fy = size * 0.86 * s
        sd.ellipse([cx * s - sw, fy - shh, cx * s + sw, fy + shh], fill=int(150 * (1 - 0.6 * h)))
        sh = sh.filter(ImageFilter.GaussianBlur(10 * s / 2))
        big.paste((0, 0, 0, 255), (0, 0), sh)
        # ball with radial shading
        bd = ImageDraw.Draw(big)
        rx, ry = r * squash * s, r / squash * s
        steps = 24
        for k in range(steps):
            f = 1 - k / steps
            col = (int(235 - 120 * f * 0.9), int(70 - 40 * f * 0.5), int(60 - 30 * f * 0.5), 255)
            ox, oy = -0.35 * rx * (1 - f), -0.35 * ry * (1 - f)
            bd.ellipse([cx * s + ox - rx * f, cy * s + oy - ry * f, cx * s + ox + rx * f, cy * s + oy + ry * f], fill=col)
        img = big.resize((size, size), Image.LANCZOS)
        img.save(os.path.join(d, f"ball_{i:03d}.png"))


def scene(n=36, w=320, h=240):
    d = os.path.join(OUT, "scene")
    os.makedirs(d, exist_ok=True)
    rnd = random.Random(7)
    base = Image.new("RGB", (w, h))
    px = base.load()
    for y in range(h):
        for x in range(w):
            sky = y < h * 0.55
            r = (90 + x * 80 // w) if sky else (70 + y * 40 // h)
            g = (140 + y * 40 // h) if sky else (110 + x * 30 // w)
            b = (210 - y * 30 // h) if sky else (60)
            nz = rnd.randint(-10, 10)
            px[x, y] = (max(0, min(255, r + nz)), max(0, min(255, g + nz)), max(0, min(255, b + nz)))
    base = base.filter(ImageFilter.GaussianBlur(0.6))
    dr = ImageDraw.Draw(base)
    for k in range(9):  # "trees"
        x = rnd.randint(0, w)
        dr.ellipse([x - 18, h * 0.42, x + 18, h * 0.62], fill=(30 + k * 3, 80 + k * 4, 40))
    frng = random.Random(99)
    for i in range(n):
        f = base.copy()
        fd = ImageDraw.Draw(f)
        x = int(-40 + (w + 80) * i / n)
        y = int(h * 0.70 + 6 * math.sin(i / 3))
        fd.rounded_rectangle([x, y, x + 46, y + 22], radius=6, fill=(200, 40, 40))  # moving "car"
        fd.ellipse([x + 6, y + 16, x + 16, y + 26], fill=(20, 20, 20))
        fd.ellipse([x + 30, y + 16, x + 40, y + 26], fill=(20, 20, 20))
        # sensor noise in a small region every frame (photo-like, defeats naive deltas)
        fpx = f.load()
        for _ in range(250):
            xx, yy = frng.randrange(w), frng.randrange(int(h * 0.55))
            c = fpx[xx, yy]
            nz = frng.randint(-6, 6)
            fpx[xx, yy] = tuple(max(0, min(255, v + nz)) for v in c)
        f.save(os.path.join(d, f"scene_{i:03d}.png"))
        if i == 0:
            f.save(os.path.join(d, "..", "scene_preview.jpg"), quality=90)
    os.remove(os.path.join(d, "..", "scene_preview.jpg"))


def svg(n=24, size=200):
    d = os.path.join(OUT, "svg")
    os.makedirs(d, exist_ok=True)
    for i in range(n):
        a = 360 * i / n
        hue = int(360 * i / n)
        body = f"""<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="0 0 200 200">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="hsl({hue},80%,60%)"/><stop offset="1" stop-color="hsl({(hue + 120) % 360},80%,45%)"/>
  </linearGradient></defs>
  <g transform="rotate({a:.1f} 100 100)">
    <rect x="50" y="50" width="100" height="100" rx="18" fill="url(#g)"/>
    <circle cx="100" cy="38" r="12" fill="#fff" opacity=".85"/>
  </g>
</svg>
"""
        with open(os.path.join(d, f"frame_{i:02d}.svg"), "w") as fh:
            fh.write(body)


if __name__ == "__main__":
    ball()
    scene()
    svg()
    for sub in ("ball", "scene", "svg"):
        p = os.path.join(OUT, sub)
        files = os.listdir(p)
        print(f"{p}: {len(files)} files, {sum(os.path.getsize(os.path.join(p, f)) for f in files) / 1024:.1f} KB")
