#!/usr/bin/env bash
# Builds one small image per app, each from exactly that app's own git-tracked files — never from the
# raw directory on disk, which (on this box) already holds node_modules/.venv/.next and real client
# data/ from the live systemd install. That raw-directory approach is what blew up a monolithic
# build's context past 8GB earlier; this sidesteps it entirely, the same way the monolith's own fix did.
#
# Run from the repo root: docker/build-all.sh [app ...]   (no args = build every app)
set -euo pipefail
cd "$(dirname "$0")/.."

declare -A TEMPLATE=(
  [seo-avatar]=bare [brain]=bare [social-team]=bare [social-team-open]=bare
  [social-team-FinalApplication]=bare [performance-team]=bare [seo-team]=bare
  [content-team]=bare [strategy-team]=bare [hireai]=bare [seo-audit]=bare
  [rplus]=bare [qplus]=bare [perfaudit]=bare [narrative]=bare
  [narrative_modernDesign]=bare [tvgrab]=bare [dashboard]=bare
  [aesthetic]=py-chrome [seoplus]=py-chrome [seoaudit-plus]=py-chrome [influencer-plus]=py-chrome
  [webtester]=node-py-chrome
  [audience-plus]=next
  [campaign-manager]=next-py-chrome [seo-campaign-manager]=next-py-chrome [strategy-builder]=next-py-chrome
  [website-factory]=fastapi-playwright
)

# Only apps whose directory name doesn't already make a clean image tag (docker tags must be lowercase).
declare -A KEY=(
  [social-team-FinalApplication]=social-team-final
  [narrative_modernDesign]=narrative-modern
  [seoaudit-plus]=seoaudit
  [influencer-plus]=influencerplus
  [audience-plus]=audienceplus
)

apps=("${!TEMPLATE[@]}")
[ "$#" -gt 0 ] && apps=("$@")

for app in "${apps[@]}"; do
  tpl="${TEMPLATE[$app]:-}"
  if [ -z "$tpl" ]; then echo "skip $app: no template mapped"; continue; fi
  key="${KEY[$app]:-$app}"
  image="fourdm-${key,,}"
  echo "[$(date +%T)] building $image  (template: $tpl, source: $app/)"
  ctx=$(mktemp)
  git ls-files -z -- "$app" | tar --null -T - --transform="s#^$app/##" -cf "$ctx"
  tar -rf "$ctx" -C docker --transform="s#^Dockerfile\.$tpl\$#Dockerfile#" "Dockerfile.$tpl"
  if docker build -t "$image" -f Dockerfile - < "$ctx" > "/tmp/build-$key.log" 2>&1; then
    echo "[$(date +%T)] ok      $image"
  else
    echo "[$(date +%T)] FAILED  $image (see /tmp/build-$key.log)"
    rm -f "$ctx"
    exit 1
  fi
  rm -f "$ctx"
done
echo "[$(date +%T)] DONE"
