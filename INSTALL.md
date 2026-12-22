# Install janimate

Step-by-step guides from a fresh machine. Pick the one that fits:

| You want… | Go to |
|---|---|
| An app on your own Mac / Windows / Linux computer | [Mac](#1-mac) · [Windows](#2-windows) · [Linux desktop](#3-linux-desktop) |
| A website your team or phone can use | [VPS with Docker](#4-vps-ubuntu-server) or [Dokploy](#5-dokploy) |
| Just try it on your computer in a browser | "Option B" in the Mac / Windows / Linux sections |

Everything ends at the same place: the janimate page in a browser or app window. Check it works by
opening `http://<address>/healthz`: it should say `ok`.

### The access token (your site's password)
Wherever these guides say `<YOUR_ACCESS_TOKEN>`, put a password **you make up**. Nothing gives it to you;
janimate only checks that the browser sends the same one.
- Make a long random one: `openssl rand -hex 24` in a Mac/Linux terminal, or a password manager on Windows.
- Paste it without the `< >`, e.g. `JANIMATE_TOKEN=3f9a1c7e…`, and keep a copy.
- The first time you open the site, the page asks for it once; each browser remembers it.
- Leave `JANIMATE_TOKEN` out and the site is open to anyone with the link (fine on your own computer,
  not on a public server).
- The desktop apps (Option A) and "run from source" on your own computer need **no** token.
- To change it, edit the value and restart janimate; every browser is asked for the new one.

### Sign-in accounts instead (several people, each with their own password)
Add these three lines to the environment and janimate shows a sign-in page, an account menu (change
password, sign out) and, for admins, a **Users** page to add or remove people:
```
JANIMATE_DATA_DIR=/data
JANIMATE_ADMIN_USER=admin
JANIMATE_ADMIN_PASSWORD=<A_PASSWORD_YOU_MAKE_UP>
```
In Docker/Dokploy also mount a volume at `/data` (Dokploy: **Advanced → Volumes → Add volume**, mount path
`/data`), or the accounts are lost when the container is replaced. The admin password is only used to create
the first admin; change it afterwards from the account menu. You can keep `JANIMATE_TOKEN` for scripts.

- **Other people can ask for an account** with "Create an account" on the sign-in page. They can't sign in
  until an admin presses **Approve** on the Users page (the Users link shows how many are waiting). Add
  `JANIMATE_SIGNUP=0` if only admins should add people.
- **Saved projects** go into the same `/data` folder, separately for each person (500 MB each, change with
  `JANIMATE_PROJECT_QUOTA_MB`). Without a data folder, projects are saved in each browser instead.
- **Generated files are never kept:** they are deleted 1 hour after they're made (`JANIMATE_TTL_MIN`), and
  at once when someone closes or reloads the page without saving. Download what you need.

> Upgrading from **FrameCraft**? Your old `FRAMECRAFT_…` settings keep working. See
> [Renamed from FrameCraft](docs/DEPLOY.md#renamed-from-framecraft) for the volume and systemd notes.

> The repository is **private**. Downloading releases, cloning and pulling the Docker image all need a
> GitHub account with access to `tolakang/json-apng-generator`.

---

## 0. Get the installers built (one time, needed for "Option A" below)

Desktop installers are made by GitHub Actions; nothing is built until you ask once:

- **Quick way (no release):** GitHub → **Actions** → **Desktop installers (Tauri)** → **Run workflow** →
  `main` → **Run**. Wait for the four jobs (about 15–30 minutes), open the finished run and download the
  **installers-…** zip for your system at the bottom of the page (kept 90 days).
- **Release way:** create a version tag, `git tag v0.1.0 && git push origin v0.1.0`. When the jobs finish,
  **Releases** has a **draft** release with the files; click **Edit → Publish release** when you are happy
  (it stays private while the repo is private).

These builds were checked on GitHub Actions on 2026-12-15 (all four jobs pass), but the installers have not
yet been installed on a real Mac or Windows PC.

Files you will see (names may differ slightly):

| File | For |
|---|---|
| `janimate_0.1.0_aarch64.dmg` | Mac with Apple chip (M1/M2/M3/M4) |
| `janimate_0.1.0_x64.dmg` | Mac with Intel chip |
| `janimate_0.1.0_x64-setup.exe` or `…_x64_en-US.msi` | Windows 10/11 (64-bit) |
| `janimate_0.1.0_amd64.deb` | Ubuntu / Debian (64-bit Intel/AMD) |
| `janimate_0.1.0_amd64.AppImage` | Any other 64-bit Linux |

The installers are **not code-signed** yet, so macOS and Windows show a warning the first time. The steps
below say how to get past it.

---

## 1. Mac

### Option A — install the app (recommended)
1. Not sure which chip you have?  → **Apple menu → About This Mac**. "Chip: Apple M…" = Apple chip,
   "Processor: Intel" = Intel.
2. Download the matching `.dmg` from the release (section 0).
3. Double-click the `.dmg`, drag **janimate** onto **Applications**, eject the disk image.
4. First launch (unsigned app):
   - Open **Applications**, double-click janimate. macOS says it cannot verify the developer → click **Done**.
   - Open **System Settings → Privacy & Security**, scroll down to *"janimate was blocked…"* → **Open Anyway**
     → enter your password → **Open**.
   - If macOS instead says the app **"is damaged"**, run this once in Terminal, then open it again:
     ```bash
     xattr -dr com.apple.quarantine /Applications/janimate.app
     ```
5. The window opens with the janimate UI. Everything runs on your Mac; nothing is uploaded anywhere.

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
   cargo build --release -p janimate-server
   ./target/release/janimate serve --addr 127.0.0.1:8080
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
1. Download `janimate_…_x64-setup.exe` (or the `.msi`) from the release (section 0).
2. Double-click it. Windows SmartScreen says *"Windows protected your PC"* → **More info → Run anyway**.
3. Follow the installer (Next → Install). It installs Microsoft Edge WebView2 if it is missing
   (Windows 10/11 usually have it already).
4. Start **janimate** from the Start menu.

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
   cargo build --release -p janimate-server
   .\target\release\janimate.exe serve --addr 127.0.0.1:8080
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
  sudo apt install ./janimate_0.1.0_amd64.deb
  ```
  Then start **janimate** from your app menu.
- **Any distro** (`.AppImage`):
  ```bash
  chmod +x janimate_0.1.0_amd64.AppImage
  ./janimate_0.1.0_amd64.AppImage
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
cargo build --release -p janimate-server
./target/release/janimate serve --addr 127.0.0.1:8080
```
Open <http://127.0.0.1:8080>. (Fedora: `sudo dnf install gcc make pkgconf-pkg-config git` instead of the apt line.)

---

## 4. VPS (Ubuntu server)

Gives you a public HTTPS address like `https://janimate.example.com` that works from any phone or computer.
Tested image: Ubuntu 22.04/24.04, x86-64 or ARM64 (Oracle Cloud Ampere). 1 vCPU / 2 GB RAM is enough to run it.

### 4.1 Before you start
1. A server with a public IP, and SSH access: `ssh ubuntu@<server-ip>` (Oracle) or `ssh root@<server-ip>`.
2. A domain or sub-domain. At your DNS provider add an **A record**: `janimate` → `<server-ip>`.
   Check it with `ping janimate.example.com` (may take a few minutes).
3. Make up your access token (see [The access token](#the-access-token-your-sites-password)):
   run `openssl rand -hex 24` and keep the output.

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

### 4.4 Start janimate (prebuilt image, amd64 or arm64)
1. Because the repo is private, log in to GitHub's registry once. Create a token at
   GitHub → **Settings → Developer settings → Personal access tokens → Tokens (classic)** with only
   **read:packages**, then:
   ```bash
   echo <YOUR_GITHUB_TOKEN> | docker login ghcr.io -u tolakang --password-stdin
   ```
2. Run it (replace the token with the one from 4.1):
   ```bash
   docker run -d --name janimate --restart unless-stopped \
     -p 127.0.0.1:8080:8080 \
     -e JANIMATE_TOKEN=<YOUR_ACCESS_TOKEN> \
     -e JANIMATE_MAX_JOBS=2 -e JANIMATE_MAX_UPLOAD_MB=200 \
     ghcr.io/tolakang/json-apng-generator:latest
   curl http://127.0.0.1:8080/healthz     # → ok
   ```
   (`127.0.0.1:8080` keeps it private to the server; Caddy will publish it with HTTPS.)

   With sign-in accounts instead (see [above](#sign-in-accounts-instead-several-people-each-with-their-own-password)),
   add a volume and three settings:
   ```bash
   docker run -d --name janimate --restart unless-stopped \
     -p 127.0.0.1:8080:8080 -v janimate-data:/data \
     -e JANIMATE_DATA_DIR=/data -e JANIMATE_ADMIN_USER=admin \
     -e JANIMATE_ADMIN_PASSWORD=<A_PASSWORD_YOU_MAKE_UP> \
     ghcr.io/tolakang/json-apng-generator:latest
   ```

### 4.5 Add HTTPS with Caddy
```bash
sudo apt install -y debian-keyring debian-archive-keyring apt-transport-https curl
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo apt update && sudo apt install -y caddy
```
Edit `/etc/caddy/Caddyfile` (`sudo nano /etc/caddy/Caddyfile`), replace everything with the contents of
[`deploy/Caddyfile`](deploy/Caddyfile) and change `janimate.example.com` to your domain. Then:
```bash
sudo systemctl reload caddy
```
Open `https://janimate.example.com`, enter the access token when the page asks. Done.

### 4.6 Without Docker (binary + systemd) — alternative to 4.3–4.4
```bash
sudo apt install -y build-essential pkg-config git curl fonts-dejavu-core
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y && source "$HOME/.cargo/env"
git clone https://github.com/tolakang/json-apng-generator.git && cd json-apng-generator
cargo build --release -p janimate-server          # needs ~2 GB RAM; on 1 GB servers add swap first
sudo install -m755 target/release/janimate /usr/local/bin/
sudo useradd --system --no-create-home janimate
sudo cp deploy/janimate.service /etc/systemd/system/
echo "JANIMATE_TOKEN=<YOUR_ACCESS_TOKEN>" | sudo tee /etc/janimate.env && sudo chmod 600 /etc/janimate.env
sudo sed -i 's|^# EnvironmentFile=|EnvironmentFile=|' /etc/systemd/system/janimate.service
sudo systemctl daemon-reload && sudo systemctl enable --now janimate
curl http://127.0.0.1:8080/healthz
```
Then do 4.5. Adding swap on a 1 GB server:
`sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile`.

---

## 5. Dokploy

Dokploy is a panel on your own server that runs janimate for you, with HTTPS. It works on x86-64 and ARM64 (Oracle Cloud).

**How to use this page:** go from top to bottom. Every grey box is one thing to copy: press the copy button in its corner and
paste it into the field named above it. Replace only the parts in `< >`, and drop the `< >` too. Field names are
those of Dokploy 0.31.13; other versions can differ a little.

| Step | What you do | Needed? |
|---|---|---|
| [5.1](#51-install-dokploy-skip-if-you-already-have-it) | Install Dokploy | Once per server |
| [5.2](#52-choose-how-dokploy-gets-janimate) | Tell Dokploy where janimate comes from | Yes |
| [5.3](#53-settings-both-ways) | Password, storage, domain, first deploy | Yes |
| [5.4](#54-watch-paths-way-2-only) | Rebuild only when the app changes | Way 2 only, recommended |
| [5.5](#55-swarm-settings-both-ways) | Update without taking the site offline | Recommended |

### 5.1 Install Dokploy (skip if you already have it)
1. Use a fresh Ubuntu server with at least 2 GB RAM and ports **80, 443 and 3000** open (see 4.2, add 3000).
2. On the server, run:
   ```bash
   curl -sSL https://dokploy.com/install.sh | sudo sh
   ```
3. Open `http://<server-ip>:3000` and create the admin account.
4. Point your domain's **A record** at the server (see 4.1).

### 5.2 Choose how Dokploy gets janimate
First, in Dokploy: **Projects → Create Project** (call it `janimate`) → open it → **Create Service → Application**. Then pick **one** way:

| | Way 1: ready-made image | Way 2: build from GitHub |
|---|---|---|
| Best for | Small or ARM servers | Automatic updates after each push |
| Time per deploy | Only the download | 5–15 min on 2–4 CPUs |
| Updates | You press **Deploy** | By itself |

#### Way 1: ready-made image
**General** tab → **Provider: Docker**. Fill in, then **Save**:

**Docker Image**
```
ghcr.io/tolakang/json-apng-generator:latest
```
**Registry URL**
```
ghcr.io
```
**Username**
```
tolakang
```
**Password:** a GitHub token with **read:packages** ([how to make one](#44-start-janimate-prebuilt-image-amd64-or-arm64)).

#### Way 2: build from GitHub
1. Once: **Settings → Git → GitHub → Create GitHub App**, follow the prompts, and install it on the `json-apng-generator` repository.
2. **General** tab → **Provider: GitHub** → repository `json-apng-generator`, branch `main` → **Save**.
3. **Build Type: Dockerfile**. Fill in, then **Save**:

   **Docker File**
   ```
   Dockerfile
   ```
   **Docker Context Path**
   ```
   .
   ```

### 5.3 Settings (both ways)

#### Step 1: password
**Environment** tab. Paste **one** of these two boxes, change the part in `< >`, then **Save**.

*One shared password for the site* (make one up, or use the output of `openssl rand -hex 24`):
```
JANIMATE_TOKEN=<YOUR_ACCESS_TOKEN>
JANIMATE_MAX_JOBS=2
JANIMATE_MAX_UPLOAD_MB=200
JANIMATE_TTL_MIN=60
```

*Or a sign-in account for each person* (also needs step 2):
```
JANIMATE_DATA_DIR=/data
JANIMATE_ADMIN_USER=admin
JANIMATE_ADMIN_PASSWORD=<A_PASSWORD_YOU_MAKE_UP>
JANIMATE_MAX_JOBS=2
JANIMATE_MAX_UPLOAD_MB=200
JANIMATE_TTL_MIN=60
```

#### Step 2: storage (only for sign-in accounts)
**Do not skip this:** without it, accounts, saved projects and branding are lost at every deploy. If you already have a volume at
`/data`, keep it and skip this step. Already using janimate without a volume? First follow [Keep your data](#keep-your-data).

**Advanced** tab → **Volumes** → **Add Volume** → **Volume Mount**. Fill in, then press **Create**:

**Volume Name**
```
janimate-data
```
**Mount Path (In the container)**
```
/data
```

#### Step 3: domain
**Domains** tab → **Add Domain**. Fill in, then save:

| Field | Value |
|---|---|
| Host | your domain, e.g. `janimate.example.com` |
| Path | `/` |
| Container Port | `8080` |
| HTTPS | on |
| Certificate Provider | **Let's Encrypt** |

#### Step 4: deploy
1. **General** tab → **Deploy**.
2. Open **Logs** and wait for `listening on http://0.0.0.0:8080`.
3. Open your domain and enter the password, or sign in as `admin`.

Later updates: with Way 1, press **Deploy** when a new image is ready. With Way 2, keep **Auto Deploy** on (**General** tab) and pushes
to `main` deploy by themselves.

#### Keep your data
Only if janimate already ran without a volume at `/data` (admins then see a yellow warning at the top of the page). **Do this before the
next deploy**, because Docker deletes older copies over time.

1. On the server, list the copies that are still there. This only reads:
   ```bash
   sudo sh -c 'for d in /var/lib/docker/volumes/*/_data; do [ -f $d/users.json ] && echo "$(find $d/projects -name project.json 2>/dev/null | wc -l) projects, $(grep -c username $d/users.json) accounts, $(date -r $d/users.json "+%F %H:%M"), $d"; done'
   ```
2. Pick the line with your projects and accounts, and copy it. Replace `<PATH>` with the path at the end of that line:
   ```bash
   sudo docker volume create janimate-data
   sudo cp -a <PATH>/. /var/lib/docker/volumes/janimate-data/_data/
   ```
3. In Dokploy, add the volume as in [step 2](#step-2-storage-only-for-sign-in-accounts), then **Deploy**.

### 5.4 Watch paths (Way 2 only)
These make Dokploy rebuild only when the app itself changes, not after a README edit. That matters because each deploy signs
people out and clears files they have not downloaded yet.

**General** tab → **Provider: GitHub** → **Watch Paths**. The field takes **one line at a time**: copy a box, paste, press **Enter**,
then do the next one. After all seven, press **Save**.

```
crates/**
```
```
!crates/*/tests/**
```
```
web/**
```
```
Cargo.toml
```
```
Cargo.lock
```
```
Dockerfile
```
```
.dockerignore
```

The second line starts with `!`, which means "ignore these". The **Deploy** button always works, whatever changed.

### 5.5 Swarm settings (both ways)
With these, Dokploy starts the new version next to the old one, switches over once the new one answers, and goes back to the
old one if it does not start.

**Advanced** tab → **Cluster Settings**. Set **Replicas** to `1` and **Save**. Then open **Swarm Settings** and fill in the four pages
below, in the order you see the fields on screen. Save each page.

> **Times are in nanoseconds**, so the numbers are long: `15000000000` is 15 seconds. Paste them as they are. Typing `15` makes the
> deploy fail with *"Interval in HealthConfig cannot be less than 1ms"*.
> Only if a field shows a small **s** instead of "(nanoseconds)", type seconds: drop the last nine zeros.

#### Page 1 of 4: Health Check
**Test Commands:** press **Add Command** once and paste this whole line into that one row:
```
["CMD","janimate","health","--addr","127.0.0.1:8080"]
```
If the text there does not mention "paste a JSON array", your Dokploy is older. Then use five rows instead, one word in each:
`CMD`, `janimate`, `health`, `--addr`, `127.0.0.1:8080`.

**Interval (nanoseconds)**
```
15000000000
```
**Timeout (nanoseconds)**
```
10000000000
```
**Start Period (nanoseconds)**
```
10000000000
```
**Retries**
```
5
```

#### Page 2 of 4: Update Config
**Parallelism**
```
1
```
**Delay (nanoseconds)**
```
0
```
**Failure Action:** choose **Rollback**

**Monitor (nanoseconds)**
```
30000000000
```
**Max Failure Ratio**
```
0
```
**Order:** choose **Start First**

#### Page 3 of 4: Rollback Config
The same as page 2, except **Failure Action**.

**Parallelism**
```
1
```
**Delay (nanoseconds)**
```
0
```
**Failure Action:** choose **Pause**

**Monitor (nanoseconds)**
```
30000000000
```
**Max Failure Ratio**
```
0
```
**Order:** choose **Start First**

#### Page 4 of 4: Stop Grace Period
**Stop Grace Period (nanoseconds)**
```
30000000000
```

Leave every other page empty. Now press **Deploy** once (**General** tab) to apply it all.

**Deploy failed after "Docker build completed"?** The build is fine and one of these settings was refused. Compare the numbers
with the boxes above, or press **Clear** and save on the page the message names, then deploy again.

**Good to know**
- **Keep Replicas at 1.** Sign-ins and running exports live in the memory of one container. With two, people would be signed
  out and lose exports at random.
- **An update still signs everyone out** and clears files that were not downloaded. The site stays online, and downloads
  already running get up to 30 seconds to finish.
- **Leave free memory for a second copy**, because two run for a short time. If you set a memory reservation the server can't fit
  twice, the new version cannot start.
- **Use Domains, not Ports.** A port published in *host* mode can't be used by the old and new copy at once, so the
  update would get stuck.
- **The health check is patient on purpose** (about 75 seconds of no answer). Swarm replaces an unhealthy container, and a big
  export can keep every CPU busy.

The same values as files: [`watch-paths.txt`](deploy/dokploy/watch-paths.txt) and [`swarm.json`](deploy/dokploy/swarm.json).

---

## 6. Use it on your phone
Open your server's address (VPS or Dokploy) in the phone's browser:
- **iPhone (Safari):** Share → **Add to Home Screen**.
- **Android (Chrome):** ⋮ menu → **Install app** (or *Add to Home screen*).

It then opens like an app. Encoding still happens on your server, so the phone needs internet.

**Android app (test build):** GitHub → **Actions** → **Mobile apps** → **Run workflow**, then download the
**android** zip from the finished run. Inside, `apk/universal/release/janimate-test-signed.apk` is the one
to install: copy it to the phone, open it, and allow installs from this source when Android asks. It is
signed with a throwaway test key (fine for trying it, not for the Play Store) and has not been tried on a
real phone yet. The `-unsigned.apk` and the `.aab` are for signing with your own key (see docs/DEPLOY.md). An iPhone app needs an Apple Developer account
(see [docs/DEPLOY.md](docs/DEPLOY.md#5-mobile-apps-tauri-2-android--ios)).

---

## 7. Updating
| Install | Update |
|---|---|
| Mac / Windows / Linux app | Download the new installer from Releases and install over the old one |
| From source | `git pull && cargo build --release -p janimate-server`, restart it |
| VPS Docker | `docker pull ghcr.io/tolakang/json-apng-generator:latest && docker rm -f janimate`, then the `docker run` from 4.4 again |
| VPS systemd | `git pull && cargo build --release -p janimate-server && sudo install -m755 target/release/janimate /usr/local/bin/ && sudo systemctl restart janimate` |
| Dokploy | Way 1: **Deploy** again (pulls `latest`). Way 2: automatic when a push changes a [watch path](#54-watch-paths-way-2-only), or **Deploy** |

Generated files live in memory, so an update/restart clears files that were not downloaded yet, and signs
everyone out. Accounts and saved projects in the data folder are kept.

---

## 8. Troubleshooting
| Problem | Fix |
|---|---|
| `Address already in use` | Something uses port 8080. Use another: `--addr 127.0.0.1:8090` (or `-p 127.0.0.1:8090:8080` in Docker) |
| Page asks for a token every time | The token is saved per browser; private/incognito windows forget it |
| Token is refused | It must match `JANIMATE_TOKEN` exactly (no `< >`, no spaces). After changing it, restart/redeploy janimate |
| "These frames are … this server accepts up to … MB" | One card is over `JANIMATE_MAX_UPLOAD_MB`: remove frames, split them across cards, or raise the limit |
| "Upload too large" / 413 | Raise `JANIMATE_MAX_UPLOAD_MB`, and with nginx also `client_max_body_size` |
| `denied` when pulling `ghcr.io/...` | Run `docker login ghcr.io` with a token that has `read:packages` (repo is private) |
| HTTPS certificate not issued | DNS A record must point at the server and ports 80/443 must be open (Oracle: both places in 4.2) |
| Build fails: `cc`/`link.exe` not found | Install the C compiler: Xcode tools (Mac), VS Build Tools with C++ (Windows), `build-essential` (Linux) |
| Build killed on a small VPS | Out of memory: add swap (4.6) or use the prebuilt image |
| macOS: "can't be opened" / "damaged" | See 1-A step 4 |
| Linux AppImage won't start | Install `libfuse2` / `libfuse2t64` |
| "Your account is waiting for an admin to approve it" | An admin opens **Users** and presses **Approve** |
| "Not enough space: saved projects may use … MB" | Delete old projects under **Saved projects**, or raise `JANIMATE_PROJECT_QUOTA_MB` |
| Generated files are gone | They are deleted 1 hour after they're made and when the page is closed without saving. Generate again, or save the project to keep frames and settings |
| Everyone was signed out | The server restarted (sessions are kept in memory). Sign in again |
| Forgot the only admin password | On the server: `JANIMATE_DATA_DIR=/data janimate user passwd admin` (Docker: `docker exec -it janimate janimate user passwd admin`) |
| Server running but page blank | Hard-refresh (Ctrl/Cmd+Shift+R); the offline cache may hold an old page |

Logs: `docker logs -f janimate` · `journalctl -u janimate -f` · Dokploy **Logs** tab.

More background (all env variables, nginx instead of Caddy, signing, mobile apps): [docs/DEPLOY.md](docs/DEPLOY.md).
