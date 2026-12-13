// local-gateway / lib/routes.js
// harness 同源管理路由（webServer 前缀 /local-gateway）。UI 与 API 都在这里，浏览器不用跨域。
// 独立对外网关是另一个 http.Server（见 gateway.js），只管 /v1 转发；本文件只管管理。

import os from 'node:os'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { loadStore, saveStore, publicStore, reseed } from './store.js'
import { importAllInAccounts, exportConfig, importConfig } from './accounts.js'
import { stats } from './gateway.js'
import * as tunnel from './tunnel.js'
import * as checkin from './checkin.js'
import { importAllInAccounts as importCheckinAccounts, importLatestAllIn } from './checkin-accounts.js'
import { dashboardHtml } from './pages.js'

export const PREFIX = '/local-gateway'

function json(res, code, body) {
  const t = JSON.stringify(body)
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(t), 'cache-control': 'no-store' })
  res.end(t)
}
function html(res, code, body) {
  res.writeHead(code, { 'content-type': 'text/html; charset=utf-8', 'content-length': Buffer.byteLength(body), 'cache-control': 'no-store' })
  res.end(body)
}
function readBody(req, limit = 256 * 1024) {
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
async function readJson(req) {
  try {
    return JSON.parse((await readBody(req)) || '{}')
  } catch {
    return null
  }
}

async function fetchJsonUrl(u) {
  const r = await fetch(u, { signal: AbortSignal.timeout(10000) })
  if (!r.ok) throw new Error('链接返回 HTTP ' + r.status)
  const t = await r.text()
  try {
    return JSON.parse(t)
  } catch {
    throw new Error('链接返回的不是 JSON')
  }
}

/** 从 {json|url|path} 里取出一份对象；json 可以是一段 JSON 文本，也可以是一个 URL。 */
async function loadSource(b, readFileSyncFn) {
  if (!b) return null
  if (b.json !== undefined && b.json !== null && String(b.json).trim() !== '') {
    let o = b.json
    if (typeof o === 'string') {
      const s = o.trim()
      if (/^https?:\/\//i.test(s)) return await fetchJsonUrl(s)
      try {
        return JSON.parse(s)
      } catch {
        throw new Error('粘贴的内容不是合法 JSON')
      }
    }
    return o
  }
  if (b.url) return await fetchJsonUrl(String(b.url).trim())
  if (b.path) return JSON.parse(readFileSyncFn(String(b.path), 'utf8'))
  return null
}

function lanIPs() {
  const out = []
  try {
    for (const list of Object.values(os.networkInterfaces())) {
      for (const it of list || []) {
        if (it && it.family === 'IPv4' && !it.internal) out.push(it.address)
      }
    }
  } catch {
    /* ignore */
  }
  return out
}

function endpoints(ctl) {
  const cfg = loadStore()
  const port = ctl.listenState?.port || cfg.port
  const host = ctl.listenState?.host || cfg.host
  const list = []
  list.push(`http://127.0.0.1:${port}/v1`)
  if (host === '0.0.0.0' || host === '::') for (const ip of lanIPs()) list.push(`http://${ip}:${port}/v1`)
  return [...new Set(list)]
}

function sanitizeProvider(input, existing) {
  if (!input || typeof input !== 'object') return { error: 'provider 无效' }
  const id = String(input.id || '').trim()
  if (!/^[A-Za-z0-9_.-]{1,64}$/.test(id)) return { error: 'ID 只能字母数字 _ . - ，1–64 位' }
  const baseURL = String(input.baseURL || '').trim().replace(/\/+$/, '')
  if (!/^https?:\/\//i.test(baseURL)) return { error: 'Base URL 必须 http(s):// 开头' }
  const models = Array.isArray(input.models) ? input.models.map((m) => String(m).trim()).filter(Boolean).slice(0, 200) : existing ? existing.models : []
  const apiKey = input.apiKey !== undefined && String(input.apiKey).trim() !== '' ? String(input.apiKey).trim() : existing ? existing.apiKey : ''
  return {
    provider: {
      id,
      name: String(input.name || id).trim(),
      api: String(input.api || 'openai-completions'),
      baseURL,
      apiKey,
      models: [...new Set(models)],
      enabled: input.enabled !== undefined ? !!input.enabled : existing ? existing.enabled : true,
    },
  }
}

export function createRoutes(ctl) {
  return async function handle(req, res) {
    const url = new URL(req.url ?? '/', 'http://local-gateway.invalid')
    const tail = url.pathname === PREFIX ? '/' : url.pathname.slice(PREFIX.length)
    try {
      if (tail === '/' || tail === '/dashboard') return html(res, 200, dashboardHtml())

      if (tail === '/api/state') {
        return json(res, 200, {
          ok: true,
          config: publicStore(),
          stats,
          listen: ctl.listenState,
          endpoints: { list: endpoints(ctl) },
          tunnel: tunnel.tunnelState(),
        })
      }

      if (tail === '/api/tunnel/state') {
        return json(res, 200, { ...tunnel.tunnelState(), gatewayKey: loadStore().gatewayKey })
      }
      if (tail === '/api/tunnel/start' && req.method === 'POST') {
        const cfg = loadStore()
        const port = ctl.listenState?.port || cfg.port
        return json(res, 200, tunnel.startTunnel(port, () => {}))
      }
      if (tail === '/api/tunnel/stop') {
        tunnel.stopTunnel()
        return json(res, 200, { ok: true, ...tunnel.tunnelState() })
      }

      if (tail === '/api/config') {
        if (req.method !== 'POST') return json(res, 405, { ok: false, error: 'POST only' })
        const b = await readJson(req)
        if (!b) return json(res, 400, { ok: false, error: '请求体不是 JSON' })
        const patch = {}
        if (b.host !== undefined) {
          const h = String(b.host).trim()
          if (!/^[A-Za-z0-9_.:*-]+$/.test(h)) return json(res, 400, { ok: false, error: 'host 非法' })
          patch.host = h
        }
        if (b.port !== undefined) {
          const p = Number(b.port)
          if (!Number.isInteger(p) || p < 1024 || p > 65535) return json(res, 400, { ok: false, error: '端口需 1024–65535' })
          patch.port = p
        }
        if (b.gatewayKey !== undefined) patch.gatewayKey = String(b.gatewayKey).trim()
        saveStore(patch)
        const listen = await ctl.restart()
        return json(res, 200, { ok: true, listen })
      }

      if (tail === '/api/providers') {
        if (req.method !== 'POST') return json(res, 405, { ok: false, error: 'POST only' })
        const b = await readJson(req)
        if (!b || !b.provider) return json(res, 400, { ok: false, error: '缺 provider' })
        const cfg = loadStore()
        const existing = cfg.providers.find((p) => p.id === String(b.provider.id || '').trim())
        const r = sanitizeProvider(b.provider, existing)
        if (r.error) return json(res, 400, { ok: false, error: r.error })
        const list = cfg.providers.slice()
        const idx = list.findIndex((p) => p.id === r.provider.id)
        if (idx >= 0) list[idx] = r.provider
        else list.push(r.provider)
        saveStore({ providers: list })
        return json(res, 200, { ok: true })
      }

      if (tail === '/api/providers/delete') {
        const b = await readJson(req)
        const id = String(b?.id || '')
        const cfg = loadStore()
        saveStore({ providers: cfg.providers.filter((p) => p.id !== id) })
        return json(res, 200, { ok: true })
      }

      if (tail === '/api/providers/toggle') {
        const b = await readJson(req)
        const id = String(b?.id || '')
        const cfg = loadStore()
        const list = cfg.providers.map((p) => (p.id === id ? { ...p, enabled: !!b.enabled } : p))
        saveStore({ providers: list })
        return json(res, 200, { ok: true })
      }

      if (tail === '/api/providers/refresh') {
        const b = await readJson(req)
        const id = String(b?.id || '')
        const cfg = loadStore()
        const p = cfg.providers.find((x) => x.id === id)
        if (!p) return json(res, 404, { ok: false, error: '没有这个供应商' })
        const models = await ctl.refreshModels(p)
        if (!models) return json(res, 502, { ok: false, error: '上游 /v1/models 拉取失败' })
        const list = cfg.providers.map((x) => (x.id === id ? { ...x, models } : x))
        saveStore({ providers: list })
        return json(res, 200, { ok: true, models })
      }

      if (tail === '/api/reseed') {
        reseed()
        return json(res, 200, { ok: true })
      }

      if (tail === '/api/import-allin') {
        const b = (await readJson(req)) || {}
        let obj = b.json
        if (typeof obj === 'string') {
          try {
            obj = JSON.parse(obj)
          } catch {
            return json(res, 400, { ok: false, error: '粘贴的内容不是合法 JSON' })
          }
        }
        if (!obj && b.path) {
          try {
            obj = JSON.parse(readFileSync(String(b.path), 'utf8'))
          } catch (e) {
            return json(res, 400, { ok: false, error: '读取文件失败：' + (e?.message || e) })
          }
        }
        if (!obj) return json(res, 400, { ok: false, error: '缺 json（粘贴内容）或 path（手机文件路径）' })
        const r = importAllInAccounts(obj)
        return json(res, r.ok ? 200 : 400, r)
      }

      if (tail === '/api/export') {
        const data = exportConfig()
        const t = JSON.stringify(data, null, 2)
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'content-disposition': 'attachment; filename="local-gateway-config.json"', 'content-length': Buffer.byteLength(t), 'cache-control': 'no-store' })
        return res.end(t)
      }

      if (tail === '/api/export-file') {
        const data = exportConfig()
        const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
        const dir = process.env.LOCAL_GATEWAY_EXPORT_DIR || '/sdcard/Download/DSH-Go'
        try {
          mkdirSync(dir, { recursive: true })
        } catch {
          /* ignore */
        }
        const file = join(dir, `local-gateway-config-${ts}.json`)
        try {
          writeFileSync(file, JSON.stringify(data, null, 2))
        } catch (e) {
          return json(res, 500, { ok: false, error: '写文件失败：' + (e?.message || e) })
        }
        return json(res, 200, { ok: true, path: file })
      }

      if (tail === '/api/import-config') {
        const b = (await readJson(req)) || {}
        let obj = b.json
        if (typeof obj === 'string') {
          try {
            obj = JSON.parse(obj)
          } catch {
            return json(res, 400, { ok: false, error: '粘贴的内容不是合法 JSON' })
          }
        }
        if (!obj && b.path) {
          try {
            obj = JSON.parse(readFileSync(String(b.path), 'utf8'))
          } catch (e) {
            return json(res, 400, { ok: false, error: '读取文件失败：' + (e?.message || e) })
          }
        }
        if (!obj) return json(res, 400, { ok: false, error: '缺 json 或 path' })
        const r = importConfig(obj)
        if (r.ok) {
          const listen = await ctl.restart()
          return json(res, 200, { ...r, listen })
        }
        return json(res, 400, r)
      }

      if (tail === '/api/import-auto') {
        const b = (await readJson(req)) || {}
        let obj
        try {
          obj = await loadSource(b, readFileSync)
        } catch (e) {
          return json(res, 400, { ok: false, error: String(e?.message || e) })
        }
        if (!obj) return json(res, 400, { ok: false, error: '缺内容（粘贴 / 链接 / 文件路径）' })
        if (obj.format === 'all-in-accounts') {
          const r = importAllInAccounts(obj)
          return json(res, r.ok ? 200 : 400, { ...r, kind: 'accounts' })
        }
        if (obj.format === 'local-gateway-config') {
          const r = importConfig(obj)
          if (r.ok) {
            const listen = await ctl.restart()
            return json(res, 200, { ...r, kind: 'config', listen })
          }
          return json(res, 400, { ...r, kind: 'config' })
        }
        if (obj.id && obj.baseURL) {
          const cfg = loadStore()
          const existing = cfg.providers.find((p) => p.id === obj.id)
          const rr = sanitizeProvider(obj, existing)
          if (rr.error) return json(res, 400, { ok: false, error: rr.error })
          const list = cfg.providers.slice()
          const idx = list.findIndex((p) => p.id === rr.provider.id)
          if (idx >= 0) list[idx] = { ...list[idx], ...rr.provider }
          else list.push(rr.provider)
          saveStore({ providers: list })
          return json(res, 200, { ok: true, kind: 'provider', id: rr.provider.id })
        }
        return json(res, 400, { ok: false, error: '无法识别的配置（支持 all-in-accounts / local-gateway-config / {id,baseURL,...}）' })
      }

      // ── 每日签到（查询 / 状态 / 手动 / 自动） ──
      if (tail === '/checkin/state') return json(res, 200, checkin.snapshot())
      if (tail === '/checkin/query' && req.method === 'POST') {
        const b = (await readJson(req)) || {}
        return json(res, 200, await checkin.query(String(b.provider || ''), String(b.id || '')))
      }
      if (tail === '/checkin/query-all' && req.method === 'POST') {
        const snap = checkin.snapshot()
        for (const a of snap.accounts.filter((x) => x.supported)) {
          try {
            await checkin.query(a.provider, a.accountId)
          } catch {
            /* ignore single failure */
          }
        }
        return json(res, 200, checkin.snapshot())
      }
      if (tail === '/checkin/run' && req.method === 'POST') {
        const b = (await readJson(req)) || {}
        return json(res, 200, await checkin.runOne(String(b.provider || ''), String(b.id || ''), false))
      }
      if (tail === '/checkin/run-all' && req.method === 'POST') {
        const b = (await readJson(req)) || {}
        return json(res, 200, await checkin.enqueue(String(b.provider || ''), '', false))
      }
      if (tail === '/checkin/auto' && req.method === 'POST') {
        const b = (await readJson(req)) || {}
        return json(res, 200, { ok: true, state: checkin.setAuto(b.autoEnabled !== false) })
      }
      if (tail === '/checkin/provider-auto' && req.method === 'POST') {
        const b = (await readJson(req)) || {}
        return json(res, 200, { ok: true, state: checkin.setProviderAuto(String(b.provider || ''), b.on !== false) })
      }
      if (tail === '/checkin/import' && req.method === 'POST') {
        const b = (await readJson(req)) || {}
        let obj = null
        try {
          obj = await loadSource(b, readFileSync)
        } catch (e) {
          return json(res, 400, { ok: false, error: String(e?.message || e) })
        }
        if (obj) {
          const r = importCheckinAccounts(obj)
          return json(res, r.ok ? 200 : 400, r)
        }
        const r = importLatestAllIn()
        return json(res, 200, r)
      }

      return json(res, 404, { ok: false, error: 'not found: ' + tail })
    } catch (e) {
      return json(res, 500, { ok: false, error: String(e?.message || e) })
    }
  }
}
