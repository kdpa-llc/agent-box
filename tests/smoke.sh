#!/bin/bash
# End-to-end check on a real box: start it, check the viewer needs its password,
# drive Chromium with playwright-cli, type vault entries into the right page
# (and refuse the wrong one), sign in through the login broker with a fake phone,
# download and upload a file, check the time zone
# and keep-awake, restart and check logins survived, then remove the box.
#
#   tests/smoke.sh            uses the container tool from setup (or the default)
#   BOX_RUNTIME=docker tests/smoke.sh
#
# It runs its own test box on other ports with its own storage, so it doesn't
# touch a box that's in use. Needs playwright-cli, and network for example.com.
set -euo pipefail
cd "$(dirname "$0")/.."
export BOX_NAME=agent-box-smoke BOX_VOLUME=agent-box-smoke-data
export BOX_CDP_PORT=${BOX_CDP_PORT:-9522} BOX_VIEW_PORT=${BOX_VIEW_PORT:-6580}
export BOX_PREPARE_WAIT=${BOX_PREPARE_WAIT:-900}   # the first run may build the image
BOX=$PWD/agent-box
RT=$("$BOX" runtime)
WORK=$(mktemp -d)
cd "$WORK"

step() { printf '\n== %s\n' "$*"; }
fail() { echo "FAIL: $*" >&2; "$BOX" logs 2>&1 | tail -n 40 >&2 || true; exit 1; }
pw() { playwright-cli -s=smoke "$@"; }
result() { pw eval "$1" 2>&1 | grep -A1 '^### Result' | tail -n 1; }   # value of a JS expression
ref() {   # ref of the element with this role and name, from a fresh page snapshot
  local out file
  out=$(pw snapshot 2>&1 || true)
  # Small pages come back inline; bigger ones as a file the output links to.
  file=$(printf '%s\n' "$out" | sed -n 's/.*(\(\.playwright-cli\/page-[^)]*\.yml\)).*/\1/p' | tail -n 1)
  if [ -n "$file" ] && [ -f "$file" ]; then out=$(cat "$file"); fi
  printf '%s\n' "$out" | grep "$1 \"$2\"" | tail -n 1 | sed -n 's/.*\[ref=\([a-z0-9]*\)\].*/\1/p' || true
}
tab_index() { pw tab-list 2>&1 | grep -F "$1" | head -n 1 | sed -n 's/^- \([0-9]*\):.*/\1/p'; }
cleanup() {
  pw detach >/dev/null 2>&1 || true
  "$BOX" down >/dev/null 2>&1 || true
  case "$RT" in
    container) container volume delete "$BOX_VOLUME" >/dev/null 2>&1 || true ;;
    *) "$RT" volume rm "$BOX_VOLUME" >/dev/null 2>&1 || true ;;
  esac
  if [ -n "${BROKER_PID:-}" ]; then kill "$BROKER_PID" 2>/dev/null || true; fi
  case "${BOX_BROKER_DIR:-}" in /tmp/abx.*) rm -rf "$BOX_BROKER_DIR" ;; esac
  rm -rf "${WORK:?}"
}
trap cleanup EXIT
trap 'echo "FAIL: line $LINENO: $BASH_COMMAND" >&2; "$BOX" logs 2>&1 | tail -n 40 >&2 || true' ERR

step "start the box ($RT)"
"$BOX" up
curl -sf "http://127.0.0.1:$BOX_CDP_PORT/json/version" >/dev/null || fail "no browser control on $BOX_CDP_PORT"
curl -sf "http://127.0.0.1:$BOX_VIEW_PORT/" >/dev/null || fail "no viewer on $BOX_VIEW_PORT"

