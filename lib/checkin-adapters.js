// local-gateway / lib/checkin-adapters.js
// 各家签到/查询适配（照 All In 源码移植）。返回统一结构：
//   { ok, outcome, verified, message, credit?, streak?, at }
// outcome: done|claimed|inactive|ineligible|captcha|auth_required|failed|unknown|not_checked|available|pending
//
// 已按源码实现的：workbuddy（/v2/billing/meter/*）、trae-cn（/trae/api/v2/ug/checkin_credits/*）、
//   zcode（礼物预览/领取 /api/v1/zcode-plan/*）。
// 需要在线联调（源码依赖会话刷新/账单/HMAC 签名）的：loomy、raccoon、minimax-code、qoder_cn ——
//   先返回 pending，UI 里如实显示，后续按家补。

import { createHash } from 'node:crypto'

function t(ms) {
  return typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(ms) : undefined
}
async function httpJson(method, url, headers, body, timeoutMs = 12000) {
  const res = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: t(timeoutMs) })
  const text = await res.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { status: res.status, json, text }
}
function nowIso() {
  return new Date().toISOString()
}
function pending(provider) {
  return { ok: false, outcome: 'pending', verified: false, message: `${provider} 签到适配待在线联调（源码依赖会话刷新/账单/签名），账号已登记`, at: nowIso() }
}

