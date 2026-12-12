# MORAI 的 Mac 开发交接

本交接包生成于 2026-11-18。请从 `MAC_CODEX_PROMPT.txt` 开始，本文提供实现状态、代码位置和 Mac 验收步骤。

## 目标和当前状态

MORAI 让手机网页连接电脑上原有的 Codex 桌面会话，实时看输出、追问和审批。用户希望手机保存多台 Windows / Mac 电脑，随时切换。本轮 Mac 实测使用用户的 Mac14,3（arm64），系统为 macOS 26.6（25G72）。

| 部分 | 验证范围 |
| --- | --- |
| Windows | 原交接记录通过 26 项 Node 测试，并用同一手机浏览器配对两个独立 Windows 服务。 |
| Mac 启动 | 本机 Homebrew Node 25.8.1 完成 `npm ci`、35 项测试和 `npm run doctor`。通过 Finder 的 `.command` 打开方式启动，局域网 HTTP 服务可配对。 |
| Mac 桌面连接 | 在真实桌面端完成握手、查找会话所有者和订阅。网页选择尚未加载的已保存测试会话后自动激活，并收到版本 13 的快照。 |
| Mac 网页操作 | 经已配对的 HTTP 接口创建工作区和会话。用 Chromium 手机视口配对、发送消息，并核对桌面快照中的回复；刷新后仍能看到同一轮。 |
| 附件和引用 | 从多选图片、相机文件输入和 PDF 文件输入发出 4 个测试附件。3 张图片能预览，PDF 可取回；插件和技能引用均出现在原生会话快照中。网页可通过触屏模拟和回车选择联想项，并加载图标。 |
| 手机和平板布局 | Chromium 视口覆盖 390×844、844×390、820×1180、1180×820。四种尺寸下均可见发送按钮，页面没有横向溢出。平板侧栏可拖动和收起，刷新后展开能恢复所设宽度。 |
| 命令和文件审批 | 实体手机批准一次只读命令后，Mac 以 0 退出，网页与本机校验值均为 `3389010945`。在 Mac 浏览器中取消另一条命令后该轮中断。拒绝文件修改后目标文件未生成，批准另一项修改后文件及内容正确。 |
| 手机回答问题 | Windows 和 Mac 共用代码。Mac 的 Chromium 手机视口已验证异步选项、阻塞式选项和多题自填，桌面收到「紫色」和「茶」。重复提交和跨会话提交均被拒绝。Windows 新版需更新并重启后进行实机复验。 |
| 配置中心 | 在这台 Mac 上从真实公网 HTTPS 入口打开 `/settings`，解锁后载入各入口二维码，从原会话打开审批策略并返回，未发送的草稿仍在。隔离服务另测域名热更新、各二维码解码与配对、长效码启停与轮换、IPv6 重启持久化、管理权限及四种浏览器宽度。新版启动窗口只显示管理链接和长效配对码。Mac 已验证启动链接直达、长效码解锁、手动换码、旧会话失效，以及停用后重启并恢复。Windows 配置中心待实机复验。 |
| Mac 与 Windows 地址切换 | 在同一浏览器从 Mac 电脑列表打开真实的 Windows 局域网入口，Windows 显示自己的配对页，未带入 Mac 配对码和上次会话。经列表返回 Mac 并刷新，已配对状态和上次会话均恢复。 |
| 实体设备 | 用户已在实体手机上连接这台 Mac，并确认会话列表显示正确。系统相机、软键盘，以及同一部手机在已配对的 Windows 与 Mac 之间往返切换并刷新的结果，待手机侧反馈。 |
| Mac 语音 | `/api/machine` 与 `/api/threads` 均返回 `capabilities.serverTranscription=false`，连接会话后网页麦克风按钮已验证为禁用。 |

本轮 Mac 实测使用桌面版本 `26.1111.71025`（构建 `28661`），内置 CLI 为 `0.169.0-alpha.11.1`。本机 shell 默认 Node 18；手工运行以下命令时可先执行 `export PATH="/opt/homebrew/bin:$PATH"`。双击脚本已经设置相应 PATH。本机当前入口为 `http://192.168.31.70:8788`，配对码见 Mac 的 MORAI 终端窗口。