step "the viewer blocks framing and cross-origin sockets, and KasmVNC requires auth"
headers=$(curl -sS -D - -o /dev/null "http://127.0.0.1:$BOX_VIEW_PORT/")
printf '%s\n' "$headers" | grep -i '^x-frame-options: *deny' >/dev/null || fail "viewer missing X-Frame-Options: DENY"
printf '%s\n' "$headers" | grep -i "content-security-policy:.*frame-ancestors 'none'" >/dev/null || fail "viewer missing frame-ancestors CSP"
cookie=$(printf '%s\n' "$headers" | tr -d '\r' | sed -n 's/^[Ss]et-[Cc]ookie: *\(abx_vnc=[^;]*\).*/\1/p' | head -n 1)
[ -n "$cookie" ] || fail "viewer root did not set the session cookie"
frame_code=$(curl -s -o /dev/null -w '%{http_code}' -H 'Sec-Fetch-Dest: iframe' "http://127.0.0.1:$BOX_VIEW_PORT/")
[ "$frame_code" = 403 ] || fail "viewer allowed iframe request (HTTP $frame_code)"
direct_code=$("$BOX" exec curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:6081/)
[ "$direct_code" = 401 ] || fail "KasmVNC on :6081 returned $direct_code without Basic Auth; expected 401"
python3 - "$BOX_VIEW_PORT" "$cookie" "$BOX" <<'PY' || fail "viewer WebSocket security check failed"
import socket, subprocess, sys, time
port, cookie, box = int(sys.argv[1]), sys.argv[2], sys.argv[3]
def ws_status(extra_headers):
    s = socket.create_connection(("127.0.0.1", port), timeout=5)
    req = (
        f"GET /websockify HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n"
        f"Upgrade: websocket\r\nConnection: Upgrade\r\n"
        f"Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n"
        f"Sec-WebSocket-Protocol: binary\r\n"
        + extra_headers + "\r\n"
    )
    s.sendall(req.encode())
    line = s.recv(4096).split(b"\r\n", 1)[0].decode("latin-1", "replace")
    return s, int(line.split(" ")[1])
s, code = ws_status(f"Origin: http://127.0.0.1:{port}\r\n")
s.close()
assert code == 401, f"ws without cookie returned {code}, expected 401"
s, code = ws_status(f"Origin: https://evil.example\r\nCookie: {cookie}\r\n")
s.close()
assert code == 403, f"ws with foreign origin returned {code}, expected 403"
s, code = ws_status(f"Origin: http://127.0.0.1:{port}\r\nCookie: {cookie}\r\n")
assert code == 101, f"ws with valid origin+cookie returned {code}, expected 101"
count = subprocess.check_output([box, "exec", "cat", "/tmp/box-viewers"], text=True).strip()
assert count == "1", f"expected 1 active viewer while socket open, got {count!r}"
s.close()
for _ in range(20):
    count = subprocess.check_output([box, "exec", "cat", "/tmp/box-viewers"], text=True).strip()
    if count == "0":
        break
    time.sleep(0.1)
assert count == "0", f"expected 0 active viewers after close, got {count!r}"
PY

step "a sign-in form on example.com in tab A, and tab B in front"
pw attach --cdp="http://127.0.0.1:$BOX_CDP_PORT" >/dev/null
pw tab-new >/dev/null
pw goto https://example.com >/dev/null   # goto waits for the page to load
result "() => { document.body.innerHTML = '<form onsubmit=\"window.sent = (window.sent || 0) + 1; return false\"><input placeholder=user><input type=password placeholder=pass><button>Sign in</button></form>'; return 'form' }" >/dev/null
user=$(ref textbox user); pass=$(ref textbox pass)
[ -n "$user" ] && [ -n "$pass" ] || fail "form fields not found in the snapshot"
printf 'smoke-pw-%s' "$RANDOM" > pw.txt
"$BOX" secret save "Smoke test" --from-file pw.txt --user smoke@example.com --url https://example.com
"$BOX" secret list | grep -x "Smoke test" >/dev/null || fail "entry not listed"
pw click "$user" >/dev/null; "$BOX" type-secret "Smoke test" --username
pw click "$pass" >/dev/null
pw tab-new 'data:text/html,<title>Tab B</title><input placeholder=search autofocus>' >/dev/null

step "type-secret types into tab A, not the search box in front"
"$BOX" type-secret "Smoke test" --no-enter
[ "$(result "() => document.querySelector('input').value.length")" = 0 ] || fail "the password went into tab B"
pw tab-select "$(tab_index example.com)" >/dev/null
got=$(result "() => document.querySelector('input').value + ' ' + (document.querySelector('[type=password]').value === '$(cat pw.txt)')")
[ "$got" = '"smoke@example.com true"' ] || fail "typed values were wrong: $got"

step "type-secret refuses another site's entry and a field of the wrong kind"
printf 'other-%s' "$RANDOM" > other.txt
"$BOX" secret save "Other site" --from-file other.txt --user x@example.org --url https://example.org
rc=0; "$BOX" type-secret "Other site" --no-enter || rc=$?
[ "$rc" = 5 ] || fail "typed another site's password (exit $rc)"
pw click "$user" >/dev/null
rc=0; "$BOX" type-secret "Smoke test" --no-enter || rc=$?
[ "$rc" = 3 ] || fail "typed a password into a text field (exit $rc)"

