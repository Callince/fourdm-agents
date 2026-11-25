#!/bin/bash
cd "$(dirname "$0")"
open "http://localhost:4860"
exec node server.js
