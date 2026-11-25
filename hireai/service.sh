#!/bin/bash
# Manage HireAI as an always-on background service (macOS launchd). The app then
# stays live at http://localhost:4860 across sessions, logins and crashes — no
# manual restart needed.
#
#   ./service.sh install    load + start the service (auto-starts at login)
#   ./service.sh restart    reload latest code (use after editing the app)
#   ./service.sh stop       stop it for this login session
#   ./service.sh start      start it again
#   ./service.sh uninstall  remove it completely (no more auto-start)
#   ./service.sh status     is it running? + health
#   ./service.sh logs       tail the service log
LABEL="com.fourdm.hireai"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
UID_NUM="$(id -u)"
PORT="${PORT:-4860}"
# launchd cannot write inside the TCC-protected Desktop folder, so logs live here.
LOG="$HOME/Library/Logs/hireai.log"
DIR="$(cd "$(dirname "$0")" && pwd)"

# iCloud evicts files it thinks are idle, leaving 0-block placeholders on disk.
# Node then fails on them with EAGAIN ("Unknown system error -11") when it
# require()s a module or writes an export, and static requests hang forever.
# Reading a file forces iCloud to materialise it, so do that before every start.
materialise() {
  find "$DIR" -type f \( -name '*.js' -o -name '*.html' -o -name '*.css' -o -name '*.json' \) \
    -not -path '*/node_modules/*' -exec cat {} + > /dev/null 2>&1
  find "$DIR/data" -type f -exec cat {} + > /dev/null 2>&1
  find "$DIR/brain" -type f -exec cat {} + > /dev/null 2>&1
}

case "$1" in
  install)
    materialise
    launchctl bootstrap "gui/$UID_NUM" "$PLIST" 2>/dev/null || launchctl load "$PLIST"
    launchctl enable "gui/$UID_NUM/$LABEL" 2>/dev/null
    echo "Installed. HireAI will stay live at http://localhost:$PORT (and auto-start at login)."
    ;;
  uninstall)
    launchctl bootout "gui/$UID_NUM/$LABEL" 2>/dev/null || launchctl unload "$PLIST"
    echo "Uninstalled. Auto-start disabled."
    ;;
  restart)
    materialise
    launchctl kickstart -k "gui/$UID_NUM/$LABEL" 2>/dev/null || { launchctl unload "$PLIST"; launchctl load "$PLIST"; }
    echo "Restarted with the latest code."
    ;;
  start)  launchctl kickstart "gui/$UID_NUM/$LABEL" 2>/dev/null || launchctl load "$PLIST"; echo "Started." ;;
  stop)   launchctl kill SIGTERM "gui/$UID_NUM/$LABEL" 2>/dev/null; echo "Stopped (will restart at next login unless uninstalled)." ;;
  status)
    if launchctl print "gui/$UID_NUM/$LABEL" >/dev/null 2>&1; then echo "service: loaded"; else echo "service: NOT loaded"; fi
    curl -s -m5 "http://localhost:$PORT/api/health" && echo "  <- health OK" || echo "  <- not responding yet"
    ;;
  logs)   tail -n 40 -f "$LOG" ;;
  materialise|pin)
    materialise
    echo "All source and data files pulled back from iCloud."
    echo "To stop this recurring: right-click the hireai folder in Finder → Keep Downloaded."
    ;;
  *) echo "usage: ./service.sh {install|restart|stop|start|uninstall|status|logs|materialise}" ;;
esac
