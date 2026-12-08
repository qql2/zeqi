package com.zeqi.application.notification.service;

import com.baomidou.mybatisplus.core.conditions.query.QueryWrapper;
import com.baomidou.mybatisplus.core.conditions.update.UpdateWrapper;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.zeqi.application.notification.channel.BarkChannelSender;
import com.zeqi.application.notification.channel.EmailSmtpChannelSender;
import com.zeqi.application.notification.channel.FeishuChannelSender;
import com.zeqi.application.notification.channel.NotificationChannelSender;
import com.zeqi.application.notification.dto.NotificationModels;
import com.zeqi.application.notification.dto.NotificationModels.*;
import com.zeqi.application.notification.entity.NotificationChannelEntity;
import com.zeqi.application.notification.entity.NotificationDeliveryLogEntity;
import com.zeqi.application.notification.mapper.NotificationChannelMapper;
import com.zeqi.application.notification.mapper.NotificationDeliveryLogMapper;
import com.zeqi.application.scoring.service.ScoringWriteLock;
import com.zeqi.application.service.ConfigService;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;

import java.net.URI;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.time.format.DateTimeFormatter;
import java.util.*;
import java.util.regex.Pattern;

import static com.zeqi.application.notification.channel.HttpNotificationSupport.intVal;
import static com.zeqi.application.notification.channel.HttpNotificationSupport.str;

/**
 * 多通道消息推送分发中枢：
 * - 管理 notification_channel（CRUD + 敏感凭据掩码与留空保留）
 * - 管理全局双节奏策略（NOTIFY_POLICY_JSON）
 * - 统一分发事件到所有已启用且订阅该作用域的通道（通道间错误隔离）
 * - 记录与查询 notification_delivery_log（支持去重、冷却与最近日志排查）
 */
@Slf4j
@Service
public class NotificationDispatchService {

    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final DateTimeFormatter TS_FMT = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss");
    private static final int LOG_RETENTION_DAYS = 30;
    private static final Pattern DIAGNOSTIC_URL = Pattern.compile("(?i)https?://[^\\s<>\"']+");

    private final NotificationChannelMapper channelMapper;
    private final NotificationDeliveryLogMapper logMapper;
    private final ConfigService configService;
    private final Map<String, NotificationChannelSender> senders = new LinkedHashMap<>();

    @Autowired
    public NotificationDispatchService(
            NotificationChannelMapper channelMapper,
            NotificationDeliveryLogMapper logMapper,
            ConfigService configService,
            List<NotificationChannelSender> senderList
    ) {
        this.channelMapper = channelMapper;
        this.logMapper = logMapper;
        this.configService = configService;
        if (senderList != null) {
            for (NotificationChannelSender s : senderList) {
                if (s != null && s.channelType() != null) {
                    senders.put(NotificationModels.normalizeChannelType(s.channelType()), s);
                }
            }
        }
    }

    public NotificationChannelSender findSender(String channelType) {
        return senders.get(NotificationModels.normalizeChannelType(channelType));
    }

    // ==================== 策略管理 ====================

    public NotificationPolicyDto getPolicy() {
        try {
            return readStoredPolicy();
        } catch (RuntimeException e) {
            log.warn("读取通知策略失败，已暂停自动推送", e);
            return NotificationPolicyDto.builder().revision(0L).enabled(false).build();
        }
    }

    public NotificationPolicyDto readStoredPolicy() {
        String raw = configService != null ? configService.getConfigValue(NotificationModels.CFG_POLICY_JSON) : null;
        NotificationPolicyDto policy = null;
        if (raw != null && !raw.isBlank()) {
            try {
                policy = MAPPER.readValue(raw, NotificationPolicyDto.class);
            } catch (JsonProcessingException e) {
                log.warn("解析通知策略失败，已回退默认值");
            }
        }
        if (policy == null) policy = NotificationPolicyDto.defaults();
        if (policy.getRevision() == null) policy.setRevision(0L);
        return sanitizePolicy(policy);
    }

    public NotificationPolicyDto updatePolicy(NotificationPolicyDto req) {
        ScoringWriteLock.LOCK.lock();
        try {
            NotificationPolicyDto current = readStoredPolicy();
            if (req != null && req.getRevision() != null && !req.getRevision().equals(current.getRevision())) {
                throw new PolicyConflictException(current);
            }
            NotificationPolicyDto clean = sanitizePolicy(req == null ? null : req.toBuilder().build());
            clean.setRevision(current.getRevision() + 1);
            if (configService == null || !configService.updateConfig(NotificationModels.CFG_POLICY_JSON, writeJson(clean))) {
                throw new IllegalStateException("提醒规则未写入数据库");
            }
            return clean;
        } finally {
            ScoringWriteLock.LOCK.unlock();
        }
    }

