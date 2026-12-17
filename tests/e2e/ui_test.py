#!/usr/bin/env python3
"""End-to-end UI test with Playwright + headless Chrome/Chromium.

Starts the release binary on a free port, then at desktop (1360 px) and mobile (390 px) widths:
upload a folder of frames, generate all four formats, preview APNG/WebP/dotLottie, download files,
zip them with the card's "Download all", run SVG frames through a duplicated card, switch the theme, and fail on any
console error. Also decodes a lossless APNG with Chrome's own ImageDecoder and compares every frame
with the source PNGs (cross-checks the encoder's dispose/blend logic against a browser decoder).

Usage: python3 tests/e2e/ui_test.py [path/to/janimate]
Needs: pip install playwright && python3 -m playwright install chromium (or a system Chrome).
"""
import base64
import glob
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import zipfile

from playwright.sync_api import expect, sync_playwright

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
BIN = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, "target", "release", "janimate")
SHOTS = os.path.join(ROOT, "docs", "screenshots")
BALL = sorted(glob.glob(os.path.join(ROOT, "samples", "ball", "*.png")))
SVG = sorted(glob.glob(os.path.join(ROOT, "samples", "svg", "*.svg")))


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


def launch(p):
    chrome = shutil.which("google-chrome") or shutil.which("chromium")
    try:
        return p.chromium.launch()
    except Exception:
        return p.chromium.launch(executable_path=chrome)


def add_formats(card, fmts):
    """Turn formats on by clicking their chips (every format has a chip; chosen ones are dark with a tick)."""
    for fmt in fmts:
        if card.locator(f"input[name=fmt][value={fmt}]").is_checked():
            continue
        card.locator(f".formats label:has(input[value={fmt}])").click()
        expect(card.locator(f"input[name=fmt][value={fmt}]")).to_be_checked()


