# The login broker and the sign-in app

How an agent asks the user for a sign-in, and how the answer reaches the box. This file is the
contract between the broker (`box-broker.mjs`), the command (`agent-box login`, `agent-box broker`)
and the sign-in app (`app/`). Change it in the same commit as the code.

## What it does

An agent that reaches a sign-in page runs `agent-box login <site>`. When the box's vault has a login
for that site, the command says so and the user isn't asked at all (see "Saved logins"). Otherwise the
broker, a small service on the machine that runs the box, sends a notification to the user's paired
devices. The user opens the Agent Box app, fills the username and password (the iPhone keyboard can
fill them from a password manager) and taps Send. The broker types them into the page in the box. The
values are used once, and stored only if the user ticks that, in the box's vault. They never reach the
agent's output.

The app handles six kinds of request.

| Kind          | The app shows                                   | The agent then                                  |
| ------------- | ----------------------------------------------- | ----------------------------------------------- |
| `credentials` | Username and password fields, Send, Deny; for a new account an email field | types each into the field it clicked |
| `code`        | One field for a code sent by text, email or app | has it typed into the focused code field        |
| `link`        | One field for a link the site emailed           | looks at the new tab the broker opened it in    |
| `device`      | What to approve, the number to match, a link, Done, Can't | continues: the site has the approval  |
| `approval`    | Requested action, Allow once, Deny              | acts only on explicit approval                  |
| `handoff`     | What to do, a link to the live view, Done, Can't | continues once the user taps Done               |

## Parts

- **`box-broker.mjs`**: Node, no dependencies. `node box-broker.mjs run` is the service. The same
  file (or a sibling) holds the client that `agent-box login` and `agent-box broker` call.
- **App listener**: HTTP on `127.0.0.1:$BOX_BROKER_PORT` (default 6070). It serves the app's
  files and `/api/*`. Tailscale Serve publishes it to the user's own devices:
  `tailscale serve --bg --https=8444 http://127.0.0.1:6070`.
- **Gate to the viewer**: HTTP on `127.0.0.1:$BOX_BROKER_VIEW_PORT` (default 6071). It passes a browser
  on to the viewer only when a paired device let it in (see "The viewer gate").
- **Agent listener**: HTTP on a Unix socket, `$BOX_BROKER_DIR/agent.sock` (mode 600). Only programs
  of the same user can reach it. Web pages and other devices can't, so they can't create requests.
- **State**: `$BOX_BROKER_DIR/state.json` (mode 600, folder mode 700). `BOX_BROKER_DIR` defaults to
  `${XDG_CONFIG_HOME:-$HOME/.config}/agent-box/broker`. It holds the push keys, the paired devices
  (token hashes, push subscriptions) and the history. Requests and the values typed for them live
  in memory only.
- **`app/`**: the sign-in app, plain HTML, CSS and JavaScript with no build step:
  `index.html`, `app.css`, `app.js`, `sw.js`, `manifest.webmanifest`, `icon-180.png`,
  `icon-192.png`, `icon-512.png`.

## Rules for values

A value is a username, a password, a code or a link that the user sent, or a password the broker made
for a new account.

- Values live in the broker's memory only. The broker keeps each as a Buffer and zeroes it when
  the value is dropped. The request body a value arrived in is a JavaScript string, which the
  broker doesn't keep and the runtime frees in its own time. Values are never written to
  logs, history, error messages or any API response. They reach the disk in one case: the user asked
  to save the login, or to make a new account. Then the broker passes username and password on stdin
  to `agent-box secret save`, which puts them in the box's encrypted vault. The username is briefly in
  a command line inside the box; the password never is.
- No agent endpoint returns a value. The broker types a value by running
  `agent-box type-stdin` with the value on stdin (see "Typing").
- A password or code is typed once: it is dropped as soon as it has been typed (exit 0). The
  username is dropped with the password, and can be typed again until then, for a field the agent
  got wrong. Whatever is left is dropped when its hold runs out, also while one is being typed.
- A typing that has started can't be taken back. A cancel, or the end of the hold, during a typing
  drops the held values at once; the typing ends by itself, and a cancelled request stays
  cancelled. When the broker stops, it waits up to 10 seconds for a typing to end, so the password
  field is still emptied.
