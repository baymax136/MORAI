<p align="center">
  <img src="assets/brand/morai-banner.svg" alt="MORAI · 把桌面 AI 编程助手装进口袋" width="100%">
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/morai-wordmark-dark.svg">
    <img src="assets/brand/morai-wordmark-light.svg" alt="MORAI" height="72">
  </picture>
</p>

<p align="center">
  <b>用手机远程接管电脑上的 Codex、Antigravity 与 Kimi —— 看进度、批命令、发追问，离开工位也不断线。</b>
</p>

<p align="center">
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-MIT-8B5CF6?style=flat-square"></a>
  <img alt="Platform" src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS-38BDF8?style=flat-square">
  <img alt="Node" src="https://img.shields.io/badge/node-%E2%89%A5%2022.13-2DD4BF?style=flat-square">
  <img alt="E2EE" src="https://img.shields.io/badge/relay-E2EE%20zero--knowledge-6366F1?style=flat-square">
  <img alt="PRs welcome" src="https://img.shields.io/badge/PRs-welcome-F472B6?style=flat-square">
</p>

<p align="center">
  <a href="#-快速开始">快速开始</a> ·
  <a href="#-连接方式与费用说明">连接方式与费用</a> ·
  <a href="#-动画演示">动画演示</a> ·
  <a href="#-功能一览">功能一览</a> ·
  <a href="docs/使用指南.md">详细使用指南</a> ·
  <a href="relay-server/README.md">自建中继</a> ·
  <a href="https://morai.huivos.com/">线上站</a> ·
  <a href="https://morai.huivos.com/community.html">微信交流群</a> ·
  <a href="https://github.com/baymax136/MORAI">GitHub 开源仓库</a> ·
  <a href="README.en.md">English</a>
</p>

---

## ✨ MORAI 是什么

AI 编程助手越来越能干，一个任务常常要跑十几分钟，中途还会停下来问你：“这条命令可以执行吗？”
**MORAI** 在你的电脑上运行一个轻量服务，把桌面端 AI 助手的会话实时同步到手机浏览器。你可以在沙发上、地铁里、会议间隙：

- 📡 **实时查看**：流式回复、工具调用、命令输出、文件变更 diff，一目了然
- ✅ **随手审批**：命令审批、权限确认、计划确认、Codex 提问，手机上点一下即可
- 💬 **继续追问**：发送新指令、追加 steer、上传图片和文档、语音输入
- 🖥️ **远程画面**：用 WebRTC 查看并操作已连接的桌面窗口。Windows 原生采集支持最高 120 FPS 档位
- 🔐 **配对与加密**：使用长效配对码接入。使用公网中继时，扫码配对会钉扎主机公钥，隧道流量端到端加密

> 手机端使用浏览器。同一局域网或自有网络内可以直接配对，无需注册 MORAI 中继账号。

## 🎙️ 语音、翻译与桌宠

