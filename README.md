<div align="center">

# 🖥️ Agent Box

### A computer for your AI agents. You watch, and take over from your phone.

Give Claude Code, Codex and other coding agents their own Linux desktop with a real Chromium, saved logins and a password vault. Agents drive the browser with Playwright; you watch in any browser and take over whenever a step needs a person. It runs on your Mac or Linux machine, and only while it's used.

[![npm version][npm-version-badge]][npm-package]
[![npm downloads][npm-downloads-badge]][npm-package]
[![Node.js 18+][node-badge]][nodejs]
[![CI][ci-badge]][ci-workflow]
[![CodeQL][codeql-badge]][codeql-workflow]
[![License: MIT][license-badge]][license-file]
[![Platform: macOS | Linux][platform-badge]](#-choose-a-container-tool)
[![Agent Skills][skills-badge]][agent-skills]

[![GitHub Stars][stars-badge]][stargazers]
[![GitHub Issues][issues-badge]][repo-issues]
[![GitHub Last Commit][commit-badge]][commits]
[![PRs Welcome][prs-badge]][contributing]

[🚀 Quick start](#-quick-start) · [🧰 Container tools](#-choose-a-container-tool) · [📲 Sign in from your computer or phone](#-sign-in-from-your-computer-or-phone) · [🔐 Passwords](#-passwords) · [⌨️ Commands](#️-cli-reference) · [💖 Support](#-support-the-project)

<img src="https://raw.githubusercontent.com/kdpa-llc/agent-box/main/docs/desktop.png" alt="The agent box desktop: Chromium with a taskbar, as seen in the web viewer" width="720">

</div>

Coding agents are good at the web until a site wants a login, blocks headless browsers, or needs a person for a CAPTCHA. Agent Box gives them a browser that behaves like yours: it keeps cookies, shows a real screen, and lets you step in. It's the same recipe as Anthropic's computer-use demo and E2B's desktop sandbox, packaged as one command for the machine you already have.

- 🖥️ **A real desktop**: Linux, Chromium and a taskbar, viewable in any browser.
- 🤖 **Driven with Playwright**: agents use `playwright-cli` over Chromium's remote-control port instead of clicking on pixels, with desktop screenshots and mouse and keyboard control when they need them.
- 📱 **Watch and take over from your phone** through the web viewer and Tailscale.
- 📲 **Sign in from your computer or phone**: answer a request in the sign-in app. You can grant permission once, enter a login or open the viewer.
- 🔐 **Passwords agents don't see**: a KeePassXC vault inside the box. Agents type entries into the right page, on the right site only, without the values reaching their output.
- 📥 **Downloads and uploads**: files the browser downloads stay in the box until an agent copies them out, and agents upload files from your machine into pages.
- 🍪 **Logins that persist** between runs.
- 💤 **Runs only while used**: starts in seconds and stops itself after 20 idle minutes.
- 🧩 **Agents already know how to use it**: setup adds an [Agent Skill][agent-skills] for Claude Code, Codex and others.

> [!IMPORTANT]
> The vault keeps passwords out of agents' chats, commands and logs, but it isn't a wall against them: they control the box, so one that sets out to read a password can. Store only test or low-risk accounts there, never your email, bank or cloud admin accounts. See [🛡️ Security and privacy](#️-security-and-privacy).

## 🧰 Choose a container tool

The box runs in a container. You need Node and one of these:

| Container tool                  | Runs on                                       | Cost                     | Notes                                                                                                                                                         |
| ------------------------------- | --------------------------------------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 🍎 **Apple's `container`**      | Macs with Apple silicon and macOS 26 or later | Free, open source        | **The default there.** Each box is its own small VM, and all its memory comes back when it stops. Setup installs it with Homebrew.                            |
| 🐳 **Colima** with Docker       | Macs, Linux                                   | Free, open source        | `brew install colima docker`, then `colima start`. Its VM stays on after the box stops, until `agent-box off`.                                                 |
| 🐳 **Docker Desktop, OrbStack** | Macs                                          | Paid for some businesses | Docker Desktop is paid for companies with 250 or more people or $10M or more in revenue; OrbStack is paid for commercial use. The VM stays on, like Colima's. |
| 🐧 **Docker Engine, Podman**    | Linux                                         | Free, open source        | No VM at all: the box is a plain container. Good for an always-on Linux server.                                                                               |

CI tests Docker on Linux (x64 and arm64) and Podman on every change. Apple's `container` is tested by hand, since GitHub's Mac runners can't run it.

## 🚀 Quick start

### 1. Install

**Through your agent:** open a session in your coding agent (Claude Code, Codex, T3 Code or similar) and paste this line:

```text
Install agent-box from https://github.com/kdpa-llc/agent-box by following the Quick start section of its README.
```

The agent installs it, and asks you which container tool to use if you have more than one, and where to add its skill.

**By hand:** run these two commands in a terminal. `setup` asks you the same questions.

```bash
npm install -g kdpa-agent-box
agent-box setup
```

To try the latest `main` before it's released, install from GitHub instead with `npm install -g --allow-git=root github:kdpa-llc/agent-box`. npm 12 refuses installs from GitHub unless you pass `--allow-git=root`, which allows only this package.

> **🤖 Agents doing the install:**
>
> 1. Check the machine has Node and can run one of the container tools above: `uname -sm`, `sw_vers` on a Mac, and `command -v container docker podman`. If none fits, show the user the table and stop.
> 2. If more than one tool fits, ask the user which to use. Apple's `container` is the default on Macs that can run it; Docker or Podman must already be running.
> 3. Ask the user where to add the `agent-box` skill; it's how agents learn to use the box. The defaults are the Claude Code skills folder (`$CLAUDE_CONFIG_DIR/skills`, or `~/.claude/skills` when that's unset) and `~/.agents/skills`, which Codex and other agents read. They may instead name other folders, or say none.
> 4. Run `npm install -g kdpa-agent-box` (if npm can't find the package, use `npm install -g --allow-git=root github:kdpa-llc/agent-box`). Then run `agent-box setup --runtime <tool>`, adding `--skills-dir <folder>` once for each folder they named, `--no-skills` for none, or nothing for the defaults. The first setup takes 1 to 3 minutes.
> 5. Tell the user what setup printed, and that new agent sessions will know the box.

`agent-box setup` is safe to run again. It:

- installs `playwright-cli` (npm) if it's missing, and Apple's `container` (Homebrew) when that's the chosen tool;
- starts the container tool, and remembers the choice in `~/.config/agent-box/config`;
- builds the box image (1 to 3 minutes, 1.7 GB) in the background; the first `agent-box up` finishes it if needed;
- links the `agent-box` skill into the chosen folders.

### 2. Watch it

Open http://127.0.0.1:6080/ on the same machine, or set up [your phone](#-watch-and-take-over). The box starts the first time an agent runs `agent-box up`, or when you do.

### 3. Log in once

In the viewer, log in to the accounts your agents should use. The cookies stay in the box's storage, so most sites are already signed in next time.

### 4. Ask your agents

New agent sessions see the skill and use the box when a task needs a real browser. Sessions that were already open don't see it.

## 🤖 How agents use it

The full instructions are in the skill, [`skills/agent-box/SKILL.md`](skills/agent-box/SKILL.md). In short:

```bash
agent-box up                                  # start it (about 7 s); safe to run every time
playwright-cli -s=my-task attach --cdp=http://127.0.0.1:9222
playwright-cli -s=my-task tab-new https://example.com
playwright-cli -s=my-task find "Sign in"      # matching page elements, with refs like e12
playwright-cli -s=my-task click e12
agent-box type-secret "GitHub test"           # types a saved password into the field it clicked
agent-box get --latest ./                     # copies the newest download out of the box
playwright-cli -s=my-task tab-close           # closes its own tab
playwright-cli -s=my-task detach              # leaves the browser running for others
```

- Each agent uses its own `playwright-cli` session and its own tab, so several can share the box.
- In T3 Code, the agent can show the box's live desktop in the session's browser panel when you want to watch or take over. This shows the shared screen, including whichever tab is in front. A connected viewer keeps the box awake.
- Uploads work too: the agent clicks a file input and runs `playwright-cli upload <file on your machine>`.
- `agent-box hold <minutes>` keeps the box awake while an agent waits, for example for you.
- Playwright scripts can connect with `chromium.connectOverCDP('http://127.0.0.1:9222')`.
- When a sign-in needs you, the skill has the agent send a link or code that you approve on your phone, where your passkeys are. The box has no passkeys of its own. With [the login broker](#-sign-in-from-your-computer-or-phone) on, the agent asks your paired devices for permission, a password, a code or help with `agent-box login`. It gives you the viewer address only for steps a link can't do, such as a CAPTCHA or a payment.

## 📱 Watch and take over

- **On the same machine:** open http://127.0.0.1:6080/. The viewer runs [KasmVNC][kasmvnc]: in Chrome it syncs copy-paste (text and images) seamlessly, maps macOS `⌘C`/`⌘V` shortcuts, and resizes the desktop to fit your window. The viewer blocks framing and cross-origin connections, so bookmark the address itself.
- **From your phone:** install Tailscale on the phone and the machine, signed in to the same account. Then run this once on the machine (on Linux, the command is just `tailscale`). It makes the viewer reachable from your own devices only, not from the internet:

  ```bash
  /Applications/Tailscale.app/Contents/MacOS/Tailscale serve --bg --https=8443 http://127.0.0.1:6080
  ```

  Everyone your tailnet lets reach this port can use the viewer, because it has no password. To limit it to [paired devices](#pair-your-devices), publish port 6071 in place of 6080. The app's live view link then opens it, and any other browser asks for a code once.

  `agent-box url` prints the phone address. Turn the phone sideways for a bigger view; the keyboard button is in the side bar.
- **Open the viewer when the box is off (macOS):** run `agent-box door on` once. It adds a 15 MB login service on port 6080 that starts the box when the address is opened, and shows a "Starting…" page meanwhile. The box's own viewer moves to port 6090. Without it, the address only works while the box runs. `agent-box door off` removes it.

## 📲 Sign in from your computer or phone

An agent can ask for permission, a login or a one-time code without opening the desktop. Check the action, site and page address before you answer. Only the first answer counts, even if several devices get the notification.

### Pair your devices

1. Run `agent-box broker on` on the computer running the box. It needs Node 20 or newer. On a Mac the service starts at login. On Linux it runs until the computer restarts.
2. On that computer, open http://127.0.0.1:6070/ in your browser. For a phone or another computer, use the Tailscale instructions below.
3. Run `agent-box broker pair` on the computer running the box. Enter the eight-character code in the app. The code works once for ten minutes. Use a fresh code for each device or browser.
4. In Settings, turn on notifications and send a test. You can also keep the Requests tab open. The number in its title shows how many requests are waiting.

For access from your phone or another computer, run the following command once on the Mac. On Linux, use `tailscale` in place of the full path.

```bash
/Applications/Tailscale.app/Contents/MacOS/Tailscale serve --bg --https=8444 http://127.0.0.1:6070
```

Open the Tailscale address from `agent-box broker status`. On iPhone use Safari, then Share and Add to Home Screen. **Open the Home Screen app before pairing** so it can receive notifications. The [viewer](#-watch-and-take-over) has its own Tailscale setup on port 8443.

### Use another VPN, such as WireGuard

The app works at any `https` address that leads to port 6070 and keeps the `Host` header. HTTPS is needed for notifications and the Home Screen app.

- Publish the live view from port **6071**, on port 8443 of the same host name. It opens for paired devices only. Never publish port 6080 where others can connect.
- If you use Tailscale too, keep its name. Let your VPN's DNS point the name at this machine, and end TLS here with the certificate from `tailscale cert`. The same Home Screen app then works on both, paired once.
- Let in only your VPN and home network, not the internet.

### Answer a request

- `agent-box login example.com --ask "Create a free account"` offers **Allow once** and **Deny**. Allow once tells the agent it can take the action shown. The broker sends no login details and takes no action on the site.
- `agent-box login example.com` first looks for a login saved in the box and uses it without asking you. Otherwise it asks for a username and password. Search your password manager for the site on the card. On a computer, Enter moves from username to password, then sends the form. The broker keeps the values in memory for up to five minutes and drops them once it types the password.
- `--code` asks for a code and holds it for up to two minutes. With either form, **Open live view** lets you finish in the box. Return to the card and choose **I finished in live view**. This discards the form without sending it. **Back to form** lets you keep editing.
- `--device` tells you what to approve on your phone, with the number to match. `--link` asks for a link the site emailed, and opens it in the box. `--new-account` asks before the agent creates an account. The box makes the password and saves it.
- `--human` asks you to handle a step such as a CAPTCHA in the viewer. Return to the app and tap **Done** when you finish.

A request keeps the box awake while it waits, up to 30 minutes. The app shows the [desktop layout](docs/app/requests-desktop.png) on wide screens and [one column](docs/app/permission.png) on a phone.

To remove a device, find its ID with `agent-box broker status` and run `agent-box broker unpair <id>`. To disable requests, run `agent-box broker unpair --all` and `agent-box broker off`. If any device stays paired, the next login request can start the service again.

A program that runs its own agents can pair too, as the screen for those agents only. It never sees another agent's requests, and it takes over telling you about its own.

See [the broker contract](docs/broker.md) for request types, commands and exit codes, and for pairing a program.

## 🔐 Passwords

- **The password manager:** KeePassXC, free and open source, inside the box. The vault is one encrypted file (AES-256, Argon2) in the box's storage, at `/data/vault/vault.kdbx`. Nothing is stored outside the box or in a cloud.
- **Edit entries:** in the viewer, tap the key button at the bottom left. The manager opens unlocked. Add, edit or delete entries there, including 2FA codes (Entries > TOTP > Set up TOTP). It saves after every change.
- **Add one through an agent:** ask it to "save a password for X in the agent box". In T3 Code it shows you a private card for the password; elsewhere it asks you to add it in the viewer.
- **How agents use them:** `agent-box type-secret` looks up and types the entry inside the box, so the value doesn't appear in their chat, commands or output. It types only into the page whose focused field is the right kind, a password field for a password, and only on the site saved with the entry, so it can't land in another agent's tab or on a look-alike site. About 3 seconds after a password, it empties the password fields on that page, because page snapshots show their text.
- **Chromium's own "Save password?" is off**, so the vault is the only place passwords live.
- **Unlocking:** the vault opens with a random master password kept next to it, in `/data/vault/.master`. That's what lets agents log in while you're away.

## 🏗️ How it works

```
 Agent ── playwright-cli ──► 127.0.0.1:9222 (CDP) ──────┐
                                                        ▼
                                  ┌──────────── the box ────────────┐
                                  │ Chromium · KeePassXC · taskbar  │
                                  │ KasmVNC screen · Openbox        │
                                  │ box-viewer (auth + origin gate) │
                                  └────────────────┬────────────────┘
                                                   │
 You ── browser or phone ──► 127.0.0.1:6080 (viewer) ◄┘
```

- **The box** is one Debian container on its own network: a KasmVNC virtual screen and web viewer, a light window manager (Openbox), a taskbar (tint2), Chromium and KeePassXC.
- **Agents** reach Chromium's remote-control port (CDP) on 127.0.0.1:9222. **You** reach the desktop through KasmVNC on 127.0.0.1:6080, fronted by `box-viewer` for origin, framing and session-cookie checks.
- **Storage:** the browser profile, its last session, downloads and the vault live in a volume (`agent-box-data`) that outlives the box.
- **Idle stop:** a watchdog counts viewer connections, browser-control traffic and holds. After 20 quiet minutes it quits Chromium cleanly, so logins are saved, and the box exits.
- **Tab cleanup:** every agent shares the box's memory, and a tab left open by a finished or crashed agent stays there. `box-tidy` watches from inside the box. When less than 15% of memory is free, it closes the tabs that have been idle longest, one at a time, until 25% is free. Every few minutes it also closes tabs idle for three hours, unless a person is connected to the viewer. Idle means the address and title haven't changed. It never closes a tab that holds something typed into a form, and never the last tab. Each closure goes to `agent-box logs` and `agent-box tidy log` with the address, so the tab can be opened again. If memory still runs out, `earlyoom` stops the single hungriest tab, which shows "Aw, Snap", instead of letting the whole box freeze.
- **Images:** `agent-box up` builds the image in the background when it's missing, and rebuilds it with current packages when it's over 14 days old, so the browser gets security updates.

| File                                  | What it does                                                          |
| ------------------------------------- | --------------------------------------------------------------------- |
| `agent-box`                           | The command                                                           |
| `skills/agent-box/SKILL.md`           | The agent instructions that `setup` links into each agent             |
| `Containerfile`                       | The box image (Debian trixie-slim)                                    |
| `entrypoint.sh`                       | Starts the screen, viewer, Chromium and the idle watchdog             |
| `box-vault`                           | The password vault inside the box (KeePassXC)                         |
| `box-type`                            | Types a vault entry into the right page and field, over CDP           |
| `box-tidy`                            | Lists tabs and closes idle ones, by age or when memory runs short     |
| `box-viewer`                          | Same-origin and anti-framing gatekeeper in front of KasmVNC           |
| `box-quit-browser`                    | Closes Chromium cleanly; a plain stop signal kills it before it saves |
| `desktop/`                            | Taskbar, KeePassXC and KasmVNC settings                               |
| `chromium-seccomp.json`               | Lets Chromium keep its sandbox under Docker and Podman; regenerate it with `npm run update:seccomp` |
| `box-door.py`, `agent-box-door.plist` | The optional front door on macOS (`agent-box door on`)                |
| `box-sessions.mjs`                    | The sign-ins the box keeps (`agent-box sessions`)                       |
| `box-vault-logins.py`                 | Finds and saves logins in the vault; runs inside the box                |
| `box-broker.mjs`, `box-broker-push.mjs` | The login broker and its client (`agent-box login`, `agent-box broker`), and its Web Push |
| `agent-box-broker.plist`              | The broker's login service on macOS (`agent-box broker on`)          |
| `app/`                                | The sign-in app the broker serves                                       |
| `docs/broker.md`                      | The contract between the broker, the command and the sign-in app        |
| `tests/smoke.sh`                      | End-to-end test on a real box                                         |
| `tests/broker-check.mjs`              | Checks the broker with stand-ins for the box, the app and the push service |

## ⌨️ CLI reference

| Command                                                          | What it does                                                            |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `agent-box up`                                                   | Start the box if needed and print its addresses                         |
| `agent-box down`                                                 | Stop the box now (it also stops itself when idle)                       |
| `agent-box status`                                               | Whether it runs, and its CPU and memory use                             |
| `agent-box url`                                                  | Viewer addresses, on this machine and over Tailscale                    |
| `agent-box shot [file.png]`                                      | Screenshot of the whole desktop                                         |
| `agent-box x <xdotool args>`                                     | Mouse and keyboard on the desktop                                       |
| `agent-box exec <cmd>`                                           | Run a command inside the box                                            |
| `agent-box logs`                                                 | The box's log                                                           |
| `agent-box files`                                                | Downloads the box saved, newest first                                   |
| `agent-box get <name>\|--latest [dest]`                          | Copy a download out of the box                                          |
| `agent-box hold <minutes>`                                       | Keep the box awake that long even when idle; `0` ends it                |
| `agent-box tabs`                                                 | Open tabs, longest idle first, and free memory                          |
| `agent-box tidy [minutes]`                                       | Close tabs idle that long (default 60); `tidy log` shows what was closed |
| `agent-box doctor`                                               | Check the setup and say how to fix what's wrong                         |
| `agent-box runtime`                                              | The container tool in use                                               |
| `agent-box build`                                                | Rebuild the image with current packages                                 |
| `agent-box off`                                                  | Stop the box, and the container service or VM if nothing else uses it   |
| `agent-box door on\|off`                                         | (macOS) Always-on helper so the viewer address starts the box           |
| `agent-box secret list\|save\|rm\|open`                          | Manage the vault; `open` shows the password manager on the box's screen |
| `agent-box type-secret <name> [--username\|--totp] [--no-enter] [--page <text>]` | Type a vault entry into the field an agent clicked, on the entry's site |
| `agent-box login <site> [--username\|--password\|--code\|--link\|--device "<what to approve>"\|--new-account\|--again\|--ask "<one action>"\|--human "<what to do>"\|--cancel]` | Use a saved login, or ask paired devices for a login, a code, a link, an approval or a manual step |
| `agent-box sessions list\|keep <address>\|check\|drop <site>` | Sign-ins to keep alive: the box visits them about once a day |
| `agent-box secret find <site>`                               | Which saved logins fit a site; names only                    |
| `agent-box broker on\|off\|status\|pair\|unpair\|test`         | The login broker: start or stop it, pair a device, send a test notification |
| `agent-box pick "<what to do>" --page <text> [--click]` | Ask a fast decision model which element on that page does it, and click it when the model is sure. Optional and paid per call (see below) |
| `agent-box setup [--runtime T] [--skills-dir D]... [--no-skills]` | Install tools, image and agent skill                                   |
| `agent-box uninstall [--all]`                                    | Undo setup; `--all` also deletes the image, logins and passwords        |

Settings (environment variables for `agent-box up`):

| Variable                        | Default                           |
| ------------------------------- | --------------------------------- |
| `BOX_IDLE_MINUTES`              | 20 (0 means never stop by itself) |
| `BOX_MEMORY`                    | 2G                                |
| `BOX_TAB_STALE_MINUTES`         | 180 (close tabs idle this long; 0 never) |
| `BOX_TAB_FLOOR_PERCENT`         | 15 (close idle tabs when less memory than this is free) |
| `BOX_CPUS`                      | 2                                 |
| `BOX_WIDTH` × `BOX_HEIGHT`      | 1280×800                          |
| `BOX_CDP_PORT`, `BOX_VIEW_PORT` | 9222, 6080                        |
| `BOX_RUNTIME`                   | the tool chosen in setup          |
| `BOX_REFRESH_DAYS`              | 14 (rebuild older images; 0 never) |
| `BOX_PREPARE_WAIT`              | 100 s (how long `up` waits for a build) |

## 🎯 Fast element picks (optional)

`agent-box pick` asks a small, fast decision model which button, link or field on a page does something, in about a tenth of a second to a second, for a fraction of a cent. It suits steps an agent would otherwise spend a full model turn on: which of 80 buttons is "Export", where the cookie banner's "Reject all" is. The agent keeps deciding what to do; the model only points.

```sh
agent-box pick key openrouter --from-file <path>   # once: an OpenRouter key (or: key jev, key openai)
agent-box pick "Accept only necessary cookies" --page example.com --click
```

- **Models:** [Jev][jev] from TypeSafe, through [OpenRouter's decisions endpoint][openrouter-jev] (billed to your OpenRouter account; `--model openai/gpt-6-luna-decisions` uses OpenAI's model there), TypeSafe's own API, or OpenAI's [Decisions API][openai-decisions] on `gpt-6-luna`. All charge per call, for input only: about $0.04 (Jev) or $0.10 (Luna) per million tokens. A page of 100 elements is a few thousand tokens. Keys go in `~/.config/agent-box/keys/` (mode 600), or in `OPENROUTER_API_KEY`, `TYPESAFE_API_KEY` or `OPENAI_API_KEY`.
- **What it sends:** the page's title, address without its query, headings, and a numbered list of the visible buttons, links and fields: their kind, label and the heading or form they sit in. Never what is typed in a field. Emails and long runs of digits in labels are replaced first.
- **What comes back:** one number from that list, or "none", with a confidence. It never writes selectors or code. With `--click` it clicks that element only if the confidence reaches `--min` (0.8) and nothing covers it, and it prints the next likely elements either way. Exit code 3 means it wasn't sure and clicked nothing. `--dry-run` prints what would be sent, and sends nothing.
- **How well it does:** on 18 labelled cases over three synthetic pages (sign-in, app, cart), Jev 1.14 through OpenRouter picked right 17 times in about 0.2 s each, every right answer at 0.84 confidence or more. Its one miss, "Settings" for "change the language to French" on a page with no language control, came at 0.66, below the bar. The 18 calls cost about $0.0005 in all.
- It uses the page's own tab over browser control, so it never takes the screen from another agent. It never types; passwords stay with `type-secret`.

`node tests/pick-check.mjs` checks it against a running box with a stand-in for both APIs, so it costs nothing.

## 📊 What it costs

Measured on an Apple silicon Mac.

- **Memory:** about 0.9 GB inside the box with one page open. With Apple's `container`, the VM holds about 1.8 GB on the Mac while the box runs, and nothing once it stops; the container service stays at about 90 MB. With Colima, its VM held about 1.6 GB with the box running, and stays on until `agent-box off`.
- **Start:** about 7 s with Apple's `container`. With Colima, about 1 s while its VM is on, or 11 s with the VM off. **Stop:** under 1 s.
- **Disk:** about 2.2 GB while stopped: the 1.7 GB image, the VM kernel and the browser profile. With Apple's `container`, a running box adds a 1.4 GB copy, deleted when it stops, and building the image needs about 4.5 GB of build cache for a while.

## 🛡️ Security and privacy

- Browser control (CDP) and the viewer are published on 127.0.0.1 only, and the box sits on its own container network, so other containers can't reach them. Any program on the machine itself can use browser control; don't forward or publish those ports.
- The viewer requires HTTP Basic Auth on KasmVNC itself and is fronted by `box-viewer`, which blocks framing (`X-Frame-Options: DENY`, `frame-ancestors 'none'`), rejects cross-origin WebSockets, and issues an `HttpOnly; SameSite=Strict` session cookie only to a top-level tab navigation. So web pages you visit can't connect to the box or show it to you in a frame.
- Tailscale Serve makes the viewer reachable on your tailnet only, not the internet: every device and person your tailnet's access rules allow. Don't use Tailscale Funnel or a public tunnel for it.
- The vault keeps passwords out of agents' context and logs, but agents that control the box can still get at them. Store only accounts you'd be fine with an agent using.
- `type-secret` types only into a field of the right kind, on the site saved with the entry; it refuses look-alike sites. Page snapshots show the text of password fields, so it empties that page's password fields about 3 seconds after typing.
- The image is rebuilt with current Debian packages when it's over 14 days old, so Chromium gets security updates.
- Chromium keeps its sandbox. Under Docker and Podman the box uses [Docker's default seccomp profile][moby-seccomp] plus the three calls the sandbox needs, instead of `--no-sandbox`.
- With Apple's `container`, each box is its own VM. With Docker or Podman on Linux, it's a container sharing the host's kernel.

- The login broker listens on 127.0.0.1 only, and Tailscale Serve publishes its app to your tailnet. Each browser or device pairs with a code that only a program on the machine can make, and gets its own token.
- Any program running as you can ask for a login through the broker, and can read a password field in the box in the moment after it's filled. The app shows the page the broker itself saw, so check the site before you send. The broker types only on that site, and empties the field about 3 seconds after a password.
- Anyone holding a paired device can answer requests. If you lose one, run `agent-box broker unpair --all`.
- Logins sent from the app stay in the broker's memory only and are used once, unless you tick that the box should save them. Then they go into its encrypted vault. They never go to logs, notifications or the agent.
- Agents use a saved login without asking you, on its own site only. Save the ones you are fine with, and remove one with `agent-box secret rm <name>`.

- `pick` is off until you save a key. When on, it sends the page outline described under "Fast element picks" to OpenRouter, TypeSafe or OpenAI.

See [SECURITY.md][security] to report a vulnerability.

## 🩺 Troubleshooting

Start with `agent-box doctor`: it checks the container tool, the image, ports, playwright-cli, the agent skill, the phone viewer, the login broker and disk space, and prints how to fix each problem. Then:

```bash
agent-box status
agent-box logs
```

- **`up` says it's preparing the image (exit code 75):** the first start after an install or update builds it, which takes 1 to 3 minutes. Run `up` again in a minute.
- **"browser doesn't answer":** `agent-box logs` shows why. On Docker or Podman, a loop of "chromium exited, restarting" means the seccomp profile wasn't applied.
- **"docker isn't running":** start Docker Desktop or OrbStack, or `colima start`. With Colima chosen in setup, `agent-box up` starts it for you.
- **The phone saves a file instead of showing the viewer:** the box is off. Run `agent-box up`, or `agent-box door on` on a Mac.
- **A port is already in use:** set `BOX_CDP_PORT` and `BOX_VIEW_PORT`, or `BOX_BROKER_PORT` for the login broker.
- **`agent-box login` exits 8:** no device is paired, or the broker can't start. `agent-box broker status` says which; its log is `~/Library/Logs/agent-box-broker.log` on a Mac.
- **No notification arrives:** check the notification permission for this site in your browser. On iPhone, open the app from the Home Screen. Turn on notifications in the app and run `agent-box broker test`.
- **A tab disappeared:** `agent-box tidy log` lists the tabs the box closed, when and why. To keep idle tabs longer, raise `BOX_TAB_STALE_MINUTES`. If tabs are closed for lack of memory, give the box more with `BOX_MEMORY`.
- **A tab shows "Aw, Snap":** the box ran out of memory and stopped that tab to stay alive. Close tabs you don't need (`agent-box tabs`), or raise `BOX_MEMORY`.
- **The build fails for lack of space:** Apple's `container` needs about 5 GB free while it builds.
- **Agents don't know the box:** start a new session after setup, and check that the skill link exists in your agent's skills folder.

## 🔄 Update and remove

**Update:** run `npm install -g kdpa-agent-box`, then `agent-box setup`, by hand or through an agent. The skill is a link into the package, so it updates too, and the next `agent-box up` rebuilds the image if its files changed. Logins and passwords stay.

**Remove:**

```bash
agent-box uninstall          # skill links, front door, login broker, running box; keeps logins and passwords
agent-box uninstall --all    # also deletes the image, the box's storage with its logins and passwords, and paired devices
npm rm -g kdpa-agent-box
brew uninstall container     # if you used it and nothing else does
```

Turn off the phone viewer with `tailscale serve --https=8443 off`, and the broker's app with `tailscale serve --https=8444 off`.

## 🤝 Contributing

Found a bug 🐛, have an idea ✨, or want to improve the docs? Contributions are welcome. Read [CONTRIBUTING.md][contributing], follow the [Code of Conduct][code-of-conduct], and run the checks before opening a pull request:

```bash
npm install      # dev tools and the commit-message hook
npm run lint     # shellcheck
npm run test:broker   # the login broker, with stand-ins; no box needed
npm run test:sessions # kept sign-ins, with a stand-in site and a local Chrome
npm test         # end-to-end smoke test on a real box
```

Releases are automatic: [semantic-release][semantic-release] publishes to npm from [Conventional Commits][conventional-commits] after CI passes. See [PUBLISHING.md][publishing].

## 🔗 Complementary projects

### [MCP Compression Proxy][mcp-compression-proxy]

Use a large MCP toolset without loading every tool into every prompt. Agents search for a tool, inspect its schema only when needed, and keep oversized results out of the conversation.

### [Local Skills MCP][local-skills-mcp]

Serve the skills on your filesystem, like this repo's `agent-box` skill, to any MCP client, not only those that read skill folders.

### [Peers][peers]

Run long-lived AI agents that own a responsibility, keep their own memory, and coordinate as peers.

## 💖 Support the project

Open source grows through the people who try it, share it, and improve it. If Agent Box gives your agents a browser they can actually use:

- ⭐ **[Star the repository][stargazers]** so more people running coding agents can discover it.
- 🐛 **[Report a bug or suggest an idea][repo-issues]** to help shape the roadmap.
- 📝 **[Contribute code or documentation][contributing]**—first-time contributors are welcome.
- 💖 **Sponsor continued development** using any of the options below.

<div align="center">

[![GitHub Stars][stars-badge]][stargazers]
[![Sponsor on GitHub][sponsor-github-badge]][sponsor-github]
[![Buy Me a Coffee][sponsor-coffee-badge]][sponsor-coffee]
[![PayPal][sponsor-paypal-badge]][sponsor-paypal]

**Every star, issue, pull request, and contribution helps. Thank you! 🙌**

</div>

## 📄 License

[MIT](LICENSE) © 2026 KDPA LLC.

## 🙏 Acknowledgments

Built on [Apple's container][apple-container], [Playwright][playwright] and [playwright-cli][playwright-cli], [KasmVNC][kasmvnc], [KeePassXC][keepassxc] and [Debian][debian] • Inspired by [Anthropic's computer-use demo][anthropic-computer-use] and [E2B's desktop sandbox][e2b-desktop]

---

<div align="center">

**[⬆ Back to top](#️-agent-box)**

Made with ❤️ by KDPA

</div>

<!-- Reference links -->

[npm-version-badge]: https://img.shields.io/npm/v/kdpa-agent-box.svg
[npm-package]: https://www.npmjs.com/package/kdpa-agent-box
[npm-downloads-badge]: https://img.shields.io/npm/dm/kdpa-agent-box
[node-badge]: https://img.shields.io/badge/node-%3E%3D18.0.0-brightgreen.svg
[nodejs]: https://nodejs.org/
[ci-badge]: https://github.com/kdpa-llc/agent-box/actions/workflows/ci.yml/badge.svg
[ci-workflow]: https://github.com/kdpa-llc/agent-box/actions/workflows/ci.yml
[codeql-badge]: https://github.com/kdpa-llc/agent-box/actions/workflows/codeql.yml/badge.svg
[codeql-workflow]: https://github.com/kdpa-llc/agent-box/actions/workflows/codeql.yml
[license-badge]: https://img.shields.io/badge/License-MIT-yellow.svg
[license-file]: LICENSE
[platform-badge]: https://img.shields.io/badge/platform-macOS%20%7C%20Linux-lightgrey.svg
[skills-badge]: https://img.shields.io/badge/Agent%20Skills-compatible-purple.svg
[agent-skills]: https://agentskills.io/
[stars-badge]: https://img.shields.io/github/stars/kdpa-llc/agent-box?style=social
[stargazers]: https://github.com/kdpa-llc/agent-box/stargazers
[issues-badge]: https://img.shields.io/github/issues/kdpa-llc/agent-box
[repo-issues]: https://github.com/kdpa-llc/agent-box/issues
[commit-badge]: https://img.shields.io/github/last-commit/kdpa-llc/agent-box
[commits]: https://github.com/kdpa-llc/agent-box/commits/main
[prs-badge]: https://img.shields.io/badge/PRs-welcome-brightgreen.svg
[contributing]: CONTRIBUTING.md
[security]: SECURITY.md
[code-of-conduct]: CODE_OF_CONDUCT.md
[publishing]: PUBLISHING.md
[semantic-release]: https://github.com/semantic-release/semantic-release
[conventional-commits]: https://www.conventionalcommits.org/
[moby-seccomp]: https://github.com/moby/profiles/blob/main/seccomp/default.json
[jev]: https://docs.typesafe.ai/introduction
[openai-decisions]: https://developers.openai.com/api/docs/guides/decisions
[openrouter-jev]: https://openrouter.ai/docs/guides/community/jev
[mcp-compression-proxy]: https://github.com/kdpa-llc/mcp-compression-proxy
[local-skills-mcp]: https://github.com/kdpa-llc/local-skills-mcp
[peers]: https://github.com/kdpa-llc/peers
[sponsor-github-badge]: https://img.shields.io/badge/Sponsor-GitHub%20Sponsors-ea4aaa?logo=github
[sponsor-github]: https://github.com/sponsors/moscaverd
[sponsor-coffee-badge]: https://img.shields.io/badge/Buy%20Me%20a%20Coffee-support-yellow?logo=buy-me-a-coffee
[sponsor-coffee]: https://buymeacoffee.com/moscaverd
[sponsor-paypal-badge]: https://img.shields.io/badge/PayPal-donate-blue?logo=paypal
[sponsor-paypal]: https://paypal.me/moscaverd
[apple-container]: https://github.com/apple/container
[playwright]: https://playwright.dev/
[playwright-cli]: https://github.com/microsoft/playwright-cli
[kasmvnc]: https://www.kasmweb.com/kasmvnc
[keepassxc]: https://keepassxc.org/
[debian]: https://www.debian.org/
[anthropic-computer-use]: https://github.com/anthropics/claude-quickstarts/tree/main/computer-use-demo
[e2b-desktop]: https://github.com/e2b-dev/desktop