- Holds: `credentials` values for `BOX_BROKER_HOLD_SECONDS` (default 300) after the answer, a
  `code` for 120 seconds.

## Request

```json
{
  "id": "r_k3v9x2m8",
  "kind": "credentials",
  "site": "github.com",
  "page": { "title": "Sign in to GitHub", "url": "https://github.com/login" },
  "agent": "Claude: publish the package",
  "note": null,
  "account": null,
  "newAccount": false,
  "create": false,
  "saved": false,
  "show": null,
  "openUrl": null,
  "viewerUrl": null,
  "status": "pending",
  "createdAt": 1700000000000,
  "expiresAt": 1700001800000
}
```

- `id`: `r_` and 8 random characters.
- `site`: a host name, lower case, with no scheme, path or leading `www.`.
- `page`: what the broker itself saw in the box for that site, the title and the address without
  its query or fragment. The app shows it, so the user sees the real page and not the agent's word.
- `agent`: an optional label, at most 60 characters. `note`: at most 200 characters, required for
  `approval`, `device` and `handoff`. Keep secrets out of both fields.
- `account`: whose account it is, at most 60 characters, or null. It tells apart the logins of a
  sign-in page that several companies share, and names the entry in the vault.
- `newAccount`: a `credentials` request where the agent is on a sign-up form. `create`: the user
  answered that the box should make the account. `saved`: the login is in the vault.
- `show` and `openUrl`: for `device` only. The number or code to match, at most 20 characters, and the
  `https` page where the user approves.
- `viewerUrl` is the published viewer address, or null. The local app uses the broker's
  `localViewerPort` on 127.0.0.1. A remote app accepts only the HTTPS root of its own host on
  port 8443. An approval has no viewer link.
- Times are milliseconds since 1970. A request expires `BOX_BROKER_REQUEST_MINUTES` (default 30)
  after it was made.

Status:

| Status      | Meaning                                                                    |
| ----------- | -------------------------------------------------------------------------- |
| `pending`   | Waiting for a device                                                      |
| `ready`     | Answered; values are held until the agent has them typed (`credentials`, `code`) |
| `done`      | The password or code was typed, the link was opened, or the user tapped Done |
| `approved`  | The user allowed one specific action                                        |
| `handled`   | The user finished a login, code or link in the viewer                      |
| `unused`    | Answered, but the hold ran out before the password or code was typed       |
| `denied`    | The user tapped Deny or Can't                                              |
| `expired`   | Nobody answered in time                                                    |
| `cancelled` | The agent withdrew it                                                      |

Every status after `ready` is final and goes to the history as
`{ "id", "kind", "site", "agent", "status", "at" }`. The history keeps the last 200.

Two sites are the same site when the hosts are equal after dropping a leading `www.`, or one is a
subdomain of the other. This is the rule `box-type` uses.

## Agent API (Unix socket)

JSON in and out. Errors are `{ "error": "<code>", "detail": "<plain sentence>" }`.

**`POST /agent/requests`** `{ "kind", "site", "agent"?, "note"?, "account"?, "newAccount"?, "show"?, "openUrl"?, "viewerUrl"? }`

Returns `{ "request": Request }`: 201 for a new one, 200 when a `pending` or `ready` request of the
same kind and site exists, which is returned as it is with no second notification. It also returns
200 with a request of the same kind and site that ended `denied`, `expired`, `handled` or `done` in the last
30 minutes when no agent response has carried that end yet. That one is returned once, so an agent
that stopped waiting (exit 75) still learns the answer by running the same command. Before making
a new request the broker checks, and fails without notifying anyone:

- 409 `no_device`: no device is paired that is for this agent.
- 503 `box_unreachable`: `http://127.0.0.1:$BOX_CDP_PORT/json/list` doesn't answer.
- 422 `no_page`: no page in the box is on that site. The agent must open the sign-in page first.
- 422 `invalid`: a bad kind, site, note or viewerUrl.

For approvals and handoffs, the normalized host, label and note must all match for a retry. For a
`device` request the host, note and number must match, so a new number makes a new request. For the
other kinds, the account must match, and so must the label when both have one. An agent that asked
with `--for` gives it with every command: a request with an account and one without are not the same.
An approval requires a page on that exact normalized host. An unseen `approved` result stays
available only until the original request deadline. A single caller can receive it, even when
several are waiting. A second read by ID gets 409 `already_used`. A new command after delivery
asks again. The history records the site and decision, with no action text.

