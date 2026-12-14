// local-gateway / lib/accounts.js
//
// 账号/配置的导入导出：
//   · importAllInAccounts(obj) —— 解析 All In 的账号导出（format:"all-in-accounts"），
//     把每个 provider 的 API key（keys[]）、OAuth 账号令牌（accounts[].token/access）、模型清单，
//     合并进本网关的 provider。有 baseURL 的（API-key/自定义类）可直接路由；
//     OAuth 类导入后带令牌与模型，但需补 baseURL（各家私有上游）才能真正转发。
//   · exportConfig()/importConfig() —— 整份网关配置（含上游 key）打包，可发给别人导入。

import { loadStore, saveStore } from './store.js'

function uniq(arr) {
  return [...new Set((arr || []).filter(Boolean))]
}

/** 解析 All In 账号导出对象 → 合并进网关 provider 列表。 */
export function importAllInAccounts(obj) {
  if (!obj || obj.format !== 'all-in-accounts' || !Array.isArray(obj.providers)) {
    return { ok: false, error: '不是 All In 账号导出文件（顶层 format 应为 "all-in-accounts"）' }
  }
  const cfg = loadStore()
  const byId = new Map(cfg.providers.map((p) => [p.id, p]))
  const summary = []
  for (const pr of obj.providers) {
    const id = String(pr.id || '').trim()
    if (!id) continue
    const apiKeys = (pr.keys || []).map((k) => (typeof k === 'string' ? k : (k && k.key) || '')).filter(Boolean)
    const tokens = []
    const modelSet = new Set()
    for (const a of pr.accounts || []) {
      const tk = a.token || a.access || ''
      if (tk) tokens.push(String(tk))
      for (const m of a.models || []) modelSet.add(typeof m === 'string' ? m : (m && m.id) || '')
      if (a.modelMeta && typeof a.modelMeta === 'object') for (const k of Object.keys(a.modelMeta)) modelSet.add(k)
    }
    const models = [...modelSet].filter(Boolean)
    const existing = byId.get(id) || null
    const allKeys = uniq([...apiKeys, ...tokens])
    const merged = {
      id,
      name: (existing && existing.name) || id,
      api: (existing && existing.api) || 'openai-completions',
      baseURL: (existing && existing.baseURL) || String(pr.baseURL || '').replace(/\/+$/, ''),
      apiKey: (existing && existing.apiKey) || allKeys[0] || '',
      keys: allKeys,
      models: uniq([...(existing && existing.models) || [], ...models]),
      enabled: existing ? existing.enabled !== false : true,
      source: 'allin-import',
      accountCount: (pr.accounts || []).length,
      keyCount: (pr.keys || []).length,
    }
    byId.set(id, merged)
    summary.push({
      id,
      accounts: merged.accountCount,
      keys: merged.keyCount,
      tokens: tokens.length,
      models: models.length,
      baseURL: merged.baseURL,
      routable: !!merged.baseURL && allKeys.length > 0,
    })
  }
  saveStore({ providers: [...byId.values()] })
  return { ok: true, imported: summary }
}

export function exportConfig() {
  const c = loadStore()
  return {
    format: 'local-gateway-config',
    version: 1,
    exportedAt: new Date().toISOString(),
    notice: '含上游 API Key / 令牌明文，仅发给信任的人；导入方在「导入配置」粘贴即可。',
    config: c,
  }
}

export function importConfig(obj) {
  if (!obj || obj.format !== 'local-gateway-config' || !obj.config || typeof obj.config !== 'object') {
    return { ok: false, error: '不是 local-gateway 配置（format 应为 "local-gateway-config"）' }
  }
  const c = obj.config
  saveStore({
    host: c.host || '127.0.0.1',
    port: Number(c.port) || 8848,
    gatewayKey: c.gatewayKey || undefined,
    providers: Array.isArray(c.providers) ? c.providers : [],
  })
  return { ok: true, providers: (c.providers || []).length }
}
