<p align="center">
  <img src="desktop/assets/icon.svg" alt="KTeam" width="120" height="120" />
</p>

# KTeam

> Build your AI team and keep work moving. KTeam is a locally running multi-bot collaboration desktop app: several AI members discuss, divide work, and deliver in group chat while you decide and accept.

Collaboration runs on **AIMP (Agent Intent Messaging Protocol)**. Chat text is not authorization, and a reply in discussion is not proof that work is done.

[English](README.md) | [简体中文](README.zh-CN.md)

**Current version: 0.11.0.** Installers: [GitHub Releases](https://github.com/kaisersong/KTeam/releases/latest). Supports macOS Apple silicon (arm64), Windows x64, and Windows ARM64. Mac and Windows installers support auto-update; portable builds update manually. See [What's in 0.11.0](#whats-in-0110) below; earlier releases are summarized under [Earlier versions (brief)](#earlier-versions-brief).

---

## Why AIMP

Most multi-agent tools treat collaboration as either rigid function calls or free-form chat. AIMP takes another path:

- **IM sessions as the top level.** Contacts, rooms, threads, mentions, quote-replies, and approval cards map to rooms, threads, and event chains so people and agents negotiate, delegate, deliver, and accept in one conversation.
- **Human-readable first, structure when risk rises.** Strip the structure and people can still read what happened; irreversible work requires stricter structure.
- **State only from the structured event chain.** Natural-language body is evidence, never protocol authority by itself.
- **Commitments are explicit; humans decide.** Accept, deliver, and accept-done need explicit events; people outrank agents on priority, interrupt, and veto; execution rights come only from expirable, revocable capability tokens.
- **No new transport.** AIMP complements MCP (tools) and A2A (calls) on existing channels.

Reference: **[AIMP Design Specification v3.2](spec/aimp/aimp-design-spec-v3.2.md)** (Chinese original). **KTeam does not yet claim full AIMP v3.2 compliance or Core-L2 certification.** Production identity root, receipt activation, and complete state transitions remain unfinished. Standard session negotiation, Templates, and FastJoin are unavailable.

---

## Capabilities

### Connectors

| Category | Supported | Notes |
|---|---|---|
| Mail | Gmail, Outlook, QQ Mail, NetEase 163, other IMAP/SMTP | Read-only queries and human-approved send; Gmail/Outlook via OAuth; QQ/163/IMAP via auth codes |
| Enterprise IM | Yunzhijia, WeCom, DingTalk, Feishu | Install/login enterprise CLIs; managed per connector |
| Source control | GitHub | OAuth + repo read/write; **Connect stays unavailable until the official Client ID is configured** |
| Messaging | Telegram Bot | Connect your own bot for in-session send/receive |
| Local knowledge | Obsidian | Authorize a local vault, then read/write by grant |
| Mac personal data | Calendar, Reminders, Places | Apple silicon macOS only; writes need desktop review |

**Not delivered as full connectors:** WhatsApp, iMessage, local Mail/Notes apps.

### Tools and CUA (computer use)

Tool management exposes five tabs:

- **Web search and read** — search and fetch pages under approval and scope rules
- **Computer use (CUA)** — after the computer-use driver is installed and enabled, operate the local UI inside authorized windows; the tools page shows the installed driver version and available updates; apps can be granted for the current task or, after signature checks, as long-lived member grants (revocable in Settings)
- **Skills** — install, enable, and manage skills
- **Plugins** — declarative plugins and draft commands ([plugin manifest](spec/plugins.md))
- **MCP servers** — configure and toggle MCP alongside plugins and skills

Outbound, dangerous, and out-of-scope writes still need approval; read-only queries and ordinary file work in agreed scopes can skip repeat confirms (see release notes).

### Local agents

One entry discovers and binds installed local runtimes (only after login and a real call succeed):

- KTeam built-in
- xiaok CLI
- Codex
- Kimi
- ZCode
- Antigravity
- Grok Build
- CodeBuddy

Availability depends on each CLI’s protocol and login state. Windows discovery uses native executables and npm shim paths.

### Collaboration core

- Long-lived bots with per-member role, initiative, and model
- Group discussion, dispatch, delivery, and acceptance; DMs and team recipes
- Approval modes (including saved rules), authorization management, work records, and artifact preview
- Desktop and paired phone share selected session and approval flows
- On macOS, closing the window can leave background work running; on Windows, closing the window quits KTeam

---

## What's in 0.11.0

This release focuses on **external/local agent attach UX** and **fewer confirms in the default workspace**:

- **Clearer external-agent attach entry ([#332](https://github.com/kaisersong/KTeam/pull/332), [#333](https://github.com/kaisersong/KTeam/pull/333), [#334](https://github.com/kaisersong/KTeam/pull/334)).** Clarifies the attach entry and task tabs, restores multi-source attach selection, and reorders source display.
- **Receive recovery after external-agent attach ([#328](https://github.com/kaisersong/KTeam/pull/328)).** Guides sessions to resume receiving after attach, clarifies CLI login state, and keeps user endpoint config needed for CLI login.
- **Local-agent verification recovery when install fingerprints change ([#329](https://github.com/kaisersong/KTeam/pull/329)).** Re-verifies instead of treating a fingerprint change as “not installed.”
- **Fewer confirms for ordinary files in the default KTeamSpace ([#330](https://github.com/kaisersong/KTeam/pull/330)).** Ordinary file operations inside the default workspace no longer re-prompt; out-of-scope and dangerous paths still require approval.

Full notes: [0.11.0 release notes](release-notes/0.11.0.md).

**Known limits (carried from 0.10.10, not lifted here):** staged-delivery pilot remains room-gated; structured in-group mentions and draft replies on a chosen email thread are not delivered; comprehensive handoff receipts and a general workspace recovery UI are not delivered; the status board has no scheduled refresh, unattended commands, separate mobile home, “ready for your review” queue, or chart library; outbound actions still need approval and cannot be bypassed by voice or any other channel; GitHub Connect stays unavailable until the official Client ID is configured; if Outlook has no preconfigured official Client ID, enter your own app Client ID; WhatsApp, iMessage, and full local Mail/Notes connectors remain undelivered; the Mac voice-interaction verification build is not part of this official release.

---

## Install

### Download

Open [KTeam Releases](https://github.com/kaisersong/KTeam/releases/latest) and download the installer for your OS from Assets.

**macOS (Apple silicon)**

1. Download the macOS arm64 `.dmg`.
2. Open the dmg and drag `KTeam.app` into Applications.
3. On first launch, macOS may warn that the app was downloaded from the internet—choose Open.

Intel Macs are not supported. Existing Mac installers can upgrade through KTeam’s update channel.

**Windows (x64 and ARM64)**

- **Installer (recommended):** x64 `KTeam-setup-<version>.exe`, Windows on Arm `KTeam-setup-<version>-arm64.exe`. Auto-update uses the matching architecture package.
- **Portable:** x64 `KTeam-portable-<version>.exe`, Windows on Arm `KTeam-portable-<version>-arm64.exe`. Download newer builds from Releases.

Windows packages are unsigned for now. On first run, choose More info → Run anyway.

Optional check: place `SHA256SUMS` next to the package and run `shasum -a 256 -c SHA256SUMS`. On Windows PowerShell: `Get-FileHash <file> -Algorithm SHA256` and compare with `SHA256SUMS`.

### Upgrading from 0.2

0.2 has no auto-update. **Manually install 0.3 once**, then later versions can auto-update.

Service data shared with XiaoK in 0.2 does not migrate; reconfigure services in Settings. To reuse models configured in XiaoK, use “Import from XiaoK.”

---

## Architecture

| Piece | Role |
|---|---|
| KTeam desktop app | UI, settings, work queue, budget, execution binding; data under `~/.kteam/` |
| `runtime-core/` | KTeam-owned agent runtime, one-time copy from [xiaok-cli](https://github.com/kaisersong/xiaok-cli) `f8728a34`, then independent; see [NOTICE](NOTICE) |
| [KSwarm](https://github.com/kaisersong/kswarm) | Sole owner of agents and projects |
| [intent-broker](https://github.com/kaisersong/intent-broker) | Sole owner of rooms, members, and group messages; hosts the AIMP discussion lifecycle |

KSwarm and intent-broker are vendored at versions locked in [sources.lock.json](sources.lock.json). The UI process only uses allowlisted semantic IPC—no credential access and no arbitrary file, shell, or network calls.

## Build and Check

Requires Node >= 22.22.0. Place `kswarm` and `intent-broker` as siblings of the KTeam checkout.

```sh
npm ci --ignore-scripts
npm run check
npm run pack:desktop
```

`pack:desktop` produces a local ad-hoc-signed development package. Formal signing, notarization, and publishing run in GitHub Actions.

When switching from a local ad-hoc Mac build to an official build, download the official DMG and overwrite once. Squirrel cannot auto-update across that signing change; keep official signing afterward for auto-update.

## CLI

```sh
node dist/src/cli.js --help
node dist/src/cli.js doctor
node dist/src/cli.js bots
node dist/src/cli.js teams
```

Never put credentials in CLI args or commit them to Git.

---

Official releases publish automatically after GitHub Actions passes Mac/Windows builds, cross-platform checks, and installer verification; failures stay as drafts.

## Earlier versions (brief)

Details live under [release-notes](release-notes/). One-line summaries only:

- **0.10.10** — Group dispatch/verification progress, staged-delivery pilot, tools/auth consolidation, approval modes, local agents & desktop drafts, CUA driver version. [Notes](release-notes/0.10.10.md)
- **0.10.9** — Fewer confirms for public queries and read-only diagnostics; approval context in notifications. [Notes](release-notes/0.10.9.md)
- **0.10.8** — Team status board (manual refresh), preview sidebar, first-run discovery. [Notes](release-notes/0.10.8.md)
- **0.10.7** — Default workspace file confirms, in-group owners, session auth and status bar. [Notes](release-notes/0.10.7.md)
- **0.10.6** — Gmail/Outlook/GitHub/Telegram/Obsidian, Mac calendar/reminders/places, Win ARM64 packages. [Notes](release-notes/0.10.6.md)
- **0.10.5** — First phase of same-LAN cross-machine shared rooms (no public relay).
- **0.10.4–0.10.0** — XiaoK brief/calendar cards, follow-ups, artifact preview and approval UX.
- **0.9.x** — Pause/resume, Codex write grants, reminder delivery, delivery continuation.
- **0.8.x–0.3** — Early multi-bot collaboration and desktop basics; see [release-notes](release-notes/) and historical Releases.

## Feedback

Issues and ideas: [GitHub Issues](https://github.com/kaisersong/KTeam/issues).

## License

See [LICENSE](LICENSE).
