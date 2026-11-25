#!/bin/bash
# Double-click to open WebTester+ (it runs as an always-on service on port 4940).
cd "$(dirname "$0")" || exit 1
./service.sh start >/dev/null 2>&1
sleep 1
open "http://localhost:4940"
