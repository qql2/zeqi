'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Tooltip } from '@/components/ui/tooltip'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { usePrivacy } from '@/app/components/PrivacyProvider'
import { FloatingTopBar } from '@/app/components/FloatingTopBar'
import { API_BASE } from '@/lib/api'
import {
  Bell,
  BellOff,
  Check,
  CheckCircle2,
  ChevronDown,
  Eye,
  EyeOff,
  Loader2,
  Mail,
  MessageSquare,
  Pencil,
  Plus,
  RefreshCw,
  Send,
  Shield,
  SlidersHorizontal,
  Smartphone,
  Trash2,
  Webhook,
  X,
  XCircle,
} from 'lucide-react'

type ChannelType =
  | 'EMAIL_SMTP'
  | 'BARK'
  | 'PUSHPLUS'
  | 'SERVERCHAN'
  | 'WECOM'
  | 'FEISHU'
  | 'DINGTALK'
  | 'WEBHOOK'

type EventScope = 'INSTANT_HIGH_SCORE' | 'DAILY_DIGEST' | 'SYSTEM_ALERT'
type PrivacyMode = 'FULL' | 'STEALTH'
type SaveState = 'idle' | 'saving' | 'saved' | 'error'

interface NotificationPolicy {
  enabled: boolean
  instantEnabled: boolean
  instantMinGrade: 'S' | 'A' | 'CUSTOM'
  instantMinScore: number
  instantExcludeVeto: boolean
  instantIncludeAiUpgrade: boolean
  instantMaxPerScan: number
  instantDailyMaxBatches: number
  alertEnabled: boolean
  alertCooldownMinutes: number
  quietHoursEnabled: boolean
  quietHoursStart: string
  quietHoursEnd: string
  digestEnabled: boolean
  digestTimes: string[]
  digestTopN: number
  digestSkipWhenEmpty: boolean
  digestIncludeCommReminders: boolean
  digestReplyOverdueDays: number
  digestHrSilentDays: number
  digestIncludeTrackerStale: boolean
  digestTrackerStaleDays: number
}

type PolicyResponse = Partial<NotificationPolicy> & { revision?: number }
type PendingPolicy = { id: string; changes: Partial<NotificationPolicy> }

interface NotificationChannel {
  id: number
  name: string
  channelType: ChannelType
  channelTypeLabel: string
  enabled: boolean
  config: Record<string, string | number | boolean | undefined>
  secretFieldsPresent: Record<string, boolean>
  eventScopes: EventScope[]
  privacyMode: PrivacyMode
  lastTestStatus?: string | null
  lastTestMessage?: string | null
  lastTestAt?: string | null
}

interface DeliveryLogItem {
  id: number
  eventType: string
  dedupKey?: string | null
  channelId?: number | null
  channelName?: string | null
  channelType?: string | null
  title?: string | null
  summary?: string | null
  status: 'SENT' | 'FAILED' | 'SKIPPED' | string
  errorMessage?: string | null
  createdAt: string
}

interface DigestPreview {
  generatedAt: string
  windowLabel: string
  hasContent: boolean
  newJobCount: number
  highScoreCount: number
  changeCount: number
  unhealthyPlatformCount: number
  replyOverdueCount?: number
  hrSilentCount?: number
  trackerStaleCount?: number
  title: string
  markdown: string
  html: string
  stealthTitle: string
  stealthMarkdown: string
}

const DEFAULT_POLICY: NotificationPolicy = {
  enabled: true,
  instantEnabled: true,
  instantMinGrade: 'S',
  instantMinScore: 80,
  instantExcludeVeto: true,
  instantIncludeAiUpgrade: true,
  instantMaxPerScan: 8,
  instantDailyMaxBatches: 5,
  alertEnabled: true,
  alertCooldownMinutes: 60,
  quietHoursEnabled: true,
  quietHoursStart: '22:30',
  quietHoursEnd: '08:30',
  digestEnabled: true,
  digestTimes: ['18:00'],
  digestTopN: 8,
  digestSkipWhenEmpty: true,
  digestIncludeCommReminders: true,
  digestReplyOverdueDays: 2,
  digestHrSilentDays: 3,
  digestIncludeTrackerStale: true,
  digestTrackerStaleDays: 5,
}

const PENDING_POLICY_KEY = 'zeqi:notifications:pending-policy'

function normalizePolicy(data: PolicyResponse): NotificationPolicy {
  const { revision: _revision, digestTimes, ...fields } = data
  return {
    ...DEFAULT_POLICY,
    ...fields,
    digestTimes: Array.isArray(digestTimes) ? digestTimes.slice(0, 2) : DEFAULT_POLICY.digestTimes,
  }
}

function readPendingPolicy(): PendingPolicy | null {
  try {
    const raw = window.sessionStorage.getItem(PENDING_POLICY_KEY)
    if (!raw) return null
    const draft = JSON.parse(raw)
    return typeof draft?.id === 'string' && draft.changes && typeof draft.changes === 'object' ? draft : null
  } catch {
    return null
  }
}

interface ChannelTypeMeta {
  type: ChannelType
  label: string
  shortLabel: string
  brief: string
  recommended?: boolean
}

const CHANNEL_TYPES: ChannelTypeMeta[] = [
  {
    type: 'EMAIL_SMTP',
    label: '个人邮箱 (SMTP)',
    shortLabel: '个人邮箱',
    brief: '图文简报',
    recommended: true,
  },
  {
    type: 'BARK',
    label: 'Bark 手机推送 (iOS)',
    shortLabel: 'Bark',
    brief: 'iOS 轻推送',
    recommended: true,
  },
  {
    type: 'PUSHPLUS',
    label: 'PushPlus 微信推送',
    shortLabel: 'PushPlus',
    brief: '微信提醒',
  },
  {
    type: 'SERVERCHAN',
    label: 'Server酱 微信推送',
    shortLabel: 'Server酱',
    brief: '微信 / App',
  },
  {
    type: 'WECOM',
    label: '企业微信机器人',
    shortLabel: '企业微信',
    brief: '群机器人',
  },
  {
    type: 'FEISHU',
    label: '飞书机器人',
    shortLabel: '飞书',
    brief: '群机器人',
  },
  {
    type: 'DINGTALK',
    label: '钉钉机器人',
    shortLabel: '钉钉',
    brief: '群机器人',
  },
  {
    type: 'WEBHOOK',
    label: '通用 JSON Webhook',
    shortLabel: 'Webhook',
    brief: '自定义接口',
  },
]

const SMTP_PRESETS = [
  {
    id: 'qq',
    label: 'QQ 邮箱',
    host: 'smtp.qq.com',
    port: '465',
    security: 'SSL',
    tip: 'QQ 邮箱设置 → 账号 → 开启 POP3/SMTP，密码栏填写 16 位授权码。',
  },
  {
    id: '163',
    label: '网易 163',
    host: 'smtp.163.com',
    port: '465',
    security: 'SSL',
    tip: '163 邮箱设置 → 开启 IMAP/SMTP，密码栏填写客户端授权密码。',
  },
  {
    id: 'gmail',
    label: 'Gmail',
    host: 'smtp.gmail.com',
    port: '587',
    security: 'STARTTLS',
    tip: '开启两步验证后，在 Google「应用专用密码」生成 16 位密码填入。',
  },
  {
    id: 'custom',
    label: '自定义 SMTP',
    host: '',
    port: '465',
    security: 'SSL',
    tip: 'SSL 端口通常为 465，STARTTLS 通常为 587。',
  },
] as const

const SCOPE_META: Record<EventScope, { label: string; desc: string }> = {
  INSTANT_HIGH_SCORE: {
    label: '高分即时',
    desc: '高匹配新岗实时通知',
  },
  DAILY_DIGEST: {
    label: '每日简报',
    desc: '按设定时刻汇总新岗与异动',
  },
  SYSTEM_ALERT: {
    label: '异常告警',
    desc: '登录失效或滑块暂停时提醒',
  },
}

const EVENT_TYPE_LABEL: Record<string, string> = {
  HIGH_SCORE_JOB: '高分新岗',
  AI_UPGRADE_JOB: 'AI 研判高分',
  DAILY_DIGEST: '每日简报',
  LOGIN_EXPIRED: '登录失效',
  SECURITY_VERIFY: '安全验证',
  LEGACY_BOT: '运行通知',
  TEST: '连通测试',
}

function renderChannelIcon(type: ChannelType, className = 'h-4 w-4') {
  switch (type) {
    case 'EMAIL_SMTP':
      return <Mail className={className} />
    case 'BARK':
    case 'PUSHPLUS':
    case 'SERVERCHAN':
      return <Smartphone className={className} />
    case 'WEBHOOK':
      return <Webhook className={className} />
    default:
      return <MessageSquare className={className} />
  }
}

function channelConfigSummary(ch: NotificationChannel): string {
  const c = ch.config || {}
  switch (ch.channelType) {
    case 'EMAIL_SMTP':
      return `${c.host || 'SMTP'}:${c.port || 465} · ${c.toAddress || c.username || '未填收件人'}`
    case 'BARK':
      return String(c.pushUrlMask || c.deviceKeyMask || c.serverUrl || '已配置 Bark')
    case 'PUSHPLUS':
      return `Token ${c.tokenMask || '已配置'}${c.topic ? ` · ${c.topic}` : ''}`
    case 'SERVERCHAN':
      return `SendKey ${c.sendKeyMask || '已配置'}`
    case 'FEISHU':
      if (c.mode === 'app') {
        const receiveId = String(c.receiveId || '')
        return `飞书应用 ${c.appId || '未填写'} · ${c.receiveIdType || 'open_id'}:${receiveId.length > 18 ? `${receiveId.slice(0, 12)}…` : receiveId}`
      }
      return String(c.webhookUrlMask || 'Webhook 已配置')
    case 'WECOM':
    case 'DINGTALK':
    case 'WEBHOOK':
      return String(c.webhookUrlMask || 'Webhook 已配置')
    default:
      return ''
  }
}