// ── WorkBuddy ────────────────────────────────────────────────────────────────
const WB_STATUS = '/v2/billing/meter/checkin-activity-status'
const WB_CLAIM = '/v2/billing/meter/daily-checkin'
function wbOrigin(a) {
  const d = String(a.domain || '').trim().toLowerCase()
  if (/^[a-z0-9-]+\.(sso\.copilot\.tencent\.com|copilot\.qq\.com|sso\.codebuddy\.cn)$/.test(d)) return 'https://' + d
  return 'https://copilot.tencent.com'
}
function wbHeaders(a, host) {
  const key = String(a.access || a.token || '').trim()
  const uid = String(a.uid || '').trim()
  const domain = String(a.domain || '').trim() || host.replace(/^https?:\/\//, '')
  const ent = String(a.enterpriseId || a.tenantId || '').trim()
  const h = {
    Authorization: 'Bearer ' + key,
    'X-User-Id': uid,
    'X-Domain': domain,
    'User-Agent': 'WorkBuddy/5.9.3 WorkBuddy/5.9.3 CLI/2.165.0',
    'X-Requested-With': 'XMLHttpRequest',
    'X-Product': 'SaaS',
    'X-IDE-Type': 'WorkBuddy',
    'X-IDE-Name': 'WorkBuddy',
    'X-IDE-Version': '5.9.3',
    'X-Agent-Intent': 'craft',
    'X-Agent-Purpose': 'conversation',
    'X-Agent-Type': 'main',
    'X-Auth-Refresh-Source': 'workbuddy',
    Accept: 'application/json',
    'Content-Type': 'application/json',
  }
  if (ent) {
    h['X-Enterprise-Id'] = ent
    h['X-Tenant-Id'] = ent
  }
  return h
}
async function wbReq(a, path) {
  const host = wbOrigin(a)
  return httpJson('POST', host + path, wbHeaders(a, host), {})
}
async function workbuddyStatus(a) {
  let r
  try {
    r = await wbReq(a, WB_STATUS)
  } catch (e) {
    return { ok: false, outcome: 'failed', verified: false, message: 'WorkBuddy 请求失败：' + String(e?.message || e).slice(0, 60), at: nowIso() }
  }
  if (r.status === 401 || r.status === 403) return { ok: false, outcome: 'auth_required', verified: false, message: '登录失效或未登录', at: nowIso() }
  if (r.status < 200 || r.status >= 300) return { ok: false, outcome: 'failed', verified: false, message: '状态查询 HTTP ' + r.status, at: nowIso() }
  const j = r.json || {}
  const code = j.code
  if (code === 1001) return { ok: true, outcome: 'done', verified: true, message: '今日已签到', at: nowIso() }
  if (Number(code) !== 0) return { ok: false, outcome: 'failed', verified: false, message: '上游返回 code=' + code, at: nowIso() }
  const d = j.data || {}
  if (typeof d.active !== 'boolean') return { ok: false, outcome: 'failed', verified: false, message: '签到状态不完整', at: nowIso() }
  if (!d.active) return { ok: true, outcome: 'inactive', verified: true, message: '签到活动未开放', at: nowIso() }
  const checked = d.today_checked_in != null ? d.today_checked_in : d.todayCheckedIn
  if (typeof checked !== 'boolean') return { ok: false, outcome: 'failed', verified: false, message: '今日签到标记缺失', at: nowIso() }
  if (checked) {
    const credit = d.today_credit != null ? d.today_credit : d.daily_credit
    return { ok: true, outcome: 'done', verified: true, message: '今日已签到', credit: typeof credit === 'number' ? credit : undefined, at: nowIso() }
  }
  return { ok: true, outcome: 'not_checked', verified: true, message: '今日尚未签到', at: nowIso() }
}
async function workbuddyCheckin(a) {
  const st = await workbuddyStatus(a)
  if (st.outcome === 'done' || st.outcome === 'inactive' || st.outcome === 'failed' || st.outcome === 'auth_required' || st.outcome === 'ineligible') return st
  // 未签到 → 领取一次
  let r
  try {
    r = await wbReq(a, WB_CLAIM)
  } catch (e) {
    return { ok: false, outcome: 'unknown', verified: false, message: '领取请求未得到确认，今天不重复发送', at: nowIso() }
  }
  if (r.status === 401) return { ok: false, outcome: 'ineligible', verified: false, message: 'WorkBuddy 拒绝当前领取，请在官方客户端签到', at: nowIso() }
  if (r.status < 200 || r.status >= 300) return { ok: false, outcome: 'unknown', verified: false, message: '领取未确认（HTTP ' + r.status + '），今天不重复', at: nowIso() }
  const code = (r.json || {}).code
  if (code === 1001) return { ok: true, outcome: 'done', verified: true, message: '签到成功', at: nowIso() }
  if (code === 1002) return { ok: true, outcome: 'ineligible', verified: false, message: '当前账号无领取资格', at: nowIso() }
  if (code === 1003) return { ok: true, outcome: 'inactive', verified: false, message: '签到活动未开放', at: nowIso() }
  if (Number(code) !== 0) return { ok: false, outcome: 'unknown', verified: false, message: '领取未确认 code=' + code, at: nowIso() }
  const d = (r.json || {}).data || {}
  return { ok: true, outcome: 'claimed', verified: true, message: '签到成功', credit: typeof d.credit === 'number' ? d.credit : undefined, streak: typeof d.streak_days === 'number' ? d.streak_days : undefined, at: nowIso() }
}

// ── Trae CN ──────────────────────────────────────────────────────────────────
const TRAE_HOST = 'https://api.trae.cn'
const TRAE_BRAND = 'ASUS TUF Gaming A15 FA507RM_FA507RM'
function traeDevice(a) {
  const id = String(a.deviceId || '')
  if (/^[0-9]{15}$/.test(id)) return id
  const uid = String(a.uid || '')
  if (!id && !uid) return '100000000000000'
  const h = createHash('sha256').update('trae-cn-device\0' + id + '\0' + uid, 'utf8').digest()
  const first = h.subarray(0, 15)
  let n = BigInt('0x' + first.toString('hex'))
  return (n % 900000000000000n + 100000000000000n).toString()
}
function traeHeaders(a) {
  return {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    Authorization: 'Cloud-IDE-JWT ' + String(a.token || a.access || ''),
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) TRAE-SOLO-CN/0.1.69 Chrome/120.0.6099.291 Electron/28.2.10 Safari/537.36',
    'x-device-id': traeDevice(a),
    'x-device-brand': TRAE_BRAND,
    'x-device-type': 'Windows',
    'x-os-version': '10.0.22631',
    'x-app-version': '0.1.69',
  }
}
function traeBizCode(j) {
  if (!j) return ''
  const m = j.ResponseMetadata || j.responseMetadata
  const e = m && (m.Error || m.error)
  if (e && (e.Code || e.code)) return String(e.Code || e.code)
  if (j.Code || j.code) return String(j.Code || j.code)
  const r = j.Result || j.result
  return r ? String(r.Code || r.code || '') : ''
}
async function traeCall(a, path) {
  return httpJson('POST', TRAE_HOST + path, traeHeaders(a), { req_source: 1 }, 15000)
}
const TRAE_BASE = '/trae/api/v2/ug/checkin_credits/'
async function traeStatus(a) {
  let r
  try {
    r = await traeCall(a, TRAE_BASE + 'status')
  } catch (e) {
    return { ok: false, outcome: 'failed', verified: false, message: 'Trae 请求失败：' + String(e?.message || e).slice(0, 60), at: nowIso() }
  }
  if (r.status === 401 || r.status === 403) return { ok: false, outcome: 'auth_required', verified: false, message: '登录失效', at: nowIso() }
  if (r.status < 200 || r.status >= 300) return { ok: false, outcome: 'failed', verified: false, message: 'HTTP ' + r.status, at: nowIso() }
  const code = traeBizCode(r.json)
  if (code && code !== '0') return { ok: false, outcome: 'failed', verified: false, message: 'code=' + code, at: nowIso() }
  const j = r.json || {}
  const checked = j.checked_in === true || (j.Result && j.Result.checked_in === true)
  const enable = j.enable != null ? j.enable : j.Result && j.Result.enable
  if (checked) return { ok: true, outcome: 'done', verified: true, message: '今日已签到', at: nowIso() }
  if (enable === false) return { ok: true, outcome: 'inactive', verified: true, message: '签到未开放', at: nowIso() }
  return { ok: true, outcome: 'not_checked', verified: true, message: '今日尚未签到', at: nowIso() }
}
async function traeCheckin(a) {
  const st = await traeStatus(a)
  if (st.outcome !== 'not_checked') return st
  let r
  try {
    r = await traeCall(a, TRAE_BASE + 'claim')
  } catch (e) {
    return { ok: false, outcome: 'unknown', verified: false, message: '领取未确认，今天不重复', at: nowIso() }
  }
  const code = traeBizCode(r.json)
  if (code === '9074' || code === '9095') return { ok: true, outcome: 'ineligible', verified: false, message: '上游拒绝签到（' + code + '）', at: nowIso() }
  if (code && code !== '0') return { ok: false, outcome: 'failed', verified: false, message: '领取 code=' + code, at: nowIso() }
  const after = await traeStatus(a)
  if (after.outcome === 'done') return { ok: true, outcome: 'claimed', verified: true, message: '签到成功', at: nowIso() }
  return { ok: true, outcome: 'unknown', verified: false, message: '领取请求已发送，结果待确认', at: nowIso() }
}

