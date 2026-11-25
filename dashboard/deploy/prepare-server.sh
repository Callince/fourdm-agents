#!/usr/bin/env bash
# One-time server preparation for the Apps Dashboard (Ubuntu 24.04, run as root). Safe to re-run.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive

# 4 GB swap: 27 apps + Next.js builds are tight on a 4 GB droplet.
if ! swapon --show | grep -q /swapfile; then
  fallocate -l 4G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

apt-get update -q
apt-get install -y -q python3-venv python3-pip python3-dev build-essential psmisc ufw curl xz-utils caddy

# Node 22 from nodejs.org, checksum-verified (Ubuntu's own nodejs is too old for node:sqlite).
if ! node -v 2>/dev/null | grep -q '^v22\.'; then
  base=https://nodejs.org/dist/latest-v22.x
  sums=$(curl -fsSL "$base/SHASUMS256.txt")
  file=$(grep -oE 'node-v22\.[0-9]+\.[0-9]+-linux-x64\.tar\.xz' <<<"$sums" | head -1)
  cd /tmp && curl -fsSLO "$base/$file"
  grep " $file\$" <<<"$sums" | sha256sum -c -
  tar -xJf "$file" -C /usr/local --strip-components=1 --no-same-owner && rm -f "$file"
fi

id fourdm >/dev/null 2>&1 || adduser --disabled-password --gecos "" fourdm

# Firewall: SSH and web only. The dashboard (4700) and every app port stay private.
ufw allow OpenSSH >/dev/null && ufw allow 80/tcp >/dev/null && ufw allow 443/tcp >/dev/null && ufw --force enable >/dev/null

echo "node $(node -v) · npm $(npm -v) · $(python3 --version) · caddy $(caddy version | cut -d' ' -f1)"
swapon --show --noheadings | awk '{print "swap: "$3}'
ufw status | sed -n '1,8p'