export default function NotificationCenterPanel() {
  const { privacyMode } = usePrivacy()

  const [loading, setLoading] = useState(true)
  const [policy, setPolicy] = useState<NotificationPolicy>(DEFAULT_POLICY)
  const [channels, setChannels] = useState<NotificationChannel[]>([])
  const [logs, setLogs] = useState<DeliveryLogItem[]>([])
  const [saveState, setSaveState] = useState<SaveState>('idle')
  const [saveError, setSaveError] = useState('')
  const [savedEnabled, setSavedEnabled] = useState<boolean | null>(null)
  const [notice, setNotice] = useState<{ success: boolean; text: string; privacyText?: string } | null>(null)
  const policyReady = savedEnabled !== null

  const overviewRequestId = useRef(0)
  const policyLoaded = useRef(false)
  const latestPolicyRef = useRef<NotificationPolicy>(DEFAULT_POLICY)
  const savedPolicyRef = useRef<PolicyResponse>({})
  const pendingPolicyRef = useRef<PendingPolicy | null>(null)
  const saveInFlightRef = useRef<Promise<boolean> | null>(null)
  const mountedRef = useRef(false)
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const savedBadgeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // 高级防打扰折叠 & 推送记录折叠
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [showLogs, setShowLogs] = useState(false)

  // 单通道操作状态
  const [testingChannelId, setTestingChannelId] = useState<number | null>(null)
  const [togglingChannelId, setTogglingChannelId] = useState<number | null>(null)
  const [deletingChannelId, setDeletingChannelId] = useState<number | null>(null)
  const [deleteChannelTarget, setDeleteChannelTarget] = useState<NotificationChannel | null>(null)

  // 添加/编辑通道弹窗状态
  const [modalOpen, setModalOpen] = useState(false)
  const [editingChannel, setEditingChannel] = useState<NotificationChannel | null>(null)
  const [draftType, setDraftType] = useState<ChannelType>('EMAIL_SMTP')
  const [draftName, setDraftName] = useState('')
  const [draftConfig, setDraftConfig] = useState<Record<string, string>>({})
  const [draftScopes, setDraftScopes] = useState<EventScope[]>(['INSTANT_HIGH_SCORE', 'DAILY_DIGEST', 'SYSTEM_ALERT'])
  const [draftPrivacy, setDraftPrivacy] = useState<PrivacyMode>('FULL')
  const [draftSmtpPreset, setDraftSmtpPreset] = useState<string>('qq')
  const [modalSaving, setModalSaving] = useState(false)
  const [modalTesting, setModalTesting] = useState(false)
  const [modalFeedback, setModalFeedback] = useState<{ success: boolean; text: string; privacyText?: string } | null>(null)
  const modalTestRequestId = useRef(0)

  // 简报预览与手动发送
  const [digestPreview, setDigestPreview] = useState<DigestPreview | null>(null)
  const [digestPreviewMode, setDigestPreviewMode] = useState<PrivacyMode>('FULL')
  const [loadingDigest, setLoadingDigest] = useState(false)
  const [sendingDigest, setSendingDigest] = useState(false)

  const flushPendingPolicySave = useCallback((): Promise<boolean> => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current)
      debounceTimerRef.current = null
    }
    if (!policyLoaded.current) return Promise.resolve(false)
    if (saveInFlightRef.current) return saveInFlightRef.current
    if (!pendingPolicyRef.current) return Promise.resolve(true)

    const save = async () => {
      if (mountedRef.current) {
        setSaveError('')
        setSaveState('saving')
      }
      let conflicts = 0
      while (pendingPolicyRef.current) {
        const draft = pendingPolicyRef.current
        const res = await fetch(`${API_BASE}/api/notifications/policy`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...savedPolicyRef.current, ...draft.changes }),
          keepalive: true,
        })
        const data = await res.json().catch(() => null)
        if (res.status === 409 && Number.isSafeInteger(data?.policy?.revision) && typeof data.policy.enabled === 'boolean') {
          savedPolicyRef.current = data.policy
          if (mountedRef.current) setSavedEnabled(data.policy.enabled)
          if (mountedRef.current && conflicts < 3) {
            conflicts++
            continue
          }
        }
        if (!res.ok || !data?.success || typeof data.policy?.enabled !== 'boolean') {
          throw new Error(data?.message || '保存提醒规则失败')
        }
        savedPolicyRef.current = data.policy
        if (mountedRef.current) setSavedEnabled(data.policy.enabled)
        conflicts = 0
        if (pendingPolicyRef.current !== draft) {
          if (!mountedRef.current) return false
          continue
        }

        pendingPolicyRef.current = null
        const saved = normalizePolicy(data.policy)
        latestPolicyRef.current = saved
        try {
          if (readPendingPolicy()?.id === draft.id) window.sessionStorage.removeItem(PENDING_POLICY_KEY)
        } catch {
          // 保存已由服务端确认，浏览器存储不可用时无需重试。
        }
        if (mountedRef.current) {
          setPolicy(saved)
          setSaveState('saved')
          if (savedBadgeTimerRef.current) clearTimeout(savedBadgeTimerRef.current)
          savedBadgeTimerRef.current = setTimeout(() => {
            setSaveState((prev) => (prev === 'saved' ? 'idle' : prev))
          }, 2400)
        }
      }
      return true
    }

    saveInFlightRef.current = save().catch((error: unknown) => {
      if (mountedRef.current) {
        setSaveError(error instanceof Error ? error.message : '保存提醒规则失败')
        setSaveState('error')
      }
      return false
    }).finally(() => {
      saveInFlightRef.current = null
    })
    return saveInFlightRef.current
  }, [])

  const updatePolicy = useCallback(
    <K extends keyof NotificationPolicy>(field: K, value: NotificationPolicy[K], immediate = false) => {
      if (!policyLoaded.current) return
      const previous = latestPolicyRef.current
      if (JSON.stringify(previous[field]) === JSON.stringify(value)) return
      const next = { ...previous, [field]: value }
      latestPolicyRef.current = next
      setPolicy(next)
      setSaveState('saving')

      const draft = {
        id: window.crypto.getRandomValues(new Uint32Array(2)).join('-'),
        changes: { ...pendingPolicyRef.current?.changes, [field]: value },
      }
      pendingPolicyRef.current = draft
      try {
        window.sessionStorage.setItem(PENDING_POLICY_KEY, JSON.stringify(draft))
      } catch {
        // 当前页仍可保存；浏览器禁用会话存储时不能在刷新后恢复草稿。
      }
      if (immediate) {
        void flushPendingPolicySave()
        return
      }
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current)
      debounceTimerRef.current = setTimeout(() => {
        void flushPendingPolicySave()
      }, 350)
    },
    [flushPendingPolicySave]
  )

  // 浏览器刷新走 pagehide，站内导航走组件卸载。刷新后的页面会接手尚未确认的草稿。
  useEffect(() => {
    mountedRef.current = true
    const saveBeforeLeaving = (event: PageTransitionEvent) => {
      if (!event.persisted) mountedRef.current = false
      void flushPendingPolicySave()
    }
    window.addEventListener('pagehide', saveBeforeLeaving)
    return () => {
      mountedRef.current = false
      window.removeEventListener('pagehide', saveBeforeLeaving)
      if (savedBadgeTimerRef.current) clearTimeout(savedBadgeTimerRef.current)
      void flushPendingPolicySave()
    }
  }, [flushPendingPolicySave])

  const loadOverview = useCallback(async () => {
    const requestId = ++overviewRequestId.current
    if (!policyLoaded.current) setLoading(true)
    try {
      const res = await fetch(`${API_BASE}/api/notifications/overview?logLimit=30`, { cache: 'no-store' })
      const data = await res.json().catch(() => null)
      if (requestId !== overviewRequestId.current || !mountedRef.current) return
      if (!res.ok || !data?.success || typeof data.policy?.enabled !== 'boolean') throw new Error('加载提醒规则失败')
      if (!policyLoaded.current) {
        savedPolicyRef.current = data.policy
        const pending = readPendingPolicy()
        const nextPolicy = normalizePolicy({ ...data.policy, ...pending?.changes })
        policyLoaded.current = true
        pendingPolicyRef.current = pending
        latestPolicyRef.current = nextPolicy
        setPolicy(nextPolicy)
        setSavedEnabled(data.policy.enabled)
        if (pending) void flushPendingPolicySave()
      }
      setChannels(Array.isArray(data.channels) ? data.channels : [])
      setLogs(Array.isArray(data.recentLogs) ? data.recentLogs : [])
    } catch {
      if (requestId === overviewRequestId.current && mountedRef.current && policyLoaded.current) {
        setNotice({ success: false, text: '加载消息推送配置失败，请确认后端运行正常' })
      }
    } finally {
      if (requestId === overviewRequestId.current && mountedRef.current) setLoading(false)
    }
  }, [flushPendingPolicySave])

  useEffect(() => {
    void loadOverview()
  }, [loadOverview])

  const enabledCount = useMemo(() => channels.filter((c) => c.enabled).length, [channels])

  const closeChannelModal = useCallback(() => {
    modalTestRequestId.current++
    setModalTesting(false)
    setModalOpen(false)
  }, [])

  useEffect(() => {
    if (!modalOpen) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !modalSaving) {
        event.preventDefault()
        closeChannelModal()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [modalOpen, modalSaving, closeChannelModal])

  const openAddModal = (initialType: ChannelType = 'EMAIL_SMTP') => {
    setEditingChannel(null)
    setDraftType(initialType)
    const meta = CHANNEL_TYPES.find((m) => m.type === initialType)
    setDraftName(meta ? meta.label : '')
    if (initialType === 'EMAIL_SMTP') {
      setDraftSmtpPreset('qq')
      setDraftConfig({ host: 'smtp.qq.com', port: '465', security: 'SSL', username: '', password: '', toAddress: '' })
    } else if (initialType === 'BARK') {
      setDraftConfig({ pushUrl: '', deviceKey: '', serverUrl: 'https://api.day.app', group: '择栖求职', sound: '' })
    } else {
      setDraftConfig({})
    }
    setDraftScopes(['INSTANT_HIGH_SCORE', 'DAILY_DIGEST', 'SYSTEM_ALERT'])
    setDraftPrivacy('FULL')
    setModalFeedback(null)
    setModalOpen(true)
  }

  const openEditModal = (ch: NotificationChannel) => {
    setEditingChannel(ch)
    setDraftType(ch.channelType)
    setDraftName(ch.name)
    const cfg: Record<string, string> = {}
    Object.entries(ch.config || {}).forEach(([k, v]) => {
      if (!k.endsWith('Mask') && v != null) {
        cfg[k] = String(v)
      }
    })
    if (ch.channelType === 'EMAIL_SMTP') {
      const matched = SMTP_PRESETS.find((p) => p.host && p.host === cfg.host)
      setDraftSmtpPreset(matched ? matched.id : 'custom')
    }
    setDraftConfig(cfg)
    setDraftScopes(
      Array.isArray(ch.eventScopes) && ch.eventScopes.length > 0
        ? ch.eventScopes
        : ['INSTANT_HIGH_SCORE', 'DAILY_DIGEST', 'SYSTEM_ALERT']
    )
    setDraftPrivacy(ch.privacyMode || 'FULL')
    setModalFeedback(null)
    setModalOpen(true)
  }

  const handleSelectChannelType = (nextType: ChannelType) => {
    setDraftType(nextType)
    if (!editingChannel) {
      const meta = CHANNEL_TYPES.find((m) => m.type === nextType)
      setDraftName(meta ? meta.label : '')
      if (nextType === 'EMAIL_SMTP') {
        setDraftSmtpPreset('qq')
        setDraftConfig({ host: 'smtp.qq.com', port: '465', security: 'SSL', username: '', password: '', toAddress: '' })
      } else if (nextType === 'BARK') {
        setDraftConfig({ pushUrl: '', deviceKey: '', serverUrl: 'https://api.day.app', group: '择栖求职', sound: '' })
      } else {
        setDraftConfig({})
      }
    }
    setModalFeedback(null)
  }

  const applySmtpPreset = (presetId: string) => {
    setDraftSmtpPreset(presetId)
    const p = SMTP_PRESETS.find((x) => x.id === presetId)
    if (!p) return
    setDraftConfig((prev) => ({
      ...prev,
      host: p.host || prev.host || '',
      port: p.port,
      security: p.security,
    }))
    if (!editingChannel && presetId !== 'custom') {
      setDraftName(`个人邮箱（${p.label}）`)
    }
  }

  const toggleDraftScope = (scope: EventScope) => {
    setDraftScopes((prev) => (prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope]))
  }

  const handleSaveChannel = async () => {
    if (modalSaving) return
    if (draftScopes.length === 0) {
      setModalFeedback({ success: false, text: '请至少开启 1 项接收事件' })
      return
    }
    try {
      setModalSaving(true)
      setModalFeedback(null)
      const payload = {
        name: draftName.trim(),
        channelType: draftType,
        enabled: editingChannel ? editingChannel.enabled : true,
        config: draftConfig,
        eventScopes: draftScopes,
        privacyMode: draftPrivacy,
      }
      const url = editingChannel
        ? `${API_BASE}/api/notifications/channels/${editingChannel.id}`
        : `${API_BASE}/api/notifications/channels`
      const res = await fetch(url, {
        method: editingChannel ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data.success) {
        setModalFeedback({ success: false, text: data.message || '保存通道失败' })
        return
      }
      closeChannelModal()
      setNotice({ success: true, text: data.message || '推送通道已保存' })
      await loadOverview()
    } catch {
      setModalFeedback({ success: false, text: '请求后端保存通道失败' })
    } finally {
      setModalSaving(false)
    }
  }

  const handleTestDraftInModal = async () => {
    if (modalTesting) return
    const requestId = ++modalTestRequestId.current
    try {
      setModalTesting(true)
      setModalFeedback(null)
      const res = await fetch(`${API_BASE}/api/notifications/channels/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channelId: editingChannel?.id ?? null,
          name: draftName.trim(),
          channelType: draftType,
          config: draftConfig,
          privacyMode: draftPrivacy,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (requestId !== modalTestRequestId.current) return
      const success = Boolean(res.ok && data.success)
      setModalFeedback({
        success,
        text: data.message || (res.ok ? '测试消息已发送，请查收' : '测试发送失败'),
        privacyText: success ? '测试消息已发送，请查收' : '测试发送失败',
      })
      if (editingChannel) {
        void loadOverview()
      }
    } catch {
      if (requestId === modalTestRequestId.current) {
        setModalFeedback({ success: false, text: '无法连接后端执行测试发送' })
      }
    } finally {
      if (requestId === modalTestRequestId.current) setModalTesting(false)
    }
  }

  const handleQuickTestChannel = async (ch: NotificationChannel) => {
    if (testingChannelId != null) return
    try {
      setTestingChannelId(ch.id)
      const res = await fetch(`${API_BASE}/api/notifications/channels/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channelId: ch.id }),
      })
      const data = await res.json().catch(() => ({}))
      const success = Boolean(res.ok && data.success)
      setNotice({
        success,
        text: `【${ch.name}】${data.message || (res.ok ? '测试发送成功' : '测试发送失败')}`,
        privacyText: success ? '测试发送成功' : '测试发送失败',
      })
      await loadOverview()
    } catch {
      setNotice({ success: false, text: `【${ch.name}】测试请求失败`, privacyText: '测试请求失败' })
    } finally {
      setTestingChannelId(null)
    }
  }

  const handleToggleChannel = async (ch: NotificationChannel, nextEnabled: boolean) => {
    if (togglingChannelId != null) return
    try {
      setTogglingChannelId(ch.id)
      const res = await fetch(`${API_BASE}/api/notifications/channels/${ch.id}/toggle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: nextEnabled }),
      })
      const data = await res.json().catch(() => ({}))
      if (res.ok && data.success) {
        await loadOverview()
      } else {
        setNotice({ success: false, text: data.message || '切换通道状态失败' })
      }
    } catch {
      setNotice({ success: false, text: '切换通道状态失败' })
    } finally {
      setTogglingChannelId(null)
    }
  }

  const handleDeleteChannel = (ch: NotificationChannel) => {
    if (deletingChannelId != null) return
    setDeleteChannelTarget(ch)
  }

  const confirmDeleteChannel = async () => {
    if (!deleteChannelTarget || deletingChannelId != null) return
    const ch = deleteChannelTarget
    try {
      setDeletingChannelId(ch.id)
      const res = await fetch(`${API_BASE}/api/notifications/channels/${ch.id}`, { method: 'DELETE' })
      const data = await res.json().catch(() => ({}))
      setDeleteChannelTarget(null)
      setNotice({
        success: Boolean(res.ok && data.success),
        text: data.message || (res.ok ? '通道已删除' : '删除失败'),
      })
      await loadOverview()
    } catch {
      setDeleteChannelTarget(null)
      setNotice({ success: false, text: '删除通道请求失败' })
    } finally {
      setDeletingChannelId(null)
    }
  }

  const handlePreviewDigest = async () => {
    try {
      setLoadingDigest(true)
      if (!await flushPendingPolicySave()) return
      const res = await fetch(`${API_BASE}/api/notifications/digest/preview`, { cache: 'no-store' })
      const data = await res.json().catch(() => ({}))
      if (res.ok && data.success && data.digest) {
        setDigestPreview(data.digest)
      } else {
        setNotice({ success: false, text: data.message || '加载今日简报预览失败' })
      }
    } catch {
      setNotice({ success: false, text: '请求简报预览失败' })
    } finally {
      setLoadingDigest(false)
    }
  }

  const handleSendDigestNow = async () => {
    if (sendingDigest) return
    try {
      setSendingDigest(true)
      if (!await flushPendingPolicySave()) return
      const res = await fetch(`${API_BASE}/api/notifications/digest/send-now`, { method: 'POST' })
      const data = await res.json().catch(() => ({}))
      setNotice({
        success: Boolean(res.ok && data.success),
        text: data.message || (res.ok ? '今日简报已发出' : '请先启用至少 1 个订阅「每日简报」的通道'),
      })
      await loadOverview()
    } catch {
      setNotice({ success: false, text: '触发发送简报失败' })
    } finally {
      setSendingDigest(false)
    }
  }

  const digestSlot1 = policy.digestTimes[0] || '18:00'
  const digestSlot2 = policy.digestTimes[1] || ''

  const setDigestSlot1 = (value: string) => {
    const clean = value.trim()
    if (!clean) return
    const second = latestPolicyRef.current.digestTimes[1]
    updatePolicy('digestTimes', second && second !== clean ? [clean, second] : [clean])
  }

  const setDigestSlot2 = (value: string) => {
    const clean = value.trim()
    const first = latestPolicyRef.current.digestTimes[0] || '18:00'
    updatePolicy('digestTimes', clean && clean !== first ? [first, clean] : [first])
  }

  const addSecondDigestSlot = () => {
    const suggested = digestSlot1 === '10:00' ? '18:00' : '10:00'
    setDigestSlot2(suggested)
  }

  const removeSecondDigestSlot = () => {
    setDigestSlot2('')
  }

  const secretPlaceholder = (field: string, fallback: string) => {
    if (editingChannel?.secretFieldsPresent?.[field]) {
      const mask = editingChannel.config?.[`${field}Mask`]
      return mask ? `已保存 (${String(mask)})，目标不变时留空` : '已保存，目标不变时留空'
    }
    return fallback
  }

  const activeSmtpPreset = SMTP_PRESETS.find((p) => p.id === draftSmtpPreset)

  const statusMeta = !policyReady
    ? { dot: 'bg-slate-400', text: loading ? '正在加载' : '加载失败', tone: 'bg-slate-100 dark:bg-white/10 text-muted-foreground' }
    : policy.enabled !== savedEnabled
    ? { dot: 'bg-amber-500/80', text: policy.enabled ? '开启待保存' : '静音待保存', tone: 'bg-slate-100 dark:bg-white/10 text-muted-foreground' }
    : !policy.enabled
    ? { dot: 'bg-slate-400', text: '已静音', tone: 'bg-slate-100 dark:bg-white/10 text-muted-foreground' }
    : enabledCount > 0
    ? { dot: 'bg-emerald-500', text: `运行中 · ${enabledCount} 个通道`, tone: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' }
    : { dot: 'bg-amber-500/80', text: '待绑定通道', tone: 'bg-slate-100 dark:bg-white/10 text-muted-foreground' }

  return (
    <div className="space-y-4 min-w-0">
      {/* 无框通透顶栏：左 图标 + 标题与运行态胶囊 | 右 悬浮白底全局推送开关胶囊 */}
      <FloatingTopBar
        left={
          <>
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary/12 dark:bg-primary/20 text-primary shadow-xs shrink-0">
              {!policyReady || policy.enabled ? <Bell className="h-5 w-5" /> : <BellOff className="h-5 w-5 text-muted-foreground" />}
            </div>
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <h1 className="text-[17px] font-bold tracking-tight text-slate-900 dark:text-slate-100 leading-tight whitespace-nowrap">
                消息推送
              </h1>
              <span className={`inline-flex items-center gap-1.5 rounded-full border border-[#d7e0ec]/80 dark:border-white/10 px-2.5 py-0.5 text-[11px] font-medium ${statusMeta.tone}`}>
                <span className={`h-1.5 w-1.5 rounded-full ${statusMeta.dot}`} />
                {statusMeta.text}
              </span>
            </div>
          </>
        }
        right={
          <label className="inline-flex h-9 items-center gap-2.5 rounded-full border border-[#d7e0ec]/90 dark:border-white/[0.12] bg-white/90 dark:bg-[#1a2232]/90 shadow-xs px-3.5 text-xs font-medium text-foreground/85 cursor-pointer select-none">
            <span>全局推送</span>
            <Switch
              size="sm"
              checked={policyReady && policy.enabled}
              disabled={!policyReady}
              onCheckedChange={(checked) => updatePolicy('enabled', checked, true)}
              aria-label="全局推送总开关"
            />
          </label>
        }
      />

      {/* 操作反馈轻提示 */}
      {notice && (
        <div
          className={`flex items-center justify-between gap-2 rounded-xl border px-3.5 py-2 text-xs ${
            notice.success
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300'
              : 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300'
          }`}
        >
          <span>{privacyMode && notice.privacyText ? notice.privacyText : notice.text}</span>
          <button type="button" onClick={() => setNotice(null)} className="opacity-70 hover:opacity-100" aria-label="关闭提示">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* 区块 1：接收通道（空态与已绑定态全页唯一入口） */}
      <section className="space-y-2 min-w-0">
        <div className="flex items-center justify-between gap-2 px-1">
          <div className="flex items-center gap-2">
            <h2 className="text-[13px] font-semibold text-foreground">接收通道</h2>
            {channels.length > 0 && (
              <span className="text-xs text-muted-foreground tabular-nums">
                {enabledCount} / {channels.length} 已启用
              </span>
            )}
          </div>
          {channels.length > 0 && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => openAddModal('EMAIL_SMTP')}
              className="h-7 px-2.5 text-xs"
            >
              <Plus className="mr-1 h-3.5 w-3.5" />
              添加通道
            </Button>
          )}
        </div>

        <Card className="min-w-0 overflow-hidden">
          {loading ? (
            <div role="status" className="py-8 text-center text-xs text-muted-foreground">正在加载推送配置...</div>
          ) : !policyReady ? (
            <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
              <span role="alert" className="text-xs text-muted-foreground">加载推送配置失败，请确认后端运行正常。</span>
              <Button type="button" size="sm" variant="outline" onClick={() => void loadOverview()}>
                重试加载
              </Button>
            </div>
          ) : channels.length === 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
              <div className="flex items-center gap-3 min-w-0">
                <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-slate-100 dark:bg-white/[0.06] text-muted-foreground">
                  <Send className="h-4 w-4" />
                </span>
                <div className="min-w-0">
                  <div className="text-[13px] font-medium text-foreground">暂未绑定接收通道</div>
                  <div className="text-xs text-muted-foreground mt-0.5">
                    支持个人邮箱、Bark、PushPlus、Server酱及企微 / 飞书 / 钉钉
                  </div>
                </div>
              </div>
              <Button
                type="button"
                size="sm"
                onClick={() => openAddModal('EMAIL_SMTP')}
                className="h-8 px-3.5 text-xs bg-primary hover:bg-primary/90 text-primary-foreground shrink-0"
              >
                <Plus className="mr-1 h-3.5 w-3.5" />
                添加通道
              </Button>
            </div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-white/[0.07]">
              {channels.map((ch) => (
                <div
                  key={ch.id}
                  className={`flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 transition-opacity ${
                    ch.enabled ? '' : 'opacity-60'
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary/10 dark:bg-primary/15 text-primary">
                      {renderChannelIcon(ch.channelType, 'h-4 w-4')}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-foreground truncate">{ch.name}</span>
                        <span className="text-[11px] text-muted-foreground shrink-0">{ch.channelTypeLabel}</span>
                        {ch.privacyMode === 'STEALTH' && (
                          <Tooltip content="在岗隐身脱敏：隐藏具体薪资与公司全称">
                            <span className="inline-flex items-center gap-0.5 rounded-full bg-amber-500/12 px-1.5 py-0.5 text-[10px] font-medium text-amber-800 dark:text-amber-300 shrink-0">
                              <Shield className="h-2.5 w-2.5" />
                              隐身
                            </span>
                          </Tooltip>
                        )}
                        {ch.lastTestStatus && (
                          <Tooltip
                            content={
                              privacyMode
                                ? ch.lastTestStatus === 'SENT'
                                  ? '最近一次测试成功'
                                  : '最近一次测试失败'
                                : `${ch.lastTestAt || ''} · ${ch.lastTestMessage || ''}`
                            }
                          >
                            <span
                              className={`inline-flex items-center gap-0.5 text-[11px] font-medium shrink-0 ${
                                ch.lastTestStatus === 'SENT'
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-rose-600 dark:text-rose-400'
                              }`}
                            >
                              {ch.lastTestStatus === 'SENT' ? (
                                <CheckCircle2 className="h-3 w-3" />
                              ) : (
                                <XCircle className="h-3 w-3" />
                              )}
                              {ch.lastTestStatus === 'SENT' ? '已验证' : '测试失败'}
                            </span>
                          </Tooltip>
                        )}
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                        <span className={`truncate max-w-[280px] ${privacyMode ? 'privacy-mask-strong' : ''}`}>
                          {channelConfigSummary(ch)}
                        </span>
                        <span className="opacity-40" aria-hidden="true">
                          ·
                        </span>
                        <span className="truncate">
                          {ch.eventScopes.map((s) => SCOPE_META[s]?.label || s).join(' / ')}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={testingChannelId === ch.id}
                      onClick={() => void handleQuickTestChannel(ch)}
                      className="h-7 px-2.5 text-xs"
                    >
                      <Send className="mr-1 h-3 w-3" />
                      {testingChannelId === ch.id ? '发送中' : '测试'}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => openEditModal(ch)}
                      aria-label={`编辑通道 ${ch.name}`}
                      className="h-7 w-7 p-0 text-muted-foreground hover:text-foreground"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={deletingChannelId === ch.id}
                      onClick={() => void handleDeleteChannel(ch)}
                      aria-label={`删除通道 ${ch.name}`}
                      className="h-7 w-7 p-0 text-muted-foreground hover:text-rose-600 hover:bg-rose-500/10"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                    <span className="mx-1.5 h-4 w-px bg-slate-200 dark:bg-white/10" aria-hidden="true" />
                    <Switch
                      size="sm"
                      checked={ch.enabled}
                      disabled={togglingChannelId === ch.id}
                      onCheckedChange={(checked) => void handleToggleChannel(ch, checked)}
                      aria-label={`启停通道 ${ch.name}`}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      </section>

      {/* 区块 2：提醒节奏（统一列表行 + 自动保存 + 低频项折叠） */}
      <section className="space-y-2 min-w-0">
        <div className="flex items-center justify-between gap-2 px-1">
          <div className="flex items-center gap-2">
            <h2 className="text-[13px] font-semibold text-foreground">提醒节奏</h2>
            {savedEnabled === false && !policy.enabled && (
              <span className="rounded-full bg-slate-100 dark:bg-white/10 px-2 py-0.5 text-[10.5px] text-muted-foreground">
                全局已静音
              </span>
            )}
          </div>
          <div role="status" className="flex flex-wrap items-center justify-end gap-1.5 text-xs min-h-[18px]">
            {saveState === 'saving' && (
              <span className="inline-flex items-center gap-1 text-muted-foreground">
                <Loader2 className="h-3 w-3 animate-spin" />
                保存中...
              </span>
            )}
            {saveState === 'saved' && (
              <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                <Check className="h-3 w-3" />
                已自动保存
              </span>
            )}
            {saveState === 'error' && (
              <>
                <span className="text-rose-600 dark:text-rose-400">{saveError}</span>
                <button
                  type="button"
                  onClick={() => void flushPendingPolicySave()}
                  className="text-rose-600 dark:text-rose-400 underline"
                >
                  重试保存
                </button>
              </>
            )}
          </div>
        </div>

        <Card className="min-w-0 overflow-hidden">
          <fieldset
            disabled={!policyReady}
            aria-label="提醒节奏"
            aria-busy={loading}
            className={`min-w-0 divide-y divide-slate-100 dark:divide-white/[0.07] transition-opacity ${policyReady && policy.enabled ? '' : 'opacity-60'}`}
          >
            {/* 行 1：高分即时推送 */}
            <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
              <div className="min-w-0">
                <div className="text-[13px] font-medium text-foreground">高分即时推送</div>
                <div className="text-xs text-muted-foreground mt-0.5">发现高匹配新岗时立刻通知</div>
              </div>
              <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                <Select
                  value={policy.instantMinGrade}
                  disabled={!policy.instantEnabled}
                  onChange={(e) =>
                    updatePolicy('instantMinGrade', e.target.value as NotificationPolicy['instantMinGrade'])
                  }
                  aria-label="高分即时触发门槛"
                  className="h-8 w-auto min-w-[116px] text-xs"
                >
                  <option value="S">仅 S 级</option>
                  <option value="A">S 级 + A 级</option>
                  <option value="CUSTOM">自定义分数</option>
                </Select>
                {policy.instantMinGrade === 'CUSTOM' && (
                  <div className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                    <Input
                      type="number"
                      min={40}
                      max={98}
                      value={policy.instantMinScore}
                      disabled={!policy.instantEnabled}
                      onChange={(e) =>
                        updatePolicy('instantMinScore', Math.max(40, Math.min(98, Number(e.target.value) || 80)))
                      }
                      aria-label="最低综合分"
                      className="h-8 w-16 px-2 text-xs tabular-nums text-center"
                    />
                    <span>分以上</span>
                  </div>
                )}
                <Switch
                  size="sm"
                  checked={policy.instantEnabled}
                  onCheckedChange={(checked) => updatePolicy('instantEnabled', checked)}
                  aria-label="开启高分即时推送"
                />
              </div>
            </div>

            {/* 行 2：每日定时简报 */}
            <div className="px-5 py-3.5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[13px] font-medium text-foreground">每日定时简报</div>
                  <div className="text-xs text-muted-foreground mt-0.5">按设定时刻汇总新岗、涨薪异动及沟通/投后待跟进提醒</div>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <Input
                    type="time"
                    value={digestSlot1}
                    disabled={!policy.digestEnabled}
                    onChange={(e) => setDigestSlot1(e.target.value)}
                    aria-label="简报发送时间"
                    className="h-8 w-[96px] text-xs tabular-nums"
                  />
                  {digestSlot2 ? (
                    <div className="inline-flex items-center gap-1">
                      <Input
                        type="time"
                        value={digestSlot2}
                        disabled={!policy.digestEnabled}
                        onChange={(e) => setDigestSlot2(e.target.value)}
                        aria-label="第二简报时间"
                        className="h-8 w-[96px] text-xs tabular-nums"
                      />
                      <button
                        type="button"
                        disabled={!policy.digestEnabled}
                        onClick={removeSecondDigestSlot}
                        aria-label="移除第二简报时段"
                        className="rounded-md p-1 text-muted-foreground hover:bg-slate-100 dark:hover:bg-white/10 hover:text-foreground disabled:opacity-40"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ) : (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={!policy.digestEnabled}
                      onClick={addSecondDigestSlot}
                      className="h-8 px-2 text-xs text-muted-foreground hover:text-foreground"
                    >
                      <Plus className="mr-0.5 h-3 w-3" />
                      添时段
                    </Button>
                  )}

                  <span className="hidden sm:block h-4 w-px bg-slate-200 dark:bg-white/10 mx-0.5" aria-hidden="true" />

                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={loadingDigest}
                    onClick={() => void handlePreviewDigest()}
                    className="h-8 px-2.5 text-xs text-muted-foreground hover:text-foreground"
                  >
                    <Eye className="mr-1 h-3.5 w-3.5" />
                    {loadingDigest ? '生成中' : '预览'}
                  </Button>
                  <Tooltip content={enabledCount === 0 ? '请先添加并启用至少 1 个通道' : '立即生成并发送当前简报'}>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={sendingDigest || enabledCount === 0}
                      onClick={() => void handleSendDigestNow()}
                      className="h-8 px-2.5 text-xs"
                    >
                      <Send className="mr-1 h-3 w-3" />
                      {sendingDigest ? '发送中' : '发送'}
                    </Button>
                  </Tooltip>

                  <Switch
                    size="sm"
                    checked={policy.digestEnabled}
                    onCheckedChange={(checked) => updatePolicy('digestEnabled', checked)}
                    aria-label="开启每日定时简报"
                  />
                </div>
              </div>

              {/* 按需展开的简报预览区 */}
              {digestPreview && (
                <div className="rounded-xl border border-primary/25 bg-primary/[0.04] dark:bg-primary/[0.08] p-3.5 space-y-2.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-foreground">今日简报预览</span>
                      <span className="rounded-full bg-white/90 dark:bg-white/10 px-2 py-0.5 text-[10.5px] text-muted-foreground tabular-nums">
                        新增 {digestPreview.newJobCount} 岗 · S/A {digestPreview.highScoreCount} 岗 · 异动 {digestPreview.changeCount} 条
                        {(digestPreview.replyOverdueCount ?? 0) > 0 ? ` · 待回复 ${digestPreview.replyOverdueCount}` : ''}
                        {(digestPreview.hrSilentCount ?? 0) > 0 ? ` · 对方沉默 ${digestPreview.hrSilentCount}` : ''}
                        {(digestPreview.trackerStaleCount ?? 0) > 0 ? ` · 投后停滞 ${digestPreview.trackerStaleCount}` : ''}
                        {digestPreview.unhealthyPlatformCount > 0 ? ` · 异常平台 ${digestPreview.unhealthyPlatformCount}` : ''}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <div className="inline-flex rounded-lg border border-slate-200 dark:border-white/15 bg-white dark:bg-[#171d29] p-0.5 text-[11px]">
                        <button
                          type="button"
                          onClick={() => setDigestPreviewMode('FULL')}
                          className={`rounded-md px-2 py-0.5 font-medium transition-colors ${
                            digestPreviewMode === 'FULL' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground'
                          }`}
                        >
                          完整版
                        </button>
                        <button
                          type="button"
                          onClick={() => setDigestPreviewMode('STEALTH')}
                          className={`rounded-md px-2 py-0.5 font-medium transition-colors ${
                            digestPreviewMode === 'STEALTH' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground'
                          }`}
                        >
                          隐身版
                        </button>
                      </div>
                      <button
                        type="button"
                        onClick={() => setDigestPreview(null)}
                        aria-label="关闭简报预览"
                        className="rounded-md p-1 text-muted-foreground hover:text-foreground"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                  <div className="font-semibold text-primary privacy-mask">
                    {digestPreviewMode === 'STEALTH' ? digestPreview.stealthTitle : digestPreview.title}
                  </div>
                  <pre
                    className={`max-h-56 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-slate-200/80 dark:border-white/10 bg-white dark:bg-[#171d29] p-3 text-xs leading-5 font-sans ${
                      digestPreviewMode === 'FULL' ? 'privacy-mask' : ''
                    }`}
                  >
                    {digestPreviewMode === 'STEALTH' ? digestPreview.stealthMarkdown : digestPreview.markdown}
                  </pre>
                </div>
              )}
            </div>

            {/* 行 3：夜间免打扰 */}
            <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
              <div className="min-w-0">
                <div className="text-[13px] font-medium text-foreground">夜间免打扰</div>
                <div className="text-xs text-muted-foreground mt-0.5">暂停即时推送与告警，不影响定时简报</div>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <Input
                  type="time"
                  value={policy.quietHoursStart}
                  disabled={!policy.quietHoursEnabled}
                  onChange={(e) => updatePolicy('quietHoursStart', e.target.value || '22:30')}
                  aria-label="免打扰开始时间"
                  className="h-8 w-[96px] text-xs tabular-nums"
                />
                <span className="text-xs text-muted-foreground">—</span>
                <Input
                  type="time"
                  value={policy.quietHoursEnd}
                  disabled={!policy.quietHoursEnabled}
                  onChange={(e) => updatePolicy('quietHoursEnd', e.target.value || '08:30')}
                  aria-label="免打扰结束时间"
                  className="h-8 w-[96px] text-xs tabular-nums"
                />
                <Switch
                  size="sm"
                  checked={policy.quietHoursEnabled}
                  onCheckedChange={(checked) => updatePolicy('quietHoursEnabled', checked)}
                  aria-label="开启夜间免打扰"
                />
              </div>
            </div>

            {/* 行 4：平台异常告警 */}
            <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
              <div className="min-w-0">
                <div className="text-[13px] font-medium text-foreground">平台异常告警</div>
                <div className="text-xs text-muted-foreground mt-0.5">登录失效或触发滑块暂停监控时提醒</div>
              </div>
              <Switch
                size="sm"
                checked={policy.alertEnabled}
                onCheckedChange={(checked) => updatePolicy('alertEnabled', checked)}
                aria-label="开启平台异常告警"
              />
            </div>

            {/* 行 5：高级防打扰细节（默认收起） */}
            <div>
              <button
                type="button"
                onClick={() => setShowAdvanced((v) => !v)}
                className="flex w-full items-center justify-between gap-3 bg-slate-50/55 dark:bg-white/[0.015] hover:bg-slate-50 dark:hover:bg-white/[0.03] px-5 py-3 text-left transition-colors"
              >
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  <SlidersHorizontal className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                  <span className="text-xs font-medium text-foreground">高级防打扰细节</span>
                  {policyReady && !showAdvanced && (
                    <span className="text-[11px] text-muted-foreground tabular-nums truncate">
                      单日上限 {policy.instantDailyMaxBatches} 批 · 冷却 {policy.alertCooldownMinutes} 分钟
                      {policy.digestSkipWhenEmpty ? ' · 不发空报' : ''}
                    </span>
                  )}
                </div>
                <ChevronDown
                  className={`h-4 w-4 text-muted-foreground shrink-0 transition-transform ${showAdvanced ? 'rotate-180' : ''}`}
                />
              </button>

              {showAdvanced && (
                <div className="divide-y divide-slate-100/90 dark:divide-white/[0.06] border-t border-slate-100 dark:border-white/[0.07] bg-slate-50/35 dark:bg-white/[0.01]">
                  <div className="flex items-center justify-between gap-3 px-5 py-3">
                    <div>
                      <div className="text-xs font-medium text-foreground">排除触发红线的岗位</div>
                      <div className="text-[11px] text-muted-foreground">命中评分一票否决项时不推送</div>
                    </div>
                    <Switch
                      size="sm"
                      checked={policy.instantExcludeVeto}
                      disabled={!policy.instantEnabled}
                      onCheckedChange={(checked) => updatePolicy('instantExcludeVeto', checked)}
                      aria-label="排除触发红线的岗位"
                    />
                  </div>

                  <div className="flex items-center justify-between gap-3 px-5 py-3">
                    <div>
                      <div className="text-xs font-medium text-foreground">AI 深度研判升档补推</div>
                      <div className="text-[11px] text-muted-foreground">初筛未达标但 AI 复评达标时同步推送</div>
                    </div>
                    <Switch
                      size="sm"
                      checked={policy.instantIncludeAiUpgrade}
                      disabled={!policy.instantEnabled}
                      onCheckedChange={(checked) => updatePolicy('instantIncludeAiUpgrade', checked)}
                      aria-label="AI 深度研判升档补推"
                    />
                  </div>

                  <div className="flex items-center justify-between gap-3 px-5 py-3">
                    <div>
                      <div className="text-xs font-medium text-foreground">无新内容时不发空简报</div>
                      <div className="text-[11px] text-muted-foreground">本时段无新增岗位、异动、待跟进提醒或异常时静默跳过</div>
                    </div>
                    <Switch
                      size="sm"
                      checked={policy.digestSkipWhenEmpty}
                      disabled={!policy.digestEnabled}
                      onCheckedChange={(checked) => updatePolicy('digestSkipWhenEmpty', checked)}
                      aria-label="无新内容时不发空简报"
                    />
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
                    <div>
                      <div className="text-xs font-medium text-foreground">简报汇总「待回复 / 对方沉默」沟通提醒</div>
                      <div className="text-[11px] text-muted-foreground">纯本地按沟通快照统计，隐身模式下仅输出条数</div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground shrink-0">
                      <span>待回超</span>
                      <Input
                        type="number"
                        min={1}
                        max={14}
                        value={policy.digestReplyOverdueDays}
                        disabled={!policy.digestEnabled || !policy.digestIncludeCommReminders}
                        onChange={(e) =>
                          updatePolicy('digestReplyOverdueDays', Math.max(1, Math.min(14, Number(e.target.value) || 2)))
                        }
                        aria-label="待我回复超时天数"
                        className="h-7 w-14 px-2 text-xs tabular-nums text-center"
                      />
                      <span>天 · 沉默超</span>
                      <Input
                        type="number"
                        min={1}
                        max={30}
                        value={policy.digestHrSilentDays}
                        disabled={!policy.digestEnabled || !policy.digestIncludeCommReminders}
                        onChange={(e) =>
                          updatePolicy('digestHrSilentDays', Math.max(1, Math.min(30, Number(e.target.value) || 3)))
                        }
                        aria-label="对方沉默提醒天数"
                        className="h-7 w-14 px-2 text-xs tabular-nums text-center"
                      />
                      <span>天</span>
                      <Switch
                        size="sm"
                        checked={policy.digestIncludeCommReminders}
                        disabled={!policy.digestEnabled}
                        onCheckedChange={(checked) => updatePolicy('digestIncludeCommReminders', checked)}
                        aria-label="简报包含沟通沉默提醒"
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
                    <div>
                      <div className="text-xs font-medium text-foreground">简报汇总「投后停滞 / 计划到期」提醒</div>
                      <div className="text-[11px] text-muted-foreground">提醒久未推进的投递/面试阶段以及已到期的下一步计划</div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground shrink-0">
                      <span>停滞超</span>
                      <Input
                        type="number"
                        min={1}
                        max={30}
                        value={policy.digestTrackerStaleDays}
                        disabled={!policy.digestEnabled || !policy.digestIncludeTrackerStale}
                        onChange={(e) =>
                          updatePolicy('digestTrackerStaleDays', Math.max(1, Math.min(30, Number(e.target.value) || 5)))
                        }
                        aria-label="投后阶段停滞天数"
                        className="h-7 w-14 px-2 text-xs tabular-nums text-center"
                      />
                      <span>天</span>
                      <Switch
                        size="sm"
                        checked={policy.digestIncludeTrackerStale}
                        disabled={!policy.digestEnabled}
                        onCheckedChange={(checked) => updatePolicy('digestIncludeTrackerStale', checked)}
                        aria-label="简报包含投后停滞提醒"
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
                    <div>
                      <div className="text-xs font-medium text-foreground">即时推送单日上限</div>
                      <div className="text-[11px] text-muted-foreground">同轮多岗自动合并，超限后转入每日简报</div>
                    </div>
                    <div className="inline-flex items-center gap-1.5 text-xs text-muted-foreground shrink-0">
                      <Input
                        type="number"
                        min={1}
                        max={50}
                        value={policy.instantDailyMaxBatches}
                        disabled={!policy.instantEnabled}
                        onChange={(e) =>
                          updatePolicy('instantDailyMaxBatches', Math.max(1, Math.min(50, Number(e.target.value) || 5)))
                        }
                        aria-label="即时推送单日上限"
                        className="h-7 w-16 px-2 text-xs tabular-nums text-center"
                      />
                      <span>批 / 天</span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
                    <div>
                      <div className="text-xs font-medium text-foreground">同平台告警冷却</div>
                      <div className="text-[11px] text-muted-foreground">冷却期内同一平台不重复发送异常提醒</div>
                    </div>
                    <div className="inline-flex items-center gap-1.5 text-xs text-muted-foreground shrink-0">
                      <Input
                        type="number"
                        min={5}
                        max={720}
                        value={policy.alertCooldownMinutes}
                        disabled={!policy.alertEnabled}
                        onChange={(e) =>
                          updatePolicy('alertCooldownMinutes', Math.max(5, Math.min(720, Number(e.target.value) || 60)))
                        }
                        aria-label="同平台告警冷却分钟"
                        className="h-7 w-16 px-2 text-xs tabular-nums text-center"
                      />
                      <span>分钟</span>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </fieldset>
        </Card>
      </section>

      {/* 区块 3：最近推送记录（默认收起） */}
      <Card className="min-w-0 overflow-hidden">
        <div className="flex items-center justify-between gap-2 px-5 py-3">
          <button
            type="button"
            onClick={() => setShowLogs((v) => !v)}
            className="flex flex-1 items-center gap-2 text-left"
          >
            <span className="text-[13px] font-semibold text-foreground">最近推送记录</span>
            <span className="rounded-full bg-slate-100 dark:bg-white/10 px-2 py-0.5 text-[11px] text-muted-foreground tabular-nums">
              {logs.length} 条
            </span>
            <ChevronDown
              className={`ml-auto h-4 w-4 text-muted-foreground transition-transform ${showLogs ? 'rotate-180' : ''}`}
            />
          </button>
          {showLogs && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => void loadOverview()}
              aria-label="刷新推送记录"
              className="h-7 w-7 p-0 text-muted-foreground hover:text-foreground"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </Button>
          )}
        </div>

        {showLogs && (
          <div className="border-t border-slate-100 dark:border-white/[0.07]">
            {logs.length === 0 ? (
              <div className="py-6 text-center text-xs text-muted-foreground">暂无推送历史记录</div>
            ) : (
              <div className="max-h-64 overflow-y-auto divide-y divide-slate-100 dark:divide-white/[0.07]">
                {logs.map((item) => (
                  <div key={item.id} className="px-5 py-2.5 text-xs flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`rounded px-1.5 py-0.2 text-[10px] font-semibold ${
                            item.status === 'SENT'
                              ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                              : item.status === 'FAILED'
                              ? 'bg-rose-500/12 text-rose-700 dark:text-rose-300'
                              : 'bg-slate-200/80 dark:bg-white/10 text-muted-foreground'
                          }`}
                        >
                          {item.status === 'SENT' ? '已发送' : item.status === 'FAILED' ? '失败' : '已跳过'}
                        </span>
                        <span className="rounded bg-slate-100 dark:bg-white/10 px-1.5 py-0.2 text-[10px] text-muted-foreground">
                          {EVENT_TYPE_LABEL[item.eventType] || item.eventType}
                        </span>
                        <span className="font-medium text-foreground truncate privacy-mask">{item.channelName || '-'}</span>
                        {item.title && <span className="text-muted-foreground truncate privacy-mask">· {item.title}</span>}
                      </div>
                      {item.errorMessage && (
                        <div className="text-[11px] text-rose-600 dark:text-rose-400 break-all privacy-mask">{item.errorMessage}</div>
                      )}
                      {!item.errorMessage && item.summary && (
                        <div className="text-[11px] text-muted-foreground truncate privacy-mask">{item.summary}</div>
                      )}
                    </div>
                    <span className="text-[10.5px] text-muted-foreground tabular-nums shrink-0">{item.createdAt}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </Card>

      {/* 弹窗：新增 / 编辑通道 */}
      {modalOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed inset-0 z-[9990] flex items-center justify-center bg-slate-950/45 dark:bg-black/65 backdrop-blur-[2px] p-4 animate-in fade-in duration-150"
            role="dialog"
            aria-modal="true"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget && !modalSaving) closeChannelModal()
            }}
          >
            <div className="celadon-corners w-full max-w-2xl max-h-[90vh] flex flex-col rounded-2xl border border-[#d7e0ec] dark:border-white/[0.12] bg-white dark:bg-[#171d29] shadow-2xl overflow-hidden animate-in zoom-in-95 duration-150">
              <div className="flex items-center justify-between gap-2 border-b border-slate-200/80 dark:border-white/10 px-5 py-3.5 shrink-0">
                <div className="text-sm font-semibold text-foreground">
                  {editingChannel ? `编辑通道 · ${editingChannel.name}` : '添加推送通道'}
                </div>
                <button
                  type="button"
                  onClick={closeChannelModal}
                  aria-label="关闭弹窗"
                  className="rounded-md p-1 text-muted-foreground hover:bg-slate-100 dark:hover:bg-white/10 hover:text-foreground"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4 text-xs">
                {/* 通道类型选择（仅新增时可切换） */}
                {!editingChannel && (
                  <div className="space-y-2">
                    <Label className="text-xs font-semibold">通道类型</Label>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      {CHANNEL_TYPES.map((m) => {
                        const selected = draftType === m.type
                        return (
                          <button
                            key={m.type}
                            type="button"
                            onClick={() => handleSelectChannelType(m.type)}
                            className={`rounded-xl border px-3 py-2 text-left transition-all ${
                              selected
                                ? 'border-primary bg-primary/10 text-primary font-semibold'
                                : 'border-slate-200 dark:border-white/12 bg-white dark:bg-[#171d29] text-foreground hover:border-primary/45'
                            }`}
                          >
                            <div className="flex items-center gap-1.5 text-xs">
                              {renderChannelIcon(m.type, 'h-3.5 w-3.5 shrink-0 text-primary')}
                              <span className="truncate">{m.shortLabel}</span>
                            </div>
                          </button>
                        )
                      })}
                    </div>
                  </div>
                )}

                {/* 通道自定义名称 */}
                <div className="space-y-1.5">
                  <Label htmlFor="channel-name" className="text-xs">
                    通道名称
                  </Label>
                  <Input
                    id="channel-name"
                    value={draftName}
                    onChange={(e) => setDraftName(e.target.value)}
                    placeholder="如：我的 QQ 简报邮箱 / iPhone Bark"
                    className="h-9 text-xs"
                  />
                </div>

                {/* 按类型渲染专属配置表单 */}
                {draftType === 'EMAIL_SMTP' && (
                  <div className="space-y-3 rounded-xl border border-slate-200/80 dark:border-white/10 bg-slate-50/55 dark:bg-white/[0.02] p-3.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] font-medium text-muted-foreground mr-1">邮箱预设：</span>
                      {SMTP_PRESETS.map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => applySmtpPreset(p.id)}
                          className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium border transition-colors ${
                            draftSmtpPreset === p.id
                              ? 'border-primary bg-primary text-primary-foreground'
                              : 'border-slate-200 dark:border-white/15 bg-white dark:bg-[#171d29] text-foreground hover:border-primary/45'
                          }`}
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>
                    {activeSmtpPreset && (
                      <p className="text-[11px] text-muted-foreground leading-relaxed">{activeSmtpPreset.tip}</p>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                      <div className="sm:col-span-2 space-y-1">
                        <Label className="text-[11px]">SMTP 服务器</Label>
                        <Input
                          value={draftConfig.host || ''}
                          onChange={(e) => setDraftConfig((prev) => ({ ...prev, host: e.target.value }))}
                          placeholder="smtp.qq.com"
                          className="h-8 text-xs"
                        />
                      </div>
                      <div className="grid grid-cols-2 gap-1.5">
                        <div className="space-y-1">
                          <Label className="text-[11px]">端口</Label>
                          <Input
                            value={draftConfig.port || '465'}
                            onChange={(e) => setDraftConfig((prev) => ({ ...prev, port: e.target.value }))}
                            className="h-8 text-xs tabular-nums"
                          />
                        </div>
                        <div className="space-y-1">
                          <Label className="text-[11px]">加密</Label>
                          <Select
                            value={draftConfig.security || 'SSL'}
                            onChange={(e) => setDraftConfig((prev) => ({ ...prev, security: e.target.value }))}
                            className="h-8 text-xs"
                          >
                            <option value="SSL">SSL</option>
                            <option value="STARTTLS">STARTTLS</option>
                            <option value="NONE">无</option>
                          </Select>
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div className="space-y-1">
                        <Label className="text-[11px]">发件邮箱账号</Label>
                        <Input
                          value={draftConfig.username || ''}
                          onChange={(e) => setDraftConfig((prev) => ({ ...prev, username: e.target.value }))}
                          placeholder="123456@qq.com"
                          className={`h-8 text-xs ${privacyMode ? 'secret-mask' : ''}`}
                        />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-[11px]">授权码 / 应用专用密码</Label>
                        <Input
                          type="text"
                          autoComplete="off"
                          value={draftConfig.password || ''}
                          onChange={(e) => setDraftConfig((prev) => ({ ...prev, password: e.target.value }))}
                          placeholder={secretPlaceholder('password', '粘贴 16 位邮箱授权码')}
                          className="h-8 text-xs secret-mask"
                        />
                      </div>
                    </div>

                    <div className="space-y-1">
                      <Label className="text-[11px]">收件邮箱（留空默认发给自己）</Label>
                      <Input
                        value={draftConfig.toAddress || ''}
                        onChange={(e) => setDraftConfig((prev) => ({ ...prev, toAddress: e.target.value }))}
                        placeholder="留空默认与发件邮箱相同，多个用逗号分隔"
                        className={`h-8 text-xs ${privacyMode ? 'secret-mask' : ''}`}
                      />
                    </div>
                  </div>
                )}

                {draftType === 'BARK' && (
                  <div className="space-y-2.5 rounded-xl border border-slate-200/80 dark:border-white/10 bg-slate-50/55 dark:bg-white/[0.02] p-3.5">
                    <div className="space-y-1">
                      <Label className="text-[11px]">Bark 推送地址</Label>
                      <Input
                        type="text"
                        autoComplete="off"
                        value={draftConfig.pushUrl || ''}
                        onChange={(e) => setDraftConfig((prev) => ({ ...prev, pushUrl: e.target.value }))}
                        placeholder={secretPlaceholder('pushUrl', 'https://api.day.app/你的DeviceKey')}
                        className="h-8 text-xs secret-mask"
                      />
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div className="space-y-1">
                        <Label className="text-[11px]">通知分组（可选）</Label>
                        <Input
                          value={draftConfig.group || ''}
                          onChange={(e) => setDraftConfig((prev) => ({ ...prev, group: e.target.value }))}
                          placeholder="择栖求职"
                          className="h-8 text-xs"
                        />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-[11px]">提示铃声（可选）</Label>
                        <Input
                          value={draftConfig.sound || ''}
                          onChange={(e) => setDraftConfig((prev) => ({ ...prev, sound: e.target.value }))}
                          placeholder="如 minuet / bell"
                          className="h-8 text-xs"
                        />
                      </div>
                    </div>
                  </div>
                )}

                {draftType === 'PUSHPLUS' && (
                  <div className="space-y-2.5 rounded-xl border border-slate-200/80 dark:border-white/10 bg-slate-50/55 dark:bg-white/[0.02] p-3.5">
                    <div className="space-y-1">
                      <Label className="text-[11px]">PushPlus Token</Label>
                      <Input
                        type="text"
                        autoComplete="off"
                        value={draftConfig.token || ''}
                        onChange={(e) => setDraftConfig((prev) => ({ ...prev, token: e.target.value }))}
                        placeholder={secretPlaceholder('token', '粘贴 pushplus.plus 获取的 Token')}
                        className="h-8 text-xs secret-mask"
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-[11px]">群组编码 topic（可选）</Label>
                      <Input
                        value={draftConfig.topic || ''}
                        onChange={(e) => setDraftConfig((prev) => ({ ...prev, topic: e.target.value }))}
                        placeholder="个人使用留空即可"
                        className="h-8 text-xs"
                      />
                    </div>
                  </div>
                )}

                {draftType === 'SERVERCHAN' && (
                  <div className="space-y-1.5 rounded-xl border border-slate-200/80 dark:border-white/10 bg-slate-50/55 dark:bg-white/[0.02] p-3.5">
                    <Label className="text-[11px]">Server酱 SendKey</Label>
                    <Input
                      type="text"
                      autoComplete="off"
                      value={draftConfig.sendKey || ''}
                      onChange={(e) => setDraftConfig((prev) => ({ ...prev, sendKey: e.target.value }))}
                      placeholder={secretPlaceholder('sendKey', '粘贴 SCT...（Turbo）或 sctp...（Server酱³）')}
                      className="h-8 text-xs secret-mask"
                    />
                  </div>
                )}

                {draftType === 'WECOM' && (
                  <div className="space-y-1.5 rounded-xl border border-slate-200/80 dark:border-white/10 bg-slate-50/55 dark:bg-white/[0.02] p-3.5">
                    <Label className="text-[11px]">企业微信机器人 Webhook URL</Label>
                    <Input
                      type="text"
                      autoComplete="off"
                      value={draftConfig.webhookUrl || ''}
                      onChange={(e) => setDraftConfig((prev) => ({ ...prev, webhookUrl: e.target.value }))}
                      placeholder={secretPlaceholder('webhookUrl', 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...')}
                      className="h-8 text-xs secret-mask"
                    />
                  </div>
                )}

                {draftType === 'FEISHU' && (
                  <div className="space-y-2.5 rounded-xl border border-slate-200/80 dark:border-white/10 bg-slate-50/55 dark:bg-white/[0.02] p-3.5">
                    <div className="space-y-1">
                      <Label className="text-[11px]">接入方式</Label>
                      <Select
                        value={draftConfig.mode || 'webhook'}
                        onChange={(e) => setDraftConfig((prev) => ({ ...prev, mode: e.target.value }))}
                        className="h-8 text-xs"
                      >
                        <option value="webhook">自定义群机器人（Webhook）</option>
                        <option value="app">企业自建应用（App ID / Secret）</option>
                      </Select>
                    </div>

                    {(draftConfig.mode || 'webhook') === 'app' ? (
                      <>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                          <div className="space-y-1">
                            <Label className="text-[11px]">App ID</Label>
                            <Input
                              value={draftConfig.appId || ''}
                              onChange={(e) => setDraftConfig((prev) => ({ ...prev, appId: e.target.value }))}
                              placeholder="cli_..."
                              className="h-8 text-xs"
                            />
                          </div>
                          <div className="space-y-1">
                            <Label className="text-[11px]">App Secret</Label>
                            <Input
                              type="text"
                              autoComplete="off"
                              value={draftConfig.appSecret || ''}
                              onChange={(e) => setDraftConfig((prev) => ({ ...prev, appSecret: e.target.value }))}
                              placeholder={secretPlaceholder('appSecret', '飞书应用凭证')}
                              className="h-8 text-xs secret-mask"
                            />
                          </div>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                          <div className="space-y-1">
                            <Label className="text-[11px]">接收 ID 类型</Label>
                            <Select
                              value={draftConfig.receiveIdType || 'open_id'}
                              onChange={(e) => setDraftConfig((prev) => ({ ...prev, receiveIdType: e.target.value }))}
                              className="h-8 text-xs"
                            >
                              <option value="open_id">open_id</option>
                              <option value="user_id">user_id</option>
                              <option value="union_id">union_id</option>
                              <option value="chat_id">chat_id</option>
                            </Select>
                          </div>
                          <div className="sm:col-span-2 space-y-1">
                            <Label className="text-[11px]">接收 ID</Label>
                            <Input
                              value={draftConfig.receiveId || ''}
                              onChange={(e) => setDraftConfig((prev) => ({ ...prev, receiveId: e.target.value }))}
                              placeholder="open_id / chat_id"
                              className="h-8 text-xs"
                            />
                          </div>
                        </div>
                        <p className="text-[11px] text-muted-foreground leading-relaxed">
                          企业应用需具备 im:message:send_as_bot 权限；单聊请填你的 open_id，群聊请填 chat_id。
                        </p>
                      </>
                    ) : (
                      <>
                        <div className="space-y-1">
                          <Label className="text-[11px]">飞书机器人 Webhook URL</Label>
                          <Input
                            type="text"
                            autoComplete="off"
                            value={draftConfig.webhookUrl || ''}
                            onChange={(e) => setDraftConfig((prev) => ({ ...prev, webhookUrl: e.target.value }))}
                            placeholder={secretPlaceholder('webhookUrl', 'https://open.feishu.cn/open-apis/bot/v2/hook/...')}
                            className="h-8 text-xs secret-mask"
                          />
                        </div>
                        <div className="space-y-1">
                          <Label className="text-[11px]">签名校验密钥 Secret（可选）</Label>
                          <Input
                            type="text"
                            autoComplete="off"
                            value={draftConfig.secret || ''}
                            onChange={(e) => setDraftConfig((prev) => ({ ...prev, secret: e.target.value }))}
                            placeholder={secretPlaceholder('secret', '开启签名校验时填写')}
                            className="h-8 text-xs secret-mask"
                          />
                        </div>
                      </>
                    )}
                  </div>
                )}

                {draftType === 'DINGTALK' && (
                  <div className="space-y-2.5 rounded-xl border border-slate-200/80 dark:border-white/10 bg-slate-50/55 dark:bg-white/[0.02] p-3.5">
                    <div className="space-y-1">
                      <Label className="text-[11px]">钉钉机器人 Webhook URL</Label>
                      <Input
                        type="text"
                        autoComplete="off"
                        value={draftConfig.webhookUrl || ''}
                        onChange={(e) => setDraftConfig((prev) => ({ ...prev, webhookUrl: e.target.value }))}
                        placeholder={secretPlaceholder('webhookUrl', 'https://oapi.dingtalk.com/robot/send?access_token=...')}
                        className="h-8 text-xs secret-mask"
                      />
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div className="space-y-1">
                        <Label className="text-[11px]">加签密钥 Secret（可选）</Label>
                        <Input
                          type="text"
                          autoComplete="off"
                          value={draftConfig.secret || ''}
                          onChange={(e) => setDraftConfig((prev) => ({ ...prev, secret: e.target.value }))}
                          placeholder={secretPlaceholder('secret', 'SEC...')}
                          className="h-8 text-xs secret-mask"
                        />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-[11px]">安全关键词（可选）</Label>
                        <Input
                          value={draftConfig.keyword || ''}
                          onChange={(e) => setDraftConfig((prev) => ({ ...prev, keyword: e.target.value }))}
                          placeholder="如 择栖"
                          className="h-8 text-xs"
                        />
                      </div>
                    </div>
                  </div>
                )}

                {draftType === 'WEBHOOK' && (
                  <div className="space-y-2.5 rounded-xl border border-slate-200/80 dark:border-white/10 bg-slate-50/55 dark:bg-white/[0.02] p-3.5">
                    <div className="space-y-1">
                      <Label className="text-[11px]">Webhook URL（接收 JSON POST）</Label>
                      <Input
                        type="text"
                        autoComplete="off"
                        value={draftConfig.webhookUrl || ''}
                        onChange={(e) => setDraftConfig((prev) => ({ ...prev, webhookUrl: e.target.value }))}
                        placeholder={secretPlaceholder('webhookUrl', 'https://your-service.example.com/notify')}
                        className="h-8 text-xs secret-mask"
                      />
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div className="space-y-1">
                        <Label className="text-[11px]">鉴权请求头（可选）</Label>
                        <Input
                          value={draftConfig.authHeader || ''}
                          onChange={(e) => setDraftConfig((prev) => ({ ...prev, authHeader: e.target.value }))}
                          placeholder="默认 Authorization"
                          className="h-8 text-xs"
                        />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-[11px]">鉴权 Token（可选）</Label>
                        <Input
                          type="text"
                          autoComplete="off"
                          value={draftConfig.authToken || ''}
                          onChange={(e) => setDraftConfig((prev) => ({ ...prev, authToken: e.target.value }))}
                          placeholder={secretPlaceholder('authToken', '留空则不附带鉴权头')}
                          className="h-8 text-xs secret-mask"
                        />
                      </div>
                    </div>
                  </div>
                )}

                {/* 订阅事件与在岗隐私脱敏（统一使用 Switch） */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="rounded-xl border border-slate-200/80 dark:border-white/10 divide-y divide-slate-100 dark:divide-white/[0.07]">
                    {(['INSTANT_HIGH_SCORE', 'DAILY_DIGEST', 'SYSTEM_ALERT'] as EventScope[]).map((sc) => (
                      <div key={sc} className="flex items-center justify-between gap-2 px-3 py-2.5">
                        <div className="min-w-0">
                          <div className="font-medium text-foreground">{SCOPE_META[sc].label}</div>
                          <div className="text-[11px] text-muted-foreground">{SCOPE_META[sc].desc}</div>
                        </div>
                        <Switch
                          size="sm"
                          checked={draftScopes.includes(sc)}
                          onCheckedChange={() => toggleDraftScope(sc)}
                          aria-label={`订阅${SCOPE_META[sc].label}`}
                        />
                      </div>
                    ))}
                  </div>

                  <div className="flex flex-col justify-between rounded-xl border border-slate-200/80 dark:border-white/10 p-3.5 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-foreground inline-flex items-center gap-1.5">
                        {draftPrivacy === 'STEALTH' ? (
                          <EyeOff className="h-3.5 w-3.5 text-amber-600" />
                        ) : (
                          <Shield className="h-3.5 w-3.5 text-primary" />
                        )}
                        在岗隐身脱敏
                      </span>
                      <Switch
                        size="sm"
                        checked={draftPrivacy === 'STEALTH'}
                        onCheckedChange={(checked) => setDraftPrivacy(checked ? 'STEALTH' : 'FULL')}
                        aria-label="在岗隐身脱敏开关"
                      />
                    </div>
                    <p className="text-[11px] text-muted-foreground leading-relaxed">
                      开启后推送标题使用中性词，隐藏公司全称、薪资数字与岗位直链，锁屏或工位弹窗不暴露求职状态。
                    </p>
                  </div>
                </div>

                {modalFeedback && (
                  <div
                    className={`rounded-lg border px-3 py-2 text-xs ${
                      modalFeedback.success
                        ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300'
                        : 'border-rose-500/35 bg-rose-500/10 text-rose-700 dark:text-rose-300'
                    }`}
                  >
                    {privacyMode && modalFeedback.privacyText ? modalFeedback.privacyText : modalFeedback.text}
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/80 dark:border-white/10 px-5 py-3 shrink-0 bg-slate-50/50 dark:bg-white/[0.02]">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={modalTesting || modalSaving}
                  onClick={() => void handleTestDraftInModal()}
                  className="h-8 text-xs"
                >
                  <Send className="mr-1.5 h-3.5 w-3.5" />
                  {modalTesting ? '测试发送中...' : '发送测试'}
                </Button>
                <div className="flex items-center gap-2">
                  <Button type="button" size="sm" variant="ghost" onClick={closeChannelModal} className="h-8 text-xs">
                    取消
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    disabled={modalSaving}
                    onClick={() => void handleSaveChannel()}
                    className="h-8 px-4 text-xs bg-primary hover:bg-primary/90 text-primary-foreground"
                  >
                    {modalSaving ? '保存中...' : '保存通道'}
                  </Button>
                </div>
              </div>
            </div>
          </div>,
          document.body
        )}

      <ConfirmDialog
        open={Boolean(deleteChannelTarget)}
        onClose={() => setDeleteChannelTarget(null)}
        onConfirm={confirmDeleteChannel}
        tone="danger"
        title={deleteChannelTarget ? `删除通道「${deleteChannelTarget.name}」？` : ''}
        subtitle={deleteChannelTarget?.channelTypeLabel}
        privacyMaskTitle
        description="将清空该通道配置与密钥，并停止接收推送。"
        confirmLabel="确认删除"
        loading={deletingChannelId != null}
        loadingLabel="删除中..."
      />
    </div>
  )
}
