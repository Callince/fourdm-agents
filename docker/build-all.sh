#!/usr/bin/env bash
# Builds one small image per app, each from exactly that app's own git-tracked files — never from the
# raw directory on disk, which (on this box) already holds node_modules/.venv/.next and real client
# data/ from the live systemd install. That raw-directory approach is what blew up a monolithic
# build's context past 8GB earlier; this sidesteps it entirely, the same way the monolith's own fix did.
#
# Run from the repo root: docker/build-all.sh [--restart] [app ...]   (no apps = every app)
#
# --restart deploys each app as soon as its own image is built: the running image is kept as :previous, then the
# pod is restarted onto the new one. Building everything first and restarting afterwards is not safe here: the
# kubelet frees disk past 85% by deleting images no container uses, and a new image is unused until its restart
# (on 19 Dec that deleted Brain's new image mid-build, and Brain stayed down until it was rebuilt).
set -euo pipefail
cd "$(dirname "$0")/.."
restart=0
[ "${1:-}" = "--restart" ] && { restart=1; shift; }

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
  [brand-measurement-manager]=next-py-chrome [performance-audit-manager]=next-py-chrome
  [content-generation-manager]=next-py-chrome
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
  [ "$restart" = 1 ] && docker image inspect "$image:latest" >/dev/null 2>&1 && docker tag "$image:latest" "$image:previous"
  ctx=$(mktemp)
  git ls-files -z -- "$app" | tar --null -T - --transform="s#^$app/##" -cf "$ctx"
  # An app whose postinstall reads ../fourdm-core gets it as _fourdm-core/; the Dockerfile moves it to /fourdm-core.
  if grep -q '\.\./fourdm-core' "$app/package.json" 2>/dev/null; then
    git ls-files -z -- fourdm-core | tar --null -T - --transform="s#^fourdm-core/#_fourdm-core/#" -rf "$ctx"
  fi
  tar -rf "$ctx" -C docker --transform="s#^Dockerfile\.$tpl\$#Dockerfile#" "Dockerfile.$tpl"
  if docker build -t "$image" -f Dockerfile - < "$ctx" > "/tmp/build-$key.log" 2>&1; then
    echo "[$(date +%T)] ok      $image"
  else
    echo "[$(date +%T)] FAILED  $image (see /tmp/build-$key.log)"
    rm -f "$ctx"
    exit 1
  fi
  rm -f "$ctx"
  if [ "$restart" = 1 ]; then
    # The deployment is named after the key (Recreate: the app is down for the few seconds the swap takes).
    docker image inspect "$image:latest" >/dev/null 2>&1 || { echo "[$(date +%T)] FAILED  $image is gone before its restart"; exit 1; }
    kubectl rollout restart "deployment/${key,,}" -n fourdm >/dev/null
    if kubectl rollout status "deployment/${key,,}" -n fourdm --timeout=300s >/dev/null 2>&1; then
      echo "[$(date +%T)] live    ${key,,}"
    else
      echo "[$(date +%T)] FAILED  ${key,,} not ready after its restart (roll back: docker tag $image:previous $image:latest && kubectl rollout restart deployment/${key,,} -n fourdm)"
      exit 1
    fi
  fi
done
echo "[$(date +%T)] DONE"
