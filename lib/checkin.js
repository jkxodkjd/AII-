// local-gateway / lib/checkin.js
// 签到引擎：查询 / 状态 / 手动签到 / 自动签到。
// 照 All In CheckinCenter 的精髓：按账号 UTC+8 当日围栏、先落 running 再领、结果未知当天不重发、每 30 分钟自动扫一次。

import { createHash } from 'node:crypto'
import { loadCheckin, saveCheckin, listAccounts } from './checkin-accounts.js'
import { ADAPTERS, PROVIDER_NAMES, eligible } from './checkin-adapters.js'

const AUTO_INTERVAL_MS = 30 * 60 * 1000
const active = new Set()
let batchRunning = false
let timer = null
let lastAuto = 0

function nowMs() {
  return Date.now()
}
function dayStr(ms) {
  const d = new Date(ms + 8 * 3600 * 1000) // UTC+8
  return d.toISOString().slice(0, 10)
}
function nextDayMs(ms) {
  // 下一个 UTC+8 零点
  const shifted = ms + 8 * 3600 * 1000
  const dayStart = Math.floor(shifted / 86400000) * 86400000 + 86400000
  return dayStart - 8 * 3600 * 1000
}
function fp(a) {
  return createHash('sha256').update(String(a.id || '') + '\n' + String(a.type || '') + '\n' + String(a.access || a.token || a.jwt || '')).digest('hex').slice(0, 16)
}
function key(provider, id) {
  return provider + ':' + id
}
function accountOf(provider, id) {
  const d = loadCheckin()
  const list = (d.accounts && d.accounts[provider]) || []
  return list.find((x) => String(x.id) === String(id)) || null
}
function recordOf(provider, id) {
  const d = loadCheckin()
  return (d.records && d.records[key(provider, id)]) || null
}
function putRecord(provider, id, rec) {
  const d = loadCheckin()
  const records = { ...d.records, [key(provider, id)]: rec }
  saveCheckin({ records })
}
function confirmed(r) {
  return r && r.verified === true && ['done', 'claimed', 'refreshed'].includes(r.outcome)
}

/** 账号 → 展示行（含已存签到结果）。 */
export function snapshot() {
  const d = loadCheckin()
  const provSettings = (d.settings && d.settings.providers) || {}
  const autoEnabled = !!(d.settings && d.settings.autoEnabled !== false)
  const rows = []
  let supported = 0
  let completed = 0
  for (const acc of listAccounts()) {
    const a = accountOf(acc.provider, acc.accountId)
    const supported_ = !!ADAPTERS[acc.provider] && eligible(acc.provider, a) && acc.enabled
    const rec = recordOf(acc.provider, acc.accountId)
    let outcome = 'idle'
    if (rec && rec.fingerprint === fp(a)) outcome = rec.outcome || 'unknown'
    if (supported_) supported++
    if (confirmed(rec) && rec.fingerprint === fp(a)) completed++
    rows.push({
      provider: acc.provider,
      providerName: PROVIDER_NAMES[acc.provider] || acc.provider,
      accountId: acc.accountId,
      name: acc.name,
      supported: supported_,
      autoEnabled: supported_ && (provSettings[acc.provider] !== false),
      outcome,
      message: (rec && rec.fingerprint === fp(a) && rec.message) || messageFor(outcome, supported_, acc.provider),
      verified: !!(rec && rec.verified && rec.fingerprint === fp(a)),
      credit: rec && rec.credit,
      streak: rec && rec.streak,
      at: rec && rec.at,
      nextAt: rec && rec.nextAt,
      day: rec && rec.day,
    })
  }
  return {
    ok: true,
    autoEnabled,
    running: batchRunning,
    timezone: 'UTC+8',
    day: dayStr(nowMs()),
    lastAuto,
    supported,
    completed,
    pending: Math.max(0, supported - completed),
    accounts: rows,
  }
}
function messageFor(outcome, supported, provider) {
  if (!ADAPTERS[provider]) return '该供应商暂未接入签到'
  if (!supported) return '此账号凭据不支持签到'
  return (
    {
      done: '今日已签到',
      claimed: '签到成功',
      inactive: '签到活动未开放',
      ineligible: '不具备领取资格',
      auth_required: '登录失效，请重新登录',
      failed: '查询失败，稍后重试',
      not_checked: '今日尚未签到',
      pending: '待在线联调',
      unknown: '结果待确认，今天不重复领取',
      idle: '等待签到',
    }[outcome] || '等待签到'
  )
}
function normalize(provider, raw, a) {
  const r = raw || {}
  let outcome = String(r.outcome || 'unknown')
  if (outcome === 'already') outcome = 'done'
  const out = {
    outcome,
    verified: r.verified === true,
    message: String(r.message || messageFor(outcome, true, provider)).slice(0, 240),
  }
  if (typeof r.credit === 'number') out.credit = r.credit
  if (typeof r.streak === 'number') out.streak = r.streak
  return out
}

