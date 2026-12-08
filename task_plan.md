# 择栖 · 飞书企业自建应用推送通道接入

## 目标
把飞书开放平台新建的智能体应用「择栖」（App ID `cli_ab9d2a72b1f91bf6`）接入择栖本地项目，使其可作为通知通道发送应用消息。

## 现状
- 项目已有 `FeishuChannelSender`，只支持自定义群机器人 Webhook（`webhookUrl` + 可选 `secret` 签名）。
- 通道配置存 `notification_channel` 表，敏感字段按 `secretFieldNames()` 掩码。
- 前端 `NotificationCenterPanel.tsx` 已内置 FEISHU 通道表单。
- 新建的飞书应用是企业自建应用，凭证为 App ID / App Secret，协议不同，需扩展现有通道。

## 阶段与 todo

- [x] **[P0-设计]** 确定配置字段与兼容策略 —— 复用现有 `NotificationChannelSender`，同一 FEISHU 通道同时支持 webhook 与 app 两种模式，不新增第二套抽象；方案已写入 findings.md
- [x] **[P0-设计]** 确定凭证落库与掩码方案 —— App Secret 进 `secretFieldNames()`，不写进代码/文档/日志
- [x] **[P1]** 从飞书后台读取 App Secret，暂存内存，不回显对话；临时文件已清理
- [x] **[P1]** 后端改造 `FeishuChannelSender`：app 模式获取 tenant_access_token 并发送 `im/v1/messages`
- [x] **[P1]** 后端通道 DTO/校验适配新字段，保持旧 webhook 配置可用
- [x] **[P1]** 前端 `NotificationCenterPanel.tsx` 增加 app 模式表单与摘要
- [x] **[P1]** 补/改单元测试：两种模式 payload、字段校验、掩码
- [x] **[P2]** 写入本地通道配置（App ID/Secret + chat_id），实测飞书群收到卡片
- [ ] **[P2]** push 远端：当前账号 qql2 对 `banbanzhige/zeqi` 只有 READ 权限，403；待用户决定是否 fork 到 qql2 后推送

## 回滚点
每个 todo 一个小提交。密钥不入库；配置只写本地 DB。