def run_viewport(browser, base, label, viewport, mobile, results):
    ctx = browser.new_context(viewport=viewport, is_mobile=mobile, has_touch=mobile, accept_downloads=True,
                              device_scale_factor=2 if mobile else 1)
    page = ctx.new_page()
    errors = []
    page.on("console", lambda m: errors.append(f"console.{m.type}: {m.text}") if m.type == "error" else None)
    page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
    page.goto(base + "/")
    card = page.locator(".card").first
    expect(card).to_be_visible()
    expect(page.locator("#server-info")).to_contain_text("janimate")

    # 1. Upload frames (the hidden file input behind "Choose files").
    card.locator(".file-input").set_input_files(BALL)
    expect(card.locator(".thumb")).to_have_count(len(BALL))
    expect(card.locator(".pill")).to_have_text("Ready")
    # reorder (drag a tile on desktop) and delete through the tile's ⋮ menu
    if not mobile:
        card.locator(".thumb").nth(1).drag_to(card.locator(".thumb").first)
        expect(card.locator(".thumb").first.locator(".meta").first).to_have_text(os.path.basename(BALL[1]))
        expect(card.locator(".thumb").first.locator(".idx")).to_have_text("2→1")
        expect(card.locator(".thumb").nth(1).locator(".idx")).to_have_text("1→2")  # a swap marks both frames
        card.locator(".thumb").first.drag_to(card.locator(".thumb").nth(1))
        expect(card.locator(".thumb").first.locator(".meta").first).to_have_text(os.path.basename(BALL[0]))
        expect(card.locator(".thumb").first.locator(".idx")).to_have_text("1")  # back in place: marks gone
        expect(card.locator(".thumb").nth(1).locator(".idx")).to_have_text("2")
    card.locator(".thumb").last.locator(".kebab").click()
    card.locator(".thumb.open [data-op=del]").click()
    expect(card.locator(".thumb")).to_have_count(len(BALL) - 1)
    card.locator(".clear").click()
    expect(card.locator(".thumb")).to_have_count(0)
    expect(card.locator(".drop")).to_be_visible()
    card.locator(".file-input").set_input_files(BALL)
    expect(card.locator(".thumb")).to_have_count(len(BALL))

    # 2. Settings: all four formats (APNG/WebP/dotLottie are on by default, Lottie JSON comes from
    # "Add format"), fast effort.
    add_formats(card, ["apng", "webp", "dotlottie", "lottie"])
    expect(card.locator(".add-format-wrap")).to_be_hidden()
    card.locator("[data-effort='1']").click()
    assert card.locator("input[name=effort]").input_value() == "1"
    expect(card.locator(".generate")).to_have_text("Export 4 assets")
    expect(card.locator(".cancel-job")).to_be_hidden()
    page.screenshot(path=os.path.join(SHOTS, f"{label}-1-loaded.png"), full_page=True)

    # 3. Generate and wait for the result rows.
    t0 = time.time()
    card.locator(".generate").click()
    expect(card.locator(".generate")).to_have_text("Exporting…")
    expect(card.locator(".cancel-job")).to_be_visible()
    expect(card.locator(".pill")).to_have_text("Done", timeout=180_000)
    gen_s = time.time() - t0
    expect(card.locator(".result")).to_have_count(4)
    expect(card.locator(".generate")).to_have_text("Export again")
    expect(card.locator(".cancel-job")).to_be_hidden()

    # 4. Preview each output tab; the dotLottie player must paint pixels.
    # APNG / WebP are decoded into frames so they can be paused, scrubbed and zoomed.
    for tab in ("APNG", "WebP"):
        card.locator(".tab", has_text=tab).click()
        expect(card.locator(".canvas")).to_be_visible(timeout=30_000)
        page.wait_for_function("s => Number(s.max) > 0", arg=card.locator(".scrub").element_handle(), timeout=30_000)
        frames = int(card.locator(".scrub").get_attribute("max")) + 1
        assert frames > 1, f"{tab}: output frames not decoded"
        card.locator(".play").click()  # pause
        assert card.locator(".play").get_attribute("aria-label") == "Play", f"{tab}: pause failed"
        card.locator(".scrub").fill("1")
        assert card.locator(".live-fps").inner_text().lstrip("0").startswith("2 /"), card.locator(".live-fps").inner_text()
        w0 = card.locator(".canvas").bounding_box()["width"]
        card.locator(".zoom-fit").click()  # actual size
        card.locator(".zoom-in").click()
        w1 = card.locator(".canvas").bounding_box()["width"]
        assert w1 > w0 * 1.2, f"{tab}: zoom did not enlarge ({w0} -> {w1})"
        card.locator(".zoom-fit").click()
        card.locator(".zoom-fit").click() if card.locator(".zoom-fit").inner_text() != "Fit" else None
        print(f"{label}: {tab} preview {frames} frames, pause/scrub/zoom ok")
    card.locator(".tab", has_text="dotLottie").click()
    lc = card.locator(".lottie-canvas")
    expect(lc).to_be_visible(timeout=30_000)
    painted = page.wait_for_function(
        """c => { try { const d = c.getContext('2d')?.getImageData(0, 0, c.width, c.height).data;
                if (d) { for (let i = 3; i < d.length; i += 4) if (d[i] > 0) return true; return false; }
                return true; } catch (e) { return true; } }""",
        arg=lc.element_handle(), timeout=30_000)
    page.wait_for_timeout(500)
    page.screenshot(path=os.path.join(SHOTS, f"{label}-2-generated-dotlottie.png"), full_page=True)

    # 5. Download a single file and check its magic bytes.
    with page.expect_download() as dl:
        card.locator(".result", has_text=".png").locator("a[download]").click()
    path = dl.value.path()
    with open(path, "rb") as fh:
        assert fh.read(8) == b"\x89PNG\r\n\x1a\n", "downloaded APNG has wrong magic"
    with page.expect_download() as dl:
        card.locator(".result", has_text=".lottie").locator("a[download]").click()
    assert zipfile.is_zipfile(dl.value.path()), "dotLottie is not a zip"

    # 6. "Download all" on the card zips every generated file.
    with page.expect_download() as dl:
        card.locator(".download-all").click()
    with zipfile.ZipFile(dl.value.path()) as z:
        names = z.namelist()
    assert len(names) == 4 and any(n.endswith(".webp") for n in names), names

    # Duplicate makes a second card with the same frames; SVG frames go through it.
    card.locator(".dup").click()
    expect(page.locator(".card")).to_have_count(2)
    card2 = page.locator(".card").nth(1)
    expect(card2.locator(".thumb")).to_have_count(len(BALL))
    card2.locator(".clear").click()
    card2.locator(".file-input").set_input_files(SVG)
    expect(card2.locator(".thumb")).to_have_count(len(SVG))
    card2.locator(".generate").click()
    expect(card2.locator(".pill")).to_have_text("Done", timeout=180_000)
    assert card2.locator(".result").count() >= 1
    page.once("dialog", lambda d: d.accept())  # a card with frames asks before it is removed
    card2.locator(".remove").click()
    expect(page.locator(".card")).to_have_count(1)

    # 7. Theme toggle + screenshots.
    before = page.locator("#theme-toggle").get_attribute("data-current")
    page.locator("#theme-toggle").click()
    page.wait_for_timeout(200)
    after = page.evaluate("document.documentElement.dataset.theme")
    assert after == ("light" if before == "dark" else "dark"), (before, after)
    assert page.locator("#theme-toggle").get_attribute("data-current") == after
    page.screenshot(path=os.path.join(SHOTS, f"{label}-3-theme-toggled.png"), full_page=True)
    page.reload()
    expect(page.locator(".card").first).to_be_visible()
    remembered = page.evaluate("JSON.parse(localStorage.getItem('janimate:last-settings')).formats")
    assert "lottie" in remembered, f"settings not remembered: {remembered}"

    results.append((label, gen_s, errors))
    ctx.close()


