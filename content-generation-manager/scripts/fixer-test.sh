#!/usr/bin/env bash
# Runs one test script against a throw-away database: a new scratch data folder (removed afterwards),
# no model calls, no paid-tool calls, no scheduler — never the live data/ folder or an outside Postgres.
# Usage: bash scripts/fixer-test.sh scripts/<name>-test.mts
set -euo pipefail
cd "$(dirname "$0")/.."
if [ -z "${1:-}" ]; then
  echo "usage: bash scripts/fixer-test.sh scripts/<name>-test.mts" >&2
  exit 2
fi
scratch="$(mktemp -d "${TMPDIR:-/tmp}/cgm-test.XXXXXX")"
trap 'rm -rf "$scratch"' EXIT
env -u DATABASE_URL CGM_DATA_DIR="$scratch" CGM_LLM=off CGM_PROVIDERS=off CGM_SCHEDULER=off \
  node --conditions=react-server --import tsx "$@"
