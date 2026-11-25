#!/bin/bash
# Double-click to start Performance Marketing - Team and open it in the browser.
cd "$(dirname "$0")" || exit 1
open "http://localhost:4810"
exec node server.js
