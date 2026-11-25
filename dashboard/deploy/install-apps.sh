#!/usr/bin/env bash
# Installs each app's Linux dependencies on the server (run as the fourdm user, from anywhere). Safe to re-run.
# Next.js builds are NOT done here: build only after the data folders are in place (see build-next.sh).
set -u
cd /home/fourdm/AIAgents
log(){ echo "[$(date +%T)] $*"; }
fail=0
for a in audience-plus campaign-manager seo-campaign-manager strategy-builder webtester website-factory/tools; do
  # lockfiles written on the Mac miss Linux-only optional packages → fall back to npm install (keeps locked versions)
  log "npm     $a"; (cd "$a" && { npm ci --no-audit --no-fund --loglevel=error 2>/dev/null || npm install --no-audit --no-fund --loglevel=error; }) && log "ok      $a" || { log "FAILED  $a"; fail=1; }
done
for a in aesthetic seoplus seoaudit-plus influencer-plus webtester website-factory campaign-manager seo-campaign-manager strategy-builder; do
  log "venv    $a"; (cd "$a" && python3 -m venv .venv && .venv/bin/pip install -q --disable-pip-version-check -r requirements.txt) && log "ok      $a" || { log "FAILED  $a"; fail=1; }
done
# Website Factory's release gate opens every site in all three engines ("Cross-browser" check) — without
# webkit + firefox every build stays a draft. As root afterwards: playwright install-deps chromium webkit firefox
log "playwright chromium webkit firefox for website-factory"
website-factory/.venv/bin/python -m playwright install chromium webkit firefox && log "ok      playwright" || { log "FAILED  playwright"; fail=1; }
log "DONE (failures: $fail)"
