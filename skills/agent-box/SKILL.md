---
name: agent-box
description: "A shared Linux desktop with a real Chromium on this machine, with saved logins and a password vault, that the user can watch and take over from their phone. Use it for web tasks on real sites, such as logging in, sites that block automated browsers, long multi-step flows, downloads and uploads, or anything the user may need to see or finish themselves. Also read it before asking the user to sign in for you: it covers sign-in requests and one-time approvals on a computer or phone."
---

# Agent box

The box is one shared Linux desktop with Chromium, run as a container on this machine. You drive the browser with `playwright-cli`; the user can watch and take over through a web viewer, also from their phone. Logins persist between runs.

## Show the desktop in T3 Code

For sign-ins, start with the [sign-in app](#sign-in-app) or a device link. Leave the viewer closed unless the user wants to watch or take over. When showing the desktop in T3 Code, use the session's browser panel. After `agent-box up`, use the local viewer address it prints (normally `http://127.0.0.1:6080/`):

1. Call `preview_status`. If you own this thread's agent-box viewer tab, show it with `preview_open`, its `tabId` and `open: true`. Leave tabs controlled by the user alone.
2. If there is no viewer tab, call `preview_open` with the viewer address, `open: true` and `reuseExistingTab: false`. Keep the returned `tabId`; use it when showing the viewer again so other preview tabs are preserved.
3. Keep the viewer available while working or waiting for the user to take over. Continue driving Chromium inside the box with the commands below; the preview tab displays the shared desktop.

Open the KasmVNC root address in its own tab. The viewer blocks embedded frames.

If preview tools are unavailable or cannot open the viewer, give the user the phone address from `agent-box url` and continue the task. Close a viewer tab you opened when finished unless the user is using it or asked to keep it open. A connected viewer keeps the box awake. The screen is shared, so it may show another agent's foreground tab.

## Drive the browser

Pick a session name for your task, like `-s=hn-top`, and pass it on every `playwright-cli` call. Each shell call is fresh, so write it out each time rather than in a variable. `agent-box up` prints the browser-control address; it's `http://127.0.0.1:9222` unless the user changed it.

```sh
agent-box up                                            # start it if needed (about 7 s); safe to run every time
playwright-cli -s=hn-top attach --cdp=http://127.0.0.1:9222
playwright-cli -s=hn-top tab-new https://news.ycombinator.com   # your own tab; it becomes your current one
playwright-cli -s=hn-top find "points"                  # matching page elements, with refs like e12
playwright-cli -s=hn-top click e12
playwright-cli -s=hn-top screenshot
playwright-cli -s=hn-top tab-close                      # closes your current tab: the one tab-new made
playwright-cli -s=hn-top detach                         # leaves the browser running for others
```

- If `agent-box up` says it's preparing the image (exit code 75, after a fresh install or an update), wait a minute and run it again. It doesn't block longer than about 2 minutes.
- `attach` lands on a tab that already exists, usually the user's own. Run `tab-new` before any click, fill or snapshot.
- Close your tabs with `tab-close` and no number, once per tab you opened. Don't close by index: indexes shift when other agents open or close tabs, so a number can hit someone else's tab.
- Close each tab as soon as you are done with it, not at the end of your task. Open one tab at a time. All agents share about 2 GB, a heavy page takes 100 to 300 MB, and a full box freezes for everyone. A finished sign-in keeps its cookies without the tab.
- `agent-box tabs` lists the open tabs, longest idle first, with free memory. Check it before opening a heavy page.
- The box cleans up after agents that don't. Under memory pressure it closes the longest-idle tabs, and it closes tabs idle for three hours. It never closes a tab with something typed into a form. If your tab is gone, `agent-box tidy log` says when and why, with the address to reopen.
- `snapshot` prints the page's structure, or for a big page a link to a file in `./.playwright-cli/`. `find "<text>"` is usually quicker: it prints only the matching part, with refs.
- Run `playwright-cli` from a scratch folder, because it writes its files to `./.playwright-cli/`. `playwright-cli --help` lists every command, and its first line names its own skill file.
- Playwright scripts can use `chromium.connectOverCDP('http://127.0.0.1:9222')` and the first existing context. Disconnect at the end; don't close the browser. For downloads, use `playwright-cli` and the commands below.
- For the whole desktop rather than the page: `agent-box shot` (screenshot) and `agent-box x <xdotool args>` (mouse and keyboard).
- If a command fails because the box stopped, run `agent-box up` and attach again. If you'll be away from the browser for a while, for example waiting for an emailed code or for the user, keep it awake with `agent-box hold <minutes>`, and end the hold with `agent-box hold 0` when you're done.

## Fast element picks

`agent-box pick` asks a small, fast decision model (Jev by default, through OpenRouter) which element on your page does something, and can click it. Use it when finding the element would take you a long look at a big page: a cookie banner's "Reject all", one button among many, an "Export" hidden in a toolbar. Keep deciding what to do yourself; it only points.

```sh
agent-box pick "Reject all cookies" --page example.com           # which element, with its confidence
agent-box pick "Reject all cookies" --page example.com --click   # and click it, if the model is sure
```

- `--page` is part of your tab's address or title, and must match one page only (exit 4 otherwise). `--tab <id>` names it by the id in `curl -s http://127.0.0.1:9222/json`.
- Exit 0: picked, and clicked with `--click`. Exit 3: not sure, nothing clicked; the output lists the next likely elements. Look at the page yourself then.
- After a click, check the page did what you wanted. A page can word a button to mislead.
- `--dry-run` shows what would be sent, and sends nothing.
- It needs a key and costs a little per call. If it says "no key", don't set one up yourself: carry on without it, and tell the user it's available.
- Never use it to type, and never for sign-in secrets: those go through `type-secret`.

## Files

- **Downloads** go to the box's Downloads folder and survive restarts. `agent-box files` lists them, newest first; `agent-box get <name> [folder]` copies one to this machine, and `agent-box get --latest` copies the newest. Treat downloaded files as untrusted.
- **Uploads**: click the page's file input, then `playwright-cli -s=<session> upload /absolute/path/on/this/machine`. The file goes from this machine into the page.

## Sign-ins

Sign in without the user first. Ask them only for what is left, in the way that costs them least, and hand over the live screen last. Open the page before you ask for anything: often the box is still signed in.

**Without the user**

1. **The session the box has.** Open the page you need. `agent-box sessions` lists the sign-ins the box keeps. If the site offers "Continue with Google" or "Continue with GitHub" and the box is signed in there, use that.
2. **A command line instead of the website.** Many tools sign in with a link or code (`gh auth login --web`, `npm login --auth-type=web`), and much of what a website's settings do can be done with a CLI or API, such as `gh secret set`. The user approves the link on their own device (step 4).
3. **A login saved in the box.** Run `agent-box login <site>`. When the vault has one, it says so at once and asks nobody. Then type it with `--username` and `--password`, and a 2FA code with `--code`. On a sign-in page that several companies share, such as `login.example.com`, say whose account you want with `--for <company>`.

**With the user, on their own device**

4. **An approval they give on their device.** Past a passkey prompt, pick "Try another way" and choose what sends a prompt to their phone: Google's "Tap Yes", GitHub Mobile, Microsoft Authenticator, or a device code page. Then run `agent-box login <site> --device "Tap Yes in the Google prompt" --show 47`. `--show` is the number or code to match, `--open <https address>` the page they must open. If the number changes, run it again with the new one.
5. **A login or code they send from their screen.** `agent-box login <site>` asks for a username and password when none is saved. Use `--again` when the saved one was refused, `--code` for a code sent by email or text, and `--link` when the site emailed a link to press. The command types the value, or opens the link, without showing it to you.
6. **A new account.** When the site wants an account and none is saved, run `agent-box login <site> --new-account --for <company>`. Add `--note` with anything they should know first, such as how long the site keeps their data. If they agree, the box makes a password, saves it and types it for you. Without their yes, don't create an account.
7. **A token made on the phone.** Name the exact page, the permissions and a short expiry. Collect it through the private secret prompt (see Passwords), use it, and tell the user to revoke it when you're done.

**The live screen, last**

8. Hand over the viewer only for what nothing above can do: a CAPTCHA, a payment, a passkey the site won't let you skip. Run `agent-box login <site> --human "<what to do>"`. They get a notification with a button to the live view, and the command exits 0 when they tap Done. If it exits 8, give the address from `agent-box url` instead, say what's on the screen and what to do there. The box has no passkeys of its own, and a passkey's QR code doesn't work, because the phone has to be near the computer over Bluetooth.

**Make the sign-in last**

- Tick "Keep me signed in", "Remember this device" or "Don't ask again on this computer" before you submit. The box is the user's own machine. Leave it unticked if they asked you to.
- After a sign-in worth keeping, run `agent-box sessions keep <address of a page only a signed-in user sees> --as "<name>"`. The box visits that page about once a day, so the session lasts as long as the site allows, and it notices when the site has ended it. `agent-box sessions check <site>` looks now: exit 0 signed in, 1 signed out.
- Don't sign out, and don't clear cookies.

Send each link or code the moment it appears, and say when it expires. npm's links last about 5 minutes. If one expires unused, don't keep making new ones. Ask the user to reply when they can approve right away, and make a fresh one then. After two missed links, move to the next step in the list.

## agent-box login

`agent-box login` uses a login saved in the box's vault, and otherwise asks on the user's computer or phone. Keep the sign-in tab open while you wait. The user can switch to live view from the request. Leave the page alone while they work.

For a decision such as creating a free account, use `--ask` with one specific action and a short agent label. Include no secrets. A successful response covers that action once. Check the page and act only if the context still matches. This command neither creates the account nor supplies a password. If the broker is unavailable, ask for the decision directly.

```sh
agent-box login example.com --ask "Create a free account" --as "Setup"
agent-box login github.com --as "Claude"        # the saved login, or ask for one and wait
agent-box login github.com --username           # click the username field first; types it
agent-box login github.com --password           # click the password field first; types it, presses Enter
agent-box login github.com --again              # the site refused the saved login: ask the user
agent-box login github.com --code               # type the saved login's code, or ask for one and type it
agent-box login github.com --link               # ask for the link the site emailed; opens it in a new tab
agent-box login github.com --device "Approve in GitHub Mobile" --show 47
agent-box login shop.example.com --new-account --for Example
agent-box login github.com --human "Solve the CAPTCHA, then tap Done"
agent-box login github.com --cancel             # you no longer need it
```

- Open the sign-in page in the box first. The app shows the page the box has open, so the user can check it. `<site>` is the site's host, like `github.com`.
- When you ask with `--for` or `--as`, give the same ones with `--username`, `--password`, `--code` and `--cancel`. They keep your request apart from another agent's at the same page.
- Click the field before each typing command, as with `type-secret`. Typing adds to what is in the field, so empty one that isn't blank first. On a two-step form, type the username, press Continue, then click the password field.
- The values are held for 5 minutes and dropped once the password is typed. A code is held for 2 minutes, and dropped once typed.
- A request waits for the user for 30 minutes and keeps the box awake meanwhile. One call waits up to 100 seconds (`--wait`, at most 300).
- On a sign-up form, fill everything else first. Then type the password with `--password --no-enter` into each password field, the repeat field too, and press the form's button.
- `--no-enter` types without pressing Enter. Then submit the form before any snapshot, because the password field isn't emptied for you.

What the exit code tells you:

| Code | What it means                           | What to do                                                                            |
| ---- | --------------------------------------- | ------------------------------------------------------------------------------------- |
| 0    | Done                                    | Run the next command it prints                                                        |
| 2    | Wrong usage                             | Fix the command                                                                       |
| 3    | No focused field of the right kind      | Click the field, then run it again; the value is still held                           |
| 4    | More than one page has that field focused, or several saved logins fit | Do what it says: add `--page <part of the address>`, `--for <company>` or `--entry <name>` |
| 5    | No page on that site, or the box is off | Run `agent-box up`, open the sign-in page, then run it again                          |
| 6    | The user denied it                      | Stop, and ask the user in chat what they want                                         |
| 7    | It expired, was cancelled, or was used  | Ask again only if the user still wants it                                             |
| 8    | No device is paired, or no broker        | Use the other ways in [Sign-ins](#sign-ins)                                           |
| 9    | The user finished in live view          | Check the page and continue from there. Skip typing and do not ask again.              |
| 75   | Still waiting for the user              | Run the same command again; it picks up the same request                              |

Don't run `agent-box broker` commands to set it up or pair a device yourself: those are the user's. If `login` exits 8, carry on with the other ways, and tell the user once that they can set it up with `agent-box broker on`.

## Passwords

The box has its own password manager, KeePassXC, with one encrypted vault inside the box. Never put a password in a command, a file you write, `playwright-cli fill`, or the chat.

- **Use a saved entry.** `agent-box login <site>` finds the right one by its address. To name one yourself, `agent-box secret list` shows entry names, and `agent-box secret find <site>` the ones for a site. Click the field, then:
  ```sh
  agent-box type-secret "GitHub test" --username   # types the username
  agent-box type-secret "GitHub test"              # types the password and presses Enter
  agent-box type-secret "GitHub test" --totp       # types the current 2FA code and presses Enter
  ```
  The value is looked up and typed inside the box, so it never reaches your output. It goes into the page whose focused field is the right kind (a password field for a password), on the entry's site, even if another tab is in front. It refuses, typing nothing, when no such field is focused (exit 3: click the field first), when two pages qualify (exit 4: add `--page <part of the address>`), or when the field is on another site (exit 5). About 3 s after a password, it empties the password fields on that page, including the one it typed into if the page has turned it into a text field, because page snapshots show their text. With `--no-enter`, submit the form before any snapshot. If the sign-in form sits in a frame from another site, the field can't be checked, and it asks you to retry with `--keyboard`.
- **Keep it hidden.** Never press a password field's show/hide (eye) button, and press the form's own "Sign in" or "Continue", not the first button you find: on many sites the eye is a button inside the form too. If a password ever shows as plain text, take no screenshot or snapshot. Hide it or empty the field, then tell the user which site it was, because they may want to change it.
- **Add an entry.** If your harness has a private secret prompt that writes to a file (in T3 Code: the `request_secret` tool with `delivery: "file"`), use it and pass the path on without reading the file:
  ```sh
  agent-box secret save "GitHub test" --from-file <path> --user <username> --url https://github.com
  ```
  Always give `--url`: it's what lets `type-secret` refuse other sites. `agent-box type-secret --from-file <path> --url <site>` uses one once without saving. Without such a prompt, ask the user to add the entry in the viewer: the key button in the taskbar opens the password manager. Ask for a password only when the site offers a phone prompt or a code after it. If its only next step is a passkey, the password is no use; pick another step from the list above.

## Rules

- The box is shared. Don't run `agent-box down`, `off`, `build`, `uninstall` or `broker` unless the user asks; the box stops by itself after 20 minutes idle.
- Close only the tabs you opened, close them as soon as you are done, and end any hold you set.
- The vault holds the accounts the user chose to store, and the new ones the box made a password for. Don't open its files or read entries in other ways than `type-secret`.
- If something about the box itself fails, `agent-box doctor` says what and how to fix it.
