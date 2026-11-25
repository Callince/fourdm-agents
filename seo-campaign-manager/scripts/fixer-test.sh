#!/bin/bash
# Run one test script against a throw-away database (never ./data), with models and the scheduler off.
#   bash scripts/fixer-test.sh scripts/<name>-test.mts [args…]
set -u
[ $# -ge 1 ] || { echo "usage: bash scripts/fixer-test.sh scripts/<name>-test.mts"; exit 2; }
case "$1" in scripts/*.mts|scripts/*.ts|scripts/*.mjs) ;; *) echo "Only scripts under scripts/ can be run this way"; exit 2 ;; esac
D="$(mktemp -d "${TMPDIR:-/tmp}/fixer-test.XXXXXX")"
SCM_DATA_DIR="$D" SCM_LLM="${SCM_LLM-off}" SCM_PROVIDERS=off SCM_SCHEDULER=off node --conditions=react-server --import tsx "$@"
code=$?
case "$D" in */fixer-test.*) rm -r "$D" 2>/dev/null ;; esac
exit $code
