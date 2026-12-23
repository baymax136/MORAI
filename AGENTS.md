# 全局工作规则

- 代码提交与推送时，提交说明（标题及正文）、推送详情和发布说明使用中文；技术名称、命令、分支名、提交编号等标识可保留原文。

## MORAI 桌面维护

- 优先通过 `npm run --silent morai -- status` 查看本机服务和更新组状态。用 `npm run morai -- restart` 重启本机后台，用 `npm run morai -- update` 应用本机源码修复，无需操作桌面窗口。
- 整组源码更新用 `npm run morai -- update --all`，整组官网正式版更新用 `npm run morai -- update --all --official`。按设备核对批次和结果。强制更新的范围与参数见 README。
