# MORAI 安卓版

安卓端使用 Capacitor，复用仓库的手机界面、发送队列、审批卡片和 E2EE 中继。局域网和自有 HTTPS 入口在独立的 WebView 中配对。局域网明文入口支持本地 IP 地址。使用现有电脑端二维码即可进入对应连接方式。

使用问题、反馈建议和项目讨论，欢迎加入 [MORAI 微信交流群](https://morai.huivos.com/community.html)。

## 构建 APK

需要 Node.js 22.13 或更新版本、JDK 21、Android SDK API 36。APK 支持 Android 8.0 或更新版本。
Windows 和 macOS 都可以用同一条构建命令。先在仓库根目录安装依赖。

```sh
npm ci
cd mobile
npm ci
npm run debug
```

调试 APK 生成在 `mobile/android/app/build/outputs/apk/debug/app-debug.apk`。也可以运行 `npm run sync` 后用 Android Studio 打开 `mobile/android`。首次命令行构建时，请设置 `JAVA_HOME` 和 `ANDROID_HOME`，或在 Android Studio 中配置 Android SDK。

覆盖安装需要使用与手机已安装版本相同的签名。不同电脑通常会各自生成调试密钥。

## 任务提醒

在 App 的聊天菜单开启「系统通知」，按系统提示授权。保持会话连接时，App 会把待审批、完成和失败事件显示在安卓通知中心。点通知可返回对应会话。

如需在 App 退出、断网或被系统结束后继续接收提醒，在电脑端 MORAI 的「配置中心 → 任务提醒与推送」中配置飞书、企业微信、钉钉或自定义 Webhook，勾选启用并保存。可用「发送测试通知」验证配置。电脑端 MORAI 保持运行并能访问该渠道时，会直接发送任务提醒。

## 桌宠悬浮

在安卓 App 的「配置中心 → 桌宠悬浮」开启。用局域网直连时，入口也在页面上方的安卓工具栏。授权后，悬浮窗会显示 App 当前选中的形象，支持 Live2D 动作、表情和已保存的配饰。拖动可移动，点按回到会话，长按打开菜单后可关闭。

悬浮窗显示时会通过局域网或加密中继监听当前对话，在其他 App 上显示待审批、完成和失败。悬浮窗使用公网中继时占用一条连接。

在「悬浮设置 → 桌宠提示音」可以从 11 种预设音效中选择，也可以静音。点「导入自定义音频」从手机选择 MP3、WAV、M4A、OGG 等系统支持的格式，最长 15 秒，大小不超过 10 MB。可先试听，再保存设置。自定义音频保存在当前手机，可随时更换或移除。

开启悬浮后，重新打开 MORAI 会恢复桌宠。若悬浮窗权限被系统收回，重新授权后再打开 MORAI 即可恢复。
