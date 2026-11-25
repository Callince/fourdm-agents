#!/bin/bash
# Double-click to start the SEO Audit Team and open it in the browser.
cd "$(dirname "$0")" || exit 1
open "http://localhost:4890"
exec node boot.js
