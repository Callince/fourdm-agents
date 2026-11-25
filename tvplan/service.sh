#!/bin/bash
# launchd service control for TV Planner, matching the pattern used by the other
# apps in ~/AIAgents.
#
# The materialise step is not optional on a synced Desktop: iCloud evicts file
# contents to 0 blocks, and a require() against an evicted file fails with
# errno -11 (EAGAIN) at boot, which launchd then crash-loops on. Reading every
# source file back pulls it down before node starts.

set -e
LABEL="com.fourdm.tvplan"
DIR="$( cd "$( dirname "${BASH_SOURCE[0]}" )" && pwd )"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME/Library/Logs/tvplan.log"
PORT=4870

materialise() {
  echo "Materialising files (iCloud eviction guard)…"
  command -v brctl >/dev/null 2>&1 && brctl download "$DIR" 2>/dev/null || true
  find "$DIR" -type f \( -name '*.js' -o -name '*.json' -o -name '*.html' -o -name '*.css' -o -name '*.db' \) \
    -exec cat {} + >/dev/null 2>&1 || true
  echo "  done"
}

write_plist() {
  mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
  cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/sh</string>
    <string>-c</string>
    <string>brctl download '$DIR' 2>/dev/null; find '$DIR' -type f \( -name '*.js' -o -name '*.json' -o -name '*.html' -o -name '*.css' \) -exec cat {} + >/dev/null 2>&1; exec $(command -v node) '$DIR/server.js'</string>
  </array>
  <key>WorkingDirectory</key><string>$DIR</string>
  <key>EnvironmentVariables</key><dict><key>PORT</key><string>$PORT</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict>
</plist>
PLIST
  plutil -lint "$PLIST"
}

case "${1:-}" in
  install)
    materialise; write_plist
    launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
    launchctl bootstrap "gui/$(id -u)" "$PLIST"
    echo "Installed. http://localhost:$PORT"
    ;;
  start)   materialise; launchctl kickstart -k "gui/$(id -u)/$LABEL"; echo "Started on $PORT" ;;
  stop)    launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true; echo "Stopped" ;;
  restart) materialise; launchctl kickstart -k "gui/$(id -u)/$LABEL"; echo "Restarted" ;;
  status)  launchctl print "gui/$(id -u)/$LABEL" 2>/dev/null | head -20 || echo "Not loaded" ;;
  logs)    tail -n "${2:-60}" "$LOG" ;;
  materialise) materialise ;;
  ingest)  materialise; node "$DIR/pipeline.js" 2>/dev/null || node -e "require('$DIR/pipeline.js').run({log:console.log})" ;;
  audit)   node "$DIR/audit.js" ;;
  *)
    echo "Usage: ./service.sh {install|start|stop|restart|status|logs|materialise|ingest|audit}"
    exit 1 ;;
esac
