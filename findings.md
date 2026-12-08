# 调研发现 · 飞书企业应用接入

## 现有设计（必须复用）
- `NotificationChannelSender` 是通道抽象：`channelType()` / `displayName()` / `secretFieldNames()` / `validateConfig()` / `send()`。
- `NotificationDispatchService` 负责通道 CRUD、敏感字段掩码、留空保留、测试发送；`cleanConfigMap()` 会丢弃 `xxxMask` 字段。
- `secretFieldNames()` 中的字段：GET 列表返回空串 + `xxxMask`，更新时留空自动沿用已存值。
- 前端 `NotificationCenterPanel.tsx` 已内置 FEISHU 表单与摘要逻辑。
- 现有飞书通道 = 自定义群机器人 Webhook（`webhookUrl` + 可选 `secret` HMAC 签名）。

## 关键决策
1. **不新增第二套通道抽象**。FEISHU 通道内部用 `mode` 区分：
   - `webhook`（默认，兼容存量）：`webhookUrl` + `secret`
   - `app`（本次新增）：`appId` + `appSecret` + `receiveIdType` + `receiveId`
2. **密钥处理**：`appSecret` 加入 `secretFieldNames()`，与 `webhookUrl`/`secret` 一样掩码、留空保留、不回显。
3. **发送链路（app 模式）**：
   - `POST /auth/v3/tenant_access_token/internal` 取 `tenant_access_token`
   - `POST /im/v1/messages?receive_id_type=<type>`，Header `Authorization: Bearer <token>`，body `receive_id` + `msg_type=interactive` + `content=<card JSON 字符串>`
   - 复用现有卡片构造（标题/脱敏/markdown 截断 4000 字）。
4. **API 域名固定** `https://open.feishu.cn/open-apis`，不开放配置，避免 SSRF。
5. **接收对象**：`receiveIdType` 限制 `open_id | user_id | union_id | chat_id`；`receiveId` 必填。

## 实测
- 新建应用 App ID：`cli_ab9d2a72b1f91bf6`（此前误读为 `...bf1b...`，以应用后台为准）。
- 用 App ID/Secret 调用 `tenant_access_token/internal` → `code=0`，凭证有效。
- `contact/v3/users?page_size=100` 返回 `code=0` 但用户列表为空；个人版租户无法直接枚举用户 open_id。
- 因此接收对象需用户提供（open_id / user_id），或改为群 chat_id。

## 风险
- 飞书个人版应用推送范围有限；单聊需应用与用户在同一租户且具备 `im:message:send_as_bot` 权限。
- 权限由飞书一键创建流程预置；若发送返回权限错误，需在应用后台补开 `im:message:send_as_bot`。