/** 查询（只读，不领取）。 */
export async function query(provider, id) {
  const a = accountOf(provider, id)
  if (!a || !ADAPTERS[provider] || !eligible(provider, a)) return { ok: false, outcome: 'ineligible', message: '账号不可用或不支持签到' }
  let raw
  try {
    raw = await ADAPTERS[provider].status(a)
  } catch (e) {
    raw = { ok: false, outcome: 'failed', message: String(e?.message || e) }
  }
  const r = normalize(provider, raw, a)
  const rec = { ...recordOf(provider, id), ...r, day: dayStr(nowMs()), at: nowMs(), fingerprint: fp(a), nextAt: nextDayMs(nowMs()), query: true }
  putRecord(provider, id, rec)
  return { ok: true, ...rec }
}

/** 手动/自动签到（会领取）。 */
export async function runOne(provider, id, automatic = false) {
  if (!ADAPTERS[provider]) return { ok: false, outcome: 'pending', message: '该供应商未接入签到' }
  const a = accountOf(provider, id)
  if (!a || !eligible(provider, a)) return { ok: false, outcome: 'ineligible', message: '账号不可用或不支持签到' }
  const k = key(provider, id)
  if (active.has(k)) return { ok: false, outcome: 'running', message: '此账号正在签到' }
  active.add(k)
  try {
    const prev = recordOf(provider, id)
    const f = fp(a)
    const today = dayStr(nowMs())
    // 当日围栏：今天已确认 → 直接复用
    if (prev && prev.fingerprint === f && prev.day === today && confirmed(prev)) {
      return { ok: true, ...prev, reused: true, message: prev.message || '今日已签到' }
    }
    if (automatic) {
      const d = loadCheckin()
      const provOn = ((d.settings && d.settings.providers) || {})[provider] !== false
      if (!(d.settings && d.settings.autoEnabled !== false) || !provOn) {
        return { ok: false, outcome: 'disabled', message: '自动签到已关闭' }
      }
    }
    // 先落 running（durable intent）
    putRecord(provider, id, { day: today, outcome: 'running', message: '正在签到', at: nowMs(), fingerprint: f, nextAt: nextDayMs(nowMs()), automatic })
    let raw
    try {
      raw = await ADAPTERS[provider].checkin(a)
    } catch (e) {
      raw = { ok: false, outcome: 'unknown', message: '执行异常，今天不重复领取：' + String(e?.message || e).slice(0, 50) }
    }
    const r = normalize(provider, raw, a)
    const state = r.outcome
    const nextAt = ['failed', 'inactive'].includes(state) ? Math.min(nextDayMs(nowMs()), nowMs() + 30 * 60000) : nextDayMs(nowMs())
    const rec = { ...r, day: today, at: nowMs(), fingerprint: f, automatic, nextAt }
    putRecord(provider, id, rec)
    return { ok: true, ...rec }
  } finally {
    active.delete(k)
  }
}

/** 批量：provider/id 省略=全部候选。 */
export async function enqueue(provider, id, automatic = false) {
  if (batchRunning) return { ok: true, accepted: false, message: '已有签到任务在运行' }
  batchRunning = true
  const results = []
  try {
    let targets
    if (provider && id) targets = [{ provider, id }]
    else {
      targets = listAccounts()
        .filter((acc) => ADAPTERS[acc.provider] && eligible(acc.provider, accountOf(acc.provider, acc.accountId)) && acc.enabled)
        .map((acc) => ({ provider: acc.provider, id: acc.accountId }))
        .filter((x) => (provider ? x.provider === provider : true))
    }
    for (const tg of targets) {
      const r = await runOne(tg.provider, tg.id, automatic)
      results.push({ provider: tg.provider, accountId: tg.id, outcome: r.outcome, message: r.message })
    }
  } finally {
    batchRunning = false
  }
  return { ok: true, accepted: true, results, snapshot: snapshot() }
}

export function setAuto(autoEnabled) {
  const d = loadCheckin()
  saveCheckin({ settings: { ...(d.settings || {}), autoEnabled: !!autoEnabled } })
  return snapshot()
}
export function setProviderAuto(provider, on) {
  const d = loadCheckin()
  const providers = { ...((d.settings && d.settings.providers) || {}) }
  providers[provider] = !!on
  saveCheckin({ settings: { ...(d.settings || {}), providers } })
  return snapshot()
}

/** 自动签到：每 30 分钟扫一次（当日围栏防重）。 */
export function startAuto(log = () => {}) {
  if (timer) return
  timer = setInterval(async () => {
    try {
      const d = loadCheckin()
      if (!(d.settings && d.settings.autoEnabled !== false)) return
      lastAuto = nowMs()
      await enqueue('', '', true)
    } catch (e) {
      log('auto checkin error: ' + (e?.message || e))
    }
  }, AUTO_INTERVAL_MS)
  timer.unref?.()
}
