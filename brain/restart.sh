#!/usr/bin/env bash
# The Brain — restart the dev server.
# Frees port 4790, relaunches server.js detached, and confirms it is serving.
# Safe to run repeatedly; it always kills the old instance first.
set -e
cd "$(dirname "$0")"
PORT=4790

echo "▸ Stopping anything on port $PORT…"
lsof -ti :$PORT | xargs -r kill -9 2>/dev/null || true
sleep 1

echo "▸ Starting The Brain…"
nohup node server.js > /tmp/thebrain.log 2>&1 &
sleep 3

if lsof -i :$PORT | grep -q LISTEN; then
  echo "✓ The Brain is running — http://localhost:$PORT"
  echo "  logs: /tmp/thebrain.log"
else
  echo "✗ Failed to start. Last log lines:"
  tail -n 20 /tmp/thebrain.log
  exit 1
fi
