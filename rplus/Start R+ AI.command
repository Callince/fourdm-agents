#!/bin/bash
cd "$(dirname "$0")"
open "http://localhost:4900"
exec /usr/local/bin/node server.js
