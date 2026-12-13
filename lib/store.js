// local-gateway / lib/store.js
//
// 本机配置存储 + 首启种子。配置只写在 ~/.dsh/local-gateway.config.json，不上传。
// 首次运行（或 providers 为空）时，从当前 DSH profile 的 provider 配置 + 凭据库自动播种：
//   - providers：解析 profiles/web/cordis.patch.yml 里 llm-pi-ai 的 config.providers
//   - apiKey：从 ~/.dsh/.credentials.yaml 的 refs 里按 apiKeyEnv 取
// 指向 All In APK（127.0.0.1:3425）的 provider 会被标为 skip，不播种。

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, dirname } from 'node:path'
import { randomBytes } from 'node:crypto'

const DSH_HOME = process.env.DSH_HOME || join(homedir(), '.dsh')
export const CONFIG_PATH = process.env.LOCAL_GATEWAY_CONFIG || join(DSH_HOME, 'local-gateway.config.json')
const PROFILE_YAML = join(DSH_HOME, 'profiles', 'web', 'cordis.patch.yml')
const CRED_FILE = join(DSH_HOME, '.credentials.yaml')

const DEFAULT_PORT = 8848

export function genGatewayKey() {
  return 'sk-gw-' + randomBytes(18).toString('hex')
}

function readRefs() {
  const refs = {}
  try {
    let inRefs = false
    for (const line of readFileSync(CRED_FILE, 'utf8').split(/\r?\n/)) {
      if (/^refs:\s*$/.test(line)) {
        inRefs = true
        continue
      }
      if (inRefs) {
        if (/^\S/.test(line)) {
          inRefs = false
          continue
        }
        const m = line.match(/^\s+([A-Za-z0-9_]+):\s*(.*)$/)
        if (m) {
          let v = m[2].trim()
          if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1)
          refs[m[1]] = v
        }
      }
    }
  } catch {
    /* no creds */
  }
  return refs
}

/** 从 profile 的 cordis.patch.yml 解析 llm-pi-ai 的 providers 数组。 */
export function parseProfileProviders() {
  const provs = []
  let text = ''
  try {
    text = readFileSync(PROFILE_YAML, 'utf8')
  } catch {
    return provs
  }
  const lines = text.split(/\r?\n/)
  let inProv = false
  let cur = null
  let inModels = false
  const push = () => {
    if (cur) provs.push(cur)
    cur = null
  }
  for (const line of lines) {
    if (/^\s{0,4}providers:\s*$/.test(line)) {
      inProv = true
      continue
    }
    if (!inProv) continue
    let m
    if ((m = line.match(/^ {6}([A-Za-z0-9_.-]+):\s*$/))) {
      push()
      cur = { id: m[1], name: m[1], api: 'openai-completions', baseURL: '', apiKeyEnv: '', models: [] }
      inModels = false
      continue
    }
    if (!cur) continue
    if ((m = line.match(/^ {8}(displayName|api|baseURL|apiKeyEnv):\s*(.+)$/))) {
      cur[m[1]] = m[2].replace(/^["']|["']$/g, '').trim()
      inModels = false
      continue
    }
    if (/^ {8}models:\s*$/.test(line)) {
      inModels = true
      continue
    }
    if (inModels) {
      if ((m = line.match(/^\s+- id:\s*(.+)$/)) || (m = line.match(/^\s+id:\s*(.+)$/) && !/^ {6}/.test(line))) {
        cur.models.push(m[1].replace(/^["']|["']$/g, '').trim())
        continue
      }
      if (/^ {8}\S/.test(line) && !/^ {8}-/.test(line)) inModels = false
    }
    if (/^\S/.test(line)) {
      push()
      inProv = false
    }
  }
  push()
  return provs
}

function seedProviders() {
  const refs = readRefs()
  const parsed = parseProfileProviders()
  const out = []
  for (const p of parsed) {
    if (/127\.0\.0\.1:3425/.test(p.baseURL || '') || p.id === 'custom-aii') continue // 纯插件：不依赖 All In(3425)
    const apiKey = p.apiKeyEnv ? refs[p.apiKeyEnv] || '' : ''
    out.push({
      id: p.id,
      name: p.name || p.id,
      api: p.api || 'openai-completions',
      baseURL: String(p.baseURL || '').replace(/\/+$/, ''),
      apiKey,
      models: [...new Set(p.models || [])].slice(0, 200),
      enabled: true,
    })
  }
  return out
}

function freshConfig() {
  const providers = seedProviders()
  return {
    host: '127.0.0.1',
    port: DEFAULT_PORT,
    gatewayKey: genGatewayKey(),
    providers,
    seededAt: new Date().toISOString(),
    version: 1,
  }
}

let _cache = null

export function loadStore() {
  if (_cache) return _cache
  let cfg = null
  try {
    if (existsSync(CONFIG_PATH)) cfg = JSON.parse(readFileSync(CONFIG_PATH, 'utf8'))
  } catch {
    cfg = null
  }
  if (!cfg || typeof cfg !== 'object') cfg = freshConfig()
  if (!Array.isArray(cfg.providers)) cfg.providers = []
  if (!cfg.gatewayKey) cfg.gatewayKey = genGatewayKey()
  if (cfg.port == null) cfg.port = DEFAULT_PORT
  if (!cfg.host) cfg.host = '127.0.0.1'
  _cache = cfg
  // 首次物化
  if (!existsSync(CONFIG_PATH)) saveStore({})
  return _cache
}

export function saveStore(patch = {}) {
  const cur = _cache || freshConfig()
  const next = { ...cur }
  for (const k of ['host', 'port', 'gatewayKey']) if (patch[k] !== undefined) next[k] = patch[k]
  if (Array.isArray(patch.providers)) next.providers = patch.providers
  if (patch.port != null) next.port = Number(patch.port)
  try {
    mkdirSync(dirname(CONFIG_PATH), { recursive: true })
  } catch {
    /* ignore */
  }
  writeFileSync(CONFIG_PATH, JSON.stringify(next, null, 2))
  _cache = next
  return next
}

/** 重新从 profile 播种（保留端口/口令，替换 providers）。 */
export function reseed() {
  const cur = loadStore()
  const providers = seedProviders()
  return saveStore({ providers })
}

/** 掩码后的配置，给 UI 用（不回显完整 key）。 */
export function publicStore() {
  const c = loadStore()
  return {
    host: c.host,
    port: c.port,
    gatewayKey: c.gatewayKey, // 本机面板需要显示/复制给用户自己填到客户端
    providers: c.providers.map((p) => ({
      id: p.id,
      name: p.name,
      api: p.api,
      baseURL: p.baseURL,
      keySet: !!(p.apiKey || (p.keys && p.keys.length)),
      keyTail: p.apiKey ? '…' + p.apiKey.slice(-4) : '',
      keysCount: (p.keys && p.keys.length) || (p.apiKey ? 1 : 0),
      accountCount: p.accountCount || 0,
      source: p.source || '',
      routable: !!p.baseURL && (!!p.apiKey || (p.keys && p.keys.length)),
      models: p.models,
      enabled: !!p.enabled,
    })),
    seededAt: c.seededAt,
    configPath: CONFIG_PATH,
  }
}

export { DSH_HOME }
