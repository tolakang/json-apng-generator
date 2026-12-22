#!/usr/bin/env python3
"""Accounts UI test: sign-in page, wrong password, account menu, Users dashboard (add, disable, role,
set password, delete), job privacy between two people, change password and sign out. Desktop and phone.

Runs against a server started with JANIMATE_DATA_DIR (accounts on) and a first admin from env.
Usage: python3 tests/e2e/accounts_test.py [path/to/janimate]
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
BALL = sorted(glob.glob(os.path.join(ROOT, "samples", "ball", "*.png")))[:6]
FAILS = []


def check(name, cond, detail=""):
    print(f"{'ok ' if cond else 'BAD'} {name} {detail}")
    if not cond:
        FAILS.append(f"{name} {detail}")


def sign_in(page, user, pw):
    page.fill("#login-user", user)
    page.fill("#login-pass", pw)
    page.click("#login-form button[type=submit]")


def main():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    data = tempfile.mkdtemp()
    env = dict(
        os.environ,
        JANIMATE_ADDR=f"127.0.0.1:{port}",
        JANIMATE_DATA_DIR=data,
        JANIMATE_ADMIN_USER="tola",
        JANIMATE_ADMIN_PASSWORD="admin-pass-1",
    )
    srv = subprocess.Popen([BIN, "serve"], env=env, stderr=subprocess.DEVNULL)
    base = f"http://127.0.0.1:{port}"
    try:
        time.sleep(0.8)
        with sync_playwright() as p:
            try:
                browser = p.chromium.launch()
            except Exception:
                browser = p.chromium.launch(executable_path=shutil.which("google-chrome") or shutil.which("chromium"))
            ctx = browser.new_context(viewport={"width": 1360, "height": 900})
            page = ctx.new_page()
            errors = []
            page.on("console", lambda m: errors.append(m.text) if m.type == "error" and "status of 4" not in m.text else None)  # 400/401 are expected here
            page.on("pageerror", lambda e: errors.append(str(e)))

            page.goto(base + "/")
            expect(page.locator("#login-view")).to_be_visible()
            check("converter hidden before sign-in", page.locator("#cards").is_hidden() and page.locator(".hero").is_hidden())
            os.makedirs(SHOTS, exist_ok=True)
            page.screenshot(path=os.path.join(SHOTS, "sign-in.png"))

            sign_in(page, "tola", "wrong-password")
            expect(page.locator("#login-error")).to_contain_text("wrong username or password")
            sign_in(page, "Tola", "admin-pass-1")
            expect(page.locator(".hero")).to_be_visible()
            check("account menu shows the name", page.locator("#account-btn").get_attribute("aria-label") == "Menu, signed in as tola")
            check("Users link for admins", page.locator("#nav-users").is_visible())

            # --- dashboard: add two people ---
            page.click("#account-btn")
            expect(page.locator("#account-menu")).to_be_visible()
            page.click("#account-menu >> text=Manage users")
            expect(page.locator("#users-view")).to_be_visible()
            expect(page.locator("#user-rows tr")).to_have_count(1)
            for name, pw in (("ana", "ana-pass-12"), ("cy", "cy-pass-123")):
                page.click("#add-user")
                page.fill("#nu-name", name)
                page.fill("#nu-pass", "short")
                page.click("#user-dialog button[value=ok]")
                expect(page.locator("#user-dialog .form-error")).to_contain_text("8 characters")
                page.fill("#nu-pass", pw)
                page.click("#user-dialog button[value=ok]")
                expect(page.locator("#user-dialog")).to_be_hidden()
            expect(page.locator("#user-rows tr")).to_have_count(3)
            page.click("#add-user")
            page.click("#nu-gen")
            gen = page.input_value("#nu-pass")
            check("generated password is long", len(gen) >= 14, gen)
            page.click("#user-dialog button[value=cancel]")
            check("tiles show 3 people", "3" in page.locator(".tile").first.inner_text())
            page.screenshot(path=os.path.join(SHOTS, "users.png"))

            # role change and disable/enable
            row = page.locator("#user-rows tr", has_text="cy")
            row.locator("[data-role=admin]").click()
            expect(page.locator(".tile", has_text="Admins")).to_contain_text("2")
            row = page.locator("#user-rows tr", has_text="cy")
            row.locator("[data-act=toggle]").click()
            page.click("#confirm-ok")
            expect(page.locator("#user-rows tr", has_text="cy").locator(".pill")).to_have_text("Disabled")
            page.locator("#user-rows tr", has_text="cy").locator("[data-act=toggle]").click()
            expect(page.locator("#user-rows tr", has_text="cy").locator(".pill")).not_to_have_text("Disabled")
            own = page.locator("#user-rows tr", has_text="You")
            check("cannot delete or disable yourself", own.locator("[data-act=delete]").is_disabled()
                  and own.locator("[data-act=toggle]").is_disabled())

            # admin sets a password for ana
            page.locator("#user-rows tr", has_text="ana").locator("[data-act=password]").click()
            check("reset dialog hides current password", page.locator(".pw-current").is_hidden())
            page.fill("#pw-new", "ana-new-pass")
            page.click("#password-dialog button[value=ok]")
            expect(page.locator("#password-dialog")).to_be_hidden()

            # --- admin makes a job ---
            page.click("#nav-convert")
            card = page.locator(".card").first
            with page.expect_file_chooser() as fc:
                card.locator(".pick-files").click()
            fc.value.set_files(BALL)
            card.locator(".generate").click()
            expect(card.locator(".pill")).to_have_text("Done", timeout=120_000)
            job_url = card.locator(".result a").first.get_attribute("href")
            check("files show when they are deleted", "deleted at" in card.locator(".expiry").inner_text(),
                  card.locator(".expiry").inner_text())

            # --- save the project on the server, reopen it from the list ---
            card.locator(".save-project").click()
            expect(card.locator(".save-project")).to_have_text("Saved")
            card.locator("input[name=fps]").fill("15")
            expect(card.locator(".save-project")).to_have_text("Save changes")
            card.locator(".save-project").click()
            expect(card.locator(".save-project")).to_have_text("Saved")
            page.click("#account-btn"); page.click("#menu-projects")
            expect(page.locator("#project-list li[data-id]")).to_have_count(1)
            check("project list says where", "the server" in page.locator(".projects-where").inner_text())
            page.screenshot(path=os.path.join(SHOTS, "projects.png"))
            page.click("#projects-dialog button[value=close]")

            # --- ana signs in elsewhere: cannot see the admin's file, no Users page ---
            ctx2 = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
            p2 = ctx2.new_page()
            p2.on("pageerror", lambda e: errors.append(str(e)))
            p2.goto(base + "/")
            sign_in(p2, "ana", "ana-pass-12")
            expect(p2.locator("#login-error")).to_be_visible()
            sign_in(p2, "ana", "ana-new-pass")
            expect(p2.locator(".hero")).to_be_visible()
            check("no Users link for members", p2.locator("#nav-users").is_hidden())
            status = p2.evaluate("async (u) => (await fetch(u)).status", job_url)
            check("another person's file is hidden (404)", status == 404, str(status))
            p2.goto(base + "/#users")
            check("members cannot open #users", p2.locator("#users-view").is_hidden())
            p2.screenshot(path=os.path.join(SHOTS, "phone-signed-in.png"))

            # ana changes her own password, signs out, and the cards are cleared
            p2.click("#account-btn")
            p2.click("#change-password")
            p2.fill("#pw-current", "wrong-current")
            p2.fill("#pw-new", "ana-third-pass")
            p2.click("#password-dialog button[value=ok]")
            expect(p2.locator("#password-dialog .form-error")).to_contain_text("current password is wrong")
            p2.fill("#pw-current", "ana-new-pass")
            p2.click("#password-dialog button[value=ok]")
            expect(p2.locator("#password-dialog")).to_be_hidden()
            p2.click("#account-btn")
            p2.click("#sign-out")
            expect(p2.locator("#login-view")).to_be_visible()
            check("sign-out clears the session", p2.evaluate("async () => (await (await fetch('/api/me')).json()).user") is None)

            # --- someone signs up on their own; an admin approves them ---
            p2.click("#signup-link button")
            expect(p2.locator("#signup-form")).to_be_visible()
            p2.fill("#su-user", "newbie")
            p2.fill("#su-pass", "newbie-pass-1")
            p2.fill("#su-pass2", "newbie-pass-2")
            p2.click("#signup-form button[type=submit]")
            expect(p2.locator("#signup-error")).to_contain_text("not the same")
            p2.fill("#su-pass2", "newbie-pass-1")
            p2.screenshot(path=os.path.join(SHOTS, "phone-sign-up.png"))
            p2.click("#signup-form button[type=submit]")
            expect(p2.locator("#signup-done")).to_be_visible()
            p2.click("#signup-done button")
            check("sign-in is filled with the new name", p2.input_value("#login-user") == "newbie")
            p2.fill("#login-pass", "newbie-pass-1")
            p2.click("#login-form button[type=submit]")
            expect(p2.locator("#login-error")).to_contain_text("waiting for an admin")

            page.goto(base + "/#users")
            expect(page.locator("#pending-badge")).to_have_text("1")
            pending = page.locator("#user-rows tr.is-pending")
            expect(pending).to_have_count(1)
            check("pending sign-up listed first", "newbie" in page.locator("#user-rows tr").first.inner_text())
            page.screenshot(path=os.path.join(SHOTS, "users-pending.png"))
            pending.locator("[data-act=approve]").click()
            expect(page.locator("#user-rows tr.is-pending")).to_have_count(0)
            expect(page.locator("#pending-badge")).to_be_hidden()
            p2.click("#login-form button[type=submit]")
            expect(p2.locator(".hero")).to_be_visible()
            check("approved sign-up is a member", p2.locator("#nav-users").is_hidden())
            p2.click("#account-btn")
            p2.click("#sign-out")
            expect(p2.locator("#login-view")).to_be_visible()
            page.click("#nav-convert")

            # --- leaving the page deletes unsaved generated files at once; the saved project stays ---
            page.reload()
            expect(page.locator(".hero")).to_be_visible()
            time.sleep(0.5)
            status = page.evaluate("async (u) => (await fetch(u, { cache: 'no-store' })).status", job_url)
            check("generated files deleted when the page is left", status == 404, str(status))
            page.click("#account-btn"); page.click("#menu-projects")
            expect(page.locator("#project-list li[data-id]")).to_have_count(1)
            page.locator("#project-list li[data-id] [data-open]").click()
            expect(page.locator("#projects-dialog")).to_be_hidden()
            opened = page.locator(".card").first
            expect(opened.locator(".strip .thumb")).to_have_count(len(BALL))
            check("reopened project keeps its settings", opened.locator("input[name=fps]").input_value() == "15")
            check("only the reopened card is shown", page.locator(".card").count() == 1)
            expect(opened.locator(".save-project")).to_have_text("Saved")
            page.click("#account-btn"); page.click("#menu-projects")
            page.locator("#project-list li[data-id] [data-del]").click()
            expect(page.locator("#project-list li[data-id]")).to_have_count(0)
            page.click("#projects-dialog button[value=close]")
            expect(opened.locator(".save-project")).to_have_text("Save")

            # --- admin deletes cy ---
            page.goto(base + "/#users")
            expect(page.locator("#user-rows tr")).to_have_count(4)
            page.locator("#user-rows tr", has_text="cy").locator("[data-act=delete]").click()
            page.click("#confirm-ok")
            expect(page.locator("#user-rows tr")).to_have_count(3)

            # phone dashboard renders as cards
            p3 = ctx2.new_page()
            p3.goto(base + "/")
            sign_in(p3, "tola", "admin-pass-1")
            expect(p3.locator(".hero")).to_be_visible()
            p3.goto(base + "/#users")
            expect(p3.locator("#users-view")).to_be_visible()
            expect(p3.locator("#user-rows tr")).to_have_count(3)
            check("phone table shows labels", p3.locator("#user-rows td[data-label=Role]").first.is_visible())
            p3.screenshot(path=os.path.join(SHOTS, "phone-users.png"), full_page=True)

            # --- Branding page: brand colour, replacement icon, unsafe SVG refused, reset ---
            star = os.path.join(data, "star.svg")
            open(star, "w").write('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M12 2l3 7h7l-5.5 4.5 2 7.5-6.5-4-6.5 4 2-7.5L2 9h7z"/></svg>')
            bad = os.path.join(data, "bad.svg")
            open(bad, "w").write('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><rect width="9" height="9"/></svg>')
            page.goto(base + "/#branding")
            expect(page.locator("#branding-view")).to_be_visible()
            page.fill("#brand-accent-hex", "#2f6fed")
            page.click("#brand-save")
            expect(page.locator("#brand-saved")).to_be_visible()
            with page.expect_file_chooser() as fc:
                page.locator('.brand-icon[data-name="play"] [data-upload]').click()
            fc.value.set_files(star)
            expect(page.locator('.brand-icon.custom[data-name="play"]')).to_be_visible()
            with page.expect_file_chooser() as fc:
                page.locator('.brand-icon[data-name="trash"] [data-upload]').click()
            fc.value.set_files(bad)
            expect(page.locator("#brand-error")).to_be_visible()
            check("unsafe SVG refused", "event handlers" in page.locator("#brand-error").inner_text(), page.locator("#brand-error").inner_text())
            page.goto(base + "/")
            expect(page.locator(".card").first).to_be_visible()
            accent = page.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()")
            check("brand colour applied", accent.lower() == "#2f6fed", accent)
            check("replacement icon shown", page.locator(".card .icon-mask").count() >= 1)
            page.goto(base + "/#branding")
            page.once("dialog", lambda d: d.accept())
            page.click("#brand-reset-all")
            page.wait_for_function("() => fetch('/api/branding').then(r => r.json()).then(b => !b.accent && !(b.icons || []).length)", timeout=5_000)
            check("Reset all restores the defaults", True)
            anon = browser.new_context().new_page()
            anon.goto(base + "/")
            status = anon.evaluate("() => Promise.all([fetch('/api/branding').then(r => r.status), fetch('/api/branding', {method: 'PUT', headers: {'Content-Type': 'application/json'}, body: '{}'}).then(r => r.status)])")
            check("branding readable by anyone, changeable only by admins", status == [200, 401], str(status))

            check("no console errors", not errors, str(errors))
            browser.close()
    finally:
        srv.terminate()
        srv.wait()
        shutil.rmtree(data, ignore_errors=True)
    if FAILS:
        print(f"\nFAILED {len(FAILS)}")
        sys.exit(1)
    print("\nALL ACCOUNT TESTS PASSED")


if __name__ == "__main__":
    main()