2026-11-18 的 Windows 验证通过了 26 项 Node 测试，以及同一手机浏览器配对两个独立桥接实例、来回切换、cookie 共存和跨机器二维码跳转。HTTPS 公网入口的机器列表与已有 Codex 会话已验证。随后已修复 IPv6 自动监听问题，`--ipv6` 使用 IPv6-only 的 `::` 接收本机各个 IPv6 地址，适配 DDNS 选择临时地址。`--ipv6-host` 继续用于显式绑定单个地址。已在这台 Windows 上通过域名直连 IPv6 验证配对和实时会话，网卡当前的四个公网 IPv6 地址均能接收访问。外部手机 5G 访问可由用户继续实测。

## 多机器架构

每台电脑运行一个 MORAI 桥接服务，有独立 HTTP 地址、机器 UUID 和配对码。手机右上角的电脑图标打开电脑列表，可添加地址或扫描另一台电脑的配对二维码。

添加电脑时填写完整的 `http://` 或 `https://` 地址，例如 `http://192.168.1.20:8787`。打开目标页面后，用目标机器的配对码完成连接。也支持扫描管理中心内对应地址的配对二维码。Windows 现有公网地址仍由原 Windows 服务提供；Mac 可使用自己的局域网地址或独立公网域名。当前服务按独立 origin 运行，路径前缀代理需要进一步开发。

机器列表保存在各地址下的浏览器 `localStorage`，键为 `morai:machines`。切换机器时，通过 URL fragment 转交经过筛选的机器名称、地址、UUID 和平台，目标页面导入后移除这些临时数据。切换目录携带的字段由 `public/machine-directory.js` 限制。

配对码由 `public/pairing.js` 按 origin 记在浏览器里。HttpOnly cookie 的名称包含 origin 摘要，避免同一域名的不同端口互相覆盖。会话、草稿和本地阅读状态跟随当前服务地址。转交的机器目录不携带源机器的配对码、cookie 或会话内容。目标配对链接本身的 `pair` 参数只交给目标地址。

升级后旧网页需刷新，cookie 名称升级后首次连接需用原长效码重新配对。

`machine.json` 存在各台机器自己的 MORAI 数据目录，只记录 UUID。机器名默认使用 hostname，可设置 `MORAI_MACHINE_NAME` 或传入 `--machine-name`。`GET /api/machine` 要求配对；`GET /api/threads` 同时返回 `machine` 元数据，方便客户端识别当前电脑。

本包实现浏览器切换多个桥接入口。跨机器集中转发、账号同步、统一云端设备目录尚待进一步实现。

## 在 Mac 上开始

安装 OpenAI 的 Codex 桌面端并登录，安装 Node.js 22.13 或更高版本。把源码放入一个工作文件夹，在该文件夹的终端运行。

```bash
npm ci
npm test
npm run doctor
chmod +x ./*.command
npm run start:local
```

确认启动成功后可双击 `启动 MORAI.command`。首次没有依赖时脚本会执行 `npm ci`。启动成功后终端显示管理页链接和长效配对码。另有 `重新生成长效配对码.command` 和 `切换长效配对码.command`。

`npm run start:local` 自动选择一个局域网 IPv4，并尝试同一网卡的 IPv6。可用环境变量明确指定网卡、端口、机器名和公网入口。

```bash
MORAI_HOST=192.168.1.20 MORAI_MACHINE_NAME='家里的 Mac' npm run start:local
```

公网配置示例使用你为 Mac 准备的域名。

```bash
MORAI_HOST=192.168.1.20 MORAI_PUBLIC_ORIGIN=https://mac.example.com npm run start:local
```

默认端口为 8787。启动脚本未指定端口和公网地址时，如仅回环地址的 8787 被其他程序占用、局域网地址的 8787 可用，会使用 8788 并打印手机入口。`npm start` 则直接运行 `server.mjs`，默认仅监听回环地址。

## 本机安装与协议

`lib/platform.mjs` 在系统及用户的 Applications 目录查找带有 Codex 资源的 ChatGPT.app 和 Codex.app，并从同一资源目录选择 CLI。本机实际路径如下。

- 桌面资源位于 `/Applications/ChatGPT.app/Contents/Resources/app.asar`。
- CLI 入口位于 `/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex`，它启动同一目录树里的 `CodexCLI.app/Contents/MacOS/codex`。
- `npm run doctor` 可输出当前桌面版本和二进制路径。自定义位置可用 `MORAI_CODEX_ARCHIVE` 覆盖。
- 当前 Mac 可以只读打开 `~/.codex/state_5.sqlite` 并使用 `threads`、`projects` 和 `project_roots`。网页新建工作区可创建对应文件夹和持久项目，所建会话能在列表中按该工作区找到。
- 已验证 `/usr/bin/open codex://threads/<id>` 能激活已保存的桌面会话。订阅收到的快照包含 `change.revision` 和 `change.conversationState`。测试中桌面模型曾自动重连，最终网页和桌面收到相同的应答。