    public static final class PolicyConflictException extends RuntimeException {
        private final NotificationPolicyDto currentPolicy;

        private PolicyConflictException(NotificationPolicyDto currentPolicy) {
            super("提醒规则已更新，请重试");
            this.currentPolicy = currentPolicy;
        }

        public NotificationPolicyDto currentPolicy() {
            return currentPolicy;
        }
    }

    public static NotificationPolicyDto sanitizePolicy(NotificationPolicyDto in) {
        NotificationPolicyDto p = in != null ? in : NotificationPolicyDto.defaults();
        String grade = p.getInstantMinGrade() == null ? "S" : p.getInstantMinGrade().trim().toUpperCase(Locale.ROOT);
        if (!List.of("S", "A", "CUSTOM").contains(grade)) grade = "S";
        p.setInstantMinGrade(grade);
        p.setInstantMinScore(Math.max(40.0, Math.min(98.0, p.getInstantMinScore())));
        p.setInstantMaxPerScan(Math.max(1, Math.min(20, p.getInstantMaxPerScan())));
        p.setInstantDailyMaxBatches(Math.max(1, Math.min(50, p.getInstantDailyMaxBatches())));
        p.setAlertCooldownMinutes(Math.max(5, Math.min(720, p.getAlertCooldownMinutes())));
        p.setQuietHoursStart(normalizeHHmm(p.getQuietHoursStart(), "22:30"));
        p.setQuietHoursEnd(normalizeHHmm(p.getQuietHoursEnd(), "08:30"));
        p.setDigestTopN(Math.max(3, Math.min(20, p.getDigestTopN())));
        p.setDigestReplyOverdueDays(Math.max(1, Math.min(14, p.getDigestReplyOverdueDays())));
        p.setDigestHrSilentDays(Math.max(1, Math.min(30, p.getDigestHrSilentDays())));
        p.setDigestTrackerStaleDays(Math.max(1, Math.min(30, p.getDigestTrackerStaleDays())));

        List<String> times = new ArrayList<>();
        if (p.getDigestTimes() != null) {
            LinkedHashSet<String> dedup = new LinkedHashSet<>();
            for (String raw : p.getDigestTimes()) {
                String norm = normalizeHHmm(raw, null);
                if (norm != null) dedup.add(norm);
                if (dedup.size() >= 2) break;
            }
            times.addAll(dedup);
        }
        if (times.isEmpty() && p.isDigestEnabled()) {
            times.add("18:00");
        }
        p.setDigestTimes(times);
        return p;
    }

    public static String normalizeHHmm(String raw, String fallback) {
        if (raw == null || raw.isBlank()) return fallback;
        try {
            LocalTime t = LocalTime.parse(raw.trim());
            return String.format("%02d:%02d", t.getHour(), t.getMinute());
        } catch (Exception e) {
            return fallback;
        }
    }

    // ==================== 通道 CRUD ====================

    public List<NotificationChannelDto> listChannels() {
        List<NotificationChannelEntity> rows = channelMapper.selectList(
                new QueryWrapper<NotificationChannelEntity>().orderByAsc("id"));
        List<NotificationChannelDto> list = new ArrayList<>(rows.size());
        for (NotificationChannelEntity e : rows) {
            list.add(toSafeDto(e));
        }
        return list;
    }

    public boolean managesLegacyWeCom() {
        if (configService != null && "1".equals(configService.getConfigValue(NotificationModels.CFG_LEGACY_WECOM_MIGRATED))) {
            return true;
        }
        Long count = channelMapper.selectCount(new QueryWrapper<NotificationChannelEntity>());
        return count != null && count > 0;
    }

    public boolean hasEnabledChannelForScope(String eventScope) {
        List<NotificationChannelEntity> rows = channelMapper.selectList(
                new QueryWrapper<NotificationChannelEntity>().eq("enabled", 1));
        for (NotificationChannelEntity e : rows) {
            if (parseScopes(e.getEventScopesJson()).contains(eventScope)) {
                return true;
            }
        }
        return false;
    }

