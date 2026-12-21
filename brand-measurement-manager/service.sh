#!/bin/bash
# Manage Brand Measurement Manager as an always-on background service (macOS launchd) at http://localhost:5140.
#
#   ./service.sh install    build if needed, load + start (auto-starts at login)
#   ./service.sh restart    rebuild and reload the latest code (use after editing the app)
#   ./service.sh stop       stop it (stays down until start)
#   ./service.sh start      start it again
#   ./service.sh uninstall  remove it completely (no more auto-start)
#   ./service.sh status     is it running? + health
#   ./service.sh logs       tail the service log
LABEL="com.fourdm.brand-measurement-manager"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
UID_NUM="$(id -u)"
PORT="${PORT:-5140}"
DIR="$(cd "$(dirname "$0")" && pwd)"
LOG="$DIR/data/service.log"
mkdir -p "$DIR/data"

# The build runs Next.js with node directly, so it does not depend on npm or node being on this shell's PATH.
# Node is looked for, in order: this shell, the running service's own process, the installed service definition,
# then the usual install locations (Homebrew, nvm, Volta, fnm, asdf, the nodejs.org installer).
BUILD_LOG=/tmp/brand-measurement-manager-build.log
say() { echo "[service] $*" >&2; }
find_node() {
  local c pid
  say "looking for Node.js: this shell"
  c="$(command -v node 2>/dev/null)"; [ -n "$c" ] && [ -x "$c" ] && { echo "$c"; return; }
  say "looking for Node.js: the running app"
  pid="$(pgrep -f "next/dist/bin/next" 2>/dev/null | head -1)"
  if [ -n "$pid" ]; then c="$(ps -o comm= -p "$pid" 2>/dev/null)"; case "$c" in /*) [ -x "$c" ] && { echo "$c"; return; };; esac; fi
  say "looking for Node.js: the service definition"
  # the installed definition may start the app through a shell (sh -c "… /path/to/node …"): take the node path out of it
  for c in $(grep -oE '/[^[:space:]<>"'"'"';]+/node' "$PLIST" 2>/dev/null) $(grep -oE '/[^[:space:]<>"'"'"';:]+/bin' "$PLIST" 2>/dev/null | sed 's|$|/node|'); do
    case "$c" in */node_modules/*) continue;; esac
    [ -x "$c" ] && { echo "$c"; return; }
  done
  say "looking for Node.js: the usual install locations"
  for c in /opt/homebrew/bin/node /usr/local/bin/node /opt/homebrew/opt/node*/bin/node /usr/local/opt/node*/bin/node \
           "$HOME"/.nvm/versions/node/*/bin/node "$HOME"/.volta/bin/node "$HOME"/.local/share/fnm/node-versions/*/installation/bin/node \
           "$HOME"/.asdf/shims/node "$HOME"/.local/node/bin/node "$HOME"/.local/bin/node /usr/local/n/versions/node/*/bin/node; do
    [ -x "$c" ] && { echo "$c"; return; }
  done
}
build() {
  NODE_BIN="$(find_node)"
  if [ -z "$NODE_BIN" ]; then
    { echo "No node binary was found."; echo "PATH=$PATH"; echo "plist: $(ls -la "$PLIST" 2>&1)"; echo "service definition:"; /usr/libexec/PlistBuddy -c 'Print :ProgramArguments' "$PLIST" 2>&1; /usr/libexec/PlistBuddy -c 'Print :EnvironmentVariables' "$PLIST" 2>&1;
      echo "node link: $(ls -la /usr/local/bin/node /opt/homebrew/bin/node 2>&1)"; echo "next processes: $(pgrep -fl next 2>&1 | head -5)"; } > "$BUILD_LOG"
    say "Build not started: Node.js was not found on this Mac — details in $BUILD_LOG"; exit 1
  fi
  say "building with $NODE_BIN — this takes 2 to 5 minutes and prints nothing until it ends"
  (cd "$DIR" && PATH="$(dirname "$NODE_BIN"):$PATH" "$NODE_BIN" node_modules/next/dist/bin/next build >"$BUILD_LOG" 2>&1 </dev/null) || { say "Build failed — see $BUILD_LOG"; exit 1; }
  say "build finished"
}

case "$1" in
  install)
    [ -f "$DIR/.next/BUILD_ID" ] || build
    launchctl bootstrap "gui/$UID_NUM" "$PLIST" 2>/dev/null || launchctl load "$PLIST"
    launchctl enable "gui/$UID_NUM/$LABEL" 2>/dev/null
    echo "Installed. Brand Measurement Manager will stay live at http://localhost:$PORT (and auto-start at login)."
    ;;
  uninstall)
    launchctl bootout "gui/$UID_NUM/$LABEL" 2>/dev/null || launchctl unload "$PLIST"
    echo "Uninstalled. Auto-start disabled."
    ;;
  restart)
    build
    launchctl kickstart -k "gui/$UID_NUM/$LABEL" 2>/dev/null || { launchctl unload "$PLIST"; launchctl load "$PLIST"; }
    echo "Rebuilt and restarted."
    ;;
  stop)  launchctl bootout "gui/$UID_NUM/$LABEL" 2>/dev/null; echo "Stopped." ;;
  start) launchctl bootstrap "gui/$UID_NUM" "$PLIST" 2>/dev/null; launchctl kickstart "gui/$UID_NUM/$LABEL" 2>/dev/null; echo "Started." ;;
  status)
    launchctl print "gui/$UID_NUM/$LABEL" 2>/dev/null | grep -E "state|pid" | head -3 || echo "Not loaded."
    curl -s -o /dev/null -w "HTTP %{http_code} in %{time_total}s\n" "http://127.0.0.1:$PORT/api/auth/state" || echo "Not answering."
    ;;
  logs) tail -f "$LOG" ;;
  *) echo "Usage: $0 {install|uninstall|restart|stop|start|status|logs}"; exit 1 ;;
esac