A new request sends a push notification to every paired device that has notifications on, unless a
program is the screen for that agent (see `agents` under `POST /api/pair`).

**`GET /agent/requests?site=<site>`** returns `{ "requests": [Request] }`: the `pending` and `ready`
requests for that site (all sites without `site`). `agent-box login <site> --cancel` uses it, and
cancels only those with its own label (or no label), and with `--for` only that company's.

**`GET /agent/requests/<id>?wait=<seconds>`** returns `{ "request": Request }` as soon as the status
is not `pending`, or after `wait` seconds (0 to 300, default 0). 404 `not_found` for an unknown id.

**`POST /agent/requests/<id>/cancel`** returns `{ "request": Request }`. Only a `pending` or `ready`
request changes.

**`POST /agent/type`** `{ "site", "field": "username" | "password" | "code", "account"?: string, "enter"?: boolean, "page"?: string, "keyboard"?: boolean }`

Types the held value for that site into the field the agent focused. Returns
`{ "exit": <number>, "message": "<a plain sentence>" }` with the exit code of the typing
command: 0 typed, 3 no focused field of that kind, 4 more than one page qualifies, 5 the field is
on another site, 1 anything else. 404 `nothing_held` when no value of that field is held for the
site, or when the user left the username empty (`detail` says so). `enter` defaults to true for
`password` and `code`, and is ignored for `username`. One typing runs at a time. The message is
the broker's own sentence for that exit code, never what the typing command printed: `box-type`
names the page by its title, which the page controls and which can hold a value.

**`GET /agent/status`** returns
`{ "version", "port", "devices": [{ "id", "name", "push": boolean, "lastSeenAt" }], "pending": <number> }`.

**`POST /agent/pair`** returns `{ "code", "expiresAt" }`. The code is 8 characters from
`ABCDEFGHJKLMNPQRSTUVWXYZ23456789`, valid for 10 minutes and for one pairing. A new code replaces
the old one.

**`POST /agent/unpair`** `{ "deviceId" }` or `{ "all": true }` returns `{ "removed": <number> }`.

**`POST /agent/push-test`** returns `{ "sent": <number>, "failed": <number> }`.

## App API (TCP)

JSON in and out, same error shape. Every `/api/*` request except `POST /api/pair` needs
`Authorization: Bearer <token>`, else 401 `unauthorized`. Every POST needs
`Content-Type: application/json`, a body of at most 16 KB, and, when it has an `Origin` header, an
origin whose host equals the `Host` header, else 403 `forbidden`.

**`POST /api/pair`** `{ "code", "name", "agents"?: string }` returns `{ "deviceId", "token", "agents" }`. The code is compared
without regard to case or spaces. 403 `bad_code` for a wrong or expired code. After 5 wrong tries
the current code stops working, and the endpoint answers 429 `too_many_tries` until a new code is
made. `name` is at most 40 characters. The token is 32 random bytes in base64url. The broker stores
only its SHA-256 and compares in constant time.

`agents` is for a program that runs agents of its own and wants to be their screen. It is the start of
the labels those agents give (`--as` or `$AGENT_BOX_AS`), at most 40 characters. That device then gets
only their requests and history, and can answer nothing else (404 `not_found`). While it is connected,
which is to say it called in the last `BOX_BROKER_SCREEN_SECONDS` (default 60), the broker leaves
telling the user about them to that program. The user's other devices list these requests too, and
get the notification only when the program is away. A program that is paired this way does not count as
a device for any other agent: with nothing else paired, that agent gets 409 `no_device`.

**`GET /api/state?since=<rev>&wait=<seconds>`**

```json
{
  "rev": 42,
  "localViewerPort": 6080,
  "viewerGate": true,
  "version": "1.5.0",
  "device": { "id": "d_p4q8", "name": "iPhone", "agents": null },
  "push": { "publicKey": "<base64url P-256 point>", "subscribed": true },
  "requests": [],
  "sessions": [{ "site": "example.com", "name": "Example", "url": "https://example.com/me", "state": "in", "checkedAt": "2026-01-01T09:00:00Z", "okAt": "2026-01-01T09:00:00Z" }],
  "history": []
}
```

