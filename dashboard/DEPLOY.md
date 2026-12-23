# Apps Dashboard on DigitalOcean

Live at **https://agent.fourdm.services** (droplet `139.59.30.1`, Ubuntu 24.04, 4 vCPU / 8 GB RAM plus swap, code in
`/home/fourdm/AIAgents`). Every app, the dashboard included, runs as its own container on **k3s** (Kubernetes): one
Deployment per app in the namespace `fourdm`. Until 2026-12-04 they ran as plain processes under the systemd unit
`fourdm-dashboard`; that unit is now disabled (see [Old systemd scripts](#old-systemd-scripts-dont-run-them)).

| Address | What |
|---|---|
| `https://agent.fourdm.services` | the dashboard (Google sign-in, departments, Admin) |
| `https://<app-key>.agent.fourdm.services` | each app, e.g. `https://seoplus.agent.fourdm.services` |

The dashboard is the **only way in**: every request to an app passes through it, and it checks the person's
Google sign-in and department before forwarding to the app on `127.0.0.1`. Every pod uses the host's network
(`hostNetwork: true`), so each app still listens on `127.0.0.1:<port>` and the gateway needed no change. The
firewall (ufw) opens only 22/80/443, so the apps' own ports (4700–5090) can't be reached from outside. Caddy (on the
host, not in k3s) handles HTTPS and gets a certificate for the dashboard and each real app subdomain (it asks the
dashboard first).

## What has to exist outside the server

- **DNS** for `fourdm.services`: `A agent → 139.59.30.1` and `A *.agent → 139.59.30.1`.
- **Google sign-in client** (Google Cloud Console → Google Auth Platform → Clients → *Apps Dashboard*) with the
  redirect URIs `https://agent.fourdm.services/auth/google/callback` and `http://localhost:4700/auth/google/callback`.

## How it is put together

- **Images.** `docker/build-all.sh <app-folder>` builds one image per app, named `fourdm-<key>`, from that app's
  git-tracked files *as they are on the server's disk* (uncommitted edits there go in too) plus one of the
  `docker/Dockerfile.*` templates: `bare` (Node-only apps and the dashboard), `py-chrome`, `node-py-chrome`, `next`
  (Audience+), `next-py-chrome` (the three campaign apps, Brand Measurement Manager, Performance Audit Manager and Content
  Generation Manager: Next.js build, Python venv, Chrome) and
  `fastapi-playwright` (Website Factory). Nothing is pushed to a registry: k3s runs with Docker as its runtime
  (`k3s server --docker --disable=traefik --disable=servicelb`), so pods use the local images
  (`imagePullPolicy: Never`).
- **Deployments.** `docker/k8s-gen.sh [key …]` writes `docker/k8s/<key>.yaml`: a Secret `<key>-env` (the root
  `.env` with the app's own `.env` on top) and a Deployment (one replica, `Recreate`, host network, `<app>/data`
  mounted at `/app/data`). **These files hold every key in the `.env` files: never commit them or copy them off
  the server.**
- **Data** stays on the host in `/home/fourdm/AIAgents/<app>/data`, mounted into the pod, so rebuilding or
  replacing a pod never touches it. Turn on droplet backups: that's where the apps' databases live.
- **Key vs folder.** Commands take the app's *folder* (`build-all.sh`) or its *key* (`k8s-gen.sh`, `kubectl`).
  They are the same except: `social-team-FinalApplication` → `social-team-final`, `narrative_modernDesign` →
  `narrative-modern`, `seoaudit-plus` → `seoaudit`, `influencer-plus` → `influencerplus`,
  `audience-plus` → `audienceplus`.

## Updating the server from GitHub

The server's `/home/fourdm/AIAgents` is a checkout of the private repo `Callince/fourdm-agents` (branch `main`),
pulled with a **read-only deploy key** (`/home/fourdm/.ssh/fourdm-agents-deploy`; GitHub → repo → Settings →
Deploy keys). To ship a change:

1. On the PC: commit and `git push`.
2. On the server (`ssh root@139.59.30.1`), for each app whose files changed:

```bash
cd /home/fourdm/AIAgents
sudo -u fourdm -H git pull --ff-only
git diff --stat ORIG_HEAD HEAD                       # which apps changed
docker/build-all.sh --restart <app-folder> …         # per app: keep :previous, build, swap the pod (a few seconds down)
```

`--restart` goes live with each app as soon as its own image is built, and stops at the first app that fails to
build or come back. Don't build several apps first and restart them afterwards: past 85% disk the kubelet deletes
images no container is using, which includes a new image waiting for its restart (and any `:previous`).

A Next.js + Python image takes a while to build (SEO Campaign Manager: about 7 minutes); its log is in
`/tmp/build-<key>.log`. Run long builds as a job of their own, so a dropped SSH connection can't kill them
(`HOME` is needed: without it git can't see root's `safe.directory` and refuses fourdm's checkout):
`systemd-run --unit=build-<key> --setenv=HOME=/root --working-directory=/home/fourdm/AIAgents /bin/bash docker/build-all.sh --restart <app-folder>`,
then `journalctl -u build-<key> -f` to follow. The dashboard is updated the same way (`dashboard` / `dashboard`); the apps keep running while it restarts.

- **Roll back:** `docker tag fourdm-<key>:previous fourdm-<key>:latest && kubectl rollout restart deployment/<key> -n fourdm`
- **Disk:** images are up to 5 GB each. `docker image prune -f` removes the untagged leftovers of old builds (it
  never touches `:latest` or `:previous`).
- Before a risky change, `docker/smoke-test-all.sh` starts each image briefly on its port + 10000 and checks it answers.

Never edit code directly on the server: `git pull` refuses to overwrite local changes. Data, `.env` files and the
images are outside git, so a pull never touches them.

## Day to day (ssh root@139.59.30.1)

- **Status:** `kubectl get pods -n fourdm` (every app `1/1 Running`). A crashed app is restarted by Kubernetes.
- **Logs:** `kubectl logs -n fourdm deploy/<key> -f` (`--previous` for the run before a crash). The old
  `<app>/data/service.log` files stopped at the move to k3s.
- **Restart one app:** `kubectl rollout restart deployment/<key> -n fourdm`. Every app:
  `kubectl rollout restart deployment -n fourdm`.
- **Change a key:** edit `/home/fourdm/AIAgents/.env` (or the app's own `.env`), then regenerate its Secret, which
  is a copy taken when it's generated, so a restart alone won't pick the change up:
  `docker/k8s-gen.sh <key> && kubectl apply -f docker/k8s/<key>.yaml && kubectl rollout restart deployment/<key> -n fourdm`.
  A key in the root `.env` reaches every app: `docker/k8s-gen.sh && kubectl apply -f docker/k8s/ && kubectl rollout restart deployment -n fourdm`.
- **Locked out:** `kubectl exec -n fourdm deploy/dashboard -- node server.js --login-link you@fourdm.com` prints a
  one-time sign-in link (10 minutes).
- The cards' **Start / Stop / 📜 log / terminal** buttons were written for plain processes. The dashboard's pod
  can't see the other pods, so under k3s they do nothing useful; use the commands above.

## Adding a new app

1. In the repo: add it to `APPS` in `dashboard/server.js` (and to `DEFAULT_ACCESS` in `dashboard/auth.js` if a
   department should get it); map its folder to a template in `TEMPLATE` in `docker/build-all.sh` (plus `KEY` if
   the folder isn't a clean lowercase key); add `key → port` to `PORT` in `docker/k8s-gen.sh` (plus `DIR` if the
   folder differs from the key). Commit and push.
2. On the server, after pulling:
   `docker/build-all.sh <app-folder> && docker/k8s-gen.sh <key> && kubectl apply -f docker/k8s/<key>.yaml`, then
   rebuild and restart the dashboard (above) so it lists the app.
3. Caddy fetches each subdomain's HTTPS certificate on its first visit, which makes that visit wait 6–11 s. Fetch
   it straight away instead: `curl -s -o /dev/null https://<new-app-key>.agent.fourdm.services/`.

## Setting up a new server

1. `dashboard/deploy/prepare-server.sh` (as root): swap, Node 22 from nodejs.org (checksum-verified, in
   `/usr/local/bin`), Python 3.12, Caddy, user `fourdm`, ufw (SSH + web only).
2. Docker Engine, then k3s using it: `k3s server --docker --disable=traefik --disable=servicelb` (Caddy does the
   ingress, and host networking needs no load balancer).
3. Clone the repo into `/home/fourdm/AIAgents` as `fourdm` with the deploy key. Copy in each app's `data/` (taken
   with the apps **stopped**: databases must not be copied live) and the `.env` files (`chmod 600`).
   `dashboard/.env` holds `DASHBOARD_PUBLIC_URL=https://agent.fourdm.services`, the Google client and `ADMIN_EMAILS`.
4. As root in `/home/fourdm/AIAgents`: `git config --global --add safe.directory /home/fourdm/AIAgents` (root reads
   fourdm's checkout), `kubectl create namespace fourdm`, `docker/build-all.sh` (every app),
   `docker/k8s-gen.sh` (every app), `kubectl apply -f docker/k8s/`.
5. `dashboard/deploy/Caddyfile` → `/etc/caddy/Caddyfile`, then `systemctl reload caddy`.

## Old systemd scripts: don't run them

`dashboard/deploy/update.sh`, `install-apps.sh`, `build-next.sh` and `fourdm-dashboard.service` belong to the
setup before k3s. **`update.sh` in particular ends with `systemctl restart fourdm-dashboard`**, which would start
the old dashboard beside the dashboard pod, and the two would fight over port 4700. `prepare-server.sh` and the
`Caddyfile` are still in use. `docker-compose.yml` describes the same containers for plain Docker Compose; it isn't
used on the server.

## Known follow-ups

- Some apps have their own "Connect Google / Meta / YouTube" buttons whose OAuth redirect addresses assume
  `http://localhost:<port>`. On the server those become `https://<app-key>.agent.fourdm.services/...` and must be
  added in the provider's console (Google Cloud, Meta for Developers) before those connections work there.
- The dashboard cards' Start / Stop / log buttons don't reach the pods (see Day to day).
- The server and the Windows PC hold separate copies of the data; whatever is done on one does not appear on the other.
