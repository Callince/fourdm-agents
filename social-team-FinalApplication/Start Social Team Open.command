#!/bin/bash
# Double-click to launch Social Team Open. Opens the app in your browser.
cd "$(dirname "$0")" || exit 1
PORT="${PORT:-4801}"
echo "Starting Social Team Open on http://localhost:$PORT …"
( sleep 1.5; open "http://localhost:$PORT" ) &
exec node server.js