    public NotificationChannelDto createChannel(ChannelUpsertRequest req) {
        if (req == null) throw new IllegalArgumentException("请求体不能为空");
        String type = NotificationModels.normalizeChannelType(req.getChannelType());
        NotificationChannelSender sender = senders.get(type);
        if (sender == null) {
            throw new IllegalArgumentException("不支持的推送通道类型: " + req.getChannelType());
        }
        Map<String, Object> cleanConfig = cleanConfigMap(req.getConfig());
        String err = sanitizeDiagnostic(sender.validateConfig(cleanConfig), cleanConfig, sender.secretFieldNames());
        if (err != null) {
            throw new IllegalArgumentException(err);
        }
        String name = (req.getName() != null && !req.getName().isBlank())
                ? req.getName().trim()
                : sender.displayName();
        List<String> scopes = NotificationModels.normalizeScopes(req.getEventScopes());
        String privacy = NotificationModels.normalizePrivacyMode(req.getPrivacyMode());
        String now = LocalDateTime.now().format(TS_FMT);

        NotificationChannelEntity entity = new NotificationChannelEntity();
        entity.setName(name);
        entity.setChannelType(type);
        entity.setEnabled(Boolean.FALSE.equals(req.getEnabled()) ? 0 : 1);
        entity.setConfigJson(writeJson(cleanConfig));
        entity.setEventScopesJson(writeJson(scopes));
        entity.setPrivacyMode(privacy);
        entity.setCreatedAt(now);
        entity.setUpdatedAt(now);

        ScoringWriteLock.LOCK.lock();
        try {
            channelMapper.insert(entity);
        } finally {
            ScoringWriteLock.LOCK.unlock();
        }
        return toSafeDto(entity);
    }

    public NotificationChannelDto updateChannel(Long id, ChannelUpsertRequest req) {
        if (id == null || req == null) throw new IllegalArgumentException("通道 ID 与配置不能为空");
        ScoringWriteLock.LOCK.lock();
        try {
            return updateChannelLocked(id, req);
        } finally {
            ScoringWriteLock.LOCK.unlock();
        }
    }

    private NotificationChannelDto updateChannelLocked(Long id, ChannelUpsertRequest req) {
        NotificationChannelEntity existing = channelMapper.selectById(id);
        if (existing == null) throw new IllegalArgumentException("推送通道不存在: " + id);

        String type = (req.getChannelType() != null && !req.getChannelType().isBlank())
                ? NotificationModels.normalizeChannelType(req.getChannelType())
                : NotificationModels.normalizeChannelType(existing.getChannelType());
        NotificationChannelSender sender = senders.get(type);
        if (sender == null) throw new IllegalArgumentException("不支持的推送通道类型: " + type);

        Map<String, Object> mergedConfig = mergeWithSavedSecrets(existing, type, req.getConfig(), sender.secretFieldNames());
        String err = sanitizeDiagnostic(sender.validateConfig(mergedConfig), mergedConfig, sender.secretFieldNames());
        if (err != null) {
            throw new IllegalArgumentException(err);
        }

        if (req.getName() != null && !req.getName().isBlank()) {
            existing.setName(req.getName().trim());
        }
        String privacy = req.getPrivacyMode() != null
                ? NotificationModels.normalizePrivacyMode(req.getPrivacyMode()) : existing.getPrivacyMode();
        if (!matchesSavedConfig(existing, type, mergedConfig, privacy)) {
            existing.setLastTestStatus(null);
            existing.setLastTestMessage(null);
            existing.setLastTestAt(null);
        }
        existing.setChannelType(type);
        if (req.getEnabled() != null) {
            existing.setEnabled(req.getEnabled() ? 1 : 0);
        }
        existing.setConfigJson(writeJson(mergedConfig));
        if (req.getEventScopes() != null) {
            existing.setEventScopesJson(writeJson(NotificationModels.normalizeScopes(req.getEventScopes())));
        }
        existing.setPrivacyMode(privacy);
        existing.setUpdatedAt(LocalDateTime.now().format(TS_FMT));

        channelMapper.updateById(existing);
        return toSafeDto(existing);
    }

    public NotificationChannelDto toggleChannel(Long id, boolean enabled) {
        ScoringWriteLock.LOCK.lock();
        try {
            NotificationChannelEntity existing = channelMapper.selectById(id);
            if (existing == null) throw new IllegalArgumentException("推送通道不存在: " + id);
            existing.setEnabled(enabled ? 1 : 0);
            existing.setUpdatedAt(LocalDateTime.now().format(TS_FMT));
            channelMapper.updateById(existing);
            return toSafeDto(existing);
        } finally {
            ScoringWriteLock.LOCK.unlock();
        }
    }

    public boolean deleteChannel(Long id) {
        if (id == null) return false;
        ScoringWriteLock.LOCK.lock();
        try {
            return channelMapper.deleteById(id) > 0;
        } finally {
            ScoringWriteLock.LOCK.unlock();
        }
    }

    // ==================== 测试发送 ====================