`requests` holds the `pending` requests, oldest first. `sessions` holds the kept sign-ins (see "Kept
sign-ins"). `history` holds the newest 30, newest first.
`rev` grows by one with every change. With `since` and `wait` (0 to 25), the call returns when
`rev` is greater than `since`, or after `wait` seconds. With neither it returns at once. `rev`
starts again at 1 when the broker restarts, so a `since` greater than `rev` also returns at once;
the app then takes the new `rev`.

**`POST /api/requests/<id>/answer`**, body by kind:

- `credentials`: `{ "username", "password", "save"?: true }`. The password must not be empty. The
  username may be. With `save` the login goes into the box's vault too. If the vault refuses, the
  sign-in goes on and the answer says `"saved": false`.
- `credentials`, to make an account: `{ "username", "create": true }`, with no password. The broker makes
  one of 20 characters and saves it before anyone can use it. If the vault refuses, the answer is 502
  `not_saved` and the request stays open.
- `code`: `{ "code" }`, not empty.
- `link`: `{ "link" }`, an `https` address of at most 4096 characters. The broker opens it in a new tab
  of the box. 502 `not_opened` when the browser refuses; the request stays open.
- `handoff` and `device`: `{}`.
- `approval`: exactly `{ "allow": true }`. Empty or ambiguous responses cannot grant permission.

Other values are at most 1024 characters. Returns `{ "ok": true }`, and for `credentials` also
`"saved"`. 404 `not_found`, 409 `not_pending`,
409 `answering` while an earlier answer is still being saved or opened (the request stays open),
422 `invalid`.

**`POST /api/requests/<id>/deny`** `{}` returns `{ "ok": true }`. Same errors.

**`POST /api/requests/<id>/handled`** accepts only `{}` on a pending `credentials`, `code` or `link`
request. It returns `{ "ok": true }` and ends the request without holding or typing a value.
Opening the viewer alone has no effect on the request.

**`POST /api/viewer`** `{ "code"?: true }` lets one browser in to the viewer. It returns
`{ "ticket", "seconds" }`, or `{ "code", "seconds" }` with eight characters for the user to type. 403
`forbidden` for a program's screen, 404 `not_found` when the gate is off (`viewerGate` is false).

**`POST /api/push/subscribe`** `{ "subscription": <PushSubscription.toJSON()> }` returns
`{ "ok": true }`. The endpoint must be `https` on a known push service: `*.push.apple.com`,
`fcm.googleapis.com`, `*.push.services.mozilla.com`, `*.notify.windows.com`, plus the hosts in
`BOX_BROKER_PUSH_HOSTS` (comma separated, for tests; `http` is allowed for those). Else 422
`invalid`. The broker keeps the request's origin with the subscription, for notification links.

**`POST /api/push/unsubscribe`** `{}` and **`POST /api/push/test`** `{}` return `{ "ok": true }`.
The test answers 409 `not_subscribed` when this device has no subscription, and 502 `push_failed`
with the push service's status in `detail` when it fails.

**`POST /api/unpair`** `{}` removes this device and returns `{ "ok": true }`.

Static files: `GET /` is `index.html`, and `GET /<name>` serves the files of `app/` listed under
"Parts", nothing else (404 `not_found`; 405 for a method other than GET or HEAD). Every response carries `Cache-Control: no-cache`,
`X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer` and, for HTML,
`Content-Security-Policy: default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`.
So the app has no inline scripts or styles and loads nothing from other sites.

## The viewer gate

The viewer has no password of its own: it trusts whoever reaches port 6080 on this machine. The gate,
on port 6071, is what to publish where people other than the user can connect.

- A browser that comes for the first time gets a page that asks for a code, with status 401. Nothing it
  sends reaches the viewer.
- The app puts a ticket in its live view link, `https://<host>:8443/#gate=<ticket>`. The page takes the
  ticket out of the address and sends it to `POST /.agent-box/open` as `{ "ticket" }`. For another
  browser, the user gets a code in the app's settings and types it there, sent as `{ "code" }`.
- Both work once, for `BOX_BROKER_PAIR_MINUTES`. Five wrong codes end a code. A new code replaces the
  last one. The answer is 403 `bad_code`, or 429 `too_many_tries`.
- The browser then holds the cookie `__Host-abx_gate` (`HttpOnly`, `Secure`, `SameSite=Lax`). Because of
  `Secure`, the gate needs HTTPS in front. `state.json` keeps the cookie's hash with the device that let
  the browser in, for at most 10 browsers each.
- A browser stays let in for 30 days after its last visit. Unpairing the device ends that at once and
  closes its open live views.
- The gate removes its cookie before it passes a request on, and opens the desktop's WebSocket only when
  `Origin` matches `Host`. It keeps `Host` as it came, so the proxy in front must too.
- When its port is in use, the broker logs that and runs without the gate.

## Push notifications

Web Push with VAPID (RFC 8292) and `aes128gcm` payloads (RFC 8291), written with `node:crypto`.
The VAPID `sub` is `https://github.com/kdpa-llc/agent-box`. Headers: `TTL` is the seconds until the
request expires, `Urgency: high`. A 404 or 410 from the push service removes that subscription.

The payload is declarative Web Push JSON, which Safari can show even without the service worker,
and which `sw.js` reads on other browsers:

```json
{
  "web_push": 8030,
  "notification": {
    "title": "Sign-in request",
    "body": "Claude wants to sign in to github.com",
    "tag": "r_k3v9x2m8",
    "navigate": "https://mac.example.ts.net:8444/#/r/r_k3v9x2m8"
  }
}
```

| Kind          | Title           | Body                                              |
| ------------- | --------------- | ------------------------------------------------- |
| `credentials` | Sign-in request | `<agent, or "An agent"> wants to sign in to <site>` |
| `credentials`, new account | New account | `<agent, or "An agent"> asks to create an account on <site>` |
| `code`        | Code needed     | `<site> is asking for a code`                     |
| `link`        | Link needed     | `<site> sent a link by email`                     |
| `device`      | Approve on your device | `<site>: <note>`                            |
| `approval`    | Permission requested | `Review the request for <site>`                |
| `handoff`     | Your turn       | `<site>: <note>`                                  |
| test          | Agent Box       | `Notifications work.`                             |

`navigate` is the subscription's stored origin plus `/#/r/<id>` (`/` for the test, whose `tag` is
`test`). A notification never contains a value.

