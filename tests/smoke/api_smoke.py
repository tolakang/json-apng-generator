#!/usr/bin/env python3
"""API smoke test against a real `janimate serve` process (auth, limits, errors, queueing, downloads).

Usage: python3 tests/smoke/api_smoke.py [path/to/janimate]   (needs requests + Pillow)
"""
import io
import os
import socket
import subprocess
import sys
import time
import zipfile

import requests
from PIL import Image, ImageDraw

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
BIN = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, "target", "release", "janimate")
TOKEN = "smoke-token-123"
FAILS = []


def check(name, cond, detail=""):
    print(f"{'ok ' if cond else 'BAD'} {name} {detail}")
    if not cond:
        FAILS.append(f"{name} {detail}")


def png(i, size=48):
    im = Image.new("RGBA", (size, size))
    ImageDraw.Draw(im).ellipse([i * 3, 10, i * 3 + 14, 24], fill=(200, 50, 50, 255))
    b = io.BytesIO()
    im.save(b, "PNG")
    return b.getvalue()


def files(n, size=48):
    return [("frames", (f"f{i:02d}.png", png(i, size), "image/png")) for i in range(n)]


def main():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    env = dict(os.environ, JANIMATE_ADDR=f"127.0.0.1:{port}", JANIMATE_TOKEN=TOKEN, JANIMATE_MAX_JOBS="1",
               JANIMATE_MAX_UPLOAD_MB="1", JANIMATE_TTL_MIN="1")
    srv = subprocess.Popen([BIN, "serve"], env=env, stderr=subprocess.DEVNULL)
    base = f"http://127.0.0.1:{port}"
    H = {"Authorization": f"Bearer {TOKEN}"}
    try:
        for _ in range(50):
            try:
                requests.get(base + "/healthz", timeout=1)
                break
            except requests.ConnectionError:
                time.sleep(0.1)
        r = requests.get(base + "/healthz")
        check("healthz public", r.status_code == 200 and r.text == "ok")
        info = requests.get(base + "/api/info").json()
        check("info public, reports auth + limits", info["auth_required"] and info["max_jobs"] == 1 and info["max_upload_mb"] == 1)
        r = requests.get(base + "/")
        check("UI served", r.status_code == 200 and "janimate" in r.text and r.headers.get("x-content-type-options") == "nosniff")
        check("SPA fallback for unknown page", requests.get(base + "/some/page").status_code == 200)
        check("missing asset is 404", requests.get(base + "/nope.js").status_code == 404)
        for p in ["/app.js", "/styles.css", "/sw.js", "/manifest.webmanifest", "/icons/icon-192.png",
                  "/vendor/dotlottie-web/index.js", "/vendor/dotlottie-web/dotlottie-player.wasm"]:
            r = requests.get(base + p)
            check(f"asset {p}", r.status_code == 200 and len(r.content) > 0, r.headers.get("content-type", ""))
        check("wasm mime", "wasm" in requests.get(base + "/vendor/dotlottie-web/dotlottie-player.wasm").headers.get("content-type", ""))

        r = requests.post(base + "/api/jobs", files=files(3))
        check("no token → 401", r.status_code == 401)
        r = requests.post(base + "/api/jobs", files=files(3), headers={"Authorization": "Bearer wrong"})
        check("wrong token → 401", r.status_code == 401)
        r = requests.post(base + "/api/jobs", files=[("settings", (None, "{not json"))] + files(2), headers=H)
        check("bad settings JSON → 400", r.status_code == 400, r.text[:80])
        r = requests.post(base + "/api/jobs", files=[("settings", (None, '{"formats":["gif"]}'))] + files(2), headers=H)
        check("unknown format → 400", r.status_code == 400, r.text[:80])
        r = requests.post(base + "/api/jobs", files=[("settings", (None, "{}"))], headers=H)
        check("no frames → 400", r.status_code == 400, r.text[:60])
        big = [("frames", ("big.png", os.urandom(1_500_000), "image/png"))]
        r = requests.post(base + "/api/jobs", files=big, headers=H)
        check("upload over limit → 413", r.status_code == 413, str(r.status_code))
        r = requests.post(base + "/api/jobs", files=[("settings", (None, '{"fps":-5,"quality":0,"effort":9,"name":"../../etc"}'))] + files(4), headers=H)
        check("out-of-range settings are clamped, not rejected", r.status_code == 200, r.text[:80])
        clamped = r.json()["id"]

        # queueing with max_jobs = 1
        ids = []
        for k in range(3):
            r = requests.post(base + f"/api/jobs?token={TOKEN}",
                              files=[("settings", (None, f'{{"name":"job{k}","effort":3,"quality":100,"formats":["apng","webp","dotlottie","lottie"]}}'))] + files(12, 160))
            ids.append(r.json()["id"])
        states = [requests.get(base + f"/api/jobs/{i}", headers=H).json()["status"] for i in ids]
        check("later jobs wait in the queue", "queued" in states, str(states))
        r = requests.get(base + f"/api/jobs/{ids[-1]}/files/job2.png", headers=H)
        check("file before done → 409", r.status_code == 409, str(r.status_code))
        deadline = time.time() + 180
        while time.time() < deadline:
            st = [requests.get(base + f"/api/jobs/{i}", headers=H).json() for i in ids + [clamped]]
            if all(x["status"] in ("done", "error") for x in st):
                break
            time.sleep(0.5)
        check("all queued jobs finish", all(x["status"] == "done" for x in st), str([x["status"] for x in st]))
        c = st[-1]
        check("clamped job: name sanitised", c["name"] == "______etc" or "/" not in c["name"], c["name"])
        rep = st[0]["report"]
        check("report has 4 outputs", len(rep["outputs"]) == 4)
        for o in rep["outputs"]:
            r = requests.get(base + o["url"], headers=H)
            ok = r.status_code == 200 and len(r.content) == o["size"]
            check(f"download {o['name']}", ok, r.headers.get("content-type"))
        check("download via ?token=", requests.get(base + rep["outputs"][0]["url"] + f"?token={TOKEN}").status_code == 200)
        check("traversal-ish file name → 404", requests.get(base + f"/api/jobs/{ids[0]}/files/..%2F..%2Fetc%2Fpasswd", headers=H).status_code == 404)
        check("unknown job → 404", requests.get(base + "/api/jobs/deadbeef", headers=H).status_code == 404)
        z = requests.get(base + f"/api/zip?ids={','.join(ids)}", headers=H)
        names = zipfile.ZipFile(io.BytesIO(z.content)).namelist() if z.status_code == 200 else []
        check("multi-job zip has a folder per job", z.status_code == 200 and {n.split("/")[0] for n in names} == {"job0", "job1", "job2"}, str(names[:3]))
        check("zip with unknown id → 404", requests.get(base + "/api/zip?ids=nope", headers=H).status_code == 404)
        check("zip with no ids → 400", requests.get(base + "/api/zip?ids=", headers=H).status_code == 400)
        check("delete → 204", requests.delete(base + f"/api/jobs/{ids[0]}", headers=H).status_code == 204)
        check("delete again → 404", requests.delete(base + f"/api/jobs/{ids[0]}", headers=H).status_code == 404)
        r = requests.post(base + "/api/jobs", files=[("frames", ("x.png", b"garbage", "image/png"))], headers=H)
        jid = r.json()["id"]
        for _ in range(40):
            e = requests.get(base + f"/api/jobs/{jid}", headers=H).json()
            if e["status"] == "error":
                break
            time.sleep(0.1)
        check("garbage frame → job error with message", e["status"] == "error" and "decode" in (e["error"] or ""), str(e.get("error")))
        check("server still healthy after errors", requests.get(base + "/healthz").status_code == 200)

        # size estimate: a few sample frames, scaled up to the total
        st = '{"formats":["apng","webp","dotlottie"],"quality":80,"target_kb":1}'
        r = requests.post(base + "/api/estimate", files=[("settings", (None, st)), ("total", (None, "40"))] + files(6))
        check("estimate needs a token", r.status_code == 401)
        r = requests.post(base + "/api/estimate", files=[("settings", (None, st)), ("total", (None, "40"))] + files(6), headers=H)
        est = r.json() if r.ok else {}
        check("estimate → one size per output", r.status_code == 200 and len(est.get("outputs", [])) == 3, r.text[:120])
        check("estimate scales to the total", est.get("sample_frames") == 6 and est.get("total_frames") == 40)
        sizes = {o["format"]: o["size"] for o in est.get("outputs", [])}
        r6 = requests.post(base + "/api/estimate", files=[("settings", (None, st)), ("total", (None, "6"))] + files(6), headers=H).json()
        check("more frames → bigger estimate", all(sizes[o["format"]] > o["size"] for o in r6["outputs"]), f"{sizes} vs 6 frames")
        st_free = '{"formats":["apng","webp","dotlottie"],"quality":80}'
        free = requests.post(base + "/api/estimate", files=[("settings", (None, st_free)), ("total", (None, "40"))] + files(6), headers=H).json()
        check("estimate ignores the size limit (the UI caps it)", {o["format"]: o["size"] for o in free["outputs"]} == sizes)
        r = requests.post(base + "/api/estimate", files=[("settings", (None, "{}"))] + files(13), headers=H)
        check("estimate refuses a big sample", r.status_code == 400, r.text[:80])
        r = subprocess.run([BIN, "health", "--addr", f"127.0.0.1:{port}"])
        check("`janimate health` exit 0", r.returncode == 0)
    finally:
        srv.terminate()
    print()
    if FAILS:
        print(f"FAILED {len(FAILS)}")
        sys.exit(1)
    print("ALL API SMOKE TESTS PASSED")


if __name__ == "__main__":
    main()
