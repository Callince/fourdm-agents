#!/usr/bin/env bash
# Production builds of the four Next.js apps (run as fourdm, after their data/ folders are in place).
cd /home/fourdm/AIAgents
for a in audience-plus campaign-manager seo-campaign-manager strategy-builder; do
  echo "[$(date +%T)] build $a"
  (cd "$a" && NODE_ENV=production node node_modules/next/dist/bin/next build > data/build-linux.log 2>&1) && echo "[$(date +%T)] ok $a" || echo "[$(date +%T)] FAILED $a (see $a/data/build-linux.log)"
done
echo "[$(date +%T)] DONE"
