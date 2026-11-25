#!/bin/bash
# Manage Strategy - Team as an always-on background service (macOS
# launchd). The app then stays live at http://localhost:4840 across sessions,
# logins and crashes — no manual restart needed.
#
#   ./service.sh install    load + start the service (auto-starts at login)
#   ./service.sh restart    reload latest code (use after editing the app)
#   ./service.sh stop       stop it for this login session
#   ./service.sh start      start it again
#   ./service.sh uninstall  remove it completely (no more auto-start)
#   ./service.sh status     is it running? + health
#   ./service.sh logs       tail the service log
LABEL="com.fourdm.strategy-team"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
UID_NUM="$(id -u)"
PORT="${PORT:-4840}"
LOG="$(cd "$(dirname "$0")" && pwd)/data/service.log"

case "$1" in
  install)
    launchctl bootstrap "gui/$UID_NUM" "$PLIST" 2>/dev/null || launchctl load "$PLIST"
    launchctl enable "gui/$UID_NUM/$LABEL" 2>/dev/null
    echo "Installed. Strategy - Team will stay live at http://localhost:$PORT (and auto-start at login)."
    ;;
  uninstall)
    launchctl bootout "gui/$UID_NUM/$LABEL" 2>/dev/null || launchctl unload "$PLIST"
    echo "Uninstalled. Auto-start disabled."
    ;;
  restart)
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
  *) echo "usage: ./service.sh {install|restart|stop|start|uninstall|status|logs}" ;;
esac