step "Enter submits the form, then the password field is emptied"
result "() => { document.querySelector('[type=password]').value = ''; return 'reset' }" >/dev/null
pw click "$pass" >/dev/null
"$BOX" type-secret "Smoke test"
got=$(result "() => (window.sent || 0) + ' ' + document.querySelector('[type=password]').value.length")
[ "$got" = '"1 0"' ] || fail "expected one submit and an empty password field, got $got"

step "a password field the page turned into plain text is emptied and hidden too"
result "() => { const f = document.querySelector('[type=password]'); f.value = ''; f.form.onsubmit = () => { f.type = 'text'; return false; }; return 'reset' }" >/dev/null
pw click "$pass" >/dev/null
"$BOX" type-secret "Smoke test"
got=$(result "() => { const f = document.querySelector('form input:not([placeholder=user])'); return f.type + ' ' + f.value.length }")
[ "$got" = '"password 0"' ] || fail "expected an empty password field after the page showed it as text, got $got"
"$BOX" secret rm "Smoke test" >/dev/null; "$BOX" secret rm "Other site" >/dev/null

step "login: a fake phone answers, and the login lands in tab A once"
# A broker of its own, on a free port with its own folder (short: socket paths max 104 bytes).
BOX_BROKER_DIR=$(mktemp -d /tmp/abx.XXXXXX)
BOX_BROKER_PORT=$(python3 -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')
BOX_BROKER_VIEW_PORT=$(python3 -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')
export BOX_BROKER_DIR BOX_BROKER_PORT BOX_BROKER_VIEW_PORT
api="http://127.0.0.1:$BOX_BROKER_PORT"
"$BOX" broker run >"$WORK/broker.log" 2>&1 &
BROKER_PID=$!
for _ in $(seq 50); do [ "$(curl -s -o /dev/null -w '%{http_code}' "$api/api/state")" = 401 ] && break; sleep 0.1; done
code=$("$BOX" broker pair | sed -n 's/^Pairing code: \([A-Z0-9]*\) \([A-Z0-9]*\) .*/\1\2/p')
[ -n "$code" ] || fail "broker pair printed no code"
token=$(curl -sf -H 'Content-Type: application/json' -d "{\"code\": \"$code\", \"name\": \"Smoke phone\"}" "$api/api/pair" |
  python3 -c 'import json, sys; print(json.load(sys.stdin)["token"])')
phone() { curl -sf -H "Authorization: Bearer $token" -H 'Content-Type: application/json' "$@"; }
step "permission alone needs no login, and the app receives the local viewer port"
approval=(login example.com --ask "Create a free account" --as "Smoke test" --wait 0)
rc=0; "$BOX" "${approval[@]}" >"$WORK/ask.out" 2>&1 || rc=$?
[ "$rc" = 75 ] || fail "expected to wait for permission, got exit $rc"
id=$(phone "$api/api/state" | python3 -c 'import json, sys; s = json.load(sys.stdin); assert s["localViewerPort"] == int(sys.argv[1]); r, = s["requests"]; assert r["kind"] == "approval" and r["note"] == "Create a free account"; print(r["id"])' "$BOX_VIEW_PORT")
phone -d '{"allow":true}' "$api/api/requests/$id/answer" >/dev/null
"$BOX" "${approval[@]}" | grep 'allowed.*once' >/dev/null || fail "approval did not reach the CLI"
step "a paired device answers a login request"
result "() => { const f = document.querySelector('[type=password]'); document.querySelector('input').value = ''; f.value = ''; f.form.onsubmit = () => false; return 'reset' }" >/dev/null
"$BOX" login example.com --as "Smoke test" --wait 60 >"$WORK/login.out" 2>&1 &
login_pid=$!
id=""
for _ in $(seq 50); do
  id=$(phone "$api/api/state" | python3 -c 'import json, sys; r = json.load(sys.stdin)["requests"]; print(r[0]["id"] if r else "")')
  [ -z "$id" ] || break; sleep 0.2
done
[ -n "$id" ] || fail "the phone never saw the request: $(cat "$WORK/login.out")"
printf 'smoke-login-%s' "$RANDOM" > login-pw.txt
phone -d "{\"username\": \"login@example.com\", \"password\": \"$(cat login-pw.txt)\"}" "$api/api/requests/$id/answer" >/dev/null
rc=0; wait "$login_pid" || rc=$?
[ "$rc" = 0 ] || fail "login exited $rc: $(cat "$WORK/login.out")"
"$BOX" status | grep 'kept awake' >/dev/null || fail "the request didn't keep the box awake"
pw click "$user" >/dev/null; "$BOX" login example.com --username
pw click "$pass" >/dev/null; "$BOX" login example.com --password --no-enter
got=$(result "() => document.querySelector('input').value + ' ' + (document.querySelector('[type=password]').value === '$(cat login-pw.txt)')")
[ "$got" = '"login@example.com true"' ] || fail "login typed the wrong values: $got"
result "() => { document.querySelector('[type=password]').value = ''; return 'emptied' }" >/dev/null
rc=0; "$BOX" login example.com --password || rc=$?
[ "$rc" = 7 ] || fail "a second --password exited $rc, not 7"
if grep -F "$(cat login-pw.txt)" "$WORK/broker.log" "$WORK/login.out" >/dev/null; then fail "the password showed up in output"; fi

step "a login the user keeps goes into the vault, and signs in next time without them"
answer() {   # answer the one pending request with this JSON
  id=$(phone "$api/api/state" | python3 -c 'import json, sys; r, = json.load(sys.stdin)["requests"]; print(r["id"])')
  phone -d "$1" "$api/api/requests/$id/answer"
}
rc=0; "$BOX" login example.com --wait 0 >/dev/null 2>&1 || rc=$?
[ "$rc" = 75 ] || fail "nothing is saved yet, so login should ask: exit $rc"
printf "keep \\\"it\\\" & \$HOME '%s" "$RANDOM" > keep.txt   # characters a shell could trip over
body() { python3 -c 'import json, sys; print(json.dumps({"username": sys.argv[1], "password": open(sys.argv[2]).read(), "save": True}))' "$1" "$2"; }
answer "$(body first@example.com login-pw.txt)" | grep '"saved":true' >/dev/null || fail "the vault didn't take the login"
"$BOX" login example.com --cancel >/dev/null
rc=0; "$BOX" login example.com --again --wait 0 >/dev/null 2>&1 || rc=$?
[ "$rc" = 75 ] || fail "--again should ask the user: exit $rc"
answer "$(body kept@example.com keep.txt)" | grep '"saved":true' >/dev/null || fail "the vault didn't take the changed login"
"$BOX" login example.com --cancel >/dev/null
[ "$("$BOX" secret find example.com)" = '{"name": "example.com", "host": "example.com", "username": true, "totp": false}' ] || fail "secret find: $("$BOX" secret find example.com)"
[ -z "$("$BOX" secret find example.org)" ] || fail "secret find listed another site's login"
"$BOX" login example.com --wait 0 >"$WORK/saved.out" 2>&1 || fail "login asked although a login is saved"
grep "the user isn't needed" "$WORK/saved.out" >/dev/null || fail "login didn't use the saved login: $(cat "$WORK/saved.out")"
result "() => { document.querySelector('input').value = ''; return 'emptied' }" >/dev/null   # typing adds to what is there
pw click "$user" >/dev/null; "$BOX" login example.com --username
pw click "$pass" >/dev/null; "$BOX" login example.com --password --no-enter
typed=$(result "() => btoa(document.querySelector('input').value + ' ' + document.querySelector('[type=password]').value)")
[ "$typed" = "\"$(printf 'kept@example.com %s' "$(cat keep.txt)" | base64 | tr -d '\n')\"" ] || fail "the saved login was typed wrong"
result "() => { document.querySelector('[type=password]').value = ''; return 'emptied' }" >/dev/null

step "a new account gets a password from the box"
rc=0; "$BOX" login example.com --again --new-account --for "Globex" --wait 0 >/dev/null 2>&1 || rc=$?
[ "$rc" = 75 ] || fail "--new-account: exit $rc"
answer '{"username": "new@example.com", "create": true}' | grep '"saved":true' >/dev/null || fail "the new password wasn't saved"
"$BOX" secret list | grep -x "Globex (example.com)" >/dev/null || fail "the new account isn't in the vault"
for n in 1 2; do   # the password, then the field that repeats it: once held, once from the vault
  pw click "$pass" >/dev/null; "$BOX" login example.com --for Globex --password --no-enter
  got=$(result "() => { const f = document.querySelector('[type=password]'); window.made = window.made || f.value; const ok = f.value.length + ' ' + (f.value === window.made); f.value = ''; return ok }")
  [ "$got" = '"20 true"' ] || fail "new password, typing $n: $got"
done
"$BOX" secret rm "Globex (example.com)" >/dev/null; "$BOX" secret rm example.com >/dev/null

step "a kept sign-in: noticed while it lasts and when it ends"
export BOX_SESSIONS_FILE="$WORK/sessions.json"
"$BOX" sessions keep https://example.com/ --as "Example" | grep 'keeping the sign-in' >/dev/null || fail "sessions keep"
"$BOX" sessions check example.com | grep 'signed in' >/dev/null || fail "sessions check"
"$BOX" sessions list --json | python3 -c 'import json, sys; s, = json.load(sys.stdin); assert s["state"] == "in" and s["name"] == "Example" and "seen" not in s'
tabs=$(curl -sf "http://127.0.0.1:$BOX_CDP_PORT/json/list" | python3 -c 'import json, sys; print(sum(t["url"] == "https://example.com/" for t in json.load(sys.stdin)))')
[ "$tabs" = 1 ] || fail "the check left its tab open"

step "the gate shows the live view to a paired device only"
gate="http://127.0.0.1:$BOX_BROKER_VIEW_PORT"
http() { curl -s -o /dev/null -m 5 -w '%{http_code}' "$@" || true; }
desktop() {   # opens the desktop's own connection with these cookies; 101 means it is open
  http --http1.1 -H "Origin: $gate" -H "Cookie: $1" -H 'Connection: Upgrade' -H 'Upgrade: websocket' \
    -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: c21va2UtdGVzdC1zbW9rZQ==' -H 'Sec-WebSocket-Protocol: binary' "$gate/websockify"
}
[ "$(http "$gate/")" = 401 ] || fail "the gate let a stranger in"
ticket=$(phone -d '{}' "$api/api/viewer" | python3 -c 'import json, sys; print(json.load(sys.stdin)["ticket"])')
curl -sf -D "$WORK/gate.head" -o /dev/null -H 'Content-Type: application/json' -H "Origin: $gate" -d "{\"ticket\": \"$ticket\"}" "$gate/.agent-box/open"
pass_cookie=$(sed -n 's/^[Ss]et-[Cc]ookie: \(__Host-abx_gate=[^;]*\).*/\1/p' "$WORK/gate.head")
[ -n "$pass_cookie" ] || fail "the ticket gave no cookie"
curl -sf -D "$WORK/view.head" -o /dev/null -H "Cookie: $pass_cookie" "$gate/" || fail "the viewer didn't open with the pass"
view_cookie=$(sed -n 's/^[Ss]et-[Cc]ookie: \(abx_vnc=[^;]*\).*/\1/p' "$WORK/view.head")
[ "$(desktop "$view_cookie")" = 401 ] || fail "the desktop opened without the pass"
[ "$(desktop "$pass_cookie; $view_cookie")" = 101 ] || fail "the desktop didn't open with the pass"

step "login refuses a site with no page (exit 5), and asks no one with no phone paired (exit 8)"
rc=0; "$BOX" login nowhere.example || rc=$?
[ "$rc" = 5 ] || fail "no page: exit $rc, not 5"
"$BOX" broker unpair --all >/dev/null
[ "$(http -H "Cookie: $pass_cookie" "$gate/")" = 401 ] || fail "unpairing didn't end the live view"
rc=0; "$BOX" login example.com || rc=$?
[ "$rc" = 8 ] || fail "no phone: exit $rc, not 8"
kill "$BROKER_PID"; BROKER_PID=""
"$BOX" hold 0 >/dev/null

step "a download lands where agent-box files and get find it"
result "() => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['smoke download'])); a.download = 'smoke-download.txt'; document.body.append(a); a.click(); return 'clicked' }" >/dev/null
for _ in $(seq 20); do "$BOX" files | grep 'smoke-download.txt$' >/dev/null && break; sleep 0.5; done
"$BOX" files | grep 'smoke-download.txt$' >/dev/null || fail "the download isn't listed"
"$BOX" get smoke-download.txt "$WORK/" >/dev/null
[ "$(cat "$WORK/smoke-download.txt")" = "smoke download" ] || fail "the downloaded file's content is wrong"

step "an upload from this machine reaches the page"
printf 'upload from the host' > up.txt
result "() => { document.body.insertAdjacentHTML('beforeend', '<input type=file aria-label=attachment>'); return 'added' }" >/dev/null
pw click "$(ref button attachment)" >/dev/null 2>&1 || true
pw upload "$WORK/up.txt" >/dev/null
got=$(result "() => { const f = document.querySelector('[type=file]').files[0]; return f ? f.name + ':' + f.size : 'none' }")
[ "$got" = '"up.txt:20"' ] || fail "the page didn't get the upload: $got"

step "screenshot of the desktop"
"$BOX" shot "$WORK/shot.png" >/dev/null
[ "$(head -c 4 shot.png | tail -c 3)" = PNG ] || fail "screenshot isn't a PNG"

step "the browser uses the host's time zone; hold keeps the box awake"
tz=$("$BOX" exec printenv TZ)
got=$(result "() => Intl.DateTimeFormat().resolvedOptions().timeZone")
case "$tz:$got" in "$tz:\"$tz\""|UTC:\"Etc/UTC\"|Etc/UTC:\"UTC\") ;; *) fail "browser time zone $got, box TZ $tz" ;; esac
"$BOX" hold 5 >/dev/null
"$BOX" status | grep 'kept awake' >/dev/null || fail "status doesn't show the hold"
"$BOX" hold 0 >/dev/null
{ "$BOX" doctor || true; } | grep "ok   box is running" >/dev/null || fail "doctor does not see the box"

step "tab cleanup: idle tabs are closed; typed input and the last tab are kept"
"$BOX" exec pgrep -f 'box-tidy watch' >/dev/null || fail "the tab watcher isn't running"
"$BOX" exec pgrep -x earlyoom >/dev/null || fail "earlyoom isn't running"
pw tab-new https://example.net/ >/dev/null                     # a tab nobody typed in
pw tab-new https://example.org/ >/dev/null
result "() => { document.body.insertAdjacentHTML('beforeend', '<input aria-label=draft>'); document.querySelector('[aria-label=draft]').value = 'unsent'; return 'typed' }" >/dev/null
"$BOX" tabs | grep 'typed input' | grep 'example.org' >/dev/null || fail "'tabs' doesn't mark the tab with typed input"
"$BOX" tidy 0 >/dev/null
"$BOX" tabs | grep 'example.org' >/dev/null || fail "tidy closed a tab with typed input"
if "$BOX" tabs | grep 'example.net' >/dev/null; then fail "tidy left an idle tab open"; fi
"$BOX" tidy log | grep 'closed example.net' >/dev/null || fail "the log doesn't name the closed tab"
# Memory pressure, simulated with a floor no box can meet: idle tabs go, the typed one stays.
pw tab-new https://example.net/ >/dev/null
out=$("$BOX" exec box-tidy pressure --floor-mb 999999 --goal-mb 999999 --grace 0)
[[ "$out" == *"closed example.net"* ]] || fail "memory pressure didn't close the idle tab: $out"
"$BOX" tabs | grep 'example.org' >/dev/null || fail "memory pressure closed a tab with typed input"
# Even with --force, which also closes tabs holding typed input, one tab always stays.
"$BOX" exec box-tidy run --older-than 0 --force >/dev/null
[ "$("$BOX" tabs | head -n 1 | cut -d' ' -f1)" = 1 ] || fail "expected exactly one tab left: $("$BOX" tabs | head -n 1)"
pw tab-new >/dev/null
pw goto https://example.com >/dev/null

step "logins survive a restart, session-only ones too"
result "() => { document.cookie = 'smoke=kept; max-age=3600; path=/'; document.cookie = 'session=kept; path=/'; return document.cookie }" >/dev/null
pw detach >/dev/null
"$BOX" down
"$BOX" up >/dev/null
pw attach --cdp="http://127.0.0.1:$BOX_CDP_PORT" >/dev/null
pw tab-new >/dev/null
pw goto https://example.com >/dev/null
got=$(result "() => document.cookie")
[[ "$got" == *smoke=kept* ]] || fail "cookie lost after restart: $got"
[[ "$got" == *session=kept* ]] || fail "session cookie lost after restart: $got"

echo; echo "PASS: smoke test on $RT"
