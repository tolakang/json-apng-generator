#!/usr/bin/env python3
"""Extended UI test: every card control, the token dialog, error paths, accessibility basics and
offline PWA shell. Runs against a server started WITH a token.

Usage: python3 tests/e2e/ui_extended_test.py [path/to/janimate]
"""
import glob
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time

from playwright.sync_api import expect, sync_playwright

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
BIN = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, "target", "release", "janimate")
SHOTS = os.path.join(ROOT, "docs", "screenshots")
BALL = sorted(glob.glob(os.path.join(ROOT, "samples", "ball", "*.png")))[:12]
TOKEN = "e2e-secret"
FAILS = []


def check(name, cond, detail=""):
    print(f"{'ok ' if cond else 'BAD'} {name} {detail}")
    if not cond:
        FAILS.append(f"{name} {detail}")


def names(card):
    return card.locator(".thumb .meta[title]").all_inner_texts()


def main():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    env = dict(os.environ, JANIMATE_ADDR=f"127.0.0.1:{port}", JANIMATE_TOKEN=TOKEN, JANIMATE_MAX_UPLOAD_MB="2")
    srv = subprocess.Popen([BIN, "serve"], env=env, stderr=subprocess.DEVNULL)
    base = f"http://127.0.0.1:{port}"
    tmp = tempfile.mkdtemp()
    try:
        time.sleep(0.8)
        with sync_playwright() as p:
            try:
                browser = p.chromium.launch()
            except Exception:
                browser = p.chromium.launch(executable_path=shutil.which("google-chrome") or shutil.which("chromium"))
            ctx = browser.new_context(viewport={"width": 1360, "height": 900}, accept_downloads=True)
            page = ctx.new_page()
            errors = []
            page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.on("dialog", lambda d: d.accept())  # confirm() on card removal

            # --- token dialog ---
            page.goto(base + "/")
            dlg = page.locator("#token-dialog")
            expect(dlg).to_be_visible()
            page.fill("#token-input", TOKEN)
            page.locator("#token-dialog button[value=ok]").click()
            expect(dlg).to_be_hidden()
            # the dialog's close event (which stores the token) fires a task after the dialog hides
            # a function, not an expression: the page's CSP forbids eval, which Playwright uses for bare expressions
            page.wait_for_function("t => localStorage.getItem('janimate:token') === t", arg=TOKEN, timeout=5_000)
            check("token dialog saves token", True)

            card = page.locator(".card").first
            expect(card).to_be_visible()
            # --- accessibility basics ---
            unlabeled = page.evaluate("""() => [...document.querySelectorAll('.card input:not([type=file]), .card select, button')]
                .filter(el => !(el.labels && el.labels.length) && !el.getAttribute('aria-label') && !el.textContent.trim())
                .map(el => el.outerHTML.slice(0, 80))""")
            check("every control has an accessible name", not unlabeled, str(unlabeled[:3]))
            page.locator("body").click(position={"x": 5, "y": 5})
            for _ in range(3):
                page.keyboard.press("Tab")
            page.wait_for_timeout(400)  # let the focus-ring transition finish
            focused_ring = page.evaluate("getComputedStyle(document.activeElement).boxShadow")
            check("keyboard focus is visible", focused_ring not in ("", "none") and "/ 0)" not in focused_ring and "0px 0px 0px 0px" not in focused_ring, focused_ring[:60])
            with page.expect_file_chooser() as fc:
                card.locator(".drop").focus()
                page.keyboard.press("Enter")
            fc.value.set_files(BALL)
            expect(card.locator(".thumb")).to_have_count(len(BALL))
            check("drop zone opens file chooser from keyboard", True)
            check("card name taken from files", card.locator(".name").input_value() == "ball", card.locator(".name").input_value())

            # --- frame operations ---
            first = os.path.basename(BALL[0])
            card.locator(".thumb").nth(0).locator("[data-op=right]").click()
            check("move right", names(card)[1] == first, str(names(card)[:2]))
            card.locator(".thumb").nth(1).locator("[data-op=del]").click()
            expect(card.locator(".thumb")).to_have_count(len(BALL) - 1)
            check("delete frame", first not in names(card))
            with page.expect_file_chooser() as fc:
                card.locator(".thumb").nth(0).locator("[data-op=replace]").click()
            fc.value.set_files(BALL[0])
            check("replace frame", names(card)[0] == first and card.locator(".thumb").count() == len(BALL) - 1,
                  f"{names(card)[0]} count={card.locator('.thumb').count()}")
            opened = []
            on_fc = opened.append
            page.on("filechooser", on_fc)
            card.locator(".pick-files").click()
            page.wait_for_timeout(300)
            check("Choose files opens exactly one picker", len(opened) == 1, str(len(opened)))
            page.remove_listener("filechooser", on_fc)
            src = card.locator(".thumb").nth(0)
            dst = card.locator(".thumb").nth(3)
            before = names(card)
            src.drag_to(dst)
            after = names(card)
            check("drag reorder", after != before and after[3] == before[0], f"{before[:4]} -> {after[:4]}")
            card.locator(".rev").click()
            check("reverse", names(card)[0] == after[-1])
            card.locator(".sort").click()
            check("natural sort", names(card) == sorted(names(card)))

            # --- presets and settings ---
            card.locator("input[name=preset][value='lossless']").check()
            check("lossless preset sets quality 100", card.locator("input[name=quality]").input_value() == "100")
            check("quality caption updates", "Lossless" in card.locator(".caption").inner_text())
            card.locator("input[name=preset][value='mobile-tiny']").check()
            check("mobile-tiny sets max colours", card.locator("input[name=max_colors]").input_value() == "96")
            card.locator("input[name=quality]").fill("70")
            check("editing quality switches preset to Custom", card.locator("input[name=preset][value=custom]").is_checked())
            loops = lambda: page.evaluate("JSON.parse(localStorage.getItem('janimate:last-settings')).loop_count")
            check("repeat defaults to Forever with no number shown", card.locator("input[name=loop_count]").is_hidden() and loops() == 0)
            card.locator("[data-loop=count]").click()
            card.locator("input[name=loop_count]").fill("3")
            check("Set times stores the count", loops() == 3)
            card.locator("[data-loop=forever]").click()
            check("Forever hides the count and stores 0", card.locator("input[name=loop_count]").is_hidden() and loops() == 0)
            card.locator("details.advanced summary").click()
            card.locator("input[name=flatten]").check()
            card.locator("input[name=background]").fill("#336699")
            card.locator("input[name=pingpong]").check()
            card.locator("input[name=width]").fill("96")
            card.locator("input[name=effort][value='1']").check()
            card.locator("input[name=target_kb]").fill("30")
            for f in ["apng", "webp", "dotlottie", "lottie"]:
                card.locator(f"input[name=fmt][value={f}]").check()
            card.locator(".generate").click()
            expect(card.locator(".pill")).to_have_text("Done", timeout=120_000)
            stats = card.locator(".results .sz").last.inner_text()
            check("ping-pong + width applied", "96×96" in stats and "→" in stats, stats)
            sizes = page.evaluate("""() => [...document.querySelectorAll('.card:first-child .result .sz')].map(e => e.textContent)""")
            check("4 results with sizes", len(sizes) == 4, str(sizes))
            img_px = page.evaluate("""async () => { const r = await fetch(document.querySelector('.card .result a').href);
                const b = await createImageBitmap(await r.blob()); const c = new OffscreenCanvas(b.width, b.height);
                const g = c.getContext('2d'); g.drawImage(b, 0, 0); const d = g.getImageData(0, 0, 1, 1).data; return [...d]; }""")
            check("flatten colour applied (corner = #336699)", abs(img_px[0] - 0x33) < 8 and abs(img_px[2] - 0x99) < 8 and img_px[3] == 255, str(img_px))
            card.locator("input[name=fps]").fill("12")
            check("changing settings marks results stale", card.locator(".pill").inner_text() == "Ready")

            # --- size tools: aspect lock, scale in ×, several export sizes, deleting results ---
            cap = card.locator(".size-caption")
            card.locator("input[name=width]").fill("200")
            check("aspect lock fills height", card.locator("input[name=height]").input_value() == "200")
            card.locator(".link").click()
            check("lock toggles off", card.locator(".link").get_attribute("aria-pressed") == "false")
            card.locator("input[name=height]").fill("100")
            check("unlocked height leaves width", card.locator("input[name=width]").input_value() == "200")
            card.locator(".link").click()
            card.locator("input[name=scale_unit][value='x']").check()
            card.locator("input[name=scale]").fill("0.5")
            check("scale clears width/height", card.locator("input[name=width]").input_value() == "" and card.locator("input[name=height]").input_value() == "")
            check("scale 0.5× gives 128×128", "Size: 128×128 px" in cap.inner_text(), cap.inner_text())
            card.locator("input[name=scale_unit][value='pct']").check()
            check("unit switch shows 50 %", card.locator("input[name=scale]").input_value() == "50")
            card.locator("[data-base='4']").click()
            card.locator("[data-density='2']").click()
            card.locator("[data-density='1']").click()
            check("density chips give @4x/@2x/@1x sizes", "@4x 128×128 · @2x 64×64 · @1x 32×32" in cap.inner_text(), cap.inner_text())
            check("own density chip is always on", card.locator("[data-density='4']").get_attribute("aria-pressed") == "true")
            card.locator("input[name=flatten]").uncheck()
            card.locator("input[name=pingpong]").uncheck()
            card.locator("input[name=target_kb]").fill("")
            for f in ["webp", "dotlottie", "lottie"]:
                card.locator(f"input[name=fmt][value={f}]").uncheck()
            card.locator(".generate").click()
            expect(card.locator(".pill")).to_have_text("Done", timeout=120_000)
            fnames = card.locator(".result .fname").all_inner_texts()
            check("3 sizes exported with @Nx names", fnames == ["ball@4x.png", "ball@2x.png", "ball@1x.png"], str(fnames))
            check("results grouped by size", card.locator(".group-head").count() == 3)
            dims = page.evaluate("""async () => Promise.all([...document.querySelectorAll('.card:first-child .result a')].map(async (a) => {
                const b = await createImageBitmap(await (await fetch(a.href)).blob()); return [b.width, b.height]; }))""")
            check("files have the right pixel sizes", dims == [[128, 128], [64, 64], [32, 32]], str(dims))
            card.locator(".result", has_text="ball@2x.png").locator("[data-delete]").click()
            expect(card.locator(".result")).to_have_count(2)
            gone = page.evaluate("""async () => (await fetch(document.querySelector('.card:first-child .result a').href.replace('ball@4x', 'ball@2x').replace('ball%404x', 'ball%402x'), { cache: 'no-store' })).status""")
            check("deleted file is gone on the server", gone == 404, str(gone))
            card.locator(".clear-results").click()
            expect(card.locator(".result")).to_have_count(0)
            check("Delete all clears results and header", card.locator(".results-head").is_hidden() and card.locator(".pill").inner_text() == "Ready")
            check("Delete all disables Download all", page.locator("#download-all").is_disabled())
            card.locator("[data-density='2']").click()
            card.locator("[data-density='1']").click()
            card.locator("[data-base='1']").click()
            check("toggling chips off leaves one size", "Size: " in cap.inner_text(), cap.inner_text())
            card.locator("input[name=scale]").fill("")
            for f in ["webp", "dotlottie"]:
                card.locator(f"input[name=fmt][value={f}]").check()
            card.locator("input[name=fps]").fill("12")

            # --- frames as a list, then back to the grid ---
            card.locator("[data-fview=list]").click()
            check("list view shows names", card.locator(".strip[data-view=list] .thumb .meta").first.is_visible()
                  and card.locator(".size-seg").is_hidden())
            check("list view keeps frame actions", card.locator(".thumb [data-op=del]").first.is_visible())
            card.screenshot(path=os.path.join(SHOTS, "frames-list.png"))
            card.locator("[data-fview=grid]").click()
            check("grid view shows actions, not names", card.locator(".thumb [data-op=replace]").first.is_visible()
                  and card.locator(".thumb .meta").first.is_hidden())

            # --- save a project in this browser (no data folder on this server) and reopen it ---
            card.locator(".save-project").click()
            expect(card.locator(".save-project")).to_have_text("Saved")
            page.click("#open-projects")
            expect(page.locator("#project-list li[data-id]")).to_have_count(1)
            check("local projects say where", "this browser" in page.locator(".projects-where").inner_text())
            page.locator("#project-list li[data-id] [data-open]").click()  # already open: just scrolls to it
            expect(page.locator("#projects-dialog")).to_be_hidden()
            page.click("#open-projects")
            page.locator("#project-list li[data-id] [data-del]").click()
            expect(page.locator("#project-list li[data-id]")).to_have_count(0)
            page.click("#projects-dialog button[value=close]")

            # --- duplicate, collapse, remove ---
            card.locator(".dup").click()
            expect(page.locator(".card")).to_have_count(2)
            card2 = page.locator(".card").nth(1)
            check("duplicate copies frames + settings", card2.locator(".thumb").count() == card.locator(".thumb").count()
                  and card2.locator("input[name=fps]").input_value() == "12")
            card2.locator(".collapse").click()
            check("collapse hides body", not card2.locator(".card-body").is_visible())
            check("collapse aria-expanded", card2.locator(".collapse").get_attribute("aria-expanded") == "false")
            card2.locator(".remove").click()
            expect(page.locator(".card")).to_have_count(1)

            # --- error paths ---
            page.locator("#new-card").click()
            c3 = page.locator(".card").nth(1)
            garbage = os.path.join(tmp, "broken.png")
            open(garbage, "wb").write(b"this is not a png")
            c3.locator(".file-input").set_input_files(garbage)
            c3.locator(".generate").click()
            expect(c3.locator(".pill")).to_have_text("Error", timeout=30_000)
            check("decode error shown to user", "decode" in c3.locator(".error").inner_text(), c3.locator(".error").inner_text())
            c3.locator(".clear").click()
            big = os.path.join(tmp, "big.png")
            open(big, "wb").write(os.urandom(3 * 1024 * 1024))
            c3.locator(".file-input").set_input_files(big)
            c3.locator(".generate").click()
            check("oversized upload blocked with a clear message", "MB" in c3.locator(".error").inner_text(), c3.locator(".error").inner_text())
            c3.locator(".clear").click()
            for f in ["apng", "webp", "dotlottie", "lottie"]:
                c3.locator(f"input[name=fmt][value={f}]").uncheck()
            c3.locator(".file-input").set_input_files(BALL[:2])
            check("no formats → Generate disabled", c3.locator(".generate").is_disabled())
            # restore remembered formats for later runs
            for f in ["apng", "webp", "dotlottie"]:
                c3.locator(f"input[name=fmt][value={f}]").check()

            # --- wrong token → dialog again ---
            page.evaluate("localStorage.setItem('janimate:token', 'wrong')")
            page.once("dialog", lambda d: d.accept())
            c3.locator(".generate").click()
            expect(dlg).to_be_visible(timeout=10_000)
            page.fill("#token-input", TOKEN)
            page.locator("#token-dialog button[value=ok]").click()
            expect(c3.locator(".pill")).to_have_text("Done", timeout=60_000)
            check("401 reopens token dialog and retries", True)

            # --- PWA: service worker + offline shell ---
            page.reload()
            ready = page.evaluate("navigator.serviceWorker.ready.then(r => !!r.active)")
            check("service worker active", ready)
            page.reload()
            ctx.set_offline(True)
            page.reload()
            expect(page.locator(".card").first).to_be_visible(timeout=10_000)
            check("app shell loads offline", page.locator(".brand").inner_text().strip() == "janimate")
            ctx.set_offline(False)
            page.screenshot(path=os.path.join(SHOTS, "extended-final.png"), full_page=True)
            real = [e for e in errors if "401" not in e and "Failed to load resource" not in e and "ERR_INTERNET_DISCONNECTED" not in e]
            check("no unexpected console errors", not real, str(real[:5]))
            browser.close()
    finally:
        srv.terminate()
        shutil.rmtree(tmp, ignore_errors=True)
    print()
    if FAILS:
        print(f"FAILED {len(FAILS)}")
        sys.exit(1)
    print("ALL EXTENDED UI TESTS PASSED")


if __name__ == "__main__":
    main()
