// local-gateway / lib/gateway.js
//
// 独立对外网关：在引擎进程里监听 host:port，提供 OpenAI 兼容接口，
// 把请求转发到配置里的上游 provider（openai-completions）。不依赖任何 APK。
//
//   GET  /health
//   GET  /v1/models               聚合所有启用 provider 的模型，id 形如 "provider/model"
//   POST /v1/chat/completions     按 provider/model 路由并转发（支持流式 SSE / 非流式）
//   POST /v1/embeddings           （若上游支持，透传）
//
// 鉴权：/v1/* 需 Authorization: Bearer <gatewayKey>（或 x-api-key）。
// 该服务器只做代理，不做 provider 管理；管理面板走 harness 的同源路由（routes.js）。

import http from 'node:http'
import { Readable } from 'node:stream'
import { loomyHeaders, loomyChatUrl, loomyModelsUrl } from './adapters/loomy.js'
import { workbuddyHeaders, workbuddyChatUrl, transformWorkBuddyPayload } from './adapters/workbuddy.js'
import { isRefused, refusalRetry } from './workbuddy-refusal.js'

/** 构造转发目标：OAuth 供应商走协议适配器（固定端点 + 指纹头），其余走 baseURL + Bearer。 */
function buildUpstream(provider, upstream, key) {
  if (provider.api === 'loomy') {
    // 暴露名可能带 loomy/ 前缀，上游只认裸模型名
    if (typeof upstream.model === 'string') upstream.model = upstream.model.replace(/^loomy\//i, '')
    return {
      url: loomyChatUrl(),
      headers: loomyHeaders(key, provider.account || {}),
    }
  }
  if (provider.api === 'workbuddy') {
    // 暴露名可能带 workbuddy/ 前缀（配置里就是带前缀的），上游只认裸模型名
    if (typeof upstream.model === 'string') upstream.model = upstream.model.replace(/^workbuddy\//i, '')
    Object.assign(upstream, transformWorkBuddyPayload(upstream)) // 首条 system + max_tokens 归一
    upstream.stream = true // 腾讯上游强制流式
    return {
      url: workbuddyChatUrl(),
      headers: workbuddyHeaders(key, provider.account || {}, { stream: true }),
    }
  }
  return {
    url: upstreamUrl(provider, '/chat/completions'),
    headers: { 'content-type': 'application/json', ...(key ? { authorization: 'Bearer ' + key } : {}) },
  }
}

/** 进程内用量统计（重启归零，历史看上游）。 */
export const stats = {
  total: { requests: 0, tokens: 0, failed: 0 },
  byProvider: {},
  last: [],
  modelsCache: {}, // providerId -> { at, models }
}

function bump(provider, ok, usage) {
  stats.total.requests++
  if (!ok) stats.total.failed++
  const t = (usage && (usage.total_tokens || (usage.prompt_tokens || 0) + (usage.completion_tokens || 0))) || 0
  stats.total.tokens += t
  const b = (stats.byProvider[provider] = stats.byProvider[provider] || { requests: 0, tokens: 0, failed: 0 })
  b.requests++
  b.tokens += t
  if (!ok) b.failed++
}

function json(res, code, body) {
  const t = JSON.stringify(body)
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(t) })
  res.end(t)
}
function readBody(req, limit = 64 * 1024 * 1024) {
  return new Promise((resolve) => {
    let n = 0
    const c = []
    req.on('data', (x) => {
      n += x.length
      if (n > limit) {
        req.destroy()
        resolve('')
        return
      }
      c.push(x)
    })
    req.on('end', () => resolve(Buffer.concat(c).toString('utf8')))
    req.on('error', () => resolve(''))
  })
}
function cors(res) {
  res.setHeader('access-control-allow-origin', '*')
  res.setHeader('access-control-allow-headers', 'authorization,content-type,x-api-key,anthropic-version,anthropic-beta')
  res.setHeader('access-control-allow-methods', 'GET,POST,OPTIONS')
}

/** 解析 "provider/model" 或裸模型名 → { provider, model }。优先能路由的、且优先 All-In(3425) 那套。 */
export function resolveRoute(cfg, model) {
  model = String(model || '')
  const enabled = (cfg.providers || []).filter((p) => p.enabled && p.baseURL && !/127\.0\.0\.1:3425/.test(p.baseURL))
  const allin = undefined // 纯插件：不走 3425
  const inList = (p, m) => (p.models || []).includes(m)
  const suffixOf = (p, m) => (p.models || []).find((x) => String(x).split('/').pop() === m)
  // 1) provider 前缀且该 provider 能路由 → 直接用（remainer 作为上游模型名）
  const slash = model.indexOf('/')
  if (slash > 0) {
    const pre = model.slice(0, slash)
    const p = enabled.find((x) => x.id === pre)
    if (p) return { provider: p, model: model.slice(slash + 1) }
  }
  // 2) 优先 All-In 目录（全名或裸名后缀），保证与 App 一致、且一定可达
  if (allin) {
    if (inList(allin, model)) return { provider: allin, model }
    const hit = suffixOf(allin, model)
    if (hit) return { provider: allin, model: hit }
  }
  // 3) 其它可路由 provider：全名，再裸名后缀
  const p2 = enabled.find((p) => inList(p, model))
  if (p2) return { provider: p2, model }
  for (const p of enabled) {
    const hit = suffixOf(p, model)
    if (hit) return { provider: p, model: hit }
  }
  return null
}