    public SendResult testChannel(ChannelTestRequest req) {
        if (req == null) return SendResult.fail("测试请求不能为空");
        NotificationChannelEntity saved = req.getChannelId() != null ? channelMapper.selectById(req.getChannelId()) : null;
        if (req.getChannelId() != null && saved == null) return SendResult.fail("推送通道不存在");
        String type = (req.getChannelType() != null && !req.getChannelType().isBlank())
                ? NotificationModels.normalizeChannelType(req.getChannelType())
                : (saved != null ? NotificationModels.normalizeChannelType(saved.getChannelType()) : "");
        NotificationChannelSender sender = senders.get(type);
        if (sender == null) {
            return SendResult.fail("不支持的推送通道类型: " + type);
        }

        Map<String, Object> config;
        try {
            config = saved != null
                    ? mergeWithSavedSecrets(saved, type, req.getConfig(), sender.secretFieldNames())
                    : cleanConfigMap(req.getConfig());
        } catch (IllegalArgumentException e) {
            return SendResult.fail(e.getMessage());
        }
        String err = sanitizeDiagnostic(sender.validateConfig(config), config, sender.secretFieldNames());
        if (err != null) {
            return SendResult.fail(err);
        }

        String privacy = NotificationModels.normalizePrivacyMode(req.getPrivacyMode() != null
                ? req.getPrivacyMode() : (saved != null ? saved.getPrivacyMode() : NotificationModels.PRIVACY_FULL));
        boolean stealth = NotificationModels.PRIVACY_STEALTH.equals(privacy);
        boolean testsSavedConfig = saved != null && matchesSavedConfig(saved, type, config, privacy);

        String now = LocalDateTime.now().format(TS_FMT);
        String channelDisplay = (req.getName() != null && !req.getName().isBlank())
                ? req.getName().trim()
                : (saved != null ? saved.getName() : sender.displayName());

        NotificationMessage msg = NotificationMessage.builder()
                .eventType(NotificationModels.EVENT_TEST)
                .eventScope(NotificationModels.SCOPE_SYSTEM_ALERT)
                .title("择栖推送测试成功 · " + channelDisplay)
                .stealthTitle("ZeQi 通道连通测试成功")
                .markdown("## 🍀 择栖（ZeQi）推送通道连通测试成功\n"
                        + "> 通道：**" + channelDisplay + "**（" + sender.displayName() + "）\n"
                        + "> 时间：" + now + "\n\n"
                        + "后续监控命中 **高分新岗**、到达 **每日定时简报** 时间点或出现 **平台登录失效/滑块告警** 时，将按你设定的节奏送达此通道。")
                .stealthMarkdown("## ZeQi 通知测试成功\n"
                        + "> 时间：" + now + "\n"
                        + "> 当前通道已开启「在岗隐身脱敏」，正式推送将自动隐藏薪资数字与公司全称。")
                .groupTag("择栖测试")
                .build();

        SendResult result = sendSafely(sender, config, msg, stealth);
        String status = result.success() ? NotificationModels.STATUS_SENT : NotificationModels.STATUS_FAILED;

        // 记录日志并在已保存通道上回写最近测试状态
        recordLog(NotificationModels.EVENT_TEST, null,
                saved != null ? saved.getId() : null,
                channelDisplay, type,
                msg.effectiveTitle(stealth),
                result.success() ? "连通测试成功" : "连通测试失败",
                status,
                result.success() ? null : result.message());

        if (testsSavedConfig) {
            ScoringWriteLock.LOCK.lock();
            try {
                channelMapper.update(null, new UpdateWrapper<NotificationChannelEntity>()
                        .eq("id", saved.getId())
                        .eq("channel_type", saved.getChannelType())
                        .eq("config_json", saved.getConfigJson())
                        .eq("privacy_mode", saved.getPrivacyMode())
                        .set("last_test_status", status)
                        .set("last_test_message", result.message())
                        .set("last_test_at", LocalDateTime.now().format(TS_FMT)));
            } finally {
                ScoringWriteLock.LOCK.unlock();
            }
        }
        return result;
    }

    // ==================== 统一多通道分发 ====================

    public DispatchSummary dispatch(NotificationMessage message) {
        return dispatch(message, false);
    }

