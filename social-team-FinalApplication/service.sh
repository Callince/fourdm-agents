#!/bin/bash
# Manage Social Team Open as an always-on background service (macOS launchd).
# The app then stays live at http://localhost:4801 across sessions, logins and
# crashes — no manual restart needed. Runs alongside Social Team (port 4800)
# without conflict; this script never touches that app or its service.
#
#   ./service.sh install    write the launchd plist (first run) + load + start
#   ./service.sh restart    reload latest code (use after editing the app)
#   ./service.sh stop       stop it for this login session
#   ./service.sh start      start it again
#   ./service.sh uninstall  remove it completely (no more auto-start)
#   ./service.sh status     is it running? + health
#   ./service.sh logs       tail the service log
LABEL="com.fourdm.social-team-open"
DIR="$(cd "$(dirname "$0")" && pwd)"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
UID_NUM="$(id -u)"
PORT="${PORT:-4801}"
LOG="$DIR/data/service.log"
NODE_BIN="$(command -v node)"

write_plist() {
  mkdir -p "$DIR/data" "$HOME/Library/LaunchAgents"
  cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE_BIN</string>
    <string>$DIR/server.js</string>
  </array>
  <key>WorkingDirectory</key><string>$DIR</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PORT</key><string>$PORT</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict>
</plist>
PLIST
}

case "$1" in
  install)
    if [ -z "$NODE_BIN" ]; then echo "node not found on PATH — install Node 22.5+ first."; exit 1; fi
    write_plist
    launchctl bootstrap "gui/$UID_NUM" "$PLIST" 2>/dev/null || launchctl load "$PLIST"
    launchctl enable "gui/$UID_NUM/$LABEL" 2>/dev/null
    echo "Installed. Social Team Open will stay live at http://localhost:$PORT (and auto-start at login)."
    ;;
  uninstall)
    launchctl bootout "gui/$UID_NUM/$LABEL" 2>/dev/null || launchctl unload "$PLIST" 2>/dev/null
    rm -f "$PLIST"
    echo "Uninstalled. Auto-start disabled."
    ;;
  restart)
    if [ ! -f "$PLIST" ]; then write_plist; launchctl bootstrap "gui/$UID_NUM" "$PLIST" 2>/dev/null; fi
    launchctl kickstart -k "gui/$UID_NUM/$LABEL" 2>/dev/null || { launchctl unload "$PLIST" 2>/dev/null; launchctl load "$PLIST"; }
    echo "Restarted with the latest code."
    ;;
  start)  launchctl kickstart "gui/$UID_NUM/$LABEL" 2>/dev/null || launchctl load "$PLIST"; echo "Started." ;;
  stop)   launchctl kill SIGTERM "gui/$UID_NUM/$LABEL" 2>/dev/null; echo "Stopped (will restart at next login unless uninstalled)." ;;
  status)
    if launchctl print "gui/$UID_NUM/$LABEL" >/dev/null 2>&1; then echo "service: loaded"; else echo "service: NOT loaded"; fi
    curl -s -m5 "http://localhost:$PORT/api/health" && echo "  <- health OK" || echo "  <- not responding yet"
    ;;
  logs)   tail -n 40 -f "$LOG" ;;
  *) echo "usage: ./service.sh {install|restart|stop|start|uninstall|status|logs}" ;;
esac
