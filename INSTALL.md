# Install FrameCraft

Step-by-step guides from a fresh machine. Pick the one that fits:

| You want… | Go to |
|---|---|
| An app on your own Mac / Windows / Linux computer | [Mac](#1-mac) · [Windows](#2-windows) · [Linux desktop](#3-linux-desktop) |
| A website your team or phone can use | [VPS with Docker](#4-vps-ubuntu-server) or [Dokploy](#5-dokploy) |
| Just try it on your computer in a browser | "Option B" in the Mac / Windows / Linux sections |

Everything ends at the same place: the FrameCraft page in a browser or app window. Check it works by
opening `http://<address>/healthz`: it should say `ok`.

> The repository is **private**. Downloading releases, cloning and pulling the Docker image all need a
> GitHub account with access to `tolakang/json-apng-generator`.

---

## 0. Get the installers built (one time, needed for "Option A" below)

Desktop installers are made by GitHub Actions; nothing is built until you ask once:

1. Open the repo on GitHub → **Actions** → **Desktop installers (Tauri)** → **Run workflow** → `main` → **Run**.
   *Or* create a version tag: `git tag v0.1.0 && git push origin v0.1.0`.
2. Wait for the four jobs to finish (about 15–30 minutes).
3. Open **Releases**. A **draft** release holds the files. Click **Edit → Publish release** when you are
   happy (it stays private while the repo is private).

Files you will see (names may differ slightly):

| File | For |
|---|---|
| `FrameCraft_0.1.0_aarch64.dmg` | Mac with Apple chip (M1/M2/M3/M4) |
| `FrameCraft_0.1.0_x64.dmg` | Mac with Intel chip |
| `FrameCraft_0.1.0_x64-setup.exe` or `…_x64_en-US.msi` | Windows 10/11 (64-bit) |
| `FrameCraft_0.1.0_amd64.deb` | Ubuntu / Debian (64-bit Intel/AMD) |
| `FrameCraft_0.1.0_amd64.AppImage` | Any other 64-bit Linux |

The installers are **not code-signed** yet, so macOS and Windows show a warning the first time. The steps
below say how to get past it.

---

## 1. Mac

### Option A — install the app (recommended)
1. Not sure which chip you have?  → **Apple menu → About This Mac**. "Chip: Apple M…" = Apple chip,
   "Processor: Intel" = Intel.
2. Download the matching `.dmg` from the release (section 0).
3. Double-click the `.dmg`, drag **FrameCraft** onto **Applications**, eject the disk image.
4. First launch (unsigned app):
   - Open **Applications**, double-click FrameCraft. macOS says it cannot verify the developer → click **Done**.
   - Open **System Settings → Privacy & Security**, scroll down to *"FrameCraft was blocked…"* → **Open Anyway**
     → enter your password → **Open**.
   - If macOS instead says the app **"is damaged"**, run this once in Terminal, then open it again:
     ```bash
     xattr -dr com.apple.quarantine /Applications/FrameCraft.app
     ```
5. The window opens with the FrameCraft UI. Everything runs on your Mac; nothing is uploaded anywhere.

### Option B — run from source in your browser
1. Open **Terminal** (Spotlight → "Terminal").
2. Install Apple's developer tools (C compiler, git):
   ```bash
   xcode-select --install
   ```
3. Install Rust (press Enter for the default options), then load it into this Terminal:
   ```bash
   curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
   source "$HOME/.cargo/env"
   ```
4. Download the code (sign in when asked; a GitHub *personal access token* works as the password):
   ```bash
   git clone https://github.com/tolakang/json-apng-generator.git
   cd json-apng-generator
   ```
5. Build (first build takes 3–8 minutes) and start:
   ```bash
   cargo build --release -p framecraft-server
   ./target/release/framecraft serve --addr 127.0.0.1:8080
   ```
6. Open <http://127.0.0.1:8080> in Safari or Chrome. Stop it with **Ctrl+C** in Terminal.
7. Optional: build the desktop app yourself:
   ```bash
   cargo install tauri-cli --version "^2" --locked
   cd src-tauri && cargo tauri icon app-icon.png && cargo tauri build
   open target/release/bundle/dmg
   ```

---

## 2. Windows

### Option A — install the app (recommended)
1. Download `FrameCraft_…_x64-setup.exe` (or the `.msi`) from the release (section 0).
2. Double-click it. Windows SmartScreen says *"Windows protected your PC"* → **More info → Run anyway**.
3. Follow the installer (Next → Install). It installs Microsoft Edge WebView2 if it is missing
   (Windows 10/11 usually have it already).
4. Start **FrameCraft** from the Start menu.

### Option B — run from source in your browser
1. Install these three things (defaults are fine):
   - **Visual Studio Build Tools**: <https://visualstudio.microsoft.com/visual-cpp-build-tools/> → in the
     installer tick **Desktop development with C++** → Install. (Needed to compile libwebp.)
   - **Rust**: download and run `rustup-init.exe` from <https://rustup.rs> → choose `1` (default).
   - **Git for Windows**: <https://git-scm.com/download/win>.
2. Open a **new** PowerShell window (so it sees Rust and Git) and run:
   ```powershell
   git clone https://github.com/tolakang/json-apng-generator.git
   cd json-apng-generator
   cargo build --release -p framecraft-server
   .\target\release\framecraft.exe serve --addr 127.0.0.1:8080
   ```
3. If Windows Firewall asks, allow access on **Private networks** only.
4. Open <http://127.0.0.1:8080> in Edge or Chrome. Stop with **Ctrl+C**.
5. Optional desktop app: `cargo install tauri-cli --version "^2" --locked`, then
   `cd src-tauri; cargo tauri icon app-icon.png; cargo tauri build`. Installers appear in
   `src-tauri\target\release\bundle\`.

---

## 3. Linux desktop

### Option A — install the app
- **Ubuntu / Debian / Mint** (`.deb`):
  ```bash
  sudo apt install ./FrameCraft_0.1.0_amd64.deb
  ```
  Then start **FrameCraft** from your app menu.
- **Any distro** (`.AppImage`):
  ```bash
  chmod +x FrameCraft_0.1.0_amd64.AppImage
  ./FrameCraft_0.1.0_amd64.AppImage
  ```
  If it complains about FUSE: `sudo apt install libfuse2` (Ubuntu 22.04) or `libfuse2t64` (24.04).
- Only 64-bit Intel/AMD installers are built. On ARM (e.g. Raspberry Pi) use Option B.

### Option B — run from source in your browser
```bash
sudo apt update && sudo apt install -y build-essential pkg-config curl git
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y
source "$HOME/.cargo/env"
git clone https://github.com/tolakang/json-apng-generator.git
cd json-apng-generator
cargo build --release -p framecraft-server
./target/release/framecraft serve --addr 127.0.0.1:8080
```
Open <http://127.0.0.1:8080>. (Fedora: `sudo dnf install gcc make pkgconf-pkg-config git` instead of the apt line.)

---

## 4. VPS (Ubuntu server)

Gives you a public HTTPS address like `https://framecraft.example.com` that works from any phone or computer.
Tested image: Ubuntu 22.04/24.04, x86-64 or ARM64 (Oracle Cloud Ampere). 1 vCPU / 2 GB RAM is enough to run it.

### 4.1 Before you start
1. A server with a public IP, and SSH access: `ssh ubuntu@<server-ip>` (Oracle) or `ssh root@<server-ip>`.
2. A domain or sub-domain. At your DNS provider add an **A record**: `framecraft` → `<server-ip>`.
   Check it with `ping framecraft.example.com` (may take a few minutes).
3. Pick a long random access token, e.g. run `openssl rand -hex 24` and keep the output.

### 4.2 Open the firewall
- **Most providers (DigitalOcean, Hetzner, Vultr…):**
  ```bash
  sudo ufw allow OpenSSH && sudo ufw allow 80/tcp && sudo ufw allow 443/tcp && sudo ufw --force enable
  ```
- **Oracle Cloud:** two places.
  1. Web console → **Networking → Virtual Cloud Networks → your VCN → Security Lists → Default** →
     **Add Ingress Rules**: source `0.0.0.0/0`, TCP, destination ports `80,443`.
  2. On the server (Oracle images use iptables, do not enable ufw):
     ```bash
     sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 80 -j ACCEPT
     sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 443 -j ACCEPT
     sudo netfilter-persistent save
     ```

### 4.3 Install Docker
```bash
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker $USER && newgrp docker
docker --version
```

### 4.4 Start FrameCraft (prebuilt image, amd64 or arm64)
1. Because the repo is private, log in to GitHub's registry once. Create a token at
   GitHub → **Settings → Developer settings → Personal access tokens → Tokens (classic)** with only
   **read:packages**, then:
   ```bash
   echo <YOUR_GITHUB_TOKEN> | docker login ghcr.io -u tolakang --password-stdin
   ```
2. Run it (replace the token with the one from 4.1):
   ```bash
   docker run -d --name framecraft --restart unless-stopped \
     -p 127.0.0.1:8080:8080 \
     -e FRAMECRAFT_TOKEN=<YOUR_ACCESS_TOKEN> \
     -e FRAMECRAFT_MAX_JOBS=2 -e FRAMECRAFT_MAX_UPLOAD_MB=200 \
     ghcr.io/tolakang/json-apng-generator:latest
   curl http://127.0.0.1:8080/healthz     # → ok
   ```
   (`127.0.0.1:8080` keeps it private to the server; Caddy will publish it with HTTPS.)

### 4.5 Add HTTPS with Caddy
```bash
sudo apt install -y debian-keyring debian-archive-keyring apt-transport-https curl
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo apt update && sudo apt install -y caddy
```
Edit `/etc/caddy/Caddyfile` (`sudo nano /etc/caddy/Caddyfile`), replace everything with the contents of
[`deploy/Caddyfile`](deploy/Caddyfile) and change `framecraft.example.com` to your domain. Then:
```bash
sudo systemctl reload caddy
```
Open `https://framecraft.example.com`, enter the access token when the page asks. Done.

### 4.6 Without Docker (binary + systemd) — alternative to 4.3–4.4
```bash
sudo apt install -y build-essential pkg-config git curl fonts-dejavu-core
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y && source "$HOME/.cargo/env"
git clone https://github.com/tolakang/json-apng-generator.git && cd json-apng-generator
cargo build --release -p framecraft-server          # needs ~2 GB RAM; on 1 GB servers add swap first
sudo install -m755 target/release/framecraft /usr/local/bin/
sudo useradd --system --no-create-home framecraft
sudo cp deploy/framecraft.service /etc/systemd/system/
echo "FRAMECRAFT_TOKEN=<YOUR_ACCESS_TOKEN>" | sudo tee /etc/framecraft.env && sudo chmod 600 /etc/framecraft.env
sudo sed -i 's|^# EnvironmentFile=|EnvironmentFile=|' /etc/systemd/system/framecraft.service
sudo systemctl daemon-reload && sudo systemctl enable --now framecraft
curl http://127.0.0.1:8080/healthz
```
Then do 4.5. Adding swap on a 1 GB server:
`sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile`.

---

## 5. Dokploy

Dokploy is a self-hosted panel that builds and runs the app for you, with HTTPS. Works on x86-64 and ARM64
(Oracle Cloud). Menu names below may differ slightly between Dokploy versions.

### 5.1 Install Dokploy (skip if you already have it)
1. A fresh Ubuntu server with at least 2 GB RAM, ports **80, 443 and 3000** open (see 4.2, add 3000).
2. ```bash
   curl -sSL https://dokploy.com/install.sh | sudo sh
   ```
3. Open `http://<server-ip>:3000`, create the admin account.
4. Point your domain's **A record** at the server (see 4.1).

### 5.2 Choose how Dokploy gets FrameCraft
**Way 1 — prebuilt image (fast, recommended on small/ARM servers)**
1. **Settings → Registry → Add Registry**: name `ghcr`, URL `ghcr.io`, username `tolakang`,
   password = a GitHub token with **read:packages** (see 4.4).
2. **Projects → Create Project** (e.g. "FrameCraft") → open it → **Create Service → Application**.
3. **Provider: Docker** → image `ghcr.io/tolakang/json-apng-generator:latest`, registry `ghcr` → **Save**.

**Way 2 — build from the GitHub repo (Dokploy compiles it; 5–15 min on 2–4 CPUs)**
1. **Settings → Git → GitHub → Create GitHub App**, follow the prompts, and install the app on the
   `json-apng-generator` repository.
2. **Projects → Create Project** → **Create Service → Application**.
3. **Provider: GitHub** → repository `tolakang/json-apng-generator`, branch `main` → **Save**.
4. **Build Type: Dockerfile**, Docker File `Dockerfile`, Docker Context Path `.` → **Save**.

### 5.3 Settings (both ways)
1. **Environment** tab, paste and **Save**:
   ```
   FRAMECRAFT_TOKEN=<YOUR_ACCESS_TOKEN>
   FRAMECRAFT_MAX_JOBS=2
   FRAMECRAFT_MAX_UPLOAD_MB=200
   FRAMECRAFT_TTL_MIN=60
   ```
   `<YOUR_ACCESS_TOKEN>` is a password you make up; nothing gives it to you. Make a long random one with
   `openssl rand -hex 24` (Mac/Linux terminal) or a password manager, replace the placeholder with it, and
   keep a copy: the web page asks for it the first time you open FrameCraft. Remove the line for no password.
2. **Domains** tab → **Add Domain**: host `framecraft.example.com`, path `/`, **container port `8080`**,
   HTTPS **on**, certificate **Let's Encrypt** → **Create**.
3. **General** tab → **Deploy**. Watch **Logs** until you see
   `FrameCraft 0.1.0 listening on http://0.0.0.0:8080`.
4. Open `https://framecraft.example.com` and enter the token.
5. Optional (Way 2): **Deployments** → turn on auto-deploy, so every push to `main` redeploys.
   (Way 1: redeploy after CI publishes a new image.)

---

## 6. Use it on your phone
Open your server's address (VPS or Dokploy) in the phone's browser:
- **iPhone (Safari):** Share → **Add to Home Screen**.
- **Android (Chrome):** ⋮ menu → **Install app** (or *Add to Home screen*).

It then opens like an app. Encoding still happens on your server, so the phone needs internet.

---

## 7. Updating
| Install | Update |
|---|---|
| Mac / Windows / Linux app | Download the new installer from Releases and install over the old one |
| From source | `git pull && cargo build --release -p framecraft-server`, restart it |
| VPS Docker | `docker pull ghcr.io/tolakang/json-apng-generator:latest && docker rm -f framecraft`, then the `docker run` from 4.4 again |
| VPS systemd | `git pull && cargo build --release -p framecraft-server && sudo install -m755 target/release/framecraft /usr/local/bin/ && sudo systemctl restart framecraft` |
| Dokploy | Way 1: **Deploy** again (pulls `latest`). Way 2: automatic on push, or **Deploy** |

Jobs live in memory, so an update/restart clears results that were not downloaded yet.

---

## 8. Troubleshooting
| Problem | Fix |
|---|---|
| `Address already in use` | Something uses port 8080. Use another: `--addr 127.0.0.1:8090` (or `-p 127.0.0.1:8090:8080` in Docker) |
| Page asks for a token every time | The token is saved per browser; private/incognito windows forget it |
| "Upload too large" / 413 | Raise `FRAMECRAFT_MAX_UPLOAD_MB`, and with nginx also `client_max_body_size` |
| `denied` when pulling `ghcr.io/...` | Run `docker login ghcr.io` with a token that has `read:packages` (repo is private) |
| HTTPS certificate not issued | DNS A record must point at the server and ports 80/443 must be open (Oracle: both places in 4.2) |
| Build fails: `cc`/`link.exe` not found | Install the C compiler: Xcode tools (Mac), VS Build Tools with C++ (Windows), `build-essential` (Linux) |
| Build killed on a small VPS | Out of memory: add swap (4.6) or use the prebuilt image |
| macOS: "can't be opened" / "damaged" | See 1-A step 4 |
| Linux AppImage won't start | Install `libfuse2` / `libfuse2t64` |
| Server running but page blank | Hard-refresh (Ctrl/Cmd+Shift+R); the offline cache may hold an old page |

Logs: `docker logs -f framecraft` · `journalctl -u framecraft -f` · Dokploy **Logs** tab.

More background (all env variables, nginx instead of Caddy, signing, mobile apps): [docs/DEPLOY.md](docs/DEPLOY.md).