    public DispatchSummary dispatch(NotificationMessage message, boolean ignoreGlobalEnabled) {
        if (message == null) {
            return skipDispatch("消息为空");
        }
        if (!ignoreGlobalEnabled && !getPolicy().isEnabled()) {
            return skipDispatch("全局推送总开关已关闭");
        }

        String scope = message.getEventScope();
        List<NotificationChannelEntity> enabledRows = channelMapper.selectList(
                new QueryWrapper<NotificationChannelEntity>().eq("enabled", 1).orderByAsc("id"));
        List<Long> targets = enabledRows.stream().filter(channel -> isChannelSubscribed(channel, scope))
                .map(NotificationChannelEntity::getId).toList();

        List<ChannelSendOutcome> outcomes = new ArrayList<>();
        int sent = 0;
        int failed = 0;
        for (Long channelId : targets) {
            if (!ignoreGlobalEnabled && !getPolicy().isEnabled()) {
                if (outcomes.isEmpty()) return skipDispatch("全局推送总开关已关闭");
                break;
            }
            // 前一个通道可能等待网络响应。后续通道在开始发送时使用当前配置。
            NotificationChannelEntity ch = channelMapper.selectById(channelId);
            if (!isChannelSubscribed(ch, scope)) continue;
            String type = NotificationModels.normalizeChannelType(ch.getChannelType());
            NotificationChannelSender sender = senders.get(type);
            if (sender == null) {
                failed++;
                outcomes.add(ChannelSendOutcome.builder()
                        .channelId(ch.getId()).channelName(ch.getName()).channelType(type)
                        .success(false).message("未注册发送器: " + type).build());
                continue;
            }
            boolean stealth = NotificationModels.PRIVACY_STEALTH.equals(NotificationModels.normalizePrivacyMode(ch.getPrivacyMode()));
            Map<String, Object> cfg = parseConfigMap(ch.getConfigJson());
            SendResult res = sendSafely(sender, cfg, message, stealth);
            if (res.success()) {
                sent++;
            } else {
                failed++;
                log.warn("通道 [{}({})] 推送失败: {}", ch.getName(), type, res.message());
            }
            outcomes.add(ChannelSendOutcome.builder()
                    .channelId(ch.getId())
                    .channelName(ch.getName())
                    .channelType(type)
                    .success(res.success())
                    .message(res.message())
                    .build());

            String titleForLog = message.effectiveTitle(stealth);
            String summaryForLog = summarizeForLog(message.effectivePlainText(stealth));
            recordLog(message.getEventType(), message.getDedupKey(), ch.getId(), ch.getName(), type,
                    titleForLog, summaryForLog,
                    res.success() ? NotificationModels.STATUS_SENT : NotificationModels.STATUS_FAILED,
                    res.success() ? null : res.message());
        }

        if (outcomes.isEmpty()) return skipDispatch("没有启用并订阅此事件类型的推送通道");
        pruneOldLogsQuietly();

        String summaryMsg = sent > 0 && failed == 0
                ? String.format("已成功推送至 %d 个通道", sent)
                : String.format("推送完成：成功 %d 个，失败 %d 个", sent, failed);
        return DispatchSummary.builder()
                .attemptedChannels(outcomes.size())
                .sentChannels(sent)
                .failedChannels(failed)
                .skipped(false)
                .message(summaryMsg)
                .outcomes(outcomes)
                .build();
    }

    private static boolean isChannelSubscribed(NotificationChannelEntity channel, String scope) {
        return channel != null && Integer.valueOf(1).equals(channel.getEnabled())
                && (scope == null || scope.isBlank() || parseScopes(channel.getEventScopesJson()).contains(scope));
    }

    private static DispatchSummary skipDispatch(String message) {
        return DispatchSummary.builder().skipped(true).message(message).outcomes(List.of()).build();
    }

    // ==================== 去重 / 冷却 / 日志查询 ====================

    public boolean hasSentInstantJob(String platform, String jobKey) {
        String oldKeyPart = ":" + platform + ":" + jobKey + ":";
        Long cnt = logMapper.selectCount(new QueryWrapper<NotificationDeliveryLogEntity>()
                .eq("status", NotificationModels.STATUS_SENT)
                .and(keys -> keys.eq("dedup_key", instantJobDedupKey(platform, jobKey))
                        .or().apply("instr(dedup_key, {0}) = 1", NotificationModels.EVENT_HIGH_SCORE_JOB + oldKeyPart)
                        .or().apply("instr(dedup_key, {0}) = 1", NotificationModels.EVENT_AI_UPGRADE_JOB + oldKeyPart)));
        return cnt != null && cnt > 0;
    }

    static String instantJobDedupKey(String platform, String jobKey) {
        return "INSTANT_JOB:" + platform + ":" + jobKey;
    }

    public boolean hasProcessedDedupKey(String dedupKey) {
        if (dedupKey == null || dedupKey.isBlank()) return false;
        Long cnt = logMapper.selectCount(new QueryWrapper<NotificationDeliveryLogEntity>()
                .eq("dedup_key", dedupKey)
                .in("status", List.of(NotificationModels.STATUS_SENT, NotificationModels.STATUS_SKIPPED)));
        return cnt != null && cnt > 0;
    }

    public void recordSkippedLog(String eventType, String dedupKey, String title, String reason) {
        recordLog(eventType, dedupKey, null, "策略跳过", "SYSTEM", title, reason, NotificationModels.STATUS_SKIPPED, null);
    }

    public boolean hasSentRecentDedupKey(String dedupKey, int cooldownMinutes) {
        if (dedupKey == null || dedupKey.isBlank()) return false;
        String cutoff = LocalDateTime.now().minusMinutes(Math.max(1, cooldownMinutes)).format(TS_FMT);
        Long cnt = logMapper.selectCount(new QueryWrapper<NotificationDeliveryLogEntity>()
                .eq("dedup_key", dedupKey)
                .eq("status", NotificationModels.STATUS_SENT)
                .ge("created_at", cutoff));
        return cnt != null && cnt > 0;
    }