function upstreamUrl(p, tail) {
  return p.baseURL.replace(/\/+$/, '') + tail
}

/** 拉取某 provider 上游 /v1/models（用于补全模型清单）。 */
export async function refreshProviderModels(p, timeoutMs = 6000) {
  try {
    let url, headers
    if (p.api === 'loomy') {
      url = loomyModelsUrl()
      headers = loomyHeaders(p.apiKey, p.account || {})
    } else if (p.api === 'workbuddy') {
      return null // workbuddy 无公开 models 端点，用配置内清单
    } else {
      url = upstreamUrl(p, '/models')
      headers = p.apiKey ? { authorization: 'Bearer ' + p.apiKey } : {}
    }
    const res = await fetch(url, {
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!res.ok) return null
    const j = await res.json()
    const arr = Array.isArray(j?.data) ? j.data : Array.isArray(j) ? j : []
    return arr.map((m) => (typeof m === 'string' ? m : m && m.id)).filter(Boolean)
  } catch {
    return null
  }
}

export function listModelObjects(cfg) {
  // 纯插件：排除指向 All In(3425) 的上游，只暴露真实直连 provider 的模型
  const use = (cfg.providers || []).filter((x) => x.enabled && x.baseURL && !/127\.0\.0\.1:3425/.test(x.baseURL))
  const data = []
  const seen = new Set()
  for (const p of use) {
    for (const m of p.models || []) {
      const id = String(m) // 直接暴露上游模型名（与 App 显示一致）
      if (seen.has(id)) continue
      seen.add(id)
      data.push({ id, object: 'model', owned_by: p.id, created: 0, name: id })
    }
  }
  return data
}

/** 后台补全：对所有启用但模型为空的 provider 并发拉一次 /v1/models（不阻塞请求）。 */
export async function refreshEmptyProviders(cfg, onUpdate) {
  const empty = (cfg.providers || []).filter((p) => p.enabled && p.baseURL && (!p.models || !p.models.length))
  const results = await Promise.allSettled(empty.map(async (p) => ({ id: p.id, models: await refreshProviderModels(p, 5000) })))
  const updates = {}
  for (const r of results) {
    if (r.status === 'fulfilled' && r.value.models && r.value.models.length) updates[r.value.id] = r.value.models
  }
  if (Object.keys(updates).length && typeof onUpdate === 'function') return onUpdate(updates)
  return updates
}

async function handleChat(req, res, cfg) {
  let body
  try {
    body = JSON.parse((await readBody(req)) || '{}')
  } catch {
    return json(res, 400, { error: { message: '请求体不是合法 JSON', type: 'invalid_request_error' } })
  }
  const route = resolveRoute(cfg, body.model)
  if (!route) {
    bump('(unrouted)', false)
    return json(res, 404, { error: { message: `找不到模型 ${body.model}（用 provider/model，或先在面板把模型加进该 provider）`, type: 'model_not_found' } })
  }
  const { provider, model } = route
  const upstream = { ...body, model }
  const stream = body.stream === true
  const keys = [...new Set([provider.apiKey, ...(provider.keys || [])].filter(Boolean))]
  if (!keys.length) keys.push('')
  let lastErr = ''
  const sendOnce = async () => {
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i]
      const target = buildUpstream(provider, upstream, key)
      try {
        const r = await fetch(target.url, {
          method: 'POST',
          headers: target.headers,
          body: JSON.stringify(upstream),
        })
        // 多 key 轮换：遇到鉴权失败且还有下一个 key，就换一个重试
        if ((r.status === 401 || r.status === 403) && i < keys.length - 1) continue
        if (r.ok && i > 0) provider.apiKey = key // 命中成功的 key 提到首位
        return r
      } catch (e) {
        lastErr = `上游 ${provider.id} 连接失败：${e?.message || e}`
        return null
      }
    }
    return null
  }
  let upstreamRes = await sendOnce()
  // WorkBuddy 11128 渠道拒绝（"unapproved channel"）：两级有界改写自动重试
  if (upstreamRes && upstreamRes.status === 400) {
    const errText = await upstreamRes.text().catch(() => '')
    if (isRefused(400, errText)) {
      const retry = await refusalRetry(provider, upstream, sendOnce)
      if (retry.refused) {
        bump(provider.id, false)
        return json(res, 400, { error: { message: retry.text, type: 'upstream_error' } })
      }
      upstreamRes = retry
    } else {
      upstreamRes = new Response(errText, { status: 400, headers: { 'content-type': 'application/json; charset=utf-8' } })
    }
  }
  if (!upstreamRes) {
    bump(provider.id, false)
    return json(res, 502, { error: { message: lastErr || `上游 ${provider.id} 不可用`, type: 'upstream_error' } })
  }
  if (!upstreamRes.ok) {
    const txt = await upstreamRes.text().catch(() => '')
    bump(provider.id, false)
    res.writeHead(upstreamRes.status, { 'content-type': upstreamRes.headers.get('content-type') || 'application/json' })
    return res.end(txt || JSON.stringify({ error: { message: `上游 ${provider.id} 返回 ${upstreamRes.status}` } }))
  }
  if (stream && upstreamRes.body) {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    })
    bump(provider.id, true)
    Readable.fromWeb(upstreamRes.body).pipe(res)
    return
  }
  let txt = await upstreamRes.text()
  // 上游强制 SSE（WorkBuddy）但客户端要非流式：聚合 SSE chunk 成标准 completion
  const ct = upstreamRes.headers.get('content-type') || ''
  if (!stream && ct.includes('text/event-stream')) {
    const agg = aggregateSse(txt, upstream, model)
    if (agg) {
      bump(provider.id, true, agg.usage)
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      return res.end(JSON.stringify(agg))
    }
  }
  let j = null
  try {
    j = JSON.parse(txt)
  } catch {
    j = null
  }
  bump(provider.id, true, j && j.usage)
  res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
  return res.end(txt)
}