// ── ZCode（礼物预览，只读查询；领取需 marketing planId，暂只做查询） ────────────
const ZCODE = 'https://zcode.z.ai'
async function zcodeStatus(a) {
  const jwt = String(a.jwt || a.giftJwt || '')
  if (!jwt) return { ok: false, outcome: 'ineligible', verified: false, message: '无 ZCode gift JWT', at: nowIso() }
  try {
    const r = await httpJson('GET', ZCODE + '/api/v1/zcode-plan/billing/preview', { authorization: 'Bearer ' + jwt, accept: 'application/json' }, undefined, 12000)
    if (r.status === 401 || r.status === 403) return { ok: false, outcome: 'auth_required', verified: false, message: 'ZCode 登录失效', at: nowIso() }
    if (r.status >= 200 && r.status < 300) return { ok: true, outcome: 'available', verified: false, message: '已查询 ZCode gift 余额（领取需活动 planId，可在官方客户端领）', at: nowIso() }
    return { ok: false, outcome: 'failed', verified: false, message: 'ZCode 查询 HTTP ' + r.status, at: nowIso() }
  } catch (e) {
    return { ok: false, outcome: 'failed', verified: false, message: 'ZCode 请求失败：' + String(e?.message || e).slice(0, 60), at: nowIso() }
  }
}

// ── Loomy（每日额度查询/刷新，Bearer session） ─────────────────────────────────
function num(v) {
  if (v == null) return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}