    public int countSentBatchesToday(Collection<String> eventTypes, LocalDate day) {
        if (eventTypes == null || eventTypes.isEmpty()) return 0;
        List<NotificationDeliveryLogEntity> rows = logMapper.selectList(
                new QueryWrapper<NotificationDeliveryLogEntity>()
                        .in("event_type", eventTypes)
                        .eq("status", NotificationModels.STATUS_SENT)
                        .isNotNull("channel_id")
                        .ge("created_at", day + " 00:00:00")
                        .lt("created_at", day.plusDays(1) + " 00:00:00"));
        // 同一批发往多通道共享 dedup_key，按 dedup_key 去重计批次
        Set<String> distinctBatches = new HashSet<>();
        int fallbackNoKey = 0;
        for (NotificationDeliveryLogEntity r : rows) {
            if (r.getChannelId() == null) continue;
            if (r.getDedupKey() != null && !r.getDedupKey().isBlank()) {
                distinctBatches.add(r.getDedupKey());
            } else {
                fallbackNoKey++;
            }
        }
        return distinctBatches.size() + fallbackNoKey;
    }

    public List<DeliveryLogDto> listRecentLogs(int limit) {
        int safeLimit = Math.max(1, Math.min(100, limit));
        List<NotificationDeliveryLogEntity> rows = logMapper.selectList(
                new QueryWrapper<NotificationDeliveryLogEntity>()
                        .ne("event_type", NotificationModels.EVENT_JOB_DEDUP)
                        .orderByDesc("created_at")
                        .orderByDesc("id")
                        .last("LIMIT " + safeLimit));
        List<DeliveryLogDto> list = new ArrayList<>(rows.size());
        for (NotificationDeliveryLogEntity e : rows) {
            list.add(DeliveryLogDto.builder()
                    .id(e.getId())
                    .eventType(e.getEventType())
                    .dedupKey(e.getDedupKey())
                    .channelId(e.getChannelId())
                    .channelName(e.getChannelName())
                    .channelType(e.getChannelType())
                    .title(e.getTitle())
                    .summary(e.getSummary())
                    .status(e.getStatus())
                    .errorMessage(sanitizeDiagnostic(e.getErrorMessage(), Map.of(), Set.of()))
                    .createdAt(e.getCreatedAt())
                    .build());
        }
        return list;
    }

    public void recordJobDedupMarker(String jobDedupKey) {
        recordLog(NotificationModels.EVENT_JOB_DEDUP, jobDedupKey, null, "去重索引", "SYSTEM",
                "已纳入高分即时推送", null, NotificationModels.STATUS_SENT, null);
    }

    private void recordLog(
            String eventType,
            String dedupKey,
            Long channelId,
            String channelName,
            String channelType,
            String title,
            String summary,
            String status,
            String errorMessage
    ) {
        try {
            NotificationDeliveryLogEntity entity = new NotificationDeliveryLogEntity();
            entity.setEventType(eventType != null ? eventType : NotificationModels.EVENT_LEGACY_BOT);
            entity.setDedupKey(dedupKey);
            entity.setChannelId(channelId);
            entity.setChannelName(channelName);
            entity.setChannelType(channelType);
            entity.setTitle(title != null && title.length() > 160 ? title.substring(0, 160) : title);
            entity.setSummary(summary != null && summary.length() > 260 ? summary.substring(0, 260) : summary);
            entity.setStatus(status);
            entity.setErrorMessage(errorMessage != null && errorMessage.length() > 300 ? errorMessage.substring(0, 300) : errorMessage);
            entity.setCreatedAt(LocalDateTime.now().format(TS_FMT));

            ScoringWriteLock.LOCK.lock();
            try {
                logMapper.insert(entity);
            } finally {
                ScoringWriteLock.LOCK.unlock();
            }
        } catch (Exception e) {
            log.debug("记录推送日志失败: {}", e.getMessage());
        }
    }

    private void pruneOldLogsQuietly() {
        try {
            String cutoff = LocalDateTime.now().minusDays(LOG_RETENTION_DAYS).format(TS_FMT);
            ScoringWriteLock.LOCK.lock();
            try {
                logMapper.delete(new QueryWrapper<NotificationDeliveryLogEntity>().lt("created_at", cutoff));
            } finally {
                ScoringWriteLock.LOCK.unlock();
            }
        } catch (Exception ignore) {}
    }

    // ==================== 内部序列化与凭据掩码辅助 ====================