## Typing

The broker runs `$BOX_BROKER_TYPE_CMD` (default: the `agent-box` next to it) as

```
agent-box type-stdin --kind <username|password|totp> --url <site> [--enter] [--clear-after 3] [--page <text>] [--keyboard]
```

with the value on stdin. `type-stdin` is a command of `agent-box` that pipes stdin to `box-type` in
the box, exactly as `type-secret --from-file` does today, and exits with `box-type`'s code. Field
`code` is kind `totp`. A password with `enter` gets `--enter --clear-after 3`; a code with `enter`
gets `--enter`.

## Saved logins

`agent-box login` looks in the box's vault before it asks anyone. `agent-box secret find <site>` runs
`box-vault-logins.py` in the box, which prints a line of JSON for each entry on that site: its name,
host, and whether it has a username and a 2FA code. No value leaves the box. Then:

- An entry on that exact host wins over one on a parent or child domain.
- With `--for <company>`, only an entry named `Company (host)` for that whole company fits, whatever
  the case and punctuation: `Arm` is not `Charm`. When several fit, or when the site has entries that
  name no company, the command exits 4 and lists the names.
- Without it, an entry named `Company (host)`, which is what the broker saves when a request has an
  account, is never used on its own: another company's page may be on the same host. The command exits
  4 and lists the names.
- `--entry <name>` picks one by name.

The value is typed with `agent-box type-secret`, so the same site and field checks apply. A login the
user has just sent is typed before a saved one. A request that is already open also comes first.

## Kept sign-ins

`agent-box sessions keep <address>` records a page that only a signed-in user sees, in
`${XDG_CONFIG_HOME:-$HOME/.config}/agent-box/sessions.json` (mode 600): the address without its query,
where it landed, and dates. It stores no cookie. `agent-box sessions check` opens each page in a tab
behind the others, waits until it stops changing, and closes it. A visit is use, so a session that the
site ends after some idle time goes on. The site's own limits still apply.

