#!/usr/bin/env python3
"""Frames and settings UI test: select and delete several frames, undo, replace the frames while keeping every
setting, copy settings between cards, Images inside Lottie under Formats, and the pill buttons.

Usage: python3 tests/e2e/ui_frames_test.py [path/to/janimate]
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
BALL = sorted(glob.glob(os.path.join(ROOT, "samples", "ball", "*.png")))[:8]
FAILS = []


def check(name, cond, detail=""):
    print(f"{'ok ' if cond else 'BAD'} {name} {detail}")
    if not cond:
        FAILS.append(f"{name} {detail}")


def files(card):
    return card.locator(".thumb .pic img").evaluate_all("a => a.map(e => e.closest('.thumb').textContent.match(/[\\w-]+\\.png/)[0])")


def pill(card, name):
    return card.locator(f".choice:has(input[name={name}])")


def frames_and_undo(page, card):
    want = [os.path.basename(f) for f in BALL]
    check("frames start in order", files(card) == want, str(files(card)))
    card.locator(".sel-start").click()
    check("Delete waits for a selection", card.locator(".sel-del").is_disabled() and card.locator(".strip-actions").is_hidden())
    card.locator(".thumb").nth(1).click()
    card.locator(".thumb").nth(4).click(modifiers=["Shift"])
    card.locator(".thumb").nth(3).click()
    check("click and Shift+click pick a range", card.locator(".sel-count").inner_text() == "3 of 8 selected", card.locator(".sel-count").inner_text())
    card.locator(".sel-del").click()
    left = [want[i] for i in (0, 3, 5, 6, 7)]
    check("the picked frames are deleted together", files(card) == left, str(files(card)))
    check("selecting ends after deleting", card.locator(".sel-bar").is_hidden())
    card.locator(".undo").click()
    check("Undo brings them back in place", files(card) == want and card.locator(".undo-bar").is_hidden())
    ok = card.locator(".thumb .pic img").evaluate_all("async a => (await Promise.all(a.map(e => fetch(e.src).then(r => r.ok, () => false)))).every(Boolean)")
    check("pictures still load after Undo", ok)
    # Keyboard and Ctrl+click
    card.locator(".thumb").nth(7).click(modifiers=["Control"])
    check("Ctrl+click starts selecting", card.locator(".thumb.selected").count() == 1)
    card.locator(".thumb").nth(6).focus()
    page.keyboard.press("Space")
    check("Space selects the focused frame", card.locator(".thumb[aria-checked=true]").count() == 2)
    page.keyboard.press("Delete")
    check("Delete key removes the selection", files(card) == want[:6])
    card.locator(".sel-start").click()
    card.locator(".sel-all").click()
    check("Select all", card.locator(".sel-del").inner_text() == "Delete 6")
    card.locator(".sel-start").click()
    check("Done leaves the frames alone", card.locator(".thumb").count() == 6 and card.locator(".thumb.selected").count() == 0)
    card.locator(".clear").click()
    card.locator(".undo").click()
    check("Clear frames can be undone", files(card) == want[:6])
    still(page, card, 1360)


# Pictures normally load within milliseconds; window.slowPictures holds them back so the moment before can be measured.
SLOW = """(() => {
  const d = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
  Object.defineProperty(HTMLImageElement.prototype, 'src', { ...d, set(v) {
    if (window.slowPictures && !this.isConnected) setTimeout(() => d.set.call(this, v), window.slowPictures); else d.set.call(this, v);
  } });
})()"""


def still(page, card, width):
    """Nothing may move while pictures load or on the next change, or a click lands beside its button."""
    top = "e => Math.round(e.getBoundingClientRect().top + scrollY)"
    fps = card.locator("[data-fps='8']")
    height = "e => e.offsetHeight"
    cap = card.locator(".lottie-cap")
    card.locator(".clear").click()
    empty = cap.evaluate(height)
    page.evaluate("window.slowPictures = 500")
    card.locator(".undo").click()
    tops = [fps.evaluate(top)]
    check(f"{width} px: measured before the pictures load", "Add frames" in cap.inner_text(), cap.inner_text())
    page.wait_for_timeout(1200)
    page.evaluate("window.slowPictures = 0")
    tops.append(fps.evaluate(top))
    card.locator("[data-fps='24']").click()
    tops.append(fps.evaluate(top))
    check(f"{width} px: buttons stay in place while pictures load", len(set(tops)) == 1, str(tops))
    check(f"{width} px: the Lottie picture line keeps its height", cap.evaluate(height) == empty, f"{empty} {cap.evaluate(height)} {cap.inner_text()}")


def replace(page, card, folder):
    card.locator("input[name=width]").fill("48")
    card.locator("[data-fps='8']").click()
    pill(card, "pingpong").click()
    card.locator(".place-btn").click()
    card.locator(".place-scale").evaluate("e => { e.value = 150; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); }")
    card.locator(".place-done").click()
    state = """e => JSON.stringify([...e.querySelectorAll('.settings input:not([type=file])')].map(i => [i.name, i.value, i.checked]))"""
    before, place, name = card.evaluate(state), card.locator(".place-btn").inner_text(), card.locator(".name").input_value()
    card.locator(".swap").click()
    with page.expect_file_chooser() as fc:
        card.locator(".swap-folder").click()
    fc.value.set_files(folder)
    expect(card.locator(".thumb")).to_have_count(3)
    check("another folder keeps every setting", card.evaluate(state) == before)
    check("another folder keeps Move, scale & rotate", card.locator(".place-btn").inner_text() == place and "150" in place, place)
    check("the card is named after the new folder", card.locator(".name").input_value() == "walk", card.locator(".name").input_value())
    card.locator(".undo").click()
    check("Undo brings the old frames and name back", card.locator(".thumb").count() == 6 and card.locator(".name").input_value() == name)
    card.locator(".name").fill("my-name")
    card.locator(".swap").click()
    with page.expect_file_chooser() as fc:
        card.locator(".swap-files").click()
    fc.value.set_files(BALL[:2])
    check("a typed name is kept", card.locator(".thumb").count() == 2 and card.locator(".name").input_value() == "my-name")
    card.locator(".swap-files-input").set_input_files(os.path.join(ROOT, "README.md"))
    check("no pictures: frames stay and a message shows", card.locator(".thumb").count() == 2 and "No pictures" in card.locator(".error").inner_text())


def copy_paste(ctx, page, card):
    check("Paste is hidden before anything is copied", card.locator(".paste-set").is_hidden())
    card.locator(".copy-set").click()
    expect(card.locator(".copy-set")).to_have_text("Copied")
    check("Paste is hidden on the same card", card.locator(".paste-set").is_hidden())
    card.locator(".dup").click()
    other = page.locator(".card").nth(1)
    check("a duplicate has nothing to paste", other.locator(".paste-set").is_hidden())
    other.locator(".clear").click()
    other.locator(".file-input").set_input_files(BALL)
    other.locator("[data-fps='60']").click()
    other.locator("input[name=width]").fill("")
    pill(other, "pingpong").click()
    expect(other.locator(".paste-set")).to_be_visible()
    other.locator(".paste-set").click()
    check("Paste brings size, speed and options over", other.locator("input[name=width]").input_value() == "48" and other.locator("input[name=fps]").input_value() == "8" and other.locator("input[name=pingpong]").is_checked())
    check("Paste leaves the frames alone", other.locator(".thumb").count() == 8)
    expect(other.locator(".paste-set")).to_be_hidden(timeout=4000)
    other.locator("[data-fps='24']").click()
    check("cards stay separate after pasting", card.locator("input[name=fps]").input_value() == "8")
    tab = ctx.new_page()
    tab.goto(page.url)
    expect(tab.locator(".paste-set").first).to_be_visible()
    check("another tab can paste too", True)
    tab.close()
    other.locator(".remove").click()


def pills(card):
    for f in ("dotlottie", "lottie"):
        if card.locator(f"input[value={f}]").is_checked():
            card.locator(f".formats label:has(input[value={f}])").click()
    row = card.locator(".sgroup:has(.formats) .lottie-row")
    check("Images inside Lottie is hidden without Lottie", row.is_hidden())
    for f in ("lottie", "dotlottie"):
        card.locator(f".formats label:has(input[value={f}])").click()
        check(f"Images inside Lottie shows with {f}", row.is_visible())
        card.locator(f".formats label:has(input[value={f}])").click()
    card.locator(".formats label:has(input[value=lottie])").click()
    card.locator("input[name=width]").fill("20")
    cap = card.locator(".lottie-cap")
    check("Auto stores 3x pictures in a Lottie", "60 × 60" in cap.inner_text(), cap.inner_text())
    card.locator(".preset-pills .seg-btn:has(input[value=lossless])").click()
    check("Auto stores 4x pictures when lossless", "80 × 80" in cap.inner_text(), cap.inner_text())
    card.locator(".choice:has(input[name=lottie_detail][value='1'])").click()
    check("1x stores the export size", "Export size, 20 × 20" in cap.inner_text(), cap.inner_text())
    card.locator(".choice:has(input[name=lottie_detail][value='64'])").click()
    full = cap.inner_text()
    check("Full stores all the frames have", "20 × 20" not in full and "Stored at" in full, full)
    card.locator(".generate").click()
    expect(card.locator(".pill")).to_have_text("Done", timeout=60_000)
    got = card.locator(".result a[download$='.json']").evaluate("a => fetch(a.href).then(r => r.json()).then(j => [j.w, j.assets[0].w, j.assets[0].h])")
    check("the exported Lottie holds what the card says", got[0] == 20 and f"{got[1]} × {got[2]}" in full, f"{got} {full}")
    card.locator(".formats label:has(input[value=lottie])").click()
    colour = card.locator(".fill-colour")
    check("Fill colour is hidden until it is used", colour.is_hidden())
    pill(card, "flatten").click()
    check("Fill colour shows with Fill see-through areas", colour.is_visible())
    pill(card, "flatten").click()
    before = pill(card, "reverse").bounding_box()["width"]
    pill(card, "reverse").click()
    check("a pill keeps its width when it turns on", abs(pill(card, "reverse").bounding_box()["width"] - before) < 1)
    card.locator("input[name=fps]").fill("15")
    check("no fps pill is on for another speed", card.locator("[data-fps][aria-pressed=true]").count() == 0)


def main():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    srv = subprocess.Popen([BIN, "serve"], env=dict(os.environ, JANIMATE_ADDR=f"127.0.0.1:{port}"), stderr=subprocess.DEVNULL)
    tmp = tempfile.mkdtemp()
    folder = os.path.join(tmp, "walk")
    os.mkdir(folder)
    for i, f in enumerate(BALL[:3]):
        shutil.copy(f, os.path.join(folder, f"walk_{i}.png"))
    try:
        time.sleep(0.8)
        with sync_playwright() as p:
            try:
                browser = p.chromium.launch()
            except Exception:
                browser = p.chromium.launch(executable_path=shutil.which("google-chrome") or shutil.which("chromium"))
            errors = []
            ctx = browser.new_context(viewport={"width": 1360, "height": 900}, service_workers="block")
            ctx.add_init_script(SLOW)
            page = ctx.new_page()
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
            page.on("dialog", lambda d: d.accept())
            page.goto(f"http://127.0.0.1:{port}/")
            card = page.locator(".card").first
            card.locator(".file-input").set_input_files(BALL)
            expect(card.locator(".thumb")).to_have_count(8)
            frames_and_undo(page, card)
            replace(page, card, folder)
            copy_paste(ctx, page, card)
            pills(card)
            for width in (390, 320):
                small = browser.new_context(viewport={"width": width, "height": 800}, has_touch=True, service_workers="block")
                small.add_init_script(SLOW)
                page = small.new_page()
                page.goto(f"http://127.0.0.1:{port}/")
                card = page.locator(".card").first
                card.locator(".file-input").set_input_files(BALL)
                expect(card.locator(".thumb")).to_have_count(8)
                still(page, card, width)
                wide = "document.documentElement.scrollWidth - innerWidth"
                for view in ("grid", "list"):
                    card.locator(f"[data-fview={view}]").click()
                    plain = page.evaluate(wide)
                    card.locator(".sel-start").click()
                    card.locator(".thumb").nth(2).tap()
                    check(f"{width} px {view}: tapping selects, nothing sticks out", card.locator(".thumb.selected").count() == 1 and plain <= 0 and page.evaluate(wide) <= 0, f"{plain} {page.evaluate(wide)}")
                    card.locator(".sel-start").click()
                inside = card.evaluate("e => [e, ...e.querySelectorAll('.card-body, .sgroup, .e-tiles, .fit-pics, .choices')].filter(x => x.scrollWidth > x.clientWidth + 1).map(x => `${x.className} ${x.scrollWidth}>${x.clientWidth}`)")
                check(f"{width} px: nothing in the card is cut off", not inside, str(inside))
                small.close()
            check("no console errors", not errors, str(errors[:5]))
            browser.close()
    finally:
        srv.terminate()
        shutil.rmtree(tmp, ignore_errors=True)
    print()
    if FAILS:
        print(f"FAILED {len(FAILS)}")
        sys.exit(1)
    print("ALL FRAMES UI TESTS PASSED")


if __name__ == "__main__":
    main()