const LOOMY_BASES = ['https://loomyad.xunfei.cn', 'https://account.xfinfr.com']
const LOOMY_REC = '/api/v2/points/records?pageNo=1&pageSize=1&direction=debit&granularity=chat'
async function loomyReq(method, path, session, body) {
  let last
  for (const base of LOOMY_BASES) {
    try {
      const r = await httpJson(method, base + path, { token: session, authorization: 'Bearer ' + session, 'content-type': 'application/json', accept: 'application/json' }, body, 12000)
      if (r.status === 404) {
        last = r
        continue
      }
      return r
    } catch (e) {
      last = { status: 0, json: null, text: String(e?.message || e) }
    }
  }
  return last || { status: 0, json: null, text: 'no base reachable' }
}
async function loomyStatus(a) {
  const s = String(a.token || a.access || '').trim()
  if (!s) return { ok: false, outcome: 'ineligible', verified: false, message: '无 Loomy session', at: nowIso() }
  const r = await loomyReq('GET', LOOMY_REC, s)
  if (r.status === 401 || r.status === 403) return { ok: false, outcome: 'auth_required', verified: false, message: 'Loomy 登录失效', at: nowIso() }
  if (r.status < 200 || r.status >= 300 || !r.json) return { ok: false, outcome: 'failed', verified: false, message: 'Loomy 查询失败 HTTP ' + r.status, at: nowIso() }
  const d = (r.json && (r.json.data || r.json)) || {}
  const remaining = num(d.dailyRemainingPoints != null ? d.dailyRemainingPoints : d.dailyRemaining != null ? d.dailyRemaining : a.dailyRemaining)
  const limit = num(d.dailyLimitPoints != null ? d.dailyLimitPoints : d.dailyLimit)
  const bal = num(d.dailyBalance != null ? d.dailyBalance : d.balance)
  let msg = '已查询每日额度'
  if (remaining != null) msg = '每日剩余额度 ' + remaining + (limit != null ? '/' + limit : '')
  else if (bal != null) msg = '每日余额 ' + bal
  return { ok: true, outcome: 'available', verified: false, message: msg, at: nowIso() }
}
async function loomyCheckin(a) {
  const s = String(a.token || a.access || '').trim()
  if (!s) return { ok: false, outcome: 'ineligible', verified: false, message: '无 Loomy session', at: nowIso() }
  const pre = await loomyStatus(a) // 先只读，成功再刷新（照源码）
  if (!pre.ok && pre.outcome === 'auth_required') return pre
  const r = await loomyReq('POST', '/api/v1/points/first-login', s, {})
  if (r.status === 401 || r.status === 403) return { ok: false, outcome: 'auth_required', verified: false, message: 'Loomy 登录失效', at: nowIso() }
  if (r.status < 200 || r.status >= 300) return { ok: false, outcome: 'unknown', verified: false, message: '刷新未确认 HTTP ' + r.status, at: nowIso() }
  const after = await loomyStatus(a)
  return { ok: true, outcome: 'refreshed', verified: false, message: (after.message || '每日额度已刷新') + '（余额可用不代表新增签到奖励）', at: nowIso() }
}

// ── 注册表 ───────────────────────────────────────────────────────────────────
export const PROVIDER_NAMES = {
  workbuddy: 'WorkBuddy',
  'trae-cn': 'Trae CN',
  zcode: 'ZCode',
  loomy: 'Loomy',
  raccoon: 'Raccoon 小浣熊',
  'minimax-code': 'MiniMax Code',
  qoder_cn: 'Qoder CN',
}

export const ADAPTERS = {
  workbuddy: { status: workbuddyStatus, checkin: workbuddyCheckin },
  'trae-cn': { status: traeStatus, checkin: traeCheckin },
  zcode: { status: zcodeStatus, checkin: async (a) => zcodeStatus(a) },
  loomy: { status: loomyStatus, checkin: loomyCheckin },
  raccoon: { status: async () => pending('Raccoon 小浣熊'), checkin: async () => pending('Raccoon 小浣熊') },
  'minimax-code': { status: async () => pending('MiniMax Code'), checkin: async () => pending('MiniMax Code') },
  qoder_cn: { status: async () => pending('Qoder CN'), checkin: async () => pending('Qoder CN') },
}

export function eligible(provider, a) {
  if (!a) return false
  if (String(a.type || '') === 'api') return false
  if (provider === 'workbuddy') return !!(a.access || a.token)
  if (provider === 'trae-cn') return !!a.token
  if (provider === 'zcode') return !!(a.jwt || a.giftJwt)
  if (provider === 'minimax-code') return !!(a.access || a.token)
  if (provider === 'loomy' || provider === 'raccoon') return !!(a.token || a.access)
  return !!(a.token || a.access || a.jwt)
}
