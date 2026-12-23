# Changelog

All notable changes to this project will be documented in this file. See [Conventional Commits](https://conventionalcommits.org) for commit guidelines.

## [1.6.0](https://github.com/kdpa-llc/agent-box/compare/v1.5.0...v1.6.0) (2026-12-23)

### Features

* **app:** add the phone sign-in app ([6d28a32](https://github.com/kdpa-llc/agent-box/commit/6d28a3247b6738517dfe3fbffde54bc02f251989))
* **broker:** add the login broker and agent-box login ([484edea](https://github.com/kdpa-llc/agent-box/commit/484edea286b6177792fc49c067bb51ad7a0c9458))
* **login:** ask for one-time permission on desktop or phone ([b7c2d35](https://github.com/kdpa-llc/agent-box/commit/b7c2d35180613d98919b309632559423d97f37ed))
* **login:** sign in without the user when the box can ([d3ed64e](https://github.com/kdpa-llc/agent-box/commit/d3ed64e98d943533e86b69d1f4e7f373021ba5ad))
* **viewer:** open the live view for paired devices only ([853dcd6](https://github.com/kdpa-llc/agent-box/commit/853dcd6dd37d1e3387d18d75233bcc8a056e5f91))

### Bug Fixes

* **app:** focus sign-in fields on desktops without a mouse ([f98fd52](https://github.com/kdpa-llc/agent-box/commit/f98fd524a3cb4d4aff1219b5c3d3cb868135aef0))
* **app:** pairing code as printed, typed values that stay, focus taken once ([a898efb](https://github.com/kdpa-llc/agent-box/commit/a898efb5d950cbe74e3f02e8f8995fc4edbbf7b6))
* **app:** put the form higher, and wire the app check into CI ([cdf6415](https://github.com/kdpa-llc/agent-box/commit/cdf6415e41cc398ba013e44f2b2d1509b77aa4e4))
* **broker:** keep the typing command's words and a cancelled request as they are ([da03d39](https://github.com/kdpa-llc/agent-box/commit/da03d390bcc76aac8a4efcd131ae73c01f299c6a))
* hand back an answered request to a late call, and keep a tapped card's target ([7368b5b](https://github.com/kdpa-llc/agent-box/commit/7368b5bfe0a80cfae43c20b6baa55b58d127bf94))

### Documentation

* **broker:** contract for the login broker and the phone app ([5d917b9](https://github.com/kdpa-llc/agent-box/commit/5d917b93afeaf4ac43d6b23d1e6c4e30db38c1a0))
* **broker:** explain signing in from the phone ([ca2d6ae](https://github.com/kdpa-llc/agent-box/commit/ca2d6aebc382b8ff3cd0a309447218026e7bcc97))

## [1.5.0](https://github.com/kdpa-llc/agent-box/compare/v1.4.0...v1.5.0) (2026-12-01)

### Features

* **viewer:** replace noVNC with KasmVNC ([#12](https://github.com/kdpa-llc/agent-box/issues/12)) ([9d41f7f](https://github.com/kdpa-llc/agent-box/commit/9d41f7f85d52e8858c895ba601ed05a0f3b3b78b))

## [1.4.0](https://github.com/kdpa-llc/agent-box/compare/v1.3.0...v1.4.0) (2026-11-14)

### Features

* agent-box pick, a fast decision model that finds the element to click ([0770dcb](https://github.com/kdpa-llc/agent-box/commit/0770dcb6c11d11526c31c0199f9b9b0590932667))
* **pick:** use Jev through OpenRouter's decisions endpoint ([c90cd09](https://github.com/kdpa-llc/agent-box/commit/c90cd091bddb582dcfb7ad73e721f7172e5f236d))

### Bug Fixes

* empty a password field the page turned into plain text ([c656dc0](https://github.com/kdpa-llc/agent-box/commit/c656dc0ec49eed45ca9baac494843e3887194364))
* **pick:** ask in the form Jev answers best, with outlines that say where each element is ([cc36fa0](https://github.com/kdpa-llc/agent-box/commit/cc36fa064148eebf9003f9c9334df297bcdbfca0))

## [1.3.0](https://github.com/kdpa-llc/agent-box/compare/v1.2.0...v1.3.0) (2026-11-12)

### Features

* close idle tabs before the box runs out of memory ([08cb294](https://github.com/kdpa-llc/agent-box/commit/08cb294b111d6668aa3aee2663124392a61ac7d8))

### Bug Fixes

* ship box-tidy in the npm package ([b7bf29a](https://github.com/kdpa-llc/agent-box/commit/b7bf29a657e366f0b34bd70a2fb0ef8606fe36dc))

## [1.2.0](https://github.com/kdpa-llc/agent-box/compare/v1.1.0...v1.2.0) (2026-11-09)

### Features

* show agent-box in the T3 browser panel ([a3da3c9](https://github.com/kdpa-llc/agent-box/commit/a3da3c991cb60704d3c32f6e7efedc113ae454ac))

## [1.1.0](https://github.com/kdpa-llc/agent-box/compare/v1.0.1...v1.1.0) (2026-11-09)

### Features

* keep downloads (files, get), hold the box awake, restore the last session, add doctor ([3b24091](https://github.com/kdpa-llc/agent-box/commit/3b2409163c43b9edcd498ec18732f6ae58d2cd13))
* **up:** prepare images in the background, refresh them, lock starts, use the local time zone ([e4fabd9](https://github.com/kdpa-llc/agent-box/commit/e4fabd9028ee774fd24dbece88bccba0147ea7f4))

### Bug Fixes

* **door:** start the box only for page visits, and show why a start failed ([ef9a817](https://github.com/kdpa-llc/agent-box/commit/ef9a8170c384bedb0b02c9bc95eab0938d615f79))
* **release:** release only the commit CI tested ([53ef1c4](https://github.com/kdpa-llc/agent-box/commit/53ef1c4907e86e533ff69c168abc3f35a678d6ea))
* **vault:** type secrets only into a focused field of the right kind, on the entry's site ([429143c](https://github.com/kdpa-llc/agent-box/commit/429143c36361092b3cdc618886ed6d9991a7ed96))
* **viewer:** require a password, passed on only to the viewer's own tab ([db6c47e](https://github.com/kdpa-llc/agent-box/commit/db6c47e7c5a4d00a59df586df179a5ac723942f6))

### Documentation

* explain downloads, uploads, hold, doctor and the stricter type-secret; close tabs safely ([2969281](https://github.com/kdpa-llc/agent-box/commit/2969281ccc0fae6442c1b08fec3d8e44464406b2))

## [1.0.1](https://github.com/kdpa-llc/agent-box/compare/v1.0.0...v1.0.1) (2026-11-08)

### Bug Fixes

* **skill:** get sign-ins approved from the user's phone, not the viewer ([#3](https://github.com/kdpa-llc/agent-box/issues/3)) ([cce5102](https://github.com/kdpa-llc/agent-box/commit/cce5102248353dad51f07f26661bbd9534e06831))

## 1.0.0 (2026-11-07)

### Bug Fixes

* **door:** find the front door service by the script it runs ([ab05826](https://github.com/kdpa-llc/agent-box/commit/ab058266be4830eabea544586d5ad1a1d5136b0e))
* **podman:** build the seccomp profile from Docker's current default ([afed434](https://github.com/kdpa-llc/agent-box/commit/afed434f3e0e1c15d6eb34c8a24972f992f7db59))

### Documentation

* install from npm, and describe releases ([c051b55](https://github.com/kdpa-llc/agent-box/commit/c051b55c1224ca9c67566cefe5324feb00a3d407))
* README and community files in the KDPA layout ([69971f0](https://github.com/kdpa-llc/agent-box/commit/69971f077a71c1a7f10fffb6a406994e0abbca0c))
* show the screenshot on npm too ([3698904](https://github.com/kdpa-llc/agent-box/commit/369890430aa9505d95a9d420a0f488a36ce6195b))
* the first npm release is 1.0.0 ([37f78c8](https://github.com/kdpa-llc/agent-box/commit/37f78c8b9a514801c89c1aada1f575a1b1fe6968))

### Build System

* publish to npm as kdpa-agent-box ([1f4b365](https://github.com/kdpa-llc/agent-box/commit/1f4b365dbad08947f344929aeeb8005c1912a4c8))
* release to npm with semantic-release ([d2fd008](https://github.com/kdpa-llc/agent-box/commit/d2fd00834fa1ea30be8a260bc807437d7a987eff))

## 0.1.0 (2026-11-06)

First version, installed from GitHub before releases were published to npm.

### Features

* **box:** one shared Linux desktop (Xvfb, Openbox, tint2) with Chromium, viewable in a browser through noVNC
* **browser:** Chromium's remote-control port (CDP) on 127.0.0.1:9222, for `playwright-cli` and Playwright scripts
* **lifecycle:** `agent-box up` starts the box in seconds; it stops by itself after 20 idle minutes, and quits Chromium cleanly so logins are saved
* **vault:** KeePassXC password vault inside the box; `agent-box type-secret` types usernames, passwords and TOTP codes without printing them, then clears leftover password fields
* **vault:** `agent-box secret save` stores a password from a private secret prompt, such as T3 Code's `request_secret`
* **viewer:** a key button in the taskbar opens the password manager unlocked
* **phone:** viewer reachable from a phone over Tailscale Serve; `agent-box door on` (macOS) starts the box when the address is opened
* **runtimes:** Apple's `container`, Docker (Docker Desktop, OrbStack, Colima, Docker Engine) or Podman, chosen in `agent-box setup --runtime`
* **docker:** Chromium keeps its sandbox under Docker and Podman, with Docker's default seccomp profile plus the calls the sandbox needs
* **agents:** `agent-box setup` links an Agent Skill into Claude Code and `~/.agents/skills` (Codex and others), or folders you choose
* **install:** from GitHub, or by pasting one line into a coding agent
