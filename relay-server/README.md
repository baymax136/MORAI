# MORAI 公网主备 E2EE 中继服务端部署指南

本目录提供 **零知识端到端加密（E2EE）信令 + WSS 中继 + 静态前端壳 + coturn STUN/TURN** 的完整部署方案。
主备两台公网服务器运行同一套中继服务。共享密钥模式无需数据库。订阅模式需要数据库来保存账号、订阅和卡密。中继仅转发业务流量，会话内容由主机和手机端加密处理。

> **MORAI 对自建中继免收订阅费。** 自建所需的服务器、域名和流量费用由部署者承担。使用官方节点协商 P2P 也需要有效订阅或试用。 [连接方式与费用](../README.md#-连接方式与费用说明)

## 认证模式

| 模式 | 配置 | 适合 |
| :--- | :--- | :--- |
| 共享密钥（推荐个人自建） | `RELAY_AUTH_MODE=token`，填写 `RELAY_ACCESS_TOKEN`，**不要**设置 `MYSQL_HOST` / `RELAY_SQLITE_PATH` | 自己和家人使用，无需数据库 |
| 用户订阅 | `RELAY_AUTH_MODE=subscription`，配置 MySQL 或 SQLite、会话和支付回调密钥，初始化管理员账号 | 对外运营，多用户、套餐、卡密与续费 |

`.env.example` 默认是订阅模式；个人自建请按上表改为共享密钥模式，下文步骤以共享密钥为例。

订阅模式使用 `RELAY_KEY_ENCRYPTION_SECRET` 加密保存新生成的个人中继密钥，留空时使用 `RELAY_SESSION_SECRET`。主备节点须使用相同的加密密钥，重启和升级时应保留该值。升级前生成的密钥仍可用于连接，用户可在用户中心重置一次，之后即可重新查看完整密钥。

## 管理后台登录

订阅模式的主站和备用站共用一个独立的管理员账号。两个站点分别登录，普通订阅用户没有后台权限。首次启动自动创建 `morai_admin_account` 和 `morai_admin_sessions`。升级时一并部署 `admin-auth.mjs`、`admin-setup.mjs`、`auth-store.mjs`、`server.mjs` 和 `admin.html`。

1. 在任一中继服务器的 `relay-server` 目录，使用与服务相同的环境和数据库配置，确认 `RELAY_PUBLIC_ORIGIN` 是管理员要访问的 HTTPS 域名。执行 `node admin-setup.mjs` 生成一次性设置地址，首次设置入口有效期 24 小时。也可加 `--out=/仅本人可读的目录/设置.html`，通过私有通道取回文件，在自己的浏览器打开。不要公开入口或把文件放在网站目录。
2. 设置账号和密码后即可登录。账号支持 3 至 48 个字符，密码至少 15 个字符。建议使用浏览器的密码管理器保存。使用后删除设置文件，以后直接访问 `/admin`。在「账号与密码」输入原密码即可修改账号或密码，保存后其他登录会话失效。登录会话有效期为 24 小时。
3. 忘记密码时，在服务器执行 `node admin-setup.mjs --recover`，使用 30 分钟内有效的一次性恢复入口。新入口替换上次未使用的入口，提交成功后旧密码和旧会话失效。服务器不会提供公开注册管理员的入口。

原 `RELAY_ADMIN_TOKEN` 不再授权登录或管理请求。仅有独立程序确需调用管理接口时，另行配置 `RELAY_ADMIN_API_TOKEN` 并通过 `X-Admin-Token` 请求头传入。默认关闭，不可用于修改管理员凭据。

## 架构概览

- **零知识中继**：服务器仅转发加密后的二进制帧与 WebRTC 信令，无法解密对话、终端、文件或配对凭据。
- **双机主备**：电脑端 MORAI 同时主动出站注册到节点 A 和节点 B；手机扫码后自动保存双节点地址与主机公钥指纹。
- **P2P 优先 + 自动回落**：先经 E2EE WSS 秒连，后台自动协商 WebRTC P2P DataChannel（直连免中继带宽），遇对称 NAT 自动走自建 `coturn` TURN 或 WSS 加密中继。
- **离线壳兜底**：PWA Service Worker 缓存静态前端壳，即使主节点 A 宕机，手机从主屏幕打开仍可启动界面并自动切换连接到节点 B。

## 访客分享链接

升级时需同时更新电脑端、安卓内置网页、主备中继服务和 `npm run build:relay` 生成的静态前端，并重启中继服务。分享协议版本为 2，单独升级一端时，版本不匹配的连接将不提供公网分享。私有配对和调试通道独立。反向代理应将 `/share.html`、`/share-view.js`、`/workspace-runner.html`、`/sw.js` 和依赖模块交给中继服务，保留其响应头。公网分享需要 HTTPS 和同源的 `/ws/relay`，无需对外开放项目端口。

手工部署需包含 `auth-store.mjs`、`share-store.mjs`、`share-manager.mjs`、`server.mjs`、`admin.html` 和上级 `lib/share-policy.mjs`。订阅模式首次启动时创建 `morai_shares`、`morai_share_visitors` 和 `morai_share_policy`。主备节点使用同一数据库，并分别保持稳定且不同的 `RELAY_PUBLIC_ORIGIN` 或 `RELAY_NODE_ID`。仅使用独立令牌且没有订阅数据库时不提供后台管理与持久统计。

电脑向所选节点登记随机编号、标题、类型和时间。访客在加密握手中向电脑提交独立凭据，无需配对或订阅密钥。访客通道使用加密 WSS，计入主机并发连接数，不启用 WebRTC 或 TURN。管理员在 `/admin` 的「公网分享管理」查看统计、设置词表、禁用、恢复或终止分享。详见[分享审核与管理](../docs/分享审核与管理.md)。

## 公网中继使用与转化

订阅模式的管理员可在管理页查看近 7、30、90 天注册账号的首连、回访和付费转化。仅从功能启用后注册的账号开始统计，按 UTC 自然日计算。第 1、7、30 天的回访只统计相应日期已完整结束的账号，且要求本人成功连接中继。付费按有正金额订单的不同账号计数。直连、访客和赠送套餐不算付费。此处与手机偏好中的本机使用统计分开。

## 部署前准备

1. 准备两个域名（或子域名），分别解析到两台公网服务器 IP：
   - 主节点 A：`a.morai.example.com`
   - 备节点 B：`b.morai.example.com`
2. 两台服务器安全组 / 防火墙放行以下端口：
   - `TCP 80`、`TCP 443`（HTTPS / WSS 及自动证书签发）
   - `TCP 3478`、`UDP 3478`（STUN / TURN）
   - `UDP 49152-49652`（TURN 媒体/数据中继端口段）

## 步骤 1：构建静态前端资源包

在本地 MORAI 根目录运行（生成 `relay-server/static/`）：

```bash
npm ci
npm run build:relay
```

把仓库部署到两台服务器，并同步生成的 `relay-server/static/`。Docker Compose 需要仓库根目录作为构建上下文。

## 步骤 2：分别配置主节点 A 与备节点 B

在每台服务器的 `relay-server/` 目录执行：

```bash
cp .env.example .env
cp Caddyfile.example Caddyfile
cp turnserver.conf.example turnserver.conf
```

1. 将 `.env` 的 `RELAY_AUTH_MODE` 改为 `token`，清空 `MYSQL_HOST` 和 `RELAY_SQLITE_PATH`，并生成随机密钥。两台服务器的 `RELAY_ACCESS_TOKEN` 必须一致。
   ```bash
   node -e "console.log('RELAY_ACCESS_TOKEN=' + require('crypto').randomBytes(24).toString('base64url'))"
   node -e "console.log('TURN_SECRET=' + require('crypto').randomBytes(24).toString('base64url'))"
   ```
2. **节点 A 修改**：
   - `.env`：`RELAY_NODE_ID=relay-a`、`RELAY_PUBLIC_ORIGIN=https://a.morai.example.com`、`RELAY_PEER_ORIGINS=https://b.morai.example.com`
   - `Caddyfile`：域名改为 `a.morai.example.com`
   - `turnserver.conf`：`realm=a.morai.example.com`、`external-ip=<节点A公网IP>`、`static-auth-secret=<节点A的TURN_SECRET>`
3. **节点 B 修改**（镜像对称）：
   - `.env`：`RELAY_NODE_ID=relay-b`、`RELAY_PUBLIC_ORIGIN=https://b.morai.example.com`、`RELAY_PEER_ORIGINS=https://a.morai.example.com`
   - `Caddyfile`：域名改为 `b.morai.example.com`
   - `turnserver.conf`：`realm=b.morai.example.com`、`external-ip=<节点B公网IP>`、`static-auth-secret=<节点B的TURN_SECRET>`

## 步骤 3：一键启动

### 方式一：Docker Compose（推荐）

```bash
cd relay-server
docker compose up -d --build
```

验证健康检查：
```bash
curl https://a.morai.example.com/health
curl https://b.morai.example.com/health
```

### 方式二：已有 Nginx / 宝塔面板（不使用 Caddy）

若服务器已使用宝塔面板或宿主机 Nginx 托管 HTTPS 证书：
1. 在 `relay-server/` 运行 `npm install --omit=dev && node server.mjs`（建议用 PM2 / systemd 守护，监听 `127.0.0.1:8790`）。
2. 宝塔网站反向代理指向 `http://127.0.0.1:8790`，并确保开启 WebSocket 支持（`Upgrade` / `Connection` 头透传）与关闭代理缓冲（`proxy_buffering off;`）。
3. 可选安装系统 `coturn` 并套用 `turnserver.conf`。

## 步骤 4：在电脑端 MORAI 启用公网主备中继

1. 完全退出 MORAI。打开数据目录下的 `relay-config.json`，文件尚未生成时可以手动新建。Windows 默认数据目录为 `%LOCALAPPDATA%\MORAI`，macOS 默认为 `~/Library/Application Support/MORAI`。如果设置了 `MORAI_DATA_DIR`，使用该目录。
2. 将 `enabled` 设为 `true`，把 `relays` 设为自己的 HTTPS 节点地址数组，`accessToken` 填 `.env` 中的 `RELAY_ACCESS_TOKEN`。现有 `policy` 等其他配置可以保留。

   ```json
   {
     "enabled": true,
     "relays": ["https://a.morai.example.com", "https://b.morai.example.com"],
     "accessToken": "替换为服务器的共享密钥"
   }
   ```

3. 重新启动 MORAI，在 **设置 → 公网中继** 确认节点已连接，然后用手机扫描公网配对二维码。后续请通过同一个 JSON 文件修改自建节点配置，当前界面保存中继设置时会写回官方节点地址。
