#!/usr/bin/env python3
"""Wide browser sweep: every page and many card options, phone + desktop, light + dark.
Collects page errors, console errors, failed requests, horizontal overflow, controls outside the
viewport, unlabeled controls, clipped text, broken images and failed exports.

Usage: python3 tests/e2e/ui_sweep_test.py [path/to/janimate]
"""
import glob, os, subprocess, time, socket, shutil, tempfile, sys
from PIL import Image
from playwright.sync_api import sync_playwright, expect

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
BIN = sys.argv[1] if len(sys.argv) > 1 else f'{ROOT}/target/release/janimate'
BALL = sorted(glob.glob(f'{ROOT}/samples/ball/*.png'))[:10]
SVG = sorted(glob.glob(f'{ROOT}/samples/svg/*.svg'))
SCENE = sorted(glob.glob(f'{ROOT}/samples/scene/*'))[:6]
OUT = tempfile.mkdtemp(prefix='janimate-sweep-')
tmp = tempfile.mkdtemp()
# odd inputs: animated GIF, mixed sizes, one huge frame, a jpeg
frames = [Image.new('RGBA', (60, 40), (i * 40, 100, 200, 255)) for i in range(5)]
frames[0].save(f'{tmp}/anim.gif', save_all=True, append_images=frames[1:], duration=100, loop=0)
Image.new('RGB', (300, 120), (200, 50, 50)).save(f'{tmp}/wide.jpg')
Image.new('RGBA', (90, 160), (0, 0, 0, 0)).save(f'{tmp}/tall.png')
ISSUES = []


def issue(where, what):
    ISSUES.append(f'{where}: {what}')
    print('ISSUE', where, what)


def port():
    s = socket.socket(); s.bind(('127.0.0.1', 0)); p = s.getsockname()[1]; s.close(); return p


def layout_checks(pg, where):
    r = pg.evaluate("""() => {
      const out = {};
      out.overflow = document.documentElement.scrollWidth - window.innerWidth;
      const bad = [];
      for (const el of document.querySelectorAll('button, a, input, select, textarea, label')) {
        const s = getComputedStyle(el); if (s.display === 'none' || s.visibility === 'hidden' || el.closest('[hidden]') || el.closest('.tabs')) continue;
        const b = el.getBoundingClientRect(); if (!b.width || !b.height) continue;
        if (b.right > window.innerWidth + 1 || b.left < -1) bad.push((el.className || el.tagName) + ' ' + (el.textContent || el.name || '').trim().slice(0, 30) + ' @' + Math.round(b.left) + '-' + Math.round(b.right));
      }
      out.offscreen = bad.slice(0, 8);
      out.unlabeled = [...document.querySelectorAll('input:not([type=file]):not([type=hidden]), select, button, textarea')]
        .filter(el => !el.closest('[hidden]') && !(el.labels && el.labels.length) && !el.getAttribute('aria-label') && !el.getAttribute('aria-labelledby') && !el.textContent.trim() && !el.title)
        .map(el => el.outerHTML.slice(0, 90)).slice(0, 5);
      // text clipped inside buttons/chips
      out.clipped = [...document.querySelectorAll('button, .chip, .seg-btn, .formats label, .pill')]
        .filter(el => !el.closest('[hidden]') && el.offsetWidth && el.scrollWidth > el.clientWidth + 2 && getComputedStyle(el).overflow !== 'visible')
        .map(el => (el.className + ' ' + el.textContent.trim()).slice(0, 50)).slice(0, 5);
      out.brokenImg = [...document.querySelectorAll('img')].filter(i => i.complete && i.src && !i.naturalWidth && !i.closest('[hidden]')).map(i => i.src.slice(0, 60));
      return out; }""")
    if r['overflow'] > 1: issue(where, f'page scrolls sideways by {r["overflow"]}px')
    if r['offscreen']: issue(where, f'controls outside the screen: {r["offscreen"]}')
    if r['unlabeled']: issue(where, f'unlabeled controls: {r["unlabeled"]}')
    if r['clipped']: issue(where, f'clipped text: {r["clipped"]}')
    if r['brokenImg']: issue(where, f'broken images: {r["brokenImg"]}')


def watch(pg, where, sink):
    pg.on('pageerror', lambda e: sink.append(f'pageerror {e}'))
    pg.on('console', lambda m: sink.append(f'console.{m.type} {m.text}') if m.type in ('error', 'warning') else None)
    pg.on('response', lambda r: sink.append(f'HTTP {r.status} {r.request.method} {r.url}') if r.status >= 400 else None)


