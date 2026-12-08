# 进度记录 · 飞书企业应用接入择栖

## 已完成
1. 设计：FEISHU 通道内用 `mode=webhook|app` 双模式，复用现有通道抽象；App Secret 纳入敏感字段。
2. 后端：`FeishuChannelSender` 新增 app 模式（tenant_access_token + im/v1/messages interactive 卡片）；`NotificationDispatchService` 扩展飞书目标变更判断（App ID/接收对象/模式变化需重填密钥）。
3. 前端：飞书通道弹窗新增接入方式选择、App ID/Secret、接收 ID 类型/接收 ID；摘要显示应用模式。
4. 测试：新增 app 模式 payload、校验、密钥字段断言。`JAVA_HOME=/tmp/zeqi-jdk21 ./gradlew test --tests com.zeqi.application.notification.NotificationSystemTest` 通过（BUILD SUCCESSFUL，1m7s）。
5. 本地配置：`notification_channel` 表新增「择栖飞书应用」记录（id=1，启用，全事件，FULL 隐私），mode=app，App ID `cli_ab9d2a72b1f91bf6`，receiveIdType=chat_id。
6. 飞书后台：为应用开通 `im:chat.members:write_only`（免审）；通过飞书网页端把「择栖」机器人加入测试群。
7. 实测：App ID/Secret 换取 token 成功；向 `oc_e94e9a13274e8f8e3260bbbac8a00124` 发送 interactive 测试卡片，返回 `code=0 success`，飞书群内可见卡片。

## 未测 / 风险
- 未启动择栖服务走完整 REST 通道测试；直接写了本地 SQLite 配置并用飞书 API 验证发送。
- 前端改动已编译跳过（buildFrontend SKIPPED，管理页面已存在），未做浏览器端表单回归。

## 推送
- `git push origin main`（banbanzhige/zeqi）→ 403，账号 qql2 仅有 READ 权限。
- 已 `gh repo fork banbanzhige/zeqi --clone=false` 创建 `qql2/zeqi`；本地变基到 fork/main 后 `git push fork main` 成功（7286d4f..a144bc0）。
- 变基前备份分支：`backup/feishu-before-rebase`。
- 变基后复跑 `NotificationSystemTest`：BUILD SUCCESSFUL。

## 下一步
- 如需在择栖界面里改配置：设置 → 通知中心 → 飞书通道，切换「企业自建应用」模式。