- **[主力机共享](docs/多电脑主力机配置共享方案.md)** · 使用同一账号的中继连接多台电脑，可任选一台在线处理识别、朗读、纠错和翻译。服务密钥留在主力机，各机独立管理客户端和 MCP。
- **语音输入** · 在手机上说出需求，实时转成可编辑草稿，支持本地流式识别。网页录音需要 HTTPS 或浏览器认可的安全上下文。
- **一键整理** · 对语音和手打草稿去口头语、纠正断句。配置 AI 上下文纠错后，还可修正同音错字、优化分段，确认后再发送。
- **内容翻译** · 单条回复随点随译，也可自动翻译会话标题、项目名称、推理摘要和回复，支持双语对照。
- **TTS 朗读** · 点一下就能听 AI 回复，也可开启收到回复时自动播报。支持浏览器朗读、本地离线模型和兼容语音 API。 [TTS 设置说明](docs/使用指南.md#tts-朗读)
- **悬浮桌宠** · 随任务状态变化，在有审批请求时提醒。可切换内置形象，或在桌宠工坊导入 Live2D、精灵动画。

## 🎬 动画演示

[![MORAI 宣传动画封面](docs/promo/morai-promo-cover.png)](docs/promo/morai-promo.mp4)

[观看 38 秒 MP4](docs/promo/morai-promo.mp4) · [GIF 版](docs/promo/morai-promo.gif)

## 🤖 支持的 AI 助手

| 助手 | 接入方式 | 状态 |
| :--- | :--- | :--- |
| **OpenAI Codex 桌面端** | CDP 桌面桥接 / Codex App Server，支持多账号 | ✅ Windows 实测，macOS 联调中 |
| **Google Antigravity** | CDP 桌面桥接 | ✅ 可用 |
| **Kimi 桌面端** | ACP 协议 | ✅ 可用 |
| **ChatGPT 桌面端 / 网页** | CDP 桥接或独立浏览器资料 | ✅ 可查看并续聊，可将对话引入 Codex |

> [!NOTE]
> MORAI 只是“遥控器”，AI 能力由你自己已登录的桌面应用提供。各 AI 服务的订阅与用量费用由对应厂商收取，与 MORAI 无关。

## 💰 连接方式与费用说明

**MORAI 的全部源代码（桌面端、手机网页、中继服务端，包括订阅计费模块）均以 MIT 协议开源，可免费使用、修改和自建。**
MORAI 仅对 **官方公网 E2EE 中继托管服务**收取订阅费，用于覆盖服务器、带宽和 TURN 流量成本。

| 连接方式 | 适用场景 | MORAI 收费 |
| :--- | :--- | :---: |
| **局域网直连**（同一 Wi-Fi 下扫码） | 在家、在办公室 | 🆓 免费 |
| **IPv6 直连** | 宽带有公网 IPv6，手机走流量也能连 | 🆓 免费 |
| **自有公网入口**（端口转发 / DDNS / 反向代理 / 自有域名） | 有公网 IP 或自有服务器 | 🆓 免费 |
| **组网工具**（Tailscale、ZeroTier、frp 等） | 无公网 IP，自行组网 | 🆓 免费（MORAI 不收费，第三方工具按其政策） |
| **自建 E2EE 中继**（部署本仓库 [`relay-server/`](relay-server/README.md)） | 想要与官方同款的主备中继、P2P 打洞和 TURN 回落 | 🆓 免费（服务器费用自理） |
| **官方 E2EE 中继托管** | 无需配置端口映射的公网访问，包含使用官方节点协商的 P2P 直连 | 💳 **需要有效订阅或试用** |

### 官方中继具体收费什么？

当你在桌面端 **设置 → 公网中继** 中启用中继，并使用内置官方节点（主站 `morai.huivos.com`、备用站 `morai2.huivos.com`）时，需要有效订阅或试用。订阅包含以下服务。

- 官方主备双节点的 **E2EE WSS 加密中继**
- 官方节点的 **WebRTC P2P 信令**。两端打洞成功后可以直接传输数据，建立连接时仍会使用官方节点，因而仍需有效订阅或试用
- 无法建立 P2P 直连时可用的 **官方 TURN 回落**，具体权限以账号套餐为准
- 公网 PWA 前端壳与离线兜底

| 套餐 | 可注册电脑数 | 每台电脑同时在线手机数 | TURN 回落 |
| :--- | :---: | :---: | :---: |
| 体验版（新用户注册赠送，天数以官网为准） | 1 | 3 | ✅ |
| 标准版 | 2 | 4 | ✅ |
| 专业版 | 5 | 8 | ✅ |
| 团队版 | 15 | 16 | ✅ |

试用状态、套餐和卡密兑换以官方用户中心为准。 [MORAI 用户中心](https://morai.huivos.com/portal)

> [!IMPORTANT]
> **局域网直连、IPv6 直连、自有公网入口、第三方组网和自建中继，MORAI 均不收费。** 中继默认关闭。域名、服务器、第三方组网和 AI 服务的费用由各服务商按其规则收取。各连接方式可用能力取决于网络条件、连接方式和桌面助手。

## 🚀 快速开始

维护者可参考[Windows 一键发布指南](docs/一键发布.md)，从一个版本号构建三端并更新主副站。

### 方式一：下载桌面版（推荐）

1. 前往 [MORAI 官网下载页](https://morai.huivos.com/download.html)，查看当前可下载的桌面版。
   - Windows：`MORAI-Windows-x64-Setup.exe`（安装版）或 `MORAI-Windows-x64-Portable.exe`（便携版）
   - macOS：`MORAI-Mac-arm64.dmg`（Apple 芯片）/ `MORAI-Mac-x64.dmg`（Intel）
2. 确保已安装并登录 Codex（或 Antigravity / Kimi）桌面端。
3. 打开 MORAI，窗口会显示**配对二维码**和**长效配对码**。
4. 手机连上同一 Wi-Fi，用系统相机扫码即可。

> 桌面版内置 Node 运行环境。当前构建未做代码签名，Windows SmartScreen 提示时请核对产物来源与 SHA-256。

从 0.1.14 起，桌面版启动后会自动检查更新，持续运行时每 6 小时检查一次。也可在运行日志的版本号旁或托盘菜单点击“检查更新”。客户端按系统、架构和安装类型查询官网主副站，确认下载后校验 SHA-256。更新包保存在“下载”目录。退出 MORAI 会暂时断开手机连接，请在合适的时候确认安装。

- Windows 安装版会打开安装向导。便携版会显示新版文件，退出后用它替换原文件。
- macOS 会打开对应芯片的 DMG，将 MORAI 拖到“应用程序”并确认替换，再重新打开。

### 方式二：从源码运行

需要 Node.js **22.13+**。在仓库首页打开 **Code**，克隆仓库或下载并解压 ZIP，然后在源码根目录运行以下命令。

```bash
npm ci
npm run desktop
```

内测版首次启动后，在电脑端「选择引擎」勾选允许接入的应用，配对后再到手机或网页的「管理客户端」选择要显示的账号。两边首次都留空。通过命令行或根目录启动脚本运行时，请先设置环境变量 `MORAI_ENABLED_ENGINES`，详见[使用指南](docs/使用指南.md)。

自行打包桌面版：

```bash
npm run dist:win      # Windows 安装包与便携版
npm run dist:mac      # macOS DMG / ZIP（Apple 芯片 + Intel）
```

### 从命令行管理正在运行的 MORAI

在源码根目录运行以下命令。桌面版需要包含本机命令控制功能，旧版首次启用时需要完整退出并启动新版。命令通过当前用户的 Windows 命名管道或 macOS 本地套接字连接，无需操作窗口或配置 MCP。使用 `npm run --silent morai -- status` 可直接读取 JSON。

| 命令 | 作用 |
| --- | --- |
| `npm run morai -- status` | 查看桌面版和后台进程、服务就绪状态、更新批次和设备进度 |
| `npm run morai -- restart` | 按当前模式重启本机 MORAI 后台，等待管理接口恢复。手机会短暂断线，CDP 模式会重新接入正在运行的 Codex |
| `npm run morai -- update` | 仅在本机打包并启用已信任的源码。有变化时重启 MORAI 桌面版，等待新进程确认本批次，无变化时跳过 |
| `npm run morai -- update --all` | 发起整组源码更新，包含已暂存的 Android 更新包 |
| `npm run morai -- update --all --official` | 通知更新组检查并安装官网正式版 |
| `npm run morai -- force <批次编号>` | 按 `status` 的 `group.self.batch` 强制更新。发起端作用于本批在线且等待空闲的设备，成员端仅作用于本机 |

源码更新使用发起端在「设置 → 多电脑更新」中信任的仓库，包括其中未提交的运行代码。新增文件需先纳入 Git。整组命令返回表示已提交请求，可用 `status` 逐台核对批次和进度。安装向导仍可能需要本机确认。

本机 `restart` 和 `update` 默认检查会话、终端和录音。加 `--force` 会跳过这些检查，可能中断任务，仍会保护传输、备份、排队消息和正在进行的写入。共享模式正在运行时请先结束任务并退出桌面 Codex。显式指定的 `MORAI_CODEX_ARCHIVE` 和 `MORAI_CODEX_BIN` 保持固定，自动识别的安装位置在 Codex 升级后会重新查找。

Kimi Code 的 KAP 服务独立于 MORAI 后台运行。已确认在 KAP 执行的任务可跨 MORAI 重启和更新继续，重连后按原账号和会话编号接回进度，不重复发送指令。待审批、待回答、仅支持 ACP 的任务和本地排队消息仍需先处理。重启电脑或退出 Kimi 进程会中断任务。

在 MORAI 使用 Kimi Code 的「完全自动 (YOLO)」时，MORAI 会代你逐次同意工具审批，包括高风险命令、删除文件和访问敏感文件。Kimi 提出的问题仍由你回答。切换到其他权限模式即可停止自动同意。无法核实当前权限或提交失败时，审批会保留在会话中供你手动处理。

### 三种运行模式

| 模式 | 原理 | 适合 |
| :--- | :--- | :--- |
| **CDP 守护模式**（默认） | 通过本机回环 CDP 接入桌面 AI 应用，服务异常退出后自动恢复。从源码运行时，代码变更会自动重载 | 长期常驻，日常推荐 |
| **CDP 模式** | 同上，不带守护 | 临时使用 |
| **共享模式** | 启动本机 Codex App Server，桌面与手机同时接入同一服务 | 需要原生 App Server 能力 |

各模式的差异和限制会显示在手机端「连接能力」面板，详见 [使用指南](docs/使用指南.md)。

## 🧩 功能一览

<table>
<tr>
<td width="50%" valign="top">

**会话与对话**
- 多电脑、多账号、多 AI 助手切换
- 平铺 / 按工作区浏览，置顶、搜索、新建会话与工作区
- Markdown、公式、语法高亮、宽表格、diff 渲染
- 计划模式、会话目标、待办进度实时同步
- `/` 斜杠命令、`@` 引用插件、`$` 引用技能
- 建议追问、推荐追问一键填入

</td>
<td width="50%" valign="top">

**控制与审批**
- 命令审批、权限范围、Codex 提问与计划确认
- 模型、推理强度、速度、审批策略随时切换
- 后台 Bash 任务实时日志
- 离线发送队列：断网重连后自动续发并核对回执
- 附件：图片 / 文档上传，每条最多 10 个

</td>
</tr>
<tr>
<td valign="top">

**远程画面**
- WebRTC 实时视频，自动回落截图模式
- 60 / 90 / 120 FPS 档位，帧率与延迟诊断面板
- Windows Graphics Capture + Media Foundation 硬件编码
- 惯性滑动、浮动输入胶囊、自适应手机分辨率

</td>
<td valign="top">

**网络与安全**
- 局域网、IPv6、多公网入口，扫码一键配对
- 长效配对码可换码、停用，设备可单独吊销
- 零知识 E2EE 中继、主备双节点自动切换
- WebRTC P2P 优先，TURN / WSS 自动回落
- 托盘常驻、原生桌面设置中心

</td>
</tr>
</table>

还可在网页终端查看输出、浏览工作区文件、分享或导出会话，并接收桌面通知。

## 🏗️ 工作原理

```mermaid
flowchart LR
  subgraph PC["你的电脑"]
    A["Codex / Antigravity / Kimi<br/>桌面应用"] <-->|"本机回环 CDP / App Server / ACP"| M["MORAI 服务"]
  end
  M <-->|"局域网 / IPv6 / 自有域名（免费）"| P["📱 手机浏览器"]
  M <-.->|"E2EE 加密帧（零知识）"| R["中继节点<br/>自建免费 · 官方订阅"]
  R <-.-> P
  M <-.->|"WebRTC P2P 直连"| P
```

- 会话列表来自本机只读的 Codex SQLite 索引，实时状态通过桌面 CDP 或 App Server 获取，再经 SSE 推送到手机。
- 中继服务器只转发加密后的二进制帧和 WebRTC 信令，不保存聊天记录与私钥，**无法解密**对话、终端、文件或配对凭据。
- 手机首次扫码时钉扎电脑公钥指纹，之后即使中继被替换也无法冒充你的电脑。

## 🔐 安全须知

- 局域网 / 公网入口均需配对码；配置中心、远程画面、斜杠命令等高权限操作额外要求管理权限。
- 使用 **HTTP 明文公网入口**时，会话内容与配对凭据可能被窃听，请优先使用 HTTPS 或 E2EE 中继。
- 远程画面只覆盖已连接的 AI 应用窗口，系统弹窗和其他应用不在可操作范围内。
- 如需报告安全问题，请通过 GitHub 仓库启用的私密漏洞报告渠道联系维护者。

## 🛰️ 自建中继

`relay-server/` 包含 E2EE 信令、WSS 中继、静态前端和 coturn STUN/TURN 部署配置。个人可使用 **共享密钥模式**，多用户部署可使用 **订阅模式**。部署后，通过本机 `relay-config.json` 填写自己的节点和密钥。 [自建中继部署指南](relay-server/README.md)

## 🗂️ 项目结构

```text
MORAI/
├─ server.mjs           # 电脑端主服务（HTTP / SSE / 配对 / 会话桥接）
├─ lib/                 # 核心模块：CDP、App Server、隧道加密、远程画面、语音……
│  └─ providers/        # AI 助手适配：codex / antigravity / kimi
├─ public/              # 手机端网页（PWA）
├─ desktop/             # Electron 桌面壳（托盘、二维码、原生设置）
├─ relay-server/        # 公网 E2EE 中继服务端（可自建）
├─ scripts/             # 启动器、守护进程、诊断与品牌资源脚本
├─ assets/brand/        # Logo、字标、横幅与社交预览图
├─ docs/                # 使用指南与宣传资料
└─ test/                # node:test 测试
```

## 🛠️ 开发

```bash
npm ci
npm test              # 运行全部测试
npm run doctor        # 环境诊断
npm run desktop       # 以开发模式启动 Electron 桌面壳
npm run build:relay   # 构建中继静态前端
node scripts/render-brand.mjs   # 重新生成品牌图片与应用图标
```

## 🤝 参与贡献

使用答疑、功能建议和项目协作都欢迎到 [MORAI 微信交流群](https://morai.huivos.com/community.html) 讨论。

欢迎 Issue 和 PR！适配新的 AI 助手只需在 `lib/providers/` 下实现一个 Provider（可参考 `kimi/` 或 `antigravity/`）。提交前请确保 `npm test` 通过。

## 📄 许可证与声明

- 本项目基于 [MIT License](LICENSE) 开源。
- MORAI 是独立的第三方开源项目，与 OpenAI、Google、Moonshot AI 等公司无任何隶属或背书关系；Codex、ChatGPT、Antigravity、Kimi 等名称及商标归各自权利人所有。
- MORAI 通过本机调试接口与桌面应用交互，桌面应用升级可能导致部分功能暂时失效，请以对应厂商的使用条款为准。

<p align="center"><sub>Made with 💜 for developers who can't stop shipping.</sub></p>
