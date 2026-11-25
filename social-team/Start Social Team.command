#!/bin/bash
# Double-click to launch Social Team. Opens the app in your browser.
cd "$(dirname "$0")" || exit 1
PORT="${PORT:-4800}"
echo "Starting Social Team on http://localhost:$PORT …"
( sleep 1.5; open "http://localhost:$PORT" ) &
exec node server.js
