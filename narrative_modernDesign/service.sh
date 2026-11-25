#!/bin/bash
# DigiMarks_modernDesign (copy of ~/AIAgents/narrative) as an always-on launchd service on http://localhost:5041.
#   ./service.sh install | restart | stop | start | uninstall | status | logs
LABEL="com.fourdm.narrative-modern"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
UID_NUM="$(id -u)"
PORT="${PORT:-5041}"
DIR="$(cd "$(dirname "$0")" && pwd)"
LOG="$DIR/data/service.log"
case "$1" in
  install)
    mkdir -p "$DIR/data"
    cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>/usr/local/bin/node</string><string>--no-warnings</string><string>$DIR/server.js</string></array>
  <key>WorkingDirectory</key><string>$DIR</string>
  <key>EnvironmentVariables</key><dict><key>PORT</key><string>$PORT</string><key>PATH</key><string>/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin</string></dict>
  <key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict></plist>
PL
    plutil -lint "$PLIST" >/dev/null || exit 1
    launchctl bootstrap "gui/$UID_NUM" "$PLIST" 2>/dev/null || launchctl load "$PLIST"
    launchctl enable "gui/$UID_NUM/$LABEL" 2>/dev/null
    rm -f "$HOME/.config/fourdm/stopped/$LABEL"
    echo "Installed. DigiMarks_modernDesign stays live at http://localhost:$PORT" ;;
  uninstall) launchctl bootout "gui/$UID_NUM/$LABEL" 2>/dev/null || launchctl unload "$PLIST"; echo "Uninstalled." ;;
  restart) launchctl kickstart -k "gui/$UID_NUM/$LABEL" 2>/dev/null || { launchctl unload "$PLIST"; launchctl load "$PLIST"; }; echo "Restarted." ;;
  start)  launchctl kickstart "gui/$UID_NUM/$LABEL" 2>/dev/null || launchctl load "$PLIST"; echo "Started." ;;
  stop)   launchctl kill SIGTERM "gui/$UID_NUM/$LABEL" 2>/dev/null; echo "Stopped." ;;
  status)
    launchctl print "gui/$UID_NUM/$LABEL" >/dev/null 2>&1 && echo "service: loaded" || echo "service: NOT loaded"
    curl -s -m5 "http://localhost:$PORT/api/health" && echo "  <- health OK" || echo "  <- not responding" ;;
  logs) tail -n 60 -f "$LOG" ;;
  *) echo "usage: ./service.sh {install|restart|stop|start|uninstall|status|logs}" ;;
esac
