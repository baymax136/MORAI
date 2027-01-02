# MORAI

[简体中文](README.md) · [User guide](docs/使用指南.md)

## Highlights

- **Live sessions** – streaming replies, tool calls, command output and diffs.
- **Approve on the go** – command approvals, permission scopes, plan confirmations and agent questions.
- **Keep steering** – start a new turn, steer a running task, and attach images or documents.
- **Remote screen** – view and control the connected desktop window over WebRTC. Native Windows capture offers a target of up to 120 FPS.
- **Pairing and encryption** – pair devices with a code. Relay connections use end-to-end encryption and pin the host's public key during QR pairing.
- **Desktop apps** – connect Codex, Antigravity, Kimi Code or ChatGPT. Doubao and WorkBuddy support is experimental.
- **CLI sessions** – start and resume conversations in Codex CLI, Antigravity CLI, Claude Code, DeepSeek Harness and OpenCode using structured events and native session IDs.
- **Client management** – check versions and install or upgrade supported clients from desktop settings or the web configuration center. Review changes to installed versions and compatibility alerts.

## Keep your phone and computer in sync

Two devices can open the same Codex conversation or work in separate conversations on one desktop over CDP. Each device uses its own window. Authorized devices in the same conversation share messages, progress and text drafts. Attachments and references stay on the original device. Open the session picker to sync with the active computer window or handle a blocking dialog. In connection settings, you can follow changes in the original window or reserve the current desktop window for someone at the keyboard. If the destination is ambiguous, MORAI pauses before sending.

Windows share the same account, quota and filesystem permissions. Pair only trusted devices and use separate working directories for concurrent changes.

## Check compatibility after an upgrade

Open **功能自检** on the desktop home screen. Run one client or all enabled clients, inspect each result, rerun individual checks and export a report. Local simulations and manual checks are labeled separately. A live CLI test requires confirmation, sends two messages and may use your provider quota. See the [client guide](docs/客户端适配.md) for supported installers and protocol details.

## Voice, translation, and floating pets

- **Voice input** – dictate a draft from your phone with optional local streaming transcription. In-browser recording requires a secure connection.
- **Draft cleanup** – remove filler words and fix punctuation in a dictated or typed draft. Optional AI cleanup can use context to correct misheard words and structure paragraphs.
- **Translation** – translate individual replies on demand or automatically translate selected content, including replies, session titles, project names, and reasoning summaries. View the original alongside the translation.
- **TTS read-aloud** – play an AI reply on demand or enable automatic playback. Choose browser speech, offline synthesis, or a compatible speech API.
- **Floating pets** – show task status and get a visual prompt when an approval needs attention. Choose a built-in avatar or import Live2D models and sprite animations.

## What is free and what is paid

MORAI offers the desktop app, Android client, web UI and relay server (including billing) under **[GPL-3.0-only](LICENSE) or a [separate commercial agreement](LICENSING.md)**. The GPL allows free use, modification, self-hosting and commercial use. For proprietary distribution of covered derivative works, see [commercial licensing and contribution terms](LICENSING.md).

The **official hosted E2EE relay** requires a separate subscription or trial. This service uses `morai.huivos.com` as the primary and `morai2.huivos.com` as the standby.

| Connection | MORAI fee |
| :--- | :---: |
| LAN (same Wi-Fi) | Free |
| IPv6 direct | Free |
| Your own public endpoint (port forwarding, DDNS, reverse proxy, domain) | Free |
| Mesh VPN (Tailscale, ZeroTier, frp …) | Free |
| Self-hosted relay (`relay-server/`) | Free (you pay your own server) |
| **Official hosted relay** (includes P2P signaling and eligible TURN fallback) | **Active subscription or trial required** |

Relay mode is off by default. A P2P connection negotiated through an official node still requires an active subscription or trial, even when the data travels directly between devices. Your AI provider, hosting provider, domain registrar or networking service may charge separately. [MORAI account portal](https://morai.huivos.com/portal)

## Quick start

Get the [Windows, macOS or Android build](https://morai.huivos.com/download.html). On your computer, sign in to the desktop assistant or configure a CLI, then enable it in MORAI. Use the Android app or a phone browser on the same Wi-Fi to scan the pairing QR code.

To run from source with Node.js 22.13 or later, clone the repository or download the ZIP from the **Code** menu, then run the following in the source directory.

```bash
npm ci
npm run desktop
```

See [docs/使用指南.md](docs/使用指南.md) (Chinese) for the full guide and [relay-server/README.md](relay-server/README.md) for self-hosting.

## Disclaimer

MORAI is an independent open-source project and is not affiliated with or endorsed by OpenAI, Google or Moonshot AI. All trademarks belong to their respective owners. AI usage is billed by each vendor, not by MORAI.
