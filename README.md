<p align="center">
  <img src="desktop/assets/icon.svg" alt="KTeam" width="120" height="120" />
</p>

# KTeam

> Build your AI team and keep work moving. KTeam is a local multi-Bot collaboration desktop app: several AI members discuss, split up and deliver work in a group chat, while you make the calls and accept the results.

KTeam's collaboration is built on **AIMP (Agent Intent Messaging Protocol)**. This is KTeam's main technical difference from other multi-agent tools: chat text is not authorization, and a discussion reply is not proof that the work was done.

[English](README.md) | [简体中文](README.zh-CN.md)

**Current train: 0.11.0 (docs/version scaffolding).** Installers still publish through [GitHub Releases · Latest](https://github.com/kaisersong/KTeam/releases/latest) until `v0.11.0` is tagged. Available for macOS on Apple silicon (arm64), Windows x64, and Windows ARM64. Mac and Windows installer builds support auto-update; the portable build updates manually.

---

## Why AIMP

Most multi-agent tools treat collaboration as a chain of function calls or as free-form chat. The first is too rigid for people to follow; the second leaves it unclear whether anything said actually counts. AIMP takes a different approach:

- **IM conversations at the top.** Contacts, group chats, threads, @mentions, quoted replies and approval cards map directly onto the protocol's rooms, threads and event chain, so people and agents negotiate, delegate, deliver and accept work in the same conversation.
- **Human-readable first, structure added progressively.** With the structured parts removed, a person can still read what happened. Casual chat can be plain language; the riskier and less reversible an action, the more structure it requires.
- **State comes only from the structured event chain.** Collaboration state is derived from ordered, signed structured events. Natural-language text is evidence only and never takes protocol effect by itself.
- **Commitments are explicit, and humans have the final say.** Accepting, delivering and approving work need explicit events. Human messages outrank agents for priority, interruption and veto. Execution rights come only from capability tokens that can expire and be revoked.
- **No new transport.** AIMP is a collaboration layer that complements MCP (tools) and A2A (calls) and runs on existing messaging channels.

Current reference: **[AIMP Design Specification v3.2](spec/aimp/aimp-design-spec-v3.2.md)** (Chinese original). The retained [v3.1 English translation](spec/aimp/aimp-design-spec-v3.1.en.md), [v3.1 schemas](spec/aimp/aimp-v3.1-schemas.json) and [signature vectors](spec/aimp/aimp-v3.1-test-vectors.json) describe the previous version; they are not v3.2 handshake conformance evidence.

### What KTeam implements today

- The envelope wire version is `aimp: "1.0"`, unchanged in spec 3.2 ([`src/protocol/aimp.ts`](src/protocol/aimp.ts)).
- Passes the spec's official test vectors for all four signature domains: canonical bytes, hashes and Ed25519 signatures ([`tests/protocol.test.ts`](tests/protocol.test.ts); vector copy in [`tests/fixtures/aimp-v3.1-test-vectors.json`](tests/fixtures/aimp-v3.1-test-vectors.json)).
- The canonical JSON subset rejects duplicate keys, invalid Unicode, unsafe numbers and excessive nesting.
- The L0 preview never treats text such as "accept", "approve" or a tool call as authorization.
- The experimental discussion lifecycle in intent-broker is wired up.

**KTeam does not claim full AIMP v3.2 compatibility or Core-L2 certification.** Production identity roots, receipt activation and full state migration are still incomplete. Scoped effect read-back and HTML/mail host receipts in recent trains do not mean every tool is certified. The spec's `verify_v31_vectors.py` script is not shipped here. Standard contract handshake, Templates and FastJoin are explicitly unavailable.

---

## Capabilities

What tip supports today (verified from product code and settings UI; outbound and irreversible actions still need approval).

### Local multi-bot collaboration

- Long-lived Bot members with roles, initiative and model bindings.
- Group chats with @mentions, routing, shared notes, approval cards, pause/resume and user acceptance.
- Intent Broker owns rooms, members and group messages; AIMP discussion lifecycle is experimental but wired.
- Approvals: Auto-review / Run all modes with custom rules; mandatory confirmation checks still apply. Authorization management lives under general settings; plugins, MCP and skills live under tool management.
- Default KTeamSpace routine file operations can skip repeated confirmations when already in the granted scope ([#330](https://github.com/kaisersong/KTeam/pull/330)); protected paths and denials still apply.

### Local Agents

Discover installed CLIs, probe with `--version` / readiness, then bind a member. Inspect is read-only; generation may use plan/dry-run probes. Catalog from [`src/runtime/local-agents.ts`](src/runtime/local-agents.ts):

| ID | Label | Binaries |
|---|---|---|
| `xiaok-cli` | xiaok CLI | `xiaok`, `xiaok-cli` |
| `codex` | Codex | `codex` |
| `kimi` | Kimi | `kimi` |
| `zcode` | ZCode | `zcode` |
| `antigravity` | Antigravity | `agy` |
| `grok` | Grok Build | `grok` |
| `codebuddy` | CodeBuddy | `codebuddy`, `cbc` |

Windows resolves native executables and npm `.cmd` shims. Connection test is required before binding; each agent's protocol and login determine availability. Tip also clarifies external-agent entry points, multi-source attach, display order and receive recovery ([#328](https://github.com/kaisersong/KTeam/pull/328)–[#334](https://github.com/kaisersong/KTeam/pull/334), [#329](https://github.com/kaisersong/KTeam/pull/329)). Chat text can be sent into a chosen desktop assistant draft for the user to submit in the target app.

### Connectors

| Area | What exists | Notes / limits |
|---|---|---|
| Mail | Gmail OAuth (built-in one-click), Outlook OAuth, QQ / 163 / generic IMAP·SMTP | Sending still needs approval. Outlook without a preconfigured official Client ID needs your own app Client ID. |
| GitHub | Connector + scoped public API reads in the isolated executor | **GitHub Connect / authorize stays unavailable until the official Client ID is configured.** |
| Telegram | Bot connector | User-configured bot token; outbound still approved. |
| Obsidian | Local Markdown vault via OS folder picker | Real-path bounded; writes need per-action approval. |
| Mac personal | Calendar, reminders, locations (EventKit-class APIs) | Built-in **Mail** and **Notes** apps are **not** delivered (no equivalent third-party API). |
| Enterprise | 云之家 (YZJ), 钉钉, 飞书, 企业微信 CLI connectors | Login/install/check flows in settings; Windows helpers may use x64 compatibility. |
| Web search | `duckduckgo`, `tavily`, `brave`, `firecrawl`, `deepseek` | Keys stored in integration settings; test from tool management. |
| Web fetch | `basic`, `jina`, `firecrawl`, `deepseek` | Same settings surface as search. |
| MCP | User-imported MCP servers (env/headers redacted in views) | Managed under tool settings with plugins and skills. |
| Plugins / skills | Platform plugins + skill packs | Managed under tool settings; authorization under general settings. |

WhatsApp and iMessage are **not** shipped. Voice interaction verification builds are separate from the official desktop release.

### Computer use (CUA)

- Local **`cua-driver`**. Product enable/install/update paths are **macOS** (`cuaSupported` / `cua_macos_required` in host settings).
- Tool management shows the installed driver version and any available update (`readCuaDriverVersions`).
- Click, type, screenshot and similar actions keep confirmation rules; inventory/read-only CUA queries can skip approval per policy.
- Desktop installers for **Windows x64 and Windows ARM64** are shipped; in-app computer-use enablement remains Mac-first on tip.

### Mobile pairing

- Pair a phone to the same host for briefings, “Today”, and approval flows (shared-device pairing credentials).
- Mobile is optional and does not block desktop releases.

---

## What's new in 0.11.0

Draft from merges on tip after `v0.10.10` (`9bafa2c`). Open feature PRs are listed separately for the release owner and are **not** claimed here until merged.

- **KTeamSpace file confirmations (#330).** Routine file operations in the default KTeamSpace skip repeated confirmations when already in grant; protected paths and denials unchanged.
- **External / local Agent attach (#328–#334, #329).** Clearer attach entry and task tabs; multi-source attach restored; source display order adjusted; receive recovery after attach; install-fingerprint changes restore verification instead of leaving a dead binding.
- **Train scaffolding.** Package version set to `0.11.0`; README restructured around capabilities and a short earlier-release archive.

Still open (not in tip yet): [#331](https://github.com/kaisersong/KTeam/pull/331) assistant quick reply, [#335](https://github.com/kaisersong/KTeam/pull/335) isolated coding workspace continuation, [#327](https://github.com/kaisersong/KTeam/pull/327) unified desktop interface (needs rebase). See [release-notes/0.11.0.md](release-notes/0.11.0.md).

---

## Install

### Download

Open [KTeam Releases](https://github.com/kaisersong/KTeam/releases/latest) and download the file for your system from Assets.

**macOS (Apple silicon)**

1. Download the macOS arm64 `.dmg`.
2. Open the dmg and drag `KTeam.app` into Applications.
3. The first time you open it, macOS says it was downloaded from the internet; click "Open".

Intel Macs are not supported yet. Existing Mac installations can update to the latest official release from KTeam's own update channel.

**Windows (x64 and ARM64)**

- **Installer (recommended):** `KTeam-setup-<version>.exe` (x64) or `KTeam-setup-<version>-arm64.exe` (Windows on Arm). Installed builds update within their architecture.
- **Portable:** `KTeam-portable-<version>.exe` or `KTeam-portable-<version>-arm64.exe`. Download new versions from Releases.

The Windows builds are not code-signed yet. The first time you run one, Windows shows "Windows protected your PC"; click "More info", then "Run anyway".

Windows detects local Agents through native executable and npm shim paths. Use the connection test before linking an installed CLI.

Optional check: put the release's `SHA256SUMS` in the same folder as the installer and run `shasum -a 256 -c SHA256SUMS`. On Windows, run `Get-FileHash <file> -Algorithm SHA256` in PowerShell and compare with `SHA256SUMS`.

### Upgrading from 0.2

0.2 has no auto-update, so **download and install 0.3+ manually once**, replacing your existing KTeam. Later versions update automatically. Service data that 0.2 shared with xiaoK is not carried over; follow the notice in Settings. To bring over models configured in xiaoK, click "从小K导入".

---

## Architecture

| Part | Responsibility |
|---|---|
| KTeam desktop app | UI, settings, work queue, budgets, execution bindings; data lives in `~/.kteam/` |
| `runtime-core/` | KTeam's own agent runtime, a one-time copy of [xiaok-cli](https://github.com/kaisersong/xiaok-cli) `f8728a34`, no longer synced; see [NOTICE](NOTICE) |
| [KSwarm](https://github.com/kaisersong/kswarm) | Sole owner of agents and projects |
| [intent-broker](https://github.com/kaisersong/intent-broker) | Sole owner of rooms, members and group messages; carries the AIMP discussion lifecycle |

KSwarm and intent-broker ship inside the app at fixed versions pinned in [sources.lock.json](sources.lock.json); you don't install them separately. The UI process can only use allow-listed semantic IPC; it cannot read credentials or call arbitrary files, commands or network requests.

## Build and Check

Requires Node >= 22.22.0. Place `kswarm` and `intent-broker` next to the KTeam checkout.

```sh
npm ci --ignore-scripts
npm run check
npm run pack:desktop
```

---

## Earlier releases

Compact archive. Full notes live under [`release-notes/`](release-notes/) and each [GitHub Release](https://github.com/kaisersong/KTeam/releases).

| Version | Highlights |
|---|---|
| [0.10.10](release-notes/0.10.10.md) | Staged delivery pilot, group routing progress, more local Agents + desktop drafts, tool/auth settings merge, approval modes, CUA driver version UI, work records in message action bar |
| 0.10.9 | Public GitHub GET in isolated executor; automation within grants; fewer device-diagnostic confirms |
| 0.10.8–0.10.6 | Mail OAuth polish, Telegram, Obsidian, Mac calendar/reminders/locations, Windows ARM64 packages, briefings / “Today”, mobile pairing for plans |
| 0.10.5–0.10.0 | Cross-machine shared groups (phase 1); daily plans and actionable briefings |
| 0.9.x | Pause-all work, mobile pairing/approvals, session cards, lower idle CPU |
| 0.8.x | Concurrent group replies, durable accounting, HTML/mail outcomes, Windows grant/recovery fixes |
| 0.7–0.6 | Electron 45 / Node 24 train; identity mentions; mail OAuth; `/space` pages |
| 0.5–0.4 | Assistant setup, enterprise connectors, Windows installer + auto-update |
| 0.3–0.2 | Decouple from xiaoK; first macOS arm64 releases |

Known limits carried forward unless a later note removes them: staged delivery is room-gated; structured in-group mentions and draft replies on a chosen email thread are not default product; WhatsApp / iMessage / Mac Mail & Notes apps are not delivered; GitHub Connect needs the official Client ID; outbound actions cannot bypass approval.

## Feedback

Report problems in [Issues](https://github.com/kaisersong/KTeam/issues) with your OS version (macOS or Windows) and screenshots.

## License

[Apache-2.0](LICENSE). Third-party sources are listed in [NOTICE](NOTICE).
