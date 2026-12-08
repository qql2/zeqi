package com.zeqi.application.notification.channel;

import com.fasterxml.jackson.databind.JsonNode;
import com.zeqi.application.notification.dto.NotificationModels;
import com.zeqi.application.notification.dto.NotificationModels.NotificationMessage;
import com.zeqi.application.notification.dto.NotificationModels.SendResult;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.*;

import static com.zeqi.application.notification.channel.HttpNotificationSupport.*;

/**
 * 飞书推送通道，两种模式共用同一抽象：
 * - webhook：自定义群机器人（interactive 卡片 + 可选 HMAC-SHA256 签名）
 * - app：企业自建应用（App ID/Secret 换取 tenant_access_token，调用 im/v1/messages）
 */
@Component
public class FeishuChannelSender implements NotificationChannelSender {

    public static final String MODE_WEBHOOK = "webhook";
    public static final String MODE_APP = "app";

    private static final String TOKEN_URL =
            "https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal";
    private static final String MESSAGE_URL =
            "https://open.feishu.cn/open-apis/im/v1/messages";
    private static final Set<String> RECEIVE_ID_TYPES =
            Set.of("open_id", "user_id", "union_id", "chat_id");

    @Override
    public String channelType() {
        return NotificationModels.TYPE_FEISHU;
    }

    @Override
    public String displayName() {
        return "飞书机器人";
    }

    @Override
    public Set<String> secretFieldNames() {
        return Set.of("webhookUrl", "secret", "appSecret");
    }

    @Override
    public String validateConfig(Map<String, Object> config) {
        if (MODE_APP.equals(normalizeMode(str(config, "mode")))) {
            String err = required(config, "appId", "飞书 App ID");
            if (err != null) return err;
            err = required(config, "appSecret", "飞书 App Secret");
            if (err != null) return err;
            String receiveType = str(config, "receiveIdType").toLowerCase(Locale.ROOT);
            if (receiveType.isEmpty()) return "请选择飞书接收 ID 类型";
            if (!RECEIVE_ID_TYPES.contains(receiveType)) return "飞书接收 ID 类型无效";
            return required(config, "receiveId", "飞书接收 ID");
        }
        return validateHttpUrl(str(config, "webhookUrl"), "飞书 Webhook URL");
    }

    @Override
    public SendResult send(Map<String, Object> config, NotificationMessage message, boolean stealthMode) {
        String err = validateConfig(config);
        if (err != null) return SendResult.fail(err);
        try {
            if (MODE_APP.equals(normalizeMode(str(config, "mode")))) {
                return sendViaApp(config, message, stealthMode);
            }
            String url = str(config, "webhookUrl");
            String secret = str(config, "secret");
            long tsSeconds = System.currentTimeMillis() / 1000L;
            String payload = buildPayload(message, stealthMode, secret, tsSeconds);
            HttpResponseData resp = postJson(url, payload, null);
            return checkJsonAcknowledgment("飞书", resp, 0, "code", "StatusCode");
        } catch (Exception e) {
            return sendFailure("飞书", e);
        }
    }

    private static SendResult sendViaApp(
            Map<String, Object> config, NotificationMessage message, boolean stealthMode
    ) throws Exception {
        String token = fetchTenantAccessToken(str(config, "appId"), str(config, "appSecret"));
        String receiveType = str(config, "receiveIdType").toLowerCase(Locale.ROOT);
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("receive_id", str(config, "receiveId"));
        body.put("msg_type", "interactive");
        body.put("content", buildAppContent(message, stealthMode));

        String url = MESSAGE_URL + "?receive_id_type=" + URLEncoder.encode(receiveType, StandardCharsets.UTF_8);
        HttpResponseData resp = postJson(url, MAPPER.writeValueAsString(body),
                Map.of("Authorization", "Bearer " + token));
        return checkJsonAcknowledgment("飞书应用", resp, 0, "code");
    }

    private static String fetchTenantAccessToken(String appId, String appSecret) throws IOException {
        String payload = MAPPER.writeValueAsString(Map.of("app_id", appId, "app_secret", appSecret));
        HttpResponseData resp;
        try {
            resp = postJson(TOKEN_URL, payload, null);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IOException("飞书应用凭证交换被中断", e);
        }
        if (!resp.is2xx()) throw new IOException("飞书应用凭证交换失败，HTTP " + resp.statusCode());
        JsonNode root;
        try {
            root = MAPPER.readTree(resp.body());
        } catch (Exception e) {
            throw new IOException("飞书应用凭证响应解析失败");
        }
        if (root == null || root.path("code").asInt(-1) != 0) {
            throw new IOException("飞书应用凭证无效或权限不足");
        }
        String token = root.path("tenant_access_token").asText("");
        if (token.isEmpty()) throw new IOException("飞书应用未返回访问令牌");
        return token;
    }

    /** app 模式的 interactive 卡片内容（飞书要求 content 为 JSON 字符串）。 */
    public static String buildAppContent(NotificationMessage message, boolean stealthMode) throws Exception {
        return MAPPER.writeValueAsString(buildCard(message, stealthMode));
    }

    public static String normalizeMode(String raw) {
        if (raw == null || raw.isBlank()) return MODE_WEBHOOK;
        String mode = raw.trim().toLowerCase(Locale.ROOT);
        return MODE_APP.equals(mode) ? MODE_APP : MODE_WEBHOOK;
    }

    private static String required(Map<String, Object> cfg, String key, String label) {
        return str(cfg, key).isEmpty() ? "请填写 " + label : null;
    }

    /**
     * 飞书自定义机器人签名规范：
     * stringToSign = timestamp + "\n" + secret；以 stringToSign 为 HMAC-SHA256 密钥对空串签名并 Base64。
     */
    public static String computeSign(long timestampSeconds, String secret) {
        String key = timestampSeconds + "\n" + secret;
        return hmacSha256Base64(key, "");
    }

    public static String buildPayload(NotificationMessage message, boolean stealthMode, String secret, long tsSeconds) throws Exception {
        Map<String, Object> body = new LinkedHashMap<>();
        if (secret != null && !secret.isBlank()) {
            body.put("timestamp", String.valueOf(tsSeconds));
            body.put("sign", computeSign(tsSeconds, secret.trim()));
        }
        body.put("msg_type", "interactive");
        body.put("card", buildCard(message, stealthMode));
        return MAPPER.writeValueAsString(body);
    }

    private static Map<String, Object> buildCard(NotificationMessage message, boolean stealthMode) {
        String title = message.effectiveTitle(stealthMode);
        String md = truncateChars(message.effectiveMarkdown(stealthMode), 4000);
        String template = NotificationModels.SCOPE_SYSTEM_ALERT.equals(message.getEventScope()) ? "orange" : "turquoise";

        Map<String, Object> header = new LinkedHashMap<>();
        header.put("template", template);
        header.put("title", Map.of("tag", "plain_text", "content", title));

        Map<String, Object> card = new LinkedHashMap<>();
        card.put("config", Map.of("wide_screen_mode", true));
        card.put("header", header);
        card.put("elements", List.of(Map.of("tag", "markdown", "content", md)));
        return card;
    }
}