    private NotificationChannelDto toSafeDto(NotificationChannelEntity e) {
        String type = NotificationModels.normalizeChannelType(e.getChannelType());
        NotificationChannelSender sender = senders.get(type);
        Set<String> secretFields = sender != null ? sender.secretFieldNames() : Set.of();

        Map<String, Object> rawCfg = parseConfigMap(e.getConfigJson());
        Map<String, Object> safeCfg = new LinkedHashMap<>();
        Map<String, Boolean> secretPresent = new LinkedHashMap<>();

        for (var entry : rawCfg.entrySet()) {
            String k = entry.getKey();
            Object v = entry.getValue();
            if (secretFields.contains(k)) {
                String sv = v == null ? "" : String.valueOf(v).trim();
                boolean hasVal = !sv.isEmpty();
                secretPresent.put(k, hasVal);
                // 仅返回脱敏提示用于界面识别，真实凭据不通过 GET 列表明文回传
                safeCfg.put(k, "");
                if (hasVal) {
                    safeCfg.put(k + "Mask", maskSecretPreview(sv));
                }
            } else {
                safeCfg.put(k, v);
            }
        }
        for (String sf : secretFields) {
            secretPresent.putIfAbsent(sf, false);
        }

        return NotificationChannelDto.builder()
                .id(e.getId())
                .name(e.getName())
                .channelType(type)
                .channelTypeLabel(NotificationModels.channelTypeLabel(type))
                .enabled(Integer.valueOf(1).equals(e.getEnabled()))
                .config(safeCfg)
                .secretFieldsPresent(secretPresent)
                .eventScopes(parseScopes(e.getEventScopesJson()))
                .privacyMode(NotificationModels.normalizePrivacyMode(e.getPrivacyMode()))
                .lastTestStatus(e.getLastTestStatus())
                .lastTestMessage(sanitizeDiagnostic(e.getLastTestMessage(), rawCfg, secretFields))
                .lastTestAt(e.getLastTestAt())
                .createdAt(e.getCreatedAt())
                .updatedAt(e.getUpdatedAt())
                .build();
    }

    private Map<String, Object> mergeWithSavedSecrets(
            NotificationChannelEntity existing,
            String targetType,
            Map<String, Object> incoming,
            Set<String> secretFields
    ) {
        boolean sameType = NotificationModels.normalizeChannelType(existing.getChannelType()).equals(targetType);
        Map<String, Object> saved = sameType ? parseConfigMap(existing.getConfigJson()) : Map.of();
        if (incoming == null) {
            return saved;
        }
        Map<String, Object> merged = cleanConfigMap(incoming);
        boolean destinationChanged = sameType && switch (targetType) {
            case NotificationModels.TYPE_EMAIL_SMTP -> !smtpDestination(saved).equals(smtpDestination(merged));
            case NotificationModels.TYPE_BARK -> !barkServer(saved).equals(barkServer(merged))
                    || replacedSecretUrl(saved, merged, "pushUrl")
                    || (!str(saved, "pushUrl").isEmpty() && isOmittedSecret(str(merged, "pushUrl"))
                            && !isOmittedSecret(str(merged, "deviceKey")));
            case NotificationModels.TYPE_WEBHOOK, NotificationModels.TYPE_DINGTALK ->
                    replacedSecretUrl(saved, merged, "webhookUrl");
            case NotificationModels.TYPE_FEISHU -> feishuDestinationChanged(saved, merged);
            default -> false;
        };
        for (String sf : secretFields) {
            if (!isOmittedSecret(str(merged, sf))) continue;
            merged.remove(sf);
            if (!destinationChanged && saved.containsKey(sf)) {
                merged.put(sf, saved.get(sf));
            } else if (destinationChanged && !str(saved, sf).isEmpty()
                    && !"pushUrl".equals(sf)
                    && !(NotificationModels.TYPE_BARK.equals(targetType) && !isOmittedSecret(str(merged, "pushUrl")))) {
                throw new IllegalArgumentException("推送连接目标已变更，请重新填写凭据");
            }
        }
        return merged;
    }

    /** 飞书连接目标变更：webhook 模式看 URL，app 模式看 App ID / 接收对象 / 模式本身。 */
    private static boolean feishuDestinationChanged(Map<String, Object> saved, Map<String, Object> merged) {
        String savedMode = FeishuChannelSender.normalizeMode(str(saved, "mode"));
        String mergedMode = FeishuChannelSender.normalizeMode(str(merged, "mode"));
        if (!savedMode.equals(mergedMode)) return true;
        if (FeishuChannelSender.MODE_APP.equals(mergedMode)) {
            return !str(saved, "appId").equals(str(merged, "appId"))
                    || !str(saved, "receiveIdType").equalsIgnoreCase(str(merged, "receiveIdType"))
                    || !str(saved, "receiveId").equals(str(merged, "receiveId"));
        }
        return replacedSecretUrl(saved, merged, "webhookUrl");
    }

