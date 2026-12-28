#!/usr/bin/env bash
# Generates one Secret + one Deployment manifest per app, reusing the already-built fourdm-* Docker
# images as-is (no rebuild) and the same env_file / volume layout as docker-compose.yml, so behaviour is
# unchanged: hostNetwork: true keeps every app reachable at 127.0.0.1:<port>, exactly like
# network_mode: host today — dashboard/server.js needs zero code changes.
#
# Run from the repo root on the droplet (needs kubectl pointed at the k3s cluster):
#   docker/k8s-gen.sh [app ...]   (no args = generate every app)   →  writes docker/k8s/<app>.yaml
set -euo pipefail
cd "$(dirname "$0")/.."
OUT=docker/k8s
mkdir -p "$OUT"

# key → port (from dashboard/server.js's own APPS table — the one place these ports are defined)
declare -A PORT=(
  [dashboard]=4700 [seo-avatar]=4780 [brain]=4790 [social-team]=4800 [social-team-open]=4801
  [social-team-final]=4802 [performance-team]=4810 [seo-team]=4820 [content-team]=4830
  [strategy-team]=4840 [hireai]=4860 [seo-audit]=4890 [rplus]=4900 [qplus]=4920 [webtester]=4940
  [perfaudit]=4950 [audienceplus]=4960 [aesthetic]=4970 [tvgrab]=4980 [seoplus]=4995 [seoaudit]=5010
  [influencerplus]=5020 [narrative]=5040 [narrative-modern]=5041 [campaign-manager]=5050
  [seo-campaign-manager]=5070 [strategy-builder]=5080 [website-factory]=5090 [performance-audit-manager]=5100
  [content-generation-manager]=5130 [brand-measurement-manager]=5140
)
# key → source directory (only where it differs from the key itself)
declare -A DIR=(
  [social-team-final]=social-team-FinalApplication [narrative-modern]=narrative_modernDesign
  [seoaudit]=seoaudit-plus [influencerplus]=influencer-plus [audienceplus]=audience-plus
)
# key → extra env vars beyond PORT (same opt-ins docker-compose.yml sets today)
declare -A EXTRA=(
  [campaign-manager]="FIXER_ALLOW_REMOTE=1" [seo-campaign-manager]="FIXER_ALLOW_REMOTE=1"
  [strategy-builder]="FIXER_ALLOW_REMOTE=1" [brand-measurement-manager]="FIXER_ALLOW_REMOTE=1 BMM_GATEWAY=1"
  [performance-audit-manager]="FIXER_ALLOW_REMOTE=1" [content-generation-manager]="FIXER_ALLOW_REMOTE=1"
)

# Each app's own https address behind the dashboard's gateway (https://<key>.<dashboard host>), as APP_PUBLIC_URL —
# what dashboard/server.js gave every app it started before k3s. Apps that check their Host header (Website Factory)
# refuse the gateway's requests without it.
pub=$(sed -n 's/^DASHBOARD_PUBLIC_URL=["'\'']\{0,1\}\([^"'\'']*\).*/\1/p' dashboard/.env 2>/dev/null | tail -1)
pubHost=${pub#*://}; pubHost=${pubHost%%/*}

keys=("${!PORT[@]}")
[ "$#" -gt 0 ] && keys=("$@")

for key in "${keys[@]}"; do
  port="${PORT[$key]:-}"
  if [ -z "$port" ]; then echo "skip $key: no port mapped"; continue; fi
  dir="${DIR[$key]:-$key}"

  # Secret: root .env, then the app's own .env on top (same precedence as compose's env_file list —
  # the later file wins on a shared key). kubectl's --from-env-file errors on a duplicate key across
  # files instead of letting the later one win, so the two are merged by hand first. Both are
  # gitignored; this only ever runs against real files already on the server, never anything in the repo.
  merged=$(mktemp)
  cat .env > "$merged"
  [ -f "$dir/.env" ] && cat "$dir/.env" >> "$merged"
  awk -F= '!/^[[:space:]]*#/ && NF>1 {line[$1]=$0} END {for (k in line) print line[k]}' "$merged" > "$merged.dedup"
  kubectl create secret generic "$key-env" -n fourdm --from-env-file="$merged.dedup" --dry-run=client -o yaml > "$OUT/$key.yaml"
  rm -f "$merged" "$merged.dedup"
  echo "---" >> "$OUT/$key.yaml"

  extraEnvYaml=""
  [ -n "$pubHost" ] && [ "$key" != dashboard ] && extraEnvYaml="
            - {name: APP_PUBLIC_URL, value: \"https://$key.$pubHost\"}"
  for kv in ${EXTRA[$key]:-}; do
    extraEnvYaml="$extraEnvYaml
            - {name: ${kv%%=*}, value: \"${kv#*=}\"}"
  done

  cat >> "$OUT/$key.yaml" <<EOF
apiVersion: apps/v1
kind: Deployment
metadata:
  name: $key
  namespace: fourdm
spec:
  replicas: 1
  strategy: {type: Recreate}   # hostNetwork + one port: a rolling second pod would collide on it
  selector: {matchLabels: {app: $key}}
  template:
    metadata: {labels: {app: $key}}
    spec:
      hostNetwork: true
      dnsPolicy: ClusterFirstWithHostNet
      containers:
        - name: $key
          image: fourdm-$key
          imagePullPolicy: Never   # image already built locally by docker/build-all.sh
          envFrom: [{secretRef: {name: $key-env}}]
          env:
            - {name: PORT, value: "$port"}$extraEnvYaml
          volumeMounts: [{name: data, mountPath: /app/data}]
      volumes:
        - name: data
          hostPath: {path: $(pwd)/$dir/data, type: DirectoryOrCreate}
      restartPolicy: Always
EOF
  echo "generated $OUT/$key.yaml (port $port, dir $dir)"
done
