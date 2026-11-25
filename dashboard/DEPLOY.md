# Apps Dashboard on DigitalOcean

Live at **https://agent.fourdm.services** (droplet `139.59.30.1`, Ubuntu 24.04, user `fourdm`, code in
`/home/fourdm/AIAgents`).

| Address | What |
|---|---|
| `https://agent.fourdm.services` | the dashboard (Google sign-in, departments, Admin) |
| `https://<app-key>.agent.fourdm.services` | each app, e.g. `https://seoplus.agent.fourdm.services` |

The dashboard is the **only way in**: every request to an app passes through it, and it checks the person's
Google sign-in and department before forwarding to the app on `127.0.0.1`. The firewall (ufw) opens only
22/80/443, so the apps' own ports (4700–5090) can't be reached from outside. Caddy handles HTTPS and gets a
certificate for the dashboard and each real app subdomain (it asks the dashboard first).

## What has to exist outside the server

- **DNS** for `fourdm.services`: `A agent → 139.59.30.1` and `A *.agent → 139.59.30.1`.
- **Google sign-in client** (Google Cloud Console → Google Auth Platform → Clients → *Apps Dashboard*) with the
  redirect URIs `https://agent.fourdm.services/auth/google/callback` and `http://localhost:4700/auth/google/callback`.

## How it was set up (repeatable)

1. `deploy/prepare-server.sh` (as root): 4 GB swap, Node 22 from nodejs.org (checksum-verified, in
   `/usr/local/bin`), Python 3.12, Caddy, user `fourdm`, ufw (SSH + web only).
2. Upload from the Windows PC: snapshot `C:\AIAgents` with the apps **stopped** (databases must not be copied
   live), leaving out `node_modules`, `.venv*`, `.next*`, `.git`, macOS `._*` files, `rail-copilot`, `tvplan`; then
   stream it: `tar -cf - AIAgents | gzip -1 | ssh root@139.59.30.1 'tar -xzf - -C /home/fourdm'`.
3. `deploy/install-apps.sh` (as fourdm): Node packages for the Next.js apps, WebTester+ and Website Factory's
   tools; a `.venv` per Python app; Playwright's Chromium. Then, as root, Chrome's system libraries:
   `/home/fourdm/AIAgents/website-factory/.venv/bin/python -m playwright install-deps chromium`.
4. Build the four Next.js apps **after** their `data/` folders are in place (as fourdm):
   `cd <app> && NODE_ENV=production node node_modules/next/dist/bin/next build`.
5. `dashboard/.env`: `DASHBOARD_PUBLIC_URL=https://agent.fourdm.services` (plus the Google client and
   `ADMIN_EMAILS`); every `.env` is `chmod 600`.
6. `deploy/fourdm-dashboard.service` → `/etc/systemd/system/`, `deploy/Caddyfile` → `/etc/caddy/Caddyfile`, then
   `systemctl enable --now fourdm-dashboard && systemctl reload caddy`.

The droplet has 2 vCPU / 4 GB RAM plus 4 GB swap. If apps feel slow under load, resize it to 8 GB in the
DigitalOcean panel (no reinstall needed). Turn on droplet backups: the apps' databases live in `<app>/data/`.

## Updating the server from GitHub

The server's `/home/fourdm/AIAgents` is a checkout of the private repo `Callince/fourdm-agents` (branch `main`),
pulled with a **read-only deploy key** (`/home/fourdm/.ssh/fourdm-agents-deploy`; GitHub → repo → Settings →
Deploy keys). To ship a change:

1. On the PC: `cd C:\AIAgents; git add -A; git commit -m "what changed"; git push`
2. On the server: `ssh root@139.59.30.1 /home/fourdm/AIAgents/dashboard/deploy/update.sh`

`update.sh` pulls, then reinstalls packages / rebuilds / restarts **only the apps whose files changed** (and the
dashboard only if its code changed — that leaves the apps running). If it says the systemd unit or Caddyfile
changed, it prints the one-line command to install them.

Never edit code directly on the server: `git pull` refuses to overwrite local changes. Data, `.env` files and
installed packages are outside git, so updates never touch them.

## Day to day (ssh root@139.59.30.1)

- **Status / logs:** `systemctl status fourdm-dashboard`, `journalctl -u fourdm-dashboard -f`; each app's log via the
  📜 button on its card (admins) or `/home/fourdm/AIAgents/<app>/data/service.log`.
- **Change a key:** edit `/home/fourdm/AIAgents/.env` (or the app's own `.env`), then Stop + Start the app's card.
- **Locked out:** `sudo -u fourdm /usr/local/bin/node /home/fourdm/AIAgents/dashboard/server.js --login-link you@fourdm.com`
  prints a one-time sign-in link (10 minutes).
- **Restart the dashboard only** (after updating it): `systemctl restart fourdm-dashboard` — the apps keep running.
- **Restart every app as well:** `systemctl stop fourdm-dashboard && pkill -u fourdm -f 'server.js|next-server|uvicorn'; systemctl start fourdm-dashboard`
  (or Stop + Start a single app from its card on the dashboard).
- **Update code:** upload the changed app folder, rebuild if it's a Next.js app, then restart as above.
- **Added a new app?** Caddy fetches each subdomain's HTTPS certificate on its first visit, which makes that one
  visit wait 6–11 s. Fetch it straight away instead: `curl -s -o /dev/null https://<new-app-key>.agent.fourdm.services/`.
  (All 27 current apps already have theirs; renewals happen in the background.)

## Known follow-ups

- Some apps have their own "Connect Google / Meta / YouTube" buttons whose OAuth redirect addresses assume
  `http://localhost:<port>`. On the server those become `https://<app-key>.agent.fourdm.services/...` and must be
  added in the provider's console (Google Cloud, Meta for Developers) before those connections work there.
- No automatic restart of a single crashed app (the dashboard brings it back the next time someone opens it).
- The server and the Windows PC now hold separate copies of the data; whatever is done on one does not appear
  on the other.
