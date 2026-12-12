<p align="center">
  <img src="assets/brand/morai-banner.svg" alt="MORAI" width="100%">
</p>

<h3 align="center">Put your desktop AI coding agent in your pocket.</h3>

<p align="center">
  Remote-control Codex, Antigravity and Kimi on your computer from any phone browser — watch progress, approve commands, send follow-ups.
</p>

<p align="center">
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-MIT-8B5CF6?style=flat-square"></a>
  <img alt="Platform" src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS-38BDF8?style=flat-square">
  <img alt="Node" src="https://img.shields.io/badge/node-%E2%89%A5%2022.13-2DD4BF?style=flat-square">
  <a href="https://morai.huivos.com/">Web app</a> ·
  <a href="https://morai.huivos.com/community.html">WeChat community</a> ·
  <a href="https://github.com/baymax136/MORAI">GitHub</a> ·
  <a href="README.md">简体中文</a>
</p>

## Highlights

- **Live sessions** – streaming replies, tool calls, command output and diffs.
- **Approve on the go** – command approvals, permission scopes, plan confirmations and agent questions.
- **Keep steering** – start a new turn, steer a running task, and attach images or documents.
- **Remote screen** – view and control the connected desktop window over WebRTC. Native Windows capture offers a target of up to 120 FPS.
- **Pairing and encryption** – pair devices with a code. Relay connections use end-to-end encryption and pin the host's public key during QR pairing.
- **Multi-agent** – OpenAI Codex (multi-account), Google Antigravity, Kimi, ChatGPT.

## Voice, translation, and floating pets

- **Voice input** – dictate a draft from your phone with optional local streaming transcription. In-browser recording requires a secure connection.
- **Draft cleanup** – remove filler words and fix punctuation in a dictated or typed draft. Optional AI cleanup can use context to correct misheard words and structure paragraphs.
- **Translation** – translate individual replies on demand or automatically translate selected content, including replies, session titles, project names, and reasoning summaries. View the original alongside the translation.
- **TTS read-aloud** – play an AI reply on demand or enable automatic playback. Choose browser speech, offline synthesis, or a compatible speech API.
- **Floating pets** – show task status and get a visual prompt when an approval needs attention. Choose a built-in avatar or import Live2D models and sprite animations.

## Demo

[![MORAI demo cover](docs/promo/morai-promo-cover.png)](docs/promo/morai-promo.mp4)

[38-second MP4](docs/promo/morai-promo.mp4) · [GIF](docs/promo/morai-promo.gif)

## What is free and what is paid

All source code — desktop app, mobile web UI and relay server (including its billing module) — is **MIT-licensed and free**.
The only paid offering is the **official hosted E2EE relay** operated by the author, with `morai.huivos.com` as the primary and `morai2.huivos.com` as the standby.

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

Visit the [MORAI downloads page](https://morai.huivos.com/download.html) for available desktop builds. Sign in to the desktop assistant you want to use, open MORAI and scan the pairing QR code from a phone on the same Wi-Fi.

To run from source with Node.js 22.13 or later, clone the repository or download the ZIP from the **Code** menu, then run the following in the source directory.

```bash
npm ci
npm run desktop
```

See [docs/使用指南.md](docs/使用指南.md) (Chinese) for the full guide and [relay-server/README.md](relay-server/README.md) for self-hosting.

## Community

Join the [MORAI WeChat group](https://morai.huivos.com/community.html) to ask questions, share feedback, or get involved in the project.

## Disclaimer

MORAI is an independent open-source project and is not affiliated with or endorsed by OpenAI, Google or Moonshot AI. All trademarks belong to their respective owners. AI usage is billed by each vendor, not by MORAI.
