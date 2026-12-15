#!/usr/bin/env python3
"""CLI smoke test over edge-case inputs. Every output must decode in Pillow (APNG/WebP) or parse
(Lottie / dotLottie), with the expected frame count, size and duration.

Usage: python3 tests/smoke/smoke_test.py [path/to/framecraft]   (needs Pillow)
"""
import io
import json
import os
import subprocess
import sys
import tempfile
import zipfile

from PIL import Image, ImageDraw

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
BIN = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, "target", "release", "framecraft")
FAILS = []


def frames_rgba(n, w, h, alpha=True, step=6):
    out = []
    for i in range(n):
        im = Image.new("RGBA", (w, h), (0, 0, 0, 0) if alpha else (30, 60, 90, 255))
        d = ImageDraw.Draw(im)
        x = (i * step) % max(1, w - 10)
        d.ellipse([x, h // 4, x + max(4, w // 5), h // 4 + max(4, h // 5)], fill=(220, 80, 40, 255))
        out.append(im)
    return out


def save_all(d, imgs, fmt, ext, mode=None, **kw):
    os.makedirs(d, exist_ok=True)
    for i, im in enumerate(imgs):
        im2 = im.convert(mode) if mode else im
        im2.save(os.path.join(d, f"f_{i:03d}.{ext}"), fmt, **kw)
    return d


def run(name, inputs, args, expect_frames=None, expect_size=None, expect_ok=True, expect_warn=None, expect_ms=None):
    with tempfile.TemporaryDirectory() as out:
        cmd = [BIN, "render", *inputs, "--out", out, "--json", *args]
        r = subprocess.run(cmd, capture_output=True, text=True)
        if not expect_ok:
            if r.returncode == 0:
                FAILS.append(f"{name}: expected failure but succeeded")
            print(f"{'ok ' if r.returncode else 'BAD'} {name}: rejected -> {r.stderr.strip().splitlines()[-1] if r.stderr.strip() else ''}")
            return
        if r.returncode != 0:
            FAILS.append(f"{name}: exit {r.returncode}: {r.stderr.strip()[-400:]}")
            print(f"BAD {name}: {r.stderr.strip()[-300:]}")
            return
        rep = json.loads(r.stdout)
        problems = []
        st = rep["stats"]
        if expect_size and (st["width"], st["height"]) != expect_size:
            problems.append(f"size {(st['width'], st['height'])} != {expect_size}")
        if expect_warn and not any(expect_warn in w for w in rep["warnings"]):
            problems.append(f"missing warning '{expect_warn}' in {rep['warnings']}")
        for o in rep["outputs"]:
            p = os.path.join(out, o["name"])
            data = open(p, "rb").read()
            if len(data) != o["size"] or not data:
                problems.append(f"{o['name']}: size mismatch")
                continue
            try:
                if o["format"] in ("apng", "webp"):
                    im = Image.open(io.BytesIO(data))
                    n = getattr(im, "n_frames", 1)
                    total = 0
                    for k in range(n):
                        im.seek(k)
                        im.load()
                        total += im.info.get("duration", 0)
                    if im.size != (st["width"], st["height"]):
                        problems.append(f"{o['name']}: decoded size {im.size}")
                    if expect_frames is not None and n != expect_frames:
                        problems.append(f"{o['name']}: {n} frames != {expect_frames}")
                    # a 1-frame WebP is a still image (no ANIM chunk, so no duration)
                    if expect_ms is not None and not (n == 1 and o["format"] == "webp") and abs(total - expect_ms) > 2 * n + 2:
                        problems.append(f"{o['name']}: duration {total} ms != {expect_ms}")
                elif o["format"] == "lottie":
                    j = json.loads(data)
                    assert j["layers"] and j["assets"] and j["op"] > 0
                    for a in j["assets"]:
                        assert a["p"].startswith("data:image/")
                elif o["format"] == "dotlottie":
                    z = zipfile.ZipFile(io.BytesIO(data))
                    m = json.loads(z.read("manifest.json"))
                    a = json.loads(z.read(f"a/{m['animations'][0]['id']}.json"))
                    for asset in a["assets"]:
                        Image.open(io.BytesIO(z.read("i/" + asset["p"]))).load()
            except Exception as e:  # noqa: BLE001
                problems.append(f"{o['name']}: {type(e).__name__}: {e}")
        if problems:
            FAILS.append(f"{name}: " + "; ".join(problems))
        sizes = ", ".join(f"{o['format']} {o['size']}" for o in rep["outputs"])
        print(f"{'BAD' if problems else 'ok '} {name}: {st['frames_in']}→{st['frames_unique']} {st['width']}x{st['height']} [{sizes}] {'; '.join(problems)}")


def main():
    all4 = ["--formats", "apng,webp,lottie,dotlottie", "--effort", "1"]
    with tempfile.TemporaryDirectory() as t:
        base = frames_rgba(8, 64, 48)
        opaque = frames_rgba(8, 64, 48, alpha=False)
        png = save_all(f"{t}/png", base, "PNG", "png")
        run("png rgba, 4 formats", [png], all4, expect_frames=8, expect_size=(64, 48))
        run("png rgba lossless effort 3", [png], ["--quality", "100", "--effort", "3", "--formats", "apng,webp,dotlottie"], expect_frames=8)
        run("jpg opaque", [save_all(f"{t}/jpg", opaque, "JPEG", "jpg", "RGB", quality=90)], all4, expect_frames=8)
        run("bmp", [save_all(f"{t}/bmp", opaque, "BMP", "bmp", "RGB")], all4, expect_frames=8)
        run("webp input", [save_all(f"{t}/webp", base, "WEBP", "webp", lossless=True)], all4, expect_frames=8)
        run("tiff", [save_all(f"{t}/tif", base, "TIFF", "tif")], all4, expect_frames=8)
        run("tga", [save_all(f"{t}/tga", base, "TGA", "tga")], all4, expect_frames=8)
        run("qoi", [save_all(f"{t}/qoi", base, "QOI", "qoi")], all4, expect_frames=8)
        run("ppm", [save_all(f"{t}/ppm", opaque, "PPM", "ppm", "RGB")], all4, expect_frames=8)
        run("ico", [save_all(f"{t}/ico", [f.resize((48, 48)) for f in base], "ICO", "ico", sizes=[(48, 48)])], all4, expect_frames=8)
        ag = f"{t}/agif"
        os.makedirs(ag)
        base[0].save(f"{ag}/anim.gif", save_all=True, append_images=base[1:], duration=[83, 83, 83, 167, 83, 83, 83, 83], loop=0, disposal=2)
        run("animated gif input expands (GIF delays are 10 ms units)", [f"{ag}/anim.gif"], all4 + ["--fps", "12.5"], expect_frames=8, expect_ms=720)
        aw = f"{t}/awebp"
        os.makedirs(aw)
        base[0].save(f"{aw}/anim.webp", save_all=True, append_images=base[1:], duration=125, loop=0, lossless=True)
        run("animated webp input expands", [f"{aw}/anim.webp"], all4 + ["--fps", "8"], expect_frames=8, expect_ms=1000)
        run("gif (static frames)", [save_all(f"{t}/gif", base, "GIF", "gif")], all4, expect_frames=8)
        run("grayscale png", [save_all(f"{t}/gray", opaque, "PNG", "png", "L")], all4)
        run("grayscale+alpha png", [save_all(f"{t}/la", base, "PNG", "png", "LA")], all4)
        run("palette png", [save_all(f"{t}/pal", opaque, "PNG", "png", "P")], all4)
        g16 = f"{t}/g16"
        os.makedirs(g16)
        for i, f in enumerate(opaque):
            f.convert("L").point(lambda v: v).convert("I").point(lambda v: v * 257).convert("I;16").save(f"{g16}/f_{i}.png")
        run("16-bit grayscale png", [g16], all4, expect_frames=8)
        run("single frame", [save_all(f"{t}/one", base[:1], "PNG", "png")], all4, expect_frames=1)
        run("1x1 pixel", [save_all(f"{t}/px", [Image.new("RGBA", (1, 1), (255, 0, 0, 255))] * 3, "PNG", "png")], all4)
        run("all transparent", [save_all(f"{t}/clear", [Image.new("RGBA", (32, 32))] * 4, "PNG", "png")], all4, expect_frames=1)
        run("all identical", [save_all(f"{t}/same", [base[0]] * 6, "PNG", "png")], all4 + ["--fps", "12"], expect_frames=1, expect_ms=500)
        run("mixed sizes (contain)", [save_all(f"{t}/mix", [base[0], base[1].resize((48, 64)), base[2].resize((200, 30))], "PNG", "png")], all4, expect_size=(64, 48), expect_frames=3)
        big = Image.new("RGB", (3000, 2000), (10, 120, 200))
        ImageDraw.Draw(big).rectangle([100, 100, 2900, 1900], outline=(255, 255, 255), width=40)
        run("large 3000x2000 at 10%", [save_all(f"{t}/big", [big, big.rotate(1)], "PNG", "png")], all4 + ["--settings", write_json(t, "s1", {"scale_pct": 10})], expect_size=(300, 200))
        run("width only", [png], all4 + ["--width", "128"], expect_size=(128, 96))
        run("height only", [png], all4 + ["--height", "24"], expect_size=(32, 24))
        run("cover 40x40", [png], all4 + ["--settings", write_json(t, "s2", {"width": 40, "height": 40, "fit": "cover"})], expect_size=(40, 40))
        run("stretch 100x20", [png], all4 + ["--settings", write_json(t, "s3", {"width": 100, "height": 20, "fit": "stretch"})], expect_size=(100, 20))
        run("flatten background", [png], all4 + ["--background", "#ffcc00"])
        run("fps 29.97 timing", [png], all4 + ["--fps", "29.97"], expect_frames=8, expect_ms=round(8 * 1000 / 29.97))
        run("fps 0.5", [png], all4 + ["--fps", "0.5"], expect_ms=16000)
        run("fps 200 warns", [png], all4 + ["--fps", "200"], expect_warn="fps")
        run("unreachable target", [save_all(f"{t}/noisy0", frames_rgba(12, 160, 120, alpha=False, step=9), "PNG", "png")], ["--formats", "apng,webp", "--target-kb", "1", "--quality", "90"], expect_warn="could not reach")
        run("reachable target", [save_all(f"{t}/noisy", opaque * 3, "PNG", "png")], ["--formats", "apng", "--target-kb", "4", "--quality", "95"])
        run("max colours 2 + no dither", [png], all4 + ["--settings", write_json(t, "s4", {"max_colors": 2, "dither": "none", "quality": 50})])
        run("pingpong 2 frames", [save_all(f"{t}/two", base[:2], "PNG", "png")], all4 + ["--settings", write_json(t, "s5", {"pingpong": True})])
        run("reverse + pingpong", [png], all4 + ["--settings", write_json(t, "s6", {"pingpong": True, "reverse": True})], expect_frames=14)
        run("lottie only, jpeg codec, opaque", [save_all(f"{t}/op2", opaque, "PNG", "png")], ["--formats", "lottie", "--settings", write_json(t, "s7", {"lottie_image": "jpeg", "quality": 70})])
        run("lottie png codec with alpha", [png], ["--formats", "dotlottie", "--settings", write_json(t, "s8", {"lottie_image": "png"})])
        run("no delta, no dedupe", [png], all4 + ["--settings", write_json(t, "s9", {"delta": False, "dedupe": False})], expect_frames=8)
        run("weird name", [png], all4 + ["--name", "héllo wörld/../x"])
        run("loops 3", [png], ["--formats", "apng", "--loops", "3"])
        svgd = f"{t}/svg"
        os.makedirs(svgd)
        for i in range(4):
            open(f"{svgd}/s{i}.svg", "w").write(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 50 50"><rect x="{i*5}" y="5" width="20" height="20" fill="teal"/><text x="5" y="45" font-size="10">Hi {i}</text></svg>')
        run("svg viewBox only + text", [svgd], all4 + ["--width", "100"], expect_size=(100, 100))
        bad = f"{t}/bad"
        os.makedirs(bad)
        open(f"{bad}/a.png", "wb").write(b"not an image at all")
        run("garbage file rejected", [f"{bad}/a.png"], [], expect_ok=False)
        open(f"{bad}/trunc.png", "wb").write(open(os.path.join(png, "f_000.png"), "rb").read()[:60])
        run("truncated png rejected", [f"{bad}/trunc.png"], [], expect_ok=False)
        run("empty dir rejected", [f"{t}/emptydir"] if os.makedirs(f"{t}/emptydir") is None else [], [], expect_ok=False)
        run("bad format name rejected", [png], ["--formats", "gif"], expect_ok=False)
        run("unknown preset rejected", [png], ["--preset", "ultra"], expect_ok=False)
    print()
    if FAILS:
        print(f"FAILED {len(FAILS)}:")
        for f in FAILS:
            print(" -", f)
        sys.exit(1)
    print("ALL SMOKE TESTS PASSED")


def write_json(t, name, obj):
    p = os.path.join(t, name + ".json")
    s = {"formats": ["apng", "webp", "lottie", "dotlottie"], "effort": 1}
    s.update(obj)
    with open(p, "w") as fh:
        json.dump(s, fh)
    return p


if __name__ == "__main__":
    main()
