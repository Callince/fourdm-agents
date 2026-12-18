#!/usr/bin/env bash
# Starts each app's image briefly on port+10000 (so it never collides with the live systemd service on
# the real ports), hits it over HTTP, reports pass/fail, then tears it down. Run from the repo root:
# docker/smoke-test-all.sh
set -u
cd "$(dirname "$0")/.."

declare -A PORT=(
  [seo-avatar]=4780 [brain]=4790 [social-team]=4800 [social-team-open]=4801 [social-team-final]=4802
  [performance-team]=4810 [seo-team]=4820 [content-team]=4830 [strategy-team]=4840 [hireai]=4860
  [seo-audit]=4890 [rplus]=4900 [qplus]=4920 [webtester]=4940 [perfaudit]=4950 [audienceplus]=4960
  [aesthetic]=4970 [tvgrab]=4980 [seoplus]=4995 [seoaudit]=5010 [influencerplus]=5020 [narrative]=5040
  [narrative-modern]=5041 [campaign-manager]=5050 [seo-campaign-manager]=5070 [strategy-builder]=5080
  [website-factory]=5090 [dashboard]=4700
)

pass=0 fail=0
for key in "${!PORT[@]}"; do
  image="fourdm-${key,,}"
  port=$((PORT[$key] + 10000))
  name="smoke-$key"
  docker rm -f "$name" >/dev/null 2>&1
  docker run -d --name "$name" --network host --env-file .env -e PORT="$port" "$image" >/dev/null 2>"/tmp/smoke-$key-run.log"
  if [ $? -ne 0 ]; then echo "FAIL  $key  (docker run failed, see /tmp/smoke-$key-run.log)"; fail=$((fail+1)); continue; fi
  ok=0
  for i in 1 2 3 4 5 6 7 8; do
    sleep 2
    code=$(curl -s -o /dev/null -m 3 -w '%{http_code}' "http://127.0.0.1:$port/" 2>/dev/null)
    if [ -n "$code" ] && [ "$code" != "000" ]; then ok=1; break; fi
  done
  docker logs "$name" > "/tmp/smoke-$key.log" 2>&1
  docker rm -f "$name" >/dev/null 2>&1
  if [ "$ok" = "1" ]; then
    echo "ok    $key  http:$code"
    pass=$((pass+1))
  else
    echo "FAIL  $key  no response (log: /tmp/smoke-$key.log)"
    fail=$((fail+1))
  fi
done
echo "DONE  pass=$pass fail=$fail"
