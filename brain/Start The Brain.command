#!/bin/bash
# Double-click this file to start The Brain.
cd "$(dirname "$0")"

PORT=4790

# If it's already running, just open the browser.
if curl -s "http://localhost:$PORT/api/health" >/dev/null 2>&1; then
  echo "The Brain is already running."
  open "http://localhost:$PORT"
  exit 0
fi

echo "Starting The Brain…"
node server.js &
SERVER_PID=$!

# Wait for it to come up, then open the browser.
for i in {1..20}; do
  sleep 0.4
  if curl -s "http://localhost:$PORT/api/health" >/dev/null 2>&1; then
    open "http://localhost:$PORT"
    break
  fi
done

echo ""
echo "The Brain is running at http://localhost:$PORT"
echo "Close this Terminal window to stop it."
echo ""
wait $SERVER_PID
