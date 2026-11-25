#!/bin/bash
# Double-click to start SEO - Team and open it in the browser.
cd "$(dirname "$0")" || exit 1
open "http://localhost:4820"
exec node boot.js