Signed out means that the page shows a password field, moved to a sign-in address or another site, or
shows a "Sign in" button it did not have when it was recorded. A page that doesn't load changes nothing.

The broker runs `agent-box sessions check --due 20 --start` when a visit is 20 hours old. It starts the
box if needed, and the box stops again by itself.

## Commands

For agents:

```
agent-box login <site> [--for <company>] [--again] [--as <label>] [--wait <seconds>]
agent-box login <site> --new-account [--for <company>] [--note "<what to know first>"]
agent-box login <site> --username [--page <text>]
agent-box login <site> --password [--no-enter] [--page <text>] [--keyboard]
agent-box login <site> --code [--no-enter] [--as <label>] [--wait <seconds>] [--page <text>]
agent-box login <site> --link [--as <label>] [--wait <seconds>]
agent-box login <site> --device "<what to approve>" [--show <number>] [--open <https address>]
agent-box login <site> --ask "<one action>" [--as <label>] [--wait <seconds>]
agent-box login <site> --human "<what to do>" [--as <label>] [--wait <seconds>]
agent-box login <site> --cancel
agent-box sessions list [--json] | keep <address> [--as <name>] | check [<site>] [--due <hours>] [--start] | drop <site>
```

- `login <site>` exits 0 at once when a login is saved. Else it asks for a username and password and
  waits. It exits 0 once they are held, and says what to run next. Run again while they are held, it
  exits 0 at once. `--again` skips the saved login, because the site refused it.
- `--new-account` asks whether to create an account. When a login is saved, it says so instead.
- `--username` and `--password` type the held value into the field the agent clicked, or the saved one.
- `--code` types the 2FA code of the saved login. Without one it asks for a code, waits, and types it
  into the focused code field. If the typing fails (exit 3, 4 or 5), the code stays held for its 120
  seconds, and the same command types it again.
- `--link` asks for the link the site emailed, and exits 0 once it is open in a new tab.
- `--device` asks the user to approve on their own device, and exits 0 when they tap Done.
- `--ask` reports a decision. Only an explicit Allow once returns 0. The agent performs the action.
- `--human` asks the user to do a step in the live view, and exits 0 when they tap Done.
- `--wait` is how long one call waits (default 100 seconds, at most 300). The request itself lives
  for 30 minutes, and the same command picks it up again.
- `--as`, or `$AGENT_BOX_AS`, is the label the app shows. It also keeps two agents at the same page
  apart: what one was sent is not typed for the other.
- A new request keeps the box awake for its 30 minutes. It never shortens a longer hold.

Exit codes:

