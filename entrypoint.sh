#!/bin/bash
# Starts the desktop, viewer, Chromium and the idle watchdog.
# The container exits (and frees its memory) after IDLE_MINUTES with no viewer
# connected and no browser-control traffic. IDLE_MINUTES=0 keeps it running.
set -u
# Start as root only to hand the storage volume to the agent user and set up
# the viewer's password, then drop root.
if [ "$(id -u)" = 0 ]; then
  chown agent:agent /data
  # The viewer has a random password kept in the box's storage. KasmVNC listens
  # on 127.0.0.1:6081 requiring Basic Auth with this password, and box-viewer
  # fronts it on 0.0.0.0:6080 with same-origin, anti-framing and cookie checks.
  mkdir -p /data/vnc
  [ -s /data/vnc/password ] || (umask 077; head -c 256 /dev/urandom | tr -dc 'A-Za-z0-9' | head -c 16 > /data/vnc/password)
  chown -R agent:agent /data/vnc; chmod 700 /data/vnc; chmod 600 /data/vnc/password
  # Last resort against a frozen box. When memory runs out, Linux keeps reading
  # program pages back from disk instead of stopping anything, and every tab of
  # every agent hangs. earlyoom stops the single most memory-hungry process
  # first, which is a browser tab (it shows "Aw, Snap"); the desktop and the
  # browser itself stay up. box-tidy closes idle tabs well before this point.
  if command -v earlyoom >/dev/null; then
    earlyoom -m 5 -r 3600 --prefer '^chromium$' \
      --avoid '^(Xvnc|Xkasmvnc|kasmvncserver|box-viewer|openbox|tint2|socat|keepassxc|bash|python3)$' >/tmp/earlyoom.log 2>&1 &
  fi
  export HOME=/home/agent USER=agent
  exec setpriv --reuid=agent --regid=agent --init-groups "$0" "$@"
fi
W=${SCREEN_WIDTH:-1280}
H=${SCREEN_HEIGHT:-800}
IDLE_MINUTES=${IDLE_MINUTES:-20}
export DISPLAY=:1
log() { echo "$(date -u +%FT%TZ) $*"; }

mkdir -p /data/profile /data/Downloads "$HOME/.vnc"
rm -f /data/profile/Singleton*   # stale lock from a previous run
rm -f /tmp/.X1-lock /tmp/.X11-unix/X1 "$HOME/.vnc"/*.pid

# Sync KasmVNC's Basic Auth file with /data/vnc/password.
pw=$(cat /data/vnc/password)
rm -f "$HOME/.kasmpasswd"
printf '%s\n%s\n' "$pw" "$pw" | kasmvncpasswd -u agent -w "$HOME/.kasmpasswd" >/dev/null 2>&1
chmod 600 "$HOME/.kasmpasswd"
unset pw

# Tell kasmvncserver not to prompt for a desktop environment; we start openbox ourselves.
touch "$HOME/.vnc/.de-was-selected"
if ! kasmvncserver :1 -noxstartup -geometry "${W}x${H}" -depth 24 -interface 127.0.0.1 -websocketPort 6081 >/tmp/kasmvnc.log 2>&1; then
  cat /tmp/kasmvnc.log >&2
  exit 1
fi
for _ in $(seq 100); do xdotool getdisplaygeometry >/dev/null 2>&1 && break; sleep 0.1; done
openbox &
tint2 -c /etc/xdg/tint2/agent-box.tint2rc >/dev/null 2>&1 &
mkdir -p "$HOME/.config/keepassxc" && cp /etc/agent-box/keepassxc.ini "$HOME/.config/keepassxc/"
box-vault init   # the password vault, created on first start

box-viewer >/tmp/box-viewer.log 2>&1 &

# Chromium only listens for CDP on 127.0.0.1; forward it so the Mac can reach it.
socat TCP-LISTEN:9223,fork,reuseaddr,bind=0.0.0.0 TCP:127.0.0.1:9222 &

# Keep one Chromium running; relaunch it if someone closes the window.
# box-quit-browser sets /tmp/box-stopping to end the loop for a clean stop.
rm -f /tmp/box-stopping
(
  while [ ! -e /tmp/box-stopping ]; do
    chromium --user-data-dir=/data/profile --remote-debugging-port=9222 \
      --no-first-run --no-default-browser-check --start-maximized \
      --password-store=basic --disable-features=Translate --hide-crash-restore-bubble \
      ${CHROMIUM_FLAGS:-} >/tmp/chromium.log 2>&1   # reopens the last session (policy)
    [ -e /tmp/box-stopping ] && break
    log "chromium exited, restarting"; sleep 1
  done
) &

# Tab hygiene: note which tabs change, close the longest-idle ones when memory
# runs short, and close tabs nobody has touched for TAB_STALE_MINUTES. What it
# closes is printed here, so `agent-box logs` shows it. See box-tidy.
( while [ ! -e /tmp/box-stopping ]; do box-tidy watch || true; sleep 5; done ) &

shutdown() {
  log "stopping: closing Chromium cleanly"
  box-quit-browser
  exit 0
}
trap shutdown TERM INT

log "agent box up: viewer :6080, CDP :9223, screen ${W}x${H}, idle stop ${IDLE_MINUTES}m"

# Idle watchdog. Active = a viewer is connected, browser-control (CDP) bytes
# moved, or an agent asked to keep the box awake (agent-box hold).
last_active=$(date +%s); prev=""
while true; do
  sleep 30 & wait $!   # wait lets the stop signal interrupt the sleep
  [ "$IDLE_MINUTES" = 0 ] && continue
  now=$(date +%s)
  viewers=$(cat /tmp/box-viewers 2>/dev/null || echo 0)
  case $viewers in ''|*[!0-9]*) viewers=0 ;; esac
  # Bytes moved by the CDP forwarder (socat and its per-connection children).
  cdp=$(for p in $(pgrep -x socat); do cat /proc/$p/io 2>/dev/null; done | awk '/^(rchar|wchar)/{s+=$2} END{print s+0}')
  hold=$(cat /tmp/box-hold-until 2>/dev/null || echo 0)
  case $hold in ''|*[!0-9]*) hold=0 ;; esac
  if [ "$viewers" -gt 0 ] || [ "$cdp" != "$prev" ] || [ "$hold" -gt "$now" ]; then last_active=$now; fi
  prev=$cdp
  if [ $(( now - last_active )) -ge $(( IDLE_MINUTES * 60 )) ]; then
    log "idle for ${IDLE_MINUTES}m"; shutdown
  fi
done
