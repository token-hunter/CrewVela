![CrewVela multi-agent collaboration banner](docs/media/crewvela-collaboration-banner.en.png)

<div align="center">

# CrewVela

### Multiple agents. One workspace.

Work with Claude Code, Codex, and other coding agents on your desktop, save recurring roles as Bots, and ask them questions from Feishu groups.

[![Version 0.1.21 Beta](https://img.shields.io/badge/version-0.1.21--beta-8B6CEF?style=flat-square)](https://github.com/token-hunter/CrewVela/releases/tag/v0.1.21-beta.20261211)
[![Tauri 2](https://img.shields.io/badge/Tauri-2-24C8D8?style=flat-square)](src-tauri/Cargo.toml)
[![React and TypeScript](https://img.shields.io/badge/React-TypeScript-3178C6?style=flat-square)](package.json)
[![MIT license](https://img.shields.io/badge/license-MIT-64748B?style=flat-square)](LICENSE)

[![Download Windows Beta](https://img.shields.io/badge/download-Windows_Beta-2563EB?style=for-the-badge&logo=github&logoColor=white)](docs/downloads.en.md)

[Watch the film](#see-crewvela-in-one-minute) · [Get started](#get-started) · [Workflow guide](#how-multiple-agents-work-together) · [Bots](#save-reusable-roles-with-bots) · [Feishu](#use-bots-in-feishu-groups) · [User guide](docs/user-guide.md) · [简体中文](README.md)

</div>

In **multi-agent chat**, switch the primary agent or ask several members to reply sequentially or in read-only parallel mode. Use **Bots** to save recurring roles, start direct or group chats, and configure GitHub and CLI connectors. Built with **Tauri 2, React, and Rust**, CrewVela also provides standalone terminals, project tools, and session handoffs. Each agent uses its existing local installation, account, and permission controls.

> **The latest Windows x64 build is v0.1.21-beta.20261211.** [Download the Windows installer](https://github.com/token-hunter/CrewVela/releases/download/v0.1.21-beta.20261211/CrewVela-0.1.21-beta.20261211-windows-x64-setup.exe) · [Checksums and setup](docs/downloads.en.md)
>
> When a compatible signed update is available, Windows x64 release builds show **Update** in the bottom-right corner. Click it to download, verify, install, and restart automatically. When in-app installation is unavailable, the notice offers a separate **Download installer manually** action. [Update and installation details](docs/downloads.en.md#windows-x64)

## See CrewVela in one minute

Play the film below to see multiple coding agents working in one workspace.

https://github.com/user-attachments/assets/a3eb08ee-a30e-4619-92aa-b2854f8d690f

One minute. The film shows an earlier version of the collaboration workflow. [Play or download the MP4](https://raw.githubusercontent.com/token-hunter/CrewVela/main/docs/media/crewvela-promo.mp4)

## Give your agents a shared workspace

Preparing a release can involve sharing evidence, reviewing changes, checking progress, and handing work over. Use these workflows as needed.

| Your workflow | How to organize it |
| --- | --- |
| Split work among recurring roles | Add code review and project briefing Bots to one group and `@` mention whoever should reply |
| Ask a Bot from Feishu | Connect a Feishu group and `@` mention the bot. Its reply quotes your original message |
| Share reproduction materials | Drop or paste logs, screenshots, or archives into the composer in Chat or Bots, then send them with your message |
| Implement and review with different agents | Open standalone CLI sessions and exchange changes and review findings |
| Compare several approaches | In Chat, select at least two eligible members and enable read-only parallel replies |
| Check release progress on a schedule | Link a GitHub repository to a Bot, ask for recurring PR and CI checks in the conversation, and confirm the task card |
| Continue with a different approach | Switch the primary agent in the same chat or branch a reply into a new chat |
| Follow up on specific text | Select text in the conversation and open a side chat in the sidebar |
| Continue in a later session | Resume the conversation or add a project handoff brief to your draft |

## How multiple agents work together

Use Chat when you need several agents to answer the same question. Use a Bot group for roles you work with regularly. Open standalone CLI sessions when each agent needs its own terminal for implementation, review, or handoff.

![Three collaboration workflows: Chat, Bot groups, and standalone CLI sessions with handoffs](docs/media/collaboration-workflow.en.svg)

- **Chat.** Choose who replies from the composer. Use **Sequential replies** for work that should happen in order, or **Parallel replies** for independent, read-only answers from at least two eligible agents.
- **Bot groups.** Put recurring roles such as code review and project briefing in the same group. Pick members or `@` mention them in the composer, then choose a reply mode.
- **Standalone CLI sessions.** For example, ask Claude Code to implement, ask Codex to review, and send findings back to the implementation session. Preview the handoff brief before moving work to another agent. Cross-session messaging requires supported agents with the messaging tools loaded. Check the receiving session to confirm delivery.

[User guide (Chinese)](docs/user-guide.md) · [Technical architecture (Chinese)](docs/architecture.md)

## What is in the workspace

| Capability | Purpose |
| --- | --- |
| **Multi-agent chat** | Switch the primary agent, choose reply members and reply mode from the composer, set per-agent permissions, and edit and resend messages |
| **Bot direct messages and groups** | Give each Bot a role, working directory, runtime, permissions, and avatar. Groups support `@` mentions, sequential replies, and read-only parallel replies for eligible members |
| **Bot management and connectors** | Create Bots and groups in **Settings → Bots**, configure memory, schedules, GitHub, and built-in CLI connectors, and install supported connector CLIs from the interface |
| **Feishu messaging** | Connect a Feishu group to a CrewVela Bot or group for quoted replies, streaming cards with progress when available, and scheduled group reminders |
| **Attachments and file previews** | Attach files in Chat and Bots, open files or jump to a code line from a reply, and preview CSV or TSV files in the Files pane. Paste an image into a standalone Claude Code terminal and click its thumbnail to enlarge it |
| **Cross-agent messaging and handoff** | Exchange messages between supported CLI sessions, preview a handoff, and bring the resulting progress back to the original session |
| **Chat branches and side chats** | Start a new chat from a reply or take a follow-up question to the sidebar |
| **Project handoff and memory** | Review the sources for project decisions, verification results, and next steps before adding them to a draft |
| **Per-turn changes and verification** | Open a reply to review recorded file diffs, command and test results, and jump to the relevant file and line |
| **Multi-agent skill management** | Create editable skill drafts from chat or import existing skills, then deploy them in batches to selected agents at global or project scope |
| **Multi-agent MCP management** | Search and import MCP servers, assign a server to several agents, and check whether it loaded for each one |

### Save reusable roles with Bots

Choose **New → Bot** to go directly to the Bot creation screen. Start from a template such as code review or project briefing, or create a blank Bot, then choose a working directory, agent, and permissions. Manage existing Bots and groups in **Settings → Bots**. Add Bots to a group and `@` mention the members you want to reply.

Bots can use their selected agent's native tools under the same permissions. They can also use configured connectors. The built-in options include GitHub and CLI connectors for Firecrawl, Context7, Youdao Note, Feishu, MiniMax, ComfyUI, agent-desktop, Agent Reach, Scrapling, BOSS Zhipin, the Douyin Open Platform, Vercel, and LibTV. Use the connector settings to supply credentials or authorize the account when required.

The Vercel connector provides read-only access to projects and recent deployment statuses. The LibTV connector lists canvases and models and saves generated images or videos to a selected canvas after approval for each generation. [Connector setup (Chinese)](docs/user-guide.md#vercel-与-libtv-连接器)

In a Bot conversation, follow a card to install or authorize a connector and resume the original request, confirm a reminder or execution schedule, or review evidence and earlier revisions of a deliverable. Bot groups show who is handling each delegated task and its progress. For a login or authorization page, take over the browser when the turn ends, then hand it back. [Bots guide (Chinese)](docs/user-guide.md#bots)

### Use Bots in Feishu groups

Open **Settings → Integrations → Instant Messaging** and click **Connect Feishu**. CrewVela reuses available accounts and saved connections and opens Feishu authorization when needed. For a new connection, choose a group the Feishu bot has joined and select a CrewVela Bot or group to reply.

Keep CrewVela running and `@` mention the bot in Feishu. With card permissions, the bot quotes the original message with a streaming card that shows expandable progress and public summaries. Feishu apps without card permissions send a final text reply. [Setup and troubleshooting (Chinese)](docs/user-guide.md#飞书-im即时通信)

An authorized sender can also `@` mention the bot to request a one-time reminder, such as “Remind me tomorrow at 9 a.m. to renew the certificate.” Review the draft and use `确认提醒 <code>` with an `@` mention in the same group. CrewVela sends the reminder back to that group when it is due. [Feishu reminders (Chinese)](docs/user-guide.md#飞书群提醒)

## Bring the agents you already use

CrewVela connects to nine agent families. Availability depends on the installed CLI, adapter, account, and model configuration.

| Agent | Standalone terminal | Chat | Bots |
| --- | --- | --- | --- |
| Claude Code | Supported | Supported | Supported |
| Codex | Supported | Supported | Supported |
| Google Antigravity | Supported | Supported | Supported |
| ZCode CLI | Supported | Supported | Supported |
| Kimi Code | Supported | Supported | Supported |
| MiniMax Code | Supported | Supported | Supported |
| DeepSeek Harness | — | Supported | Supported |
| OpenCode | Supported | Supported | Supported |
| Pi | Supported | Supported | Supported |

The Bots column shows which agents you can select when creating a Bot. Kimi Code, MiniMax Code, and ZCode CLI support Bot direct messages and sequential group replies. ZCode CLI uses its native default model and approvals. Per-Bot MCP is currently unavailable for ZCode CLI.

CrewVela uses your existing agent accounts, subscriptions, and model settings. Open **Settings → Agents → Runtime** to enable, reorder, configure, or install supported CLIs. See [CLI installation and version management (Chinese)](docs/runtime-installation.md) and the [user guide (Chinese)](docs/user-guide.md).

Kimi Code, MiniMax Code, and ZCode CLI use sequential replies in multi-agent chats. Read-only parallel replies require at least two members that support this mode.

## Get started

### Pick your starting point

| Goal | Start here |
| --- | --- |
| Download the desktop app | [Download and install](docs/downloads.en.md) |
| Ask two agents to reply | [Quick steps](#ask-two-agents-to-reply-in-three-steps) |
| Configure sessions, models, and tools | [User guide (Chinese)](docs/user-guide.md) |
| Build and validate on Mac | [Mac handoff guide](MACOS-CODEX-HANDOFF.md) |
| Contribute | [Contributing guide](CONTRIBUTING.md) |

### Run from source

Prepare **Node.js 24, Rust stable**, and platform build tools. Windows needs MSVC C++ and WebView2; macOS needs Xcode Command Line Tools. Install and sign in to your chosen agent CLI first.

Run from the project root:

```sh
npm ci
npm run tauri -- dev
```

<details>
<summary>Windows and macOS build commands</summary>

**Windows:**

```sh
npm run tauri -- build --no-bundle
npm run bundle:windows
```

The first command builds the app at `src-tauri/target/release/CrewVela.exe`. The second command packages the NSIS installer under `src-tauri/target/release/bundle/nsis/`. See [Download and install](docs/downloads.en.md).

**macOS: run on an Apple Silicon Mac.**

```sh
rustup target add aarch64-apple-darwin
APPLE_SIGNING_IDENTITY=- npm run build:macos
```

Output directories:

- `.app`: `src-tauri/target/aarch64-apple-darwin/release/bundle/macos/`
- `.dmg`: `src-tauri/target/aarch64-apple-darwin/release/bundle/dmg/`

This uses an ad-hoc test signature, without Developer ID signing or notarization. See the [Mac guide](MACOS-CODEX-HANDOFF.md) for Intel commands and native acceptance. The [isolated first-run mode](docs/macos-isolated-test.md) disables real agents and accounts.

</details>

### Ask two agents to reply in three steps

1. Open a chat and choose a project directory and primary agent.
2. Open **1 member** at the bottom of the composer and choose two agents under **Reply members**.
3. Choose a **Reply mode** from the same menu and send your question. Replies run sequentially by default.

### Work toward a goal with Codex

Select Codex and open **+ → Goal**. For example, enter “Fix CSV exports that omit the header row.” Set completion criteria and a token budget. If the project uses `npm test`, require a test result for that command and check its exit code under **View changes for this turn**.

## Platform and release status

| Platform | Current validation |
| --- | --- |
| Windows x64 | NSIS installer with a Tauri updater signature. Windows Authenticode signing is pending. See the release notes for verification details |
| macOS Apple Silicon | The latest public DMG is v0.1.10 Beta. It is ad-hoc signed and has not been notarized by Apple |
| macOS Intel / Linux | Native acceptance incomplete; no verified downloads offered |

Source commits and SHA-256 files for each installer are listed on the [download page](docs/downloads.en.md) and the corresponding GitHub Release. See the [changelog (Chinese)](CHANGELOG.md) for version history and the [release checklist (Chinese)](docs/release-checklist.md), [security policy](SECURITY.md), and [asset record (Chinese)](docs/asset-provenance.md) for validation details.

## Common questions

**When should I use a terminal or chat?** Open a standalone terminal to interact directly with a CLI. Use chat to switch agents or ask several agents to reply in one conversation.

**Does switching agents keep the original history?** The conversation keeps the messages you can see. The new agent receives a limited amount of relevant history. You can also prepare a project handoff brief.

**Where do model requests run?** They go to the model service configured for that agent. A local desktop workspace does not imply offline inference.

**Where are credentials and memory stored?** External agents manage their own login state, and project memory stays on this device. Keep credentials and private information out of public issues, screenshots, and logs.

## Help shape the workflow

| Your contribution | How it helps |
| --- | --- |
| **Star the project** | Bookmark it for future updates and help other developers discover it |
| **Describe a collaboration scenario** | Show which agents you want to work together and how |
| **Report a reproducible issue** | Identify a concrete CLI, platform, or model compatibility problem |
| **Contribute code or docs** | Improve integrations, guides, accessibility, and platform experience |

Read [CONTRIBUTING.md](CONTRIBUTING.md). Sanitize public reports and follow [SECURITY.md](SECURITY.md) for security issues.

### Join the Agent WeChat group

Scan with WeChat to join the Chinese-language discussion on agents and CrewVela. This QR code expires on December 14, 2026.

<img src="docs/media/wechat-agent-group.jpg" alt="QR code to join the Agent WeChat group" width="360" />

[Open the full-size QR code](docs/media/wechat-agent-group.jpg)

### Contact the maintainer

Add me on WeChat at `weilegexinaaa` to share feedback, discuss agents, or ask to join the Chinese-language discussion group. Please include “CrewVela” in your contact request.

## A drumstick for the author 🍗

<div align="center">

<img src="docs/media/author-drumstick.gif" alt="A goofy drumstick wearing glasses, animated loop" width="220" />

The agents are working. The author is waiting for dinner.

A star, a helpful report, or a contribution all count as a treat.

</div>

## Star History

<a href="https://www.star-history.com/?repos=token-hunter%2FCrewVela&amp;type=date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=token-hunter/CrewVela&amp;type=Date&amp;theme=dark" />
    <img alt="CrewVela GitHub star history" src="https://api.star-history.com/svg?repos=token-hunter/CrewVela&amp;type=Date" />
  </picture>
</a>

## License

CrewVela project code uses the [MIT License](LICENSE). See the [third-party notices](THIRD_PARTY_NOTICES.md) for dependency and asset information.