| Code | Meaning                                                                         |
| ---- | ------------------------------------------------------------------------------- |
| 0    | Done: values are held, a value was typed, the user approved once or tapped Done               |
| 2    | Wrong usage                                                                     |
| 3    | No focused field of the right kind; nothing typed                               |
| 4    | More than one page qualifies; add `--page`. Or several saved logins fit; add `--for` or `--entry` |
| 5    | No page on that site in the box (or the box isn't running), or the focused field is on another site |
| 6    | The user denied it                                                              |
| 7    | The request expired or was cancelled, or nothing is held for that site          |
| 8    | The broker isn't running, or no device is paired; use another way to sign in     |
| 9    | The user finished in live view. Check the page and skip typing.                    |
| 75   | Still waiting for the user; run the same command again                          |

For the user:

```
agent-box broker on        install and start the service (macOS: a launch agent)
agent-box broker off       stop and remove it
agent-box broker status    whether it runs, paired devices, the app addresses
agent-box broker pair      print a pairing code and the app addresses
agent-box broker unpair <device id>|--all
agent-box broker test      send a test notification
agent-box broker run       run in the foreground (what the service runs)
```

## Settings

Environment variables, read by the service and the client. `agent-box broker on` writes the first
four into the launch agent, with `BOX_SESSIONS_FILE` and `BOX_MEMORY`, because the broker can start the box.

| Variable                       | Default                                           |
| ------------------------------ | ------------------------------------------------- |
| `BOX_BROKER_DIR`               | `${XDG_CONFIG_HOME:-$HOME/.config}/agent-box/broker`, at most 92 bytes (socket path limit) |
| `BOX_BROKER_PORT`              | 6070                                              |
| `BOX_CDP_PORT`                 | 9222, the box's browser control                   |
| `BOX_VIEW_PORT`                | 6080, the local viewer                            |
| `BOX_BROKER_VIEW_PORT`         | 6071, the gate to the viewer; 0 switches it off   |
| `BOX_BROKER_HOLD_SECONDS`      | 300, how long a username and password are held    |
| `BOX_BROKER_CODE_HOLD_SECONDS` | 120, how long a code is held                      |
| `BOX_BROKER_REQUEST_MINUTES`   | 30, how long a request waits for the user        |
| `BOX_BROKER_PAIR_MINUTES`      | 10, how long a pairing code works                 |
| `BOX_BROKER_SCREEN_SECONDS`    | 60, how long a program's screen counts as connected after its last call |
| `BOX_BROKER_PUSH_HOSTS`        | none; extra push hosts, for tests                 |
| `BOX_SESSIONS_FILE`            | `${XDG_CONFIG_HOME:-$HOME/.config}/agent-box/sessions.json` |
| `BOX_SESSIONS_HOURS`           | 20, how old a visit to a kept sign-in may get; 0 switches the visits off |
| `BOX_BROKER_TYPE_CMD`          | the `agent-box` next to the broker                |
| `BOX_BROKER_APP_DIR`           | `app/` next to the broker                         |
| `AGENT_BOX_AS`                 | none; the label `login` sends when `--as` is missing |

Times may be fractions, so tests can use short ones. The log never holds a request body.

## The sign-in app

The app fits screens 320 pixels wide and up. At 820 pixels it puts notifications and history
beside requests. On desktop a notification focuses the first form field or the approval card
itself. Enter advances from username to password. On iPhone it works as a Home Screen app.

- **Pair**, when there is no token: a field for the 8-character code and a field for the device's
  name. In a browser tab on an iPhone it first says how to add the app to the Home Screen, because
  notifications only work there and a Home Screen app has its own storage.
- **Requests**, the home view: one card per pending request, then the history. With nothing
  pending it says so.
  - `credentials`: the site in large type, the page's title and address, the agent's label, a
    username field (`autocomplete="username"`) and a password field
    (`autocomplete="current-password"`) so the keyboard offers the password manager, then Send and
    Deny. A box, not ticked, saves the login in the box. For a new account, a ticked box asks only
    for the email address and leaves the password to the box.
  - `code`: one field (`autocomplete="one-time-code"`, `inputmode="numeric"`), Send and Deny.
  - `link`: one field for the address, Send and Deny.
  - `device`: the note, the number in large type, a button to the page, Done and Can't.
  - `approval` shows the action with Allow once and Deny.
  - Login and code cards offer Open live view when available. Return to the form or confirm manual completion.
  - `handoff`: the note, Open live view (when `viewerUrl` is set), Done and Can't.
  - Each card shows when it expires. A notification opens `/#/r/<id>`, which brings that card
    into view.
- **Settings**: notifications (turn on, send a test), a code for the live view in another browser (when
  `viewerGate` is true), the device's name, Unpair, the version.

The app keeps its token in `localStorage` under `agentbox.token`. It keeps no value anywhere: it
clears a form as soon as it is sent, and never puts a value in an address or in storage. It follows
changes with `GET /api/state?since=<rev>&wait=25` in a loop, and reloads the state when it comes to
the front. A 401 drops the token and shows Pair.

`sw.js` handles `push` (shows `notification.title`, `body` and `tag`, with `navigate` as its link)
and `notificationclick` (focuses the app and goes to the link, or opens it). It caches nothing.

## What this does not protect against

- A program running as the same user can create requests, and can read a password field in the box
  in the moment after it is filled. The app shows the page the broker saw, and `box-type` types
  only on that site and empties the field 3 seconds after a password.
- A login in the vault can be typed by any program running as the same user, on its own site only.
  Save the logins you would let an agent use without asking.
- An address opened with `--link` is one the user sent. The broker checks only that it is `https`.
- Anyone who can reach port 6080 can use the viewer. On this machine that is every program. Publish the
  gate instead where other people can connect.
- Anyone with a paired device can answer requests, and can open the viewer through the gate. Pairing needs a code that only a program on the
  machine can make.
