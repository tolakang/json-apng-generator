#!/usr/bin/env python3
"""Extended UI test: every card control, the token dialog, error paths, accessibility basics and
offline PWA shell. Runs against a server started WITH a token.

Usage: python3 tests/e2e/ui_extended_test.py [path/to/janimate]
"""
import glob
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time

from PIL import Image, ImageDraw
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
    return card.locator(".thumb .meta:not(.dim)").all_inner_texts()


def frame_menu(card, i, op):
    """Open frame i's ⋮ menu and pick an action (show, replace, del)."""
    card.locator(".thumb").nth(i).locator(".kebab").click()
    card.locator(f".thumb.open [data-op={op}]").click()


def add_formats(card, fmts):
    """Turn formats on by clicking their chips."""
    for fmt in fmts:
        if not card.locator(f"input[name=fmt][value={fmt}]").is_checked():
            card.locator(f".formats label:has(input[value={fmt}])").click()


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
            unlabeled = page.evaluate("""() => [...document.querySelectorAll('.card input:not([type=file]):not([type=hidden]), .card select, button')]
                .filter(el => !el.closest('[hidden]') && !(el.labels && el.labels.length) && !el.getAttribute('aria-label') && !el.textContent.trim())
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
            # size estimate: only from the button, worked out in the browser; a change only marks the numbers as old
            est = card.locator(".est"); asked = []; workers = []
            on_req = lambda q: asked.append(q.url) if "/api/" in q.url else None
            page.on("request", on_req); page.on("worker", lambda w: workers.append(w.url))
            card.locator('[data-effort="1"]').click(); card.locator('[data-effort="2"]').click()
            page.wait_for_timeout(1200)
            check("no size estimate until asked", not workers and est.locator(".est-list li").count() == 0 and "Estimate sizes" in est.inner_text(), est.inner_text())
            est.locator(".est-btn").click()
            est.locator(".est-list li.est-total").wait_for(timeout=20000)
            rows = est.locator(".est-list li:not(.est-total)")
            check("size estimate lists each output", rows.count() == len(card.locator("input[name=fmt]:checked").all()), est.inner_text()[:120])
            check("size estimate asks nothing of the server", not asked and len(workers) == 1, f"{asked} {workers}")
            card.locator('[data-effort="1"]').click()
            check("a change marks the estimate as old", len(workers) == 1 and "Outdated" in est.inner_text() and "Estimate again" in est.inner_text(), est.inner_text())
            card.locator('[data-effort="2"]').click()
            check("undoing the change makes it current again", "Outdated" not in est.inner_text())
            # Cancel: shown only while it runs, and leaves the button ready again
            check("no Cancel when nothing runs", est.locator(".est-cancel").is_hidden())
            page.evaluate("() => { document.querySelector('.est-btn').click(); window.__c = !document.querySelector('.est-cancel').hidden; document.querySelector('.est-cancel').click(); }")
            check("Cancel stops the estimate", page.evaluate("window.__c") and est.locator(".est-btn").is_enabled() and est.locator(".est-cancel").is_hidden() and "Estimating" not in est.inner_text(), est.inner_text())
            page.remove_listener("request", on_req)

            # Reset order: shown only after dragging, puts frames back in import order; marks show in the list view too
            check("Reset order hidden before any dragging", not card.locator(".reset-order").is_visible())
            first_names = names(card)
            t = card.locator(".thumb")
            t.nth(2).drag_to(t.nth(0))
            card.locator(".seg-btn[data-fview='list']").click()
            marks = [x.inner_text() for x in card.locator(".thumb .idx").all()[:3]]
            check("swap marks show in the list view", marks == ["3→1", "1→2", "2→3"] and card.locator(".thumb .idx").first.is_visible(), str(marks))
            card.locator(".reset-order").click()
            check("Reset order restores the import order", names(card) == first_names and not card.locator(".thumb .idx.moved").count())
            check("Reset order hides itself again", not card.locator(".reset-order").is_visible())
            card.locator(".seg-btn[data-fview='grid']").click()

            # Move & scale: opens under the preview, the slider changes the summary, and the export request carries it
            card.locator(".place-btn").click()
            check("Move & scale panel opens", card.locator(".place-bar").is_visible() and card.locator(".place-btn").get_attribute("aria-expanded") == "true")
            # handles: drag the top-left corner out (scales up, bottom-right corner stays), then the round handle (rotates)
            cv = card.locator(".stage .canvas"); m = round(256 * 0.3)

            def to_screen(x, y):
                cv.scroll_into_view_if_needed(); bb = cv.bounding_box(); r = int(cv.get_attribute("data-w")) / bb["width"]
                return bb["x"] + x / r, bb["y"] + y / r

            r = int(cv.get_attribute("data-w")) / cv.bounding_box()["width"]
            page.mouse.move(*to_screen(m, m)); page.mouse.down(); page.mouse.move(*to_screen(m - 40 * r, m - 40 * r), steps=4); page.mouse.up()
            grown = int(card.locator(".place-val").inner_text().rstrip("%"))
            check("corner handle scales the picture", 115 < grown < 150, f"{grown}%")
            card.locator(".place-reset").click()
            hx, hy = to_screen(m + 128, m - 26 * r)
            page.mouse.move(hx, hy); page.mouse.down(); page.mouse.move(hx + 80, hy + 40, steps=4); page.mouse.up()
            rot = card.locator(".place-rot-val").inner_text()
            check("round handle rotates the picture", 10 < float(rot.rstrip("°")) < 90, rot)
            card.locator(".place-reset").click()
            card.locator(".place-scale").fill("50")
            card.locator(".stage .canvas").focus()
            page.keyboard.press("ArrowRight")
            check("scale and nudge shown", card.locator(".place-val").inner_text() == "50%" and card.locator(".place-pos").inner_text().startswith("X 1 "), card.locator(".place-pos").inner_text())
            card.locator(".place-done").click()
            check("cursor back to normal after Done", cv.evaluate("c => c.style.cursor") == "")
            check("summary shows the placement when closed", card.locator(".place-sum").inner_text().startswith("50%"), card.locator(".place-sum").inner_text())
            card.locator(".generate").click()
            card.locator(".results .result").first.wait_for(timeout=120000)
            # opening a finished file closes the panel, so dragging on it can't change the placement
            card.locator(".place-btn").click()
            card.locator('.tab:not([data-tab="source"])').first.click()
            check("opening a result closes Move & scale", not card.locator(".place-bar").is_visible())
            # the exported first frame's picture is half as wide as the source frame's
            widths = page.evaluate("""async () => {
                const box = async (src) => { const b = await createImageBitmap(await (await fetch(src)).blob());
                  const c = new OffscreenCanvas(b.width, b.height); const x = c.getContext('2d'); x.drawImage(b, 0, 0);
                  const d = x.getImageData(0, 0, b.width, b.height).data; let lo = b.width, hi = -1;
                  for (let i = 3; i < d.length; i += 4) if (d[i] > 128) { const px = ((i - 3) / 4) % b.width; lo = Math.min(lo, px); hi = Math.max(hi, px); }
                  return hi - lo + 1; };
                const card = document.querySelector('.card');
                return [await box(card.querySelector('.thumb img').src), await box(card.querySelector('.result a[download]').href)]; }""")
            check("export uses the placement (picture half as wide)", abs(widths[1] / widths[0] - 0.5) < 0.08, str(widths))
            card.locator(".place-btn").click(); card.locator(".place-reset").click(); card.locator(".place-done").click()
            check("Reset puts the picture back", card.locator(".place-sum").inner_text() == "As fitted, centred")
            # the preview frame is the @1x size: frames marked as @2x preview at half their pixel size
            card.locator(".src-badge").click(); card.locator(".src-menu [data-base='2']").click()
            check("preview frame is @1x (half of @2x frames)", card.locator(".stage .canvas").get_attribute("width") == "128", card.locator(".stage .canvas").get_attribute("width"))
            card.locator(".src-badge").click(); card.locator(".src-menu [data-base='1']").click()
            check("back to @1x frames", card.locator(".stage .canvas").get_attribute("width") == "256")

            # --- frame operations (⋮ menu on each tile, drag to reorder) ---
            first = os.path.basename(BALL[0])
            frame_menu(card, 0, "del")
            expect(card.locator(".thumb")).to_have_count(len(BALL) - 1)
            check("delete frame", first not in names(card))
            with page.expect_file_chooser() as fc:
                frame_menu(card, 0, "replace")
            fc.value.set_files(BALL[0])
            check("replace frame", names(card)[0] == first and card.locator(".thumb").count() == len(BALL) - 1,
                  f"{names(card)[0]} count={card.locator('.thumb').count()}")
            check("drop box hidden once there are frames", card.locator(".drop").is_hidden())
            opened = []
            on_fc = opened.append
            page.on("filechooser", on_fc)
            card.locator(".add-tile button").click()
            page.wait_for_timeout(300)
            check("Add frame tile opens exactly one picker", len(opened) == 1, str(len(opened)))
            page.remove_listener("filechooser", on_fc)
            before = names(card)
            card.locator(".thumb").nth(0).drag_to(card.locator(".thumb").nth(3))
            after = names(card)
            check("drag reorder", after != before and after[3] == before[0], f"{before[:4]} -> {after[:4]}")
            check("moved frame is marked", "→" in card.locator(".thumb").nth(3).locator(".idx").inner_text())

            # --- quality presets, loop, advanced options ---
            card.locator("input[name=preset][value='lossless']").check()
            check("lossless preset sets quality 100", card.locator("input[name=quality]").input_value() == "100")
            check("quality caption updates", "Lossless" in card.locator(".caption").inner_text())
            card.locator("input[name=preset][value='mobile-tiny']").check()
            check("Tiny sets max colours", card.locator("input[name=max_colors]").input_value() == "96")
            card.locator("input[name=quality]").fill("70")
            check("moving the slider clears the preset pills",
                  not any(card.locator("input[name=preset]").nth(i).is_checked() for i in range(4)))
            loops = lambda: page.evaluate("JSON.parse(localStorage.getItem('janimate:last-settings')).loop_count")
            loop = lambda m: card.locator(f".playback [data-loop='{m}']"); times = card.locator("input[name=loop_count]")
            check("Loop starts on Once, without a number field", loop("once").get_attribute("aria-pressed") == "true" and times.is_hidden())
            loop("count").click()
            check("Set times shows the number, focused", times.is_visible() and loops() == 2 and times.evaluate("e => e === document.activeElement"))
            times.fill("3")
            check("the number of times is stored", loops() == 3 and loop("count").get_attribute("aria-pressed") == "true")
            times.fill("1")
            check("typing 1 keeps the field open", loops() == 1 and times.is_visible())
            loop("forever").click()
            check("Forever hides the number and stores 0", times.is_hidden() and loops() == 0 and card.locator(".pv-loop").get_attribute("aria-pressed") == "true")
            card.locator(".pv-loop").click()
            check("the preview's loop button changes the same setting", loops() != 0 and loop("forever").get_attribute("aria-pressed") == "false")
            loop("forever").click()
            card.locator("[data-fps='12']").click()
            nf = card.locator(".thumb").count()
            check("an fps choice fills both fps fields", card.locator("input[name=fps]").input_value() == "12" and card.locator(".pv-fps").input_value() == "12"
                  and card.locator("[data-fps='12']").get_attribute("aria-pressed") == "true")
            check("Playback says how long a loop is", f"{nf} frames" in card.locator(".pb-sum").inner_text() and "per loop" in card.locator(".pb-sum").inner_text(), card.locator(".pb-sum").inner_text())
            card.locator("input[name=fps]").fill("24")
            card.locator(".add-scale").click()
            card.locator(".size-add-input").fill("0.5")
            card.locator(".size-add-input").press("Enter")
            check("custom scale becomes a chip", card.locator(".chip.custom").all_inner_texts() == ["0.5x"], str(card.locator(".chip.custom").all_inner_texts()))
            no_x = card.locator(".chip.custom svg").count() == 0
            card.locator(".chip.custom").click()
            check("clicking the custom chip (no × on it) takes it off", no_x and card.locator(".chip.custom").count() == 0)
            # sizes in pixels, typed or picked, and the main size switched off
            cap = card.locator(".size-caption"); main = card.locator("[data-density='1']"); add = card.locator(".size-add-input")
            main.click()
            check("the only size can't be switched off", main.get_attribute("aria-pressed") == "true" and "Keep at least one" in cap.inner_text(), cap.inner_text())
            add.fill("90"); add.press("Enter")
            check("a bare number as a scale explains itself", "Width or Height" in cap.inner_text() and card.locator(".chip.custom").count() == 0, cap.inner_text())
            add.fill("W90"); add.press("Enter")
            check("W90 becomes a 90 px wide size", card.locator(".chip.custom").all_inner_texts() == ["W 90 px"] and "90 × 90" in cap.inner_text(), cap.inner_text())
            card.locator("[data-size-unit='h']").click(); add.fill("64"); add.press("Enter")
            check("Height px takes a bare number", "H 64 px" in card.locator(".chip.custom").all_inner_texts() and "64 × 64" in cap.inner_text(), cap.inner_text())
            main.click()
            check("@1x can be switched off", main.get_attribute("aria-pressed") == "false" and "256" not in cap.inner_text(), cap.inner_text())
            sent = page.evaluate("JSON.parse(localStorage.getItem('janimate:last-settings')).skip_main")
            check("the choice is remembered", sent is True)
            with page.expect_request(lambda q: q.url.endswith("/api/jobs") and q.method == "POST"):
                card.locator(".generate").click()
            expect(card.locator(".results .result").first).to_be_visible(timeout=60000)
            page.wait_for_timeout(500)
            files = [x.get_attribute("data-name") for x in card.locator(".results .result").all()]
            check("only the pixel sizes are exported", files and all("-90x90." in f or "-64x64." in f for f in files), str(files))
            for _ in range(2): card.locator(".chip.custom").first.click()
            check("@1x comes back with the last other size gone", main.get_attribute("aria-pressed") == "true" and "256 × 256" in cap.inner_text(), cap.inner_text())
            card.locator("[data-size-unit='x']").click()
            # zooming in: the box grows, and the controls never lie over the picture
            low = card.locator(".stage").bounding_box()["height"]
            for _ in range(3): card.locator(".zoom-in").click()
            st, ct = card.locator(".stage").bounding_box(), card.locator(".controls").bounding_box()
            check("preview grows when zoomed in, controls below it", st["height"] > low + 50 and ct["y"] >= st["y"] + st["height"] - 1, f"{low} {st} {ct}")
            check("zoom keeps the middle in view", card.locator(".stage").evaluate("e => Math.abs(e.scrollTop + e.clientHeight / 2 - e.scrollHeight / 2) < 3 && Math.abs(e.scrollLeft + e.clientWidth / 2 - e.scrollWidth / 2) < 3"))
            mid = "e => Math.abs(e.scrollTop + e.clientHeight / 2 - e.scrollHeight / 2) < 3 && Math.abs(e.scrollLeft + e.clientWidth / 2 - e.scrollWidth / 2) < 3"
            card.locator(".place-btn").click(); opened = card.locator(".stage").evaluate(mid)
            card.locator(".place-done").click()
            check("Move, scale & rotate keeps the middle in view when zoomed", opened and card.locator(".stage").evaluate(mid))
            card.locator(".zoom-fit").click()
            check("Fit puts the box back", abs(card.locator(".stage").bounding_box()["height"] - low) < 1)
            check("advanced options open by default", card.locator("details.advanced").get_attribute("open") is not None)
            card.locator(".choice:has(input[name=flatten])").click()
            card.locator("input[name=background]").fill("#336699")
            card.locator(".choice:has(input[name=pingpong])").click()
            card.locator("input[name=width]").fill("96")
            card.locator("[data-effort='1']").click()
            card.locator("input[name=limit_size]").check()
            card.locator("input[name=target_kb]").fill("30")
            add_formats(card, ["apng", "webp", "dotlottie", "lottie"])
            card.locator(".generate").click()
            expect(card.locator(".pill")).to_have_text("Done", timeout=120_000)
            stats = card.locator(".results .sz").last.inner_text()
            check("ping-pong + width applied", "96×96" in stats and "→" in stats, stats)
            sizes = page.evaluate("""() => [...document.querySelectorAll('.card:first-child .result .sz')].map(e => e.textContent)""")
            check("4 results with sizes", len(sizes) == 4, str(sizes))
            img_px = page.evaluate("""async () => { const r = await fetch(document.querySelector('.card .result a[download]').href);
                const b = await createImageBitmap(await r.blob()); const c = new OffscreenCanvas(b.width, b.height);
                const g = c.getContext('2d'); g.drawImage(b, 0, 0); const d = g.getImageData(0, 0, 1, 1).data; return [...d]; }""")
            check("flatten colour applied (corner = #336699)", abs(img_px[0] - 0x33) < 8 and abs(img_px[2] - 0x99) < 8 and img_px[3] == 255, str(img_px))
            check("button says Export again after export", card.locator(".generate").inner_text() == "Export again")
            card.locator("input[name=fps]").fill("12")
            check("changing settings marks results stale", card.locator(".pill").inner_text() == "Ready")

            # --- size tools: aspect lock, export scales, deleting results ---
            cap = card.locator(".size-caption")
            card.locator("input[name=width]").fill("200")
            check("aspect lock fills height", card.locator("input[name=height]").input_value() == "200")
            card.locator(".link").click()
            check("lock toggles off", card.locator(".link").get_attribute("aria-pressed") == "false")
            card.locator("input[name=height]").fill("100")
            check("unlocked height leaves width", card.locator("input[name=width]").input_value() == "200")
            card.locator(".link").click()
            card.locator("input[name=width]").fill("")
            card.locator("input[name=height]").fill("")
            card.locator(".src-badge").click()
            card.locator("[data-base='4']").click()
            card.locator("[data-density='2']").click()
            card.locator("[data-density='1']").click()
            check("scale chips give @4x/@2x/@1x sizes", "@4x 256 × 256 · @2x 128 × 128 · @1x 64 × 64" in cap.inner_text(), cap.inner_text())
            check("own scale chip is always on", card.locator("[data-density='4']").get_attribute("aria-pressed") == "true")
            card.locator(".choice:has(input[name=flatten])").click()
            card.locator(".choice:has(input[name=pingpong])").click()
            card.locator("input[name=limit_size]").uncheck()
            for f in ["webp", "dotlottie", "lottie"]:
                card.locator(f"input[name=fmt][value={f}]").uncheck(force=True)
            card.locator(".generate").click()
            expect(card.locator(".pill")).to_have_text("Done", timeout=120_000)
            fnames = card.locator(".result .fname").all_inner_texts()
            check("3 sizes exported with @Nx names", fnames == ["ball@4x.png", "ball@2x.png", "ball@1x.png"], str(fnames))
            check("results grouped by size", card.locator(".group-head").count() == 3)
            dims = page.evaluate("""async () => Promise.all([...document.querySelectorAll('.card:first-child .result a[download]')].map(async (a) => {
                const b = await createImageBitmap(await (await fetch(a.href)).blob()); return [b.width, b.height]; }))""")
            check("files have the right pixel sizes", dims == [[256, 256], [128, 128], [64, 64]], str(dims))
            card.locator(".result", has_text="ball@2x.png").locator("[data-delete]").click()
            expect(card.locator(".result")).to_have_count(2)
            gone = page.evaluate("""async () => (await fetch(document.querySelector('.card:first-child .result a[download]').href.replace('ball@4x', 'ball@2x').replace('ball%404x', 'ball%402x'), { cache: 'no-store' })).status""")
            check("deleted file is gone on the server", gone == 404, str(gone))
            card.locator(".clear-results").click()
            expect(card.locator(".result")).to_have_count(0)
            check("Delete all clears results and header", card.locator(".results-head").is_hidden() and card.locator(".pill").inner_text() == "Ready")
            card.locator("[data-density='2']").click()
            card.locator("[data-density='1']").click()
            card.locator(".src-badge").click()
            card.locator("[data-base='1']").click()
            check("toggling chips off leaves one size", "Output resolution: 256 × 256 px" in cap.inner_text(), cap.inner_text())
            add_formats(card, ["webp", "dotlottie"])
            card.locator("input[name=fps]").fill("12")

            # --- frames as a list, then back to the grid ---
            card.locator("[data-fview=list]").click()
            check("list view shows names", card.locator(".strip[data-view=list] .thumb .meta").first.is_visible())
            check("list view shows frame actions inline", card.locator(".thumb [data-op=del]").first.is_visible())
            card.screenshot(path=os.path.join(SHOTS, "frames-list.png"))
            card.locator("[data-fview=grid]").click()
            check("grid view shows actions, not names", card.locator(".thumb .kebab").first.is_visible()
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
            card.locator(".dup").click()
            c3 = page.locator(".card").nth(1)
            c3.locator(".clear").click()
            garbage = os.path.join(tmp, "broken.png")
            open(garbage, "wb").write(b"this is not a png")
            # big frames: the preview uses small copies, at the true @1x size even when the export is over the size limit
            tall = []
            for i in range(3):
                im = Image.new("RGBA", (1500, 6000))
                ImageDraw.Draw(im).rectangle([300, 600 + i * 300, 1200, 3000], fill=(230, 60, 50, 255))
                tall.append(os.path.join(tempfile.gettempdir(), f"tall_{i}.png"))
                im.save(tall[-1])
            c3.locator(".file-input").set_input_files(tall)
            expect(c3.locator(".thumb")).to_have_count(3)
            c3.locator(".src-badge").click()
            c3.locator(".src-menu [data-base='3']").click()
            big = c3.locator(".stage .canvas")
            expect(big).to_have_attribute("width", "500")
            page.wait_for_timeout(1500)
            c3.locator(".scrub").fill("0")
            px = big.evaluate("c => [...c.getContext('2d').getImageData(250, 500, 1, 1).data]")
            check("big frames preview at true @1x from small copies", big.get_attribute("height") == "2000" and px[0] > 200 and px[3] == 255, str(px))
            check("size line says the export was shrunk", "Shrunk to fit" in c3.locator(".size-caption").inner_text(), c3.locator(".size-caption").inner_text())
            c3.locator(".src-badge").click()
            c3.locator(".src-menu [data-base='1']").click()
            # Move, scale & rotate on a big frame draws only what is on screen, and the frame does not jump under a slider
            c3.locator(".place-btn").click(); big.scroll_into_view_if_needed()
            size = big.evaluate("c => [c.width, Math.round(c.getBoundingClientRect().width * devicePixelRatio), Number(c.dataset.w)]")
            check("Move draws only the pixels on screen", abs(size[0] - size[1]) <= 2 and size[2] > 4 * size[0], str(size))
            c3.locator(".place-scale").evaluate("e => { e.value = 180; e.dispatchEvent(new Event('input', { bubbles: true })); }")
            page.wait_for_timeout(100)
            check("frame stays put while the slider moves", big.get_attribute("data-w") == str(size[2]) and c3.locator(".place-val").inner_text() == "180%")
            c3.locator(".place-scale").dispatch_event("change")
            check("frame settles when the slider is let go", int(big.get_attribute("data-w")) > size[2])
            c3.locator(".zoom-in").click()
            check("zoom works while moving", c3.locator(".zoom-pct").inner_text() in ("13%", "25%"), c3.locator(".zoom-pct").inner_text())
            c3.locator(".zoom-fit").click(); c3.locator(".place-reset").click(); c3.locator(".place-done").click()
            check("normal preview comes back after Done", big.get_attribute("width") == "1024" and big.evaluate("c => c.style.width + c.style.height") == "", f"{big.get_attribute('width')} {big.get_attribute('style')}")
            c3.locator(".clear").click()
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
                if c3.locator(f"input[name=fmt][value={f}]").is_checked():
                    c3.locator(f"input[name=fmt][value={f}]").uncheck(force=True)
            c3.locator(".file-input").set_input_files(BALL[:2])
            check("no formats → Export disabled", c3.locator(".generate").is_disabled())
            add_formats(c3, ["apng", "webp", "dotlottie"])  # restore remembered formats for later runs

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
            page.evaluate("""async () => {
              for (const name of await caches.keys()) {
                const cache = await caches.open(name);
                await cache.put('styles.css', new Response('body::after{content:"old version"}', { headers: { 'Content-Type': 'text/css' } }));
              }
            }""")
            page.reload()
            after = page.evaluate("getComputedStyle(document.body, '::after').content")
            check("an update shows at once, not the kept copy", "old version" not in after, after)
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
