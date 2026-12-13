// local-gateway / lib/checkin-accounts.js
// 签到账号存储：独立文件 ~/.dsh/local-gateway.checkin.json（accounts + records + settings）。
// 账号来自 All In 账号导出（format:all-in-accounts）的 providers[].accounts[]，
// 里面带 token/access/refresh/jwt/uid/domain/device 等——签到只需要这些，不需要账号在网关可路由。

import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, dirname } from 'node:path'

const DSH_HOME = process.env.DSH_HOME || join(homedir(), '.dsh')
export const CHECKIN_PATH = process.env.LOCAL_GATEWAY_CHECKIN || join(DSH_HOME, 'local-gateway.checkin.json')

const SCAN_DIRS = ['/sdcard/Download/DSH-Go/loomy', '/sdcard/Download/QQ', '/sdcard/Download']

function fresh() {
  return { accounts: {}, records: {}, settings: { autoEnabled: true, providers: {} }, updatedAt: 0 }
}

let _c = null
export function loadCheckin() {
  if (_c) return _c
  let d = null
  try {
    if (existsSync(CHECKIN_PATH)) d = JSON.parse(readFileSync(CHECKIN_PATH, 'utf8'))
  } catch {
    d = null
  }
  if (!d || typeof d !== 'object') d = fresh()
  if (!d.accounts || typeof d.accounts !== 'object') d.accounts = {}
  if (!d.records || typeof d.records !== 'object') d.records = {}
  if (!d.settings || typeof d.settings !== 'object') d.settings = { autoEnabled: true, providers: {} }
  _c = d
  return _c
}

export function saveCheckin(patch = {}) {
  const cur = loadCheckin()
  const next = { ...cur, ...patch, updatedAt: Date.now() }
  try {
    mkdirSync(dirname(CHECKIN_PATH), { recursive: true })
  } catch {
    /* ignore */
  }
  writeFileSync(CHECKIN_PATH, JSON.stringify(next, null, 2))
  _c = next
  return next
}

/** 把一个 All In 账号导出对象合并进账号库（按 provider + account.id 去重）。 */
export function importAllInAccounts(obj) {
  if (!obj || obj.format !== 'all-in-accounts' || !Array.isArray(obj.providers)) {
    return { ok: false, error: '不是 All In 账号导出（format 应为 all-in-accounts）' }
  }
  const data = loadCheckin()
  const accounts = { ...data.accounts }
  const summary = []
  for (const pr of obj.providers) {
    const provider = String(pr.id || '').trim()
    if (!provider) continue
    const list = Array.isArray(accounts[provider]) ? accounts[provider].slice() : []
    let added = 0
    for (const a of pr.accounts || []) {
      const id = String(a.id || '').trim()
      if (!id) continue
      const idx = list.findIndex((x) => String(x.id) === id)
      const rec = { ...a, provider }
      if (idx >= 0) list[idx] = { ...list[idx], ...rec }
      else {
        list.push(rec)
        added++
      }
    }
    accounts[provider] = list
    summary.push({ provider, accounts: list.length, added })
  }
  saveCheckin({ accounts })
  return { ok: true, summary }
}

/** 扫描手机上的 AllIn-*.json 导出并全部导入。 */
export function importLatestAllIn() {
  const files = []
  for (const d of SCAN_DIRS) {
    try {
      for (const f of readdirSync(d)) {
        if (!/^AllIn-.*\.json$/i.test(f)) continue
        try {
          files.push({ path: join(d, f), m: statSync(join(d, f)).mtimeMs })
        } catch {
          /* ignore */
        }
      }
    } catch {
      /* ignore */
    }
  }
  files.sort((a, b) => b.m - a.m)
  let imported = 0
  const details = []
  const seen = new Set()
  for (const f of files.slice(0, 30)) {
    if (seen.has(f.path)) continue
    seen.add(f.path)
    try {
      const obj = JSON.parse(readFileSync(f.path, 'utf8'))
      const r = importAllInAccounts(obj)
      if (r.ok) {
        imported++
        details.push({ file: f.path.split('/').pop(), ...r.summary ? { summary: r.summary } : {} })
      }
    } catch {
      /* ignore bad file */
    }
  }
  return { ok: true, files: imported, details }
}

/** 扁平化账号列表。 */
export function listAccounts() {
  const data = loadCheckin()
  const out = []
  for (const [provider, list] of Object.entries(data.accounts)) {
    for (const a of list) {
      out.push({
        provider,
        accountId: String(a.id || ''),
        name: String(a.name || a.nickname || a.phone || a.id || ''),
        type: String(a.type || ''),
        enabled: a.enabled !== false,
      })
    }
  }
  return out
}