    private static boolean matchesSavedConfig(
            NotificationChannelEntity saved, String type, Map<String, Object> config, String privacy
    ) {
        return type.equals(NotificationModels.normalizeChannelType(saved.getChannelType()))
                && privacy.equals(NotificationModels.normalizePrivacyMode(saved.getPrivacyMode()))
                && comparableConfig(config).equals(comparableConfig(parseConfigMap(saved.getConfigJson())));
    }

    private static Map<String, String> comparableConfig(Map<String, Object> config) {
        Map<String, String> comparable = new HashMap<>();
        for (String key : config.keySet()) {
            String value = str(config, key);
            if (!value.isEmpty() && !key.endsWith("Mask")) comparable.put(key, value);
        }
        return comparable;
    }

    private static List<Object> smtpDestination(Map<String, Object> config) {
        return List.of(str(config, "host").toLowerCase(Locale.ROOT), intVal(config, "port", 465),
                str(config, "username"), EmailSmtpChannelSender.resolveSecurity(config));
    }

    private static String barkServer(Map<String, Object> config) {
        String server = str(config, "serverUrl").replaceAll("/+$", "");
        return server.isEmpty() ? BarkChannelSender.DEFAULT_SERVER : server;
    }

    private static boolean replacedSecretUrl(Map<String, Object> saved, Map<String, Object> incoming, String field) {
        String url = str(incoming, field);
        return !isOmittedSecret(url) && !url.equals(str(saved, field));
    }

    private static boolean isOmittedSecret(String value) {
        return value.isEmpty() || (value.length() >= 4 && value.chars().allMatch(ch -> ch == '*'));
    }

    private static SendResult sendSafely(
            NotificationChannelSender sender, Map<String, Object> config, NotificationMessage message, boolean stealth
    ) {
        try {
            SendResult result = sender.send(config, message, stealth);
            return new SendResult(result.success(), sanitizeDiagnostic(result.message(), config, sender.secretFieldNames()));
        } catch (Exception e) {
            return SendResult.fail("推送失败，请检查通道配置和网络连接");
        }
    }

    private static String sanitizeDiagnostic(String message, Map<String, Object> config, Set<String> secretFields) {
        if (message == null) return null;
        List<String> secrets = secretFields.stream().map(key -> str(config, key))
                .filter(value -> !value.isEmpty()).sorted(Comparator.comparingInt(String::length).reversed()).toList();
        String safe = message;
        for (String secret : secrets) {
            safe = safe.replace(secret, "****").replace(URLEncoder.encode(secret, StandardCharsets.UTF_8), "****");
        }
        return DIAGNOSTIC_URL.matcher(safe).replaceAll(match -> maskSecretPreview(match.group()));
    }

    private static Map<String, Object> cleanConfigMap(Map<String, Object> raw) {
        Map<String, Object> out = new LinkedHashMap<>();
        if (raw == null) return out;
        for (var e : raw.entrySet()) {
            String k = e.getKey();
            if (k == null || k.isBlank() || k.endsWith("Mask")) continue;
            Object v = e.getValue();
            if (v instanceof String s) {
                out.put(k, s.trim());
            } else if (v != null) {
                out.put(k, v);
            }
        }
        return out;
    }

    static String maskSecretPreview(String secret) {
        if (secret == null || secret.isBlank()) return "";
        String s = secret.trim();
        if (s.regionMatches(true, 0, "http://", 0, 7) || s.regionMatches(true, 0, "https://", 0, 8)) {
            try {
                URI uri = URI.create(s);
                if (uri.getHost() != null) return uri.getScheme() + "://" + uri.getHost() + "/****";
            } catch (IllegalArgumentException ignored) {
            }
        }
        return "****";
    }

    private static Map<String, Object> parseConfigMap(String json) {
        if (json == null || json.isBlank()) return new LinkedHashMap<>();
        try {
            return MAPPER.readValue(json, new TypeReference<>() {});
        } catch (Exception e) {
            return new LinkedHashMap<>();
        }
    }

    private static List<String> parseScopes(String json) {
        if (json == null || json.isBlank()) return new ArrayList<>(NotificationModels.ALL_SCOPES);
        try {
            List<String> list = MAPPER.readValue(json, new TypeReference<>() {});
            return NotificationModels.normalizeScopes(list);
        } catch (Exception e) {
            return new ArrayList<>(NotificationModels.ALL_SCOPES);
        }
    }

    private static String writeJson(Object obj) {
        try {
            return MAPPER.writeValueAsString(obj);
        } catch (Exception e) {
            throw new IllegalStateException("序列化通知配置失败", e);
        }
    }

    private static String summarizeForLog(String plainText) {
        if (plainText == null) return "";
        String oneLine = plainText.replaceAll("\\s+", " ").trim();
        return oneLine.length() > 140 ? oneLine.substring(0, 140) + "…" : oneLine;
    }
}