### 数据与语音

Mac 的默认 MORAI 数据目录为 `~/Library/Application Support/MORAI`，可以用 `MORAI_DATA_DIR` 覆盖。配对文件、机器标识和上传文件分别保存在 `pairing.json`、`machine.json`、`uploads/`。

`lib/speech.mjs` 当前使用 Windows FFmpeg + System.Speech。Mac 的 `serverTranscription` 能力为 false，麦克风按钮关闭。Mac 开发需要补实际语音后端后再启用。手机输入法自带的语音输入可用于文本框。

## 代码导航

| 文件 | 用途 |
| --- | --- |
| `server.mjs` | 配对、身份、会话订阅、SSE、追问、审批、附件、图标接口 |
| `lib/platform.mjs` | Windows/Mac 安装路径、工作目录和数据目录 |
| `lib/machine.mjs` | 持久化机器 UUID、机器名称和能力 |
| `lib/create-native.mjs` | app-server 原生请求、新建会话和工作区、打开旧会话 |
| `lib/web-access.mjs` | 多地址配对、按 origin 隔离 cookie |
| `lib/long-pairing.mjs` | 长效码持久化、重置和开关 |
| `public/machines.js` | 手机电脑列表、添加、切换和扫码入口 |
| `public/machine-directory.js` | 目录清洗和跨 origin 切换参数 |
| `public/pairing.js` | 密码式配对码、记住配对码和跨机器扫码 |
| `public/app.js` | 会话、输入、草稿、审批、模型控制、侧栏和拖动宽度 |
| `public/reference-suggestions.js` | @ 插件和 $ 技能输入联想 |
| `lib/references.mjs` / `lib/reference-icons.mjs` | 已安装引用目录、原生引用和图标 |
| `public/turns.js` / `public/message.js` | 分轮渲染、Markdown、工具与推理摘要合并折叠 |
| `scripts/doctor.mjs` | 输出安装路径与 Codex App Server 检查，方便目标机器诊断 |
| `scripts/start-local.mjs` | 按当前机器网络与环境变量启动 |

## Mac 验收顺序

1. `npm ci`、`npm test`、`npm run doctor`。记录 Mac 型号、macOS、Node 和 Codex 版本。
2. 用实体手机打开 Mac 局域网入口，输入长效配对码，验证密码输入和记住选项。
3. 打开当前已加载会话，核对桌面与手机同一轮的实时输出。
4. 从手机打开旧会话，观察自动激活，检查失败时的重试按钮。
5. 发一条只读追问，并在专用测试会话中准备一次只读审批，手机批准后核对同一任务继续。
6. 检查新建会话、工作区与目录，置顶、运行和新结果标识。
7. 检查图片多选、拍照、PDF 上传和消息中的附件预览。
8. 检查 @ 插件、$ 技能、关键词筛选、回车和触屏选中、图标与原生引用。
9. 手机先配 Windows，再从电脑列表添加 Mac，多次往返切换、刷新和重启服务，核对每台机器的会话归属。
10. 在手机、iPad 竖屏和横屏检查侧栏收起、拖动宽度、刷新恢复、键盘弹出后的输入区和联想菜单。
11. 公网如需要，给 Mac 配独立 origin，核对 HTTP/HTTPS、IPv4/IPv6、反代 Host/Origin 和 SSE 缓冲。

上述步骤可用于复验，各项进度见顶部表格。

启动脚本按当前机器检测网络，通过环境变量配置公网地址。

## 包内资料与隐私

包中包含源代码、lockfile、测试、启动脚本和交接材料。已在空目录解压交付包，验证双击脚本首次启动能自动安装依赖、完成配对并读取 Mac 机器信息。

原电脑的 `pairing.json`、`machine.json`、`.codex`、登录状态、数据库、uploads、浏览器数据、日志和 `node_modules` 均留在原电脑。Mac 首次运行会生成独立的 UUID 和长效配对码。

`HANDOFF_MANIFEST.json` 列出归档中的文件、大小和 SHA-256。原 Windows 交接 ZIP 和其清单漏收了 `server.mjs`。用户已补入原文件，此次 Mac 交付包同时收录了服务入口和更新后的源码。
