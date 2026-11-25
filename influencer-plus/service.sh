#!/bin/bash
# influencer++ as an always-on launchd service on http://localhost:5020.
#   ./service.sh install | restart | stop | start | uninstall | status | logs | setup
LABEL="com.fourdm.influencer-plus"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
UID_NUM="$(id -u)"
PORT="${PORT:-5020}"
DIR="$(cd "$(dirname "$0")" && pwd)"
LOG="$DIR/data/service.log"
case "$1" in
  setup)
    # Native arm64 python.org interpreter — never Anaconda (x86 → Chrome under Rosetta).
    /Library/Frameworks/Python.framework/Versions/3.10/bin/python3 -m venv "$DIR/.venv"
    "$DIR/.venv/bin/pip" install -q -r "$DIR/requirements.txt" && echo "Python harness ready." ;;
  install)
    launchctl bootstrap "gui/$UID_NUM" "$PLIST" 2>/dev/null || launchctl load "$PLIST"
    launchctl enable "gui/$UID_NUM/$LABEL" 2>/dev/null
    rm -f "$HOME/.config/fourdm/stopped/$LABEL"
    echo "Installed. influencer++ stays live at http://localhost:$PORT" ;;
  uninstall) launchctl bootout "gui/$UID_NUM/$LABEL" 2>/dev/null || launchctl unload "$PLIST"; echo "Uninstalled." ;;
  restart)
    if curl -s -m3 "http://localhost:$PORT/api/health" | grep -q '"running":\[[0-9]'; then echo "A run is in progress — restart anyway? (y/N)"; read a; [ "$a" = "y" ] || exit 1; fi
    launchctl kickstart -k "gui/$UID_NUM/$LABEL" 2>/dev/null || { launchctl unload "$PLIST"; launchctl load "$PLIST"; }; echo "Restarted." ;;
  start)  launchctl kickstart "gui/$UID_NUM/$LABEL" 2>/dev/null || launchctl load "$PLIST"; echo "Started." ;;
  stop)   launchctl kill SIGTERM "gui/$UID_NUM/$LABEL" 2>/dev/null; echo "Stopped." ;;
  status)
    launchctl print "gui/$UID_NUM/$LABEL" >/dev/null 2>&1 && echo "service: loaded" || echo "service: NOT loaded"
    curl -s -m5 "http://localhost:$PORT/api/health" && echo "  <- health OK" || echo "  <- not responding" ;;
  logs) tail -n 60 -f "$LOG" ;;
  *) echo "usage: ./service.sh {setup|install|restart|stop|start|uninstall|status|logs}" ;;
esac