def card_flow(pg, where, mobile):
    c = pg.locator('.card').first
    # mixed inputs
    c.locator('.file-input').set_input_files(BALL[:4] + [f'{tmp}/anim.gif', f'{tmp}/wide.jpg', f'{tmp}/tall.png'])
    pg.wait_for_timeout(800)
    n = c.locator('.thumb').count()
    if n != 7: issue(where, f'expected 7 tiles (GIF stays one tile), got {n}')
    # every format, every fit, lottie codecs, advanced switches
    for fmt in ('apng', 'webp', 'dotlottie', 'lottie'):
        cb = c.locator(f'input[name=fmt][value={fmt}]')
        if not cb.is_checked(): c.locator(f'.formats label:has(input[value={fmt}])').click()
    c.locator('input[name=width]').fill('120')
    for fit in ('cover', 'stretch', 'contain'):
        c.locator(f'.fit-pic:has(input[value={fit}])').click()
    c.locator('.lottie-row .choice:has(input[value=jpeg])').click()
    for sw in ('flatten', 'pingpong', 'reverse'):
        c.locator(f'.choice:has(input[name={sw}])').click()
    c.locator('input[name=max_colors]').fill('64')
    c.locator('input[name=limit_size]').check(); c.locator('input[name=target_kb]').fill('40')
    c.locator('[data-effort="3"]').click()
    c.locator('.add-scale').click(); c.locator('.size-add-input').fill('0.5'); c.locator('.size-add-input').press('Enter')
    c.locator('[data-density="2"]').click()
    layout_checks(pg, where + ' settings filled')
    pg.screenshot(path=f'{OUT}/{where}-filled.png', full_page=True)
    c.locator('.generate').click()
    try:
        expect(c.locator('.pill')).to_have_text('Done', timeout=180_000)
    except Exception:
        issue(where, f'export did not finish: pill={c.locator(".pill").inner_text()} error={c.locator(".error").inner_text() if c.locator(".error").count() else ""}')
        return
    nres = c.locator('.result').count()
    if nres != 12: issue(where, f'expected 4 formats × 3 sizes = 12 files, got {nres}')
    for t in c.locator('.tab').all():
        t.click(); pg.wait_for_timeout(700)
    layout_checks(pg, where + ' exported')
    pg.screenshot(path=f'{OUT}/{where}-exported.png', full_page=True)
    # cancel a running export
    c.locator('input[name=fps]').fill('11')
    c.locator('.generate').click(); pg.wait_for_timeout(100)
    if c.locator('.cancel-job').is_visible():
        c.locator('.cancel-job').click(); pg.wait_for_timeout(800)
        if c.locator('.pill').inner_text() not in ('Ready', 'Done'): issue(where, f'after cancel pill={c.locator(".pill").inner_text()}')
    # list view, frame menu on phone, clear
    c.locator('[data-fview=list]').click(); layout_checks(pg, where + ' list view'); c.locator('[data-fview=grid]').click()
    c.locator('.thumb').first.locator('.kebab').click()
    layout_checks(pg, where + ' frame menu open')
    pg.keyboard.press('Escape')
    pg.once('dialog', lambda d: d.accept())
    c.locator('.clear').click()
    if not c.locator('.drop').is_visible(): issue(where, 'drop box not back after Clear frames')


def main():
    p_ = port(); data = tempfile.mkdtemp()
    env = dict(os.environ, JANIMATE_ADDR=f'127.0.0.1:{p_}', JANIMATE_DATA_DIR=data, JANIMATE_ADMIN_PASSWORD='admin-pass-1', JANIMATE_ADMIN_USER='admin')
    srv = subprocess.Popen([BIN, 'serve'], env=env, stderr=subprocess.DEVNULL)
    base = f'http://127.0.0.1:{p_}'
    time.sleep(1)
    try:
        with sync_playwright() as p:
            try:
                b = p.chromium.launch()
            except Exception:
                b = p.chromium.launch(executable_path=shutil.which('google-chrome') or shutil.which('chromium'))
            for dev, vp, mob in (('phone', {'width': 390, 'height': 844}, True), ('desktop', {'width': 1360, 'height': 900}, False)):
                for theme in ('light', 'dark'):
                    where = f'{dev}-{theme}'
                    ctx = b.new_context(viewport=vp, is_mobile=mob, has_touch=mob, color_scheme=theme, accept_downloads=True)
                    pg = ctx.new_page(); log = []; watch(pg, where, log)
                    pg.goto(base + '/'); pg.wait_for_selector('#login-view:not([hidden])')
                    layout_checks(pg, where + ' sign-in')
                    pg.click('[data-auth=signup]'); pg.wait_for_timeout(200); layout_checks(pg, where + ' sign-up')
                    pg.screenshot(path=f'{OUT}/{where}-signup.png', full_page=True)
                    pg.click('#signup-form [data-auth=login]')
                    pg.fill('#login-user', 'admin'); pg.fill('#login-pass', 'admin-pass-1'); pg.click('#login-form button[type=submit]')
                    pg.wait_for_selector('.card')
                    layout_checks(pg, where + ' converter empty')
                    card_flow(pg, where, mob)
                    for view in ('users', 'branding'):
                        pg.goto(base + '/#' + view); pg.wait_for_selector(f'#{view}-view:not([hidden])'); pg.wait_for_timeout(300)
                        layout_checks(pg, f'{where} {view}')
                        pg.screenshot(path=f'{OUT}/{where}-{view}.png', full_page=True)
                    pg.goto(base + '/'); pg.wait_for_selector('.card')
                    pg.click('#account-btn'); pg.click('#menu-projects'); pg.wait_for_timeout(300); layout_checks(pg, where + ' projects dialog'); pg.keyboard.press('Escape')
                    pg.click('#account-btn'); pg.wait_for_timeout(200); layout_checks(pg, where + ' account menu')
                    pg.click('#change-password'); pg.wait_for_timeout(200); layout_checks(pg, where + ' password dialog'); pg.keyboard.press('Escape')
                    real = [l for l in log if '401' not in l]
                    for l in real: issue(where, l)
                    ctx.close()
            b.close()
    finally:
        srv.terminate(); shutil.rmtree(data, ignore_errors=True)
    print('\nISSUES', len(ISSUES))
    for i in dict.fromkeys(ISSUES): print(' -', i)
    print('screenshots in', OUT)
    if ISSUES:
        sys.exit(1)
    print('UI SWEEP PASSED')


if __name__ == "__main__":
    main()