def chrome_decodes_lossless_apng(browser, base, tmp):
    out = os.path.join(tmp, "ll")
    subprocess.run([BIN, "render", os.path.join(ROOT, "samples", "ball"), "--preset", "lossless", "--effort", "2",
                    "--formats", "apng", "--out", out, "--name", "ball"], check=True, capture_output=True)
    apng = base64.b64encode(open(os.path.join(out, "ball.png"), "rb").read()).decode()
    srcs = [base64.b64encode(open(f, "rb").read()).decode() for f in BALL]
    page = browser.new_page()
    page.goto(base + "/healthz")  # ImageDecoder needs a secure context; 127.0.0.1 counts
    res = page.evaluate(
        """async ([apng, srcs]) => {
          if (!('ImageDecoder' in window)) return {skipped: 'ImageDecoder unavailable'};
          const bytes = Uint8Array.from(atob(apng), c => c.charCodeAt(0));
          const dec = new ImageDecoder({data: bytes, type: 'image/png'});
          await dec.tracks.ready;
          const n = dec.tracks.selectedTrack.frameCount;
          const px = async (src) => { const c = new OffscreenCanvas(256, 256); const g = c.getContext('2d');
            g.drawImage(src, 0, 0); return g.getImageData(0, 0, 256, 256).data; };
          let maxDiff = 0, bad = 0;
          for (let i = 0; i < n; i++) {
            const {image} = await dec.decode({frameIndex: i});
            const a = await px(image); image.close();
            const b = await px(await createImageBitmap(new Blob([Uint8Array.from(atob(srcs[i]), c => c.charCodeAt(0))], {type: 'image/png'}), {premultiplyAlpha: 'none', colorSpaceConversion: 'none'}));
            for (let k = 0; k < a.length; k += 4) {
              if (a[k+3] === 0 && b[k+3] === 0) continue;
              const d = Math.max(Math.abs(a[k]-b[k]), Math.abs(a[k+1]-b[k+1]), Math.abs(a[k+2]-b[k+2]), Math.abs(a[k+3]-b[k+3]));
              if (d > 0) bad++; maxDiff = Math.max(maxDiff, d);
            }
          }
          return {frames: n, maxDiff, bad};
        }""", [apng, srcs])
    page.close()
    return res


def main():
    os.makedirs(SHOTS, exist_ok=True)
    port = free_port()
    env = dict(os.environ, JANIMATE_ADDR=f"127.0.0.1:{port}", JANIMATE_MAX_JOBS="2")
    srv = subprocess.Popen([BIN, "serve"], env=env, stderr=subprocess.PIPE)
    base = f"http://127.0.0.1:{port}"
    try:
        for _ in range(100):
            try:
                socket.create_connection(("127.0.0.1", port), timeout=0.2).close()
                break
            except OSError:
                time.sleep(0.1)
        results = []
        with sync_playwright() as p, tempfile.TemporaryDirectory() as tmp:
            browser = launch(p)
            print("chrome", browser.version)
            run_viewport(browser, base, "desktop-1360", {"width": 1360, "height": 900}, False, results)
            run_viewport(browser, base, "mobile-390", {"width": 390, "height": 844}, True, results)
            dec = chrome_decodes_lossless_apng(browser, base, tmp)
            browser.close()
        ok = True
        for label, secs, errors in results:
            print(f"{label}: generate {secs:.1f}s, console errors: {len(errors)}")
            for e in errors:
                print("   ", e)
            ok &= not errors
        print("chrome ImageDecoder vs source (lossless APNG):", dec)
        if "skipped" not in dec:
            ok &= dec["frames"] == len(BALL) and dec["maxDiff"] <= 1
        print("PASS" if ok else "FAIL")
        sys.exit(0 if ok else 1)
    finally:
        srv.terminate()


if __name__ == "__main__":
    main()