/** 把上游 SSE（data: {chat.completion.chunk}）聚合成单个非流式 completion。 */
function aggregateSse(txt, upstream, model) {
  let content = ''
  let finishReason = ''
  let id = ''
  let created = 0
  let usage = null
  for (const line of txt.split('\n')) {
    const s = line.trim()
    if (!s.startsWith('data:')) continue
    const payload = s.slice(5).trim()
    if (!payload || payload === '[DONE]') continue
    let chunk
    try {
      chunk = JSON.parse(payload)
    } catch {
      continue
    }
    if (chunk.id) id = chunk.id
    if (chunk.created) created = chunk.created
    if (chunk.usage) usage = chunk.usage
    const choice = chunk.choices && chunk.choices[0]
    if (!choice) continue
    const delta = choice.delta || {}
    if (typeof delta.content === 'string') content += delta.content
    if (choice.finish_reason) finishReason = choice.finish_reason
  }
  if (!content && !finishReason) return null
  return {
    id: id || `chatcmpl-${Date.now().toString(36)}`,
    object: 'chat.completion',
    created: created || Math.floor(Date.now() / 1000),
    model: (upstream && upstream.model) || model,
    choices: [{
      index: 0,
      message: { role: 'assistant', content },
      finish_reason: finishReason || 'stop',
    }],
    usage: usage || { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  }
}

/**
 * 造独立网关 http.Server（不 listen；由 index.js 负责 listen / 重启）。
 * cfg 用 getter 每次读取实时配置。
 */
export function createGatewayServer(getConfig, log = () => {}) {
  return http.createServer(async (req, res) => {
    cors(res)
    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      return res.end()
    }
    let url
    try {
      url = new URL(req.url || '/', 'http://gw.invalid')
    } catch {
      return json(res, 400, { error: { message: 'bad url' } })
    }
    const cfg = getConfig()
    const path = url.pathname
    try {
      if (path === '/health' || path === '/') {
        return json(res, 200, { ok: true, service: 'local-gateway', providers: (cfg.providers || []).length, models: '(see /v1/models)' })
      }
      if (path.startsWith('/v1/')) {
        const key = (req.headers.authorization || '').replace(/^Bearer\s+/i, '') || req.headers['x-api-key'] || ''
        if (cfg.gatewayKey && key !== cfg.gatewayKey) {
          return json(res, 401, { error: { message: '网关口令不正确（Authorization: Bearer <gatewayKey>）', type: 'invalid_api_key' } })
        }
        if (path === '/v1/models' && req.method === 'GET') {
          const data = await listModelObjects(cfg)
          return json(res, 200, { object: 'list', data })
        }
        if (path === '/v1/chat/completions' && req.method === 'POST') return handleChat(req, res, cfg)
        if (path === '/v1/embeddings' && req.method === 'POST') {
          const body = JSON.parse((await readBody(req)) || '{}')
          const route = resolveRoute(cfg, body.model)
          if (!route) return json(res, 404, { error: { message: 'model_not_found' } })
          const up = await fetch(upstreamUrl(route.provider, '/embeddings'), {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...(route.provider.apiKey ? { authorization: 'Bearer ' + route.provider.apiKey } : {}) },
            body: JSON.stringify({ ...body, model: route.model }),
          })
          const t = await up.text()
          res.writeHead(up.status, { 'content-type': 'application/json' })
          return res.end(t)
        }
        return json(res, 404, { error: { message: 'not found: ' + path } })
      }
      return json(res, 404, { error: { message: 'not found (try /v1/models, /v1/chat/completions, /health)' } })
    } catch (e) {
      log('gateway error: ' + (e?.message || e))
      return json(res, 500, { error: { message: String(e?.message || e) } })
    }
  })
}
