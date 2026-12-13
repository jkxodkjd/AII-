// local-gateway / lib/index.js
//
// 一个**纯插件**的 OpenAI 兼容网关（不依赖 All In APK）：
//   · 引擎里自己监听 host:port（默认 127.0.0.1:8848），对任意客户端提供 /v1/models、/v1/chat/completions
//   · 转发到你已配置的上游 provider（首启从 DSH profile 自动导入，可面板增删改）
//   · 原生面板 + 网页面板管理（看板在 harness 同源路由 /local-gateway/dashboard）
//   · 模型工具 gateway，让助手查状态 / 列模型 / 列供应商 / 复制端点

import { readFileSync, writeFileSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'
import { loadStore, publicStore, saveStore } from './store.js'
import { createGatewayServer, stats, refreshProviderModels } from './gateway.js'
import { importAllInAccounts, exportConfig, importConfig } from './accounts.js'
import * as tunnel from './tunnel.js'
import * as checkin from './checkin.js'
import { importLatestAllIn } from './checkin-accounts.js'
import { PREFIX, createRoutes } from './routes.js'

export const name = 'local-gateway'
export { PREFIX }

let logger = null
function log(...a) {
  try {
    if (logger?.info) logger.info('[local-gateway]', ...a)
    else console.log('[local-gateway]', ...a)
  } catch {
    /* ignore */
  }
}

// ── 独立网关监听 ───────────────────────────────────────────────────────────
let server = null
const listenState = { ok: false, host: '', port: 0, error: '' }

function stopServer() {
  return new Promise((resolve) => {
    const s = server
    server = null
    if (!s) return resolve()
    try {
      s.close(() => resolve())
    } catch {
      resolve()
    }
    setTimeout(resolve, 1500)
  })
}

function startServer() {
  return new Promise(async (resolve) => {
    await stopServer()
    const cfg = loadStore()
    const srv = createGatewayServer(() => loadStore(), (m) => log(m))
    let settled = false
    const done = () => {
      if (settled) return
      settled = true
      resolve({ ...listenState })
    }
    srv.once('error', (e) => {
      listenState.ok = false
      listenState.host = cfg.host
      listenState.port = cfg.port
      listenState.error = e?.code === 'EADDRINUSE' ? `端口 ${cfg.port} 已被占用` : String(e?.message || e)
      log('监听失败：' + listenState.error)
      done()
    })
    try {
      srv.listen(cfg.port, cfg.host, () => {
        server = srv
        listenState.ok = true
        listenState.host = cfg.host
        listenState.port = cfg.port
        listenState.error = ''
        log(`网关已监听 http://${cfg.host}:${cfg.port}/v1 （provider ${cfg.providers.length} 个）`)
        done()
      })
    } catch (e) {
      listenState.ok = false
      listenState.error = String(e?.message || e)
      done()
    }
    srv.unref?.()
  })
}

async function restart() {
  return startServer()
}

/** 启动后自动把所有 provider 的模型清单补齐（无需手动点「刷新模型」）。 */
async function autoRefreshModels() {
  const cfg = loadStore()
  const provs = cfg.providers.filter((p) => p.enabled && p.baseURL)
  const results = await Promise.allSettled(provs.map(async (p) => ({ id: p.id, models: await refreshProviderModels(p, 8000) })))
  const upd = {}
  for (const r of results) {
    if (r.status === 'fulfilled' && r.value.models && r.value.models.length) upd[r.value.id] = r.value.models
  }
  if (Object.keys(upd).length) {
    const cur = loadStore()
    const list = cur.providers.map((p) => (upd[p.id] ? { ...p, models: [...new Set(upd[p.id])] } : p))
    saveStore({ providers: list })
    log('自动补全模型：' + Object.keys(upd).join(','))
  }
}

const ctl = {
  listenState,
  restart,
  refreshModels: (p) => refreshProviderModels(p),
}

// ── 面板数据 ───────────────────────────────────────────────────────────────
function lanIPs() {
  const out = []
  try {
    for (const list of Object.values(networkInterfaces())) {
      for (const it of list || []) if (it && it.family === 'IPv4' && !it.internal) out.push(it.address)
    }
  } catch {
    /* ignore */
  }
  return out
}
function apiUrls() {
  const cfg = loadStore()
  const port = listenState.port || cfg.port
  const host = listenState.host || cfg.host
  const u = [`http://127.0.0.1:${port}/v1`]
  if (host === '0.0.0.0' || host === '::') for (const ip of lanIPs()) u.push(`http://${ip}:${port}/v1`)
  return [...new Set(u)]
}
function findLatestAllIn() {
  const dirs = ['/sdcard/Download/DSH-Go/loomy', '/sdcard/Download/QQ', '/sdcard/Download']
  const cands = []
  for (const d of dirs) {
    try {
      for (const f of readdirSync(d)) {
        if (!/^AllIn-.*\.json$/i.test(f)) continue
        try {
          cands.push({ path: join(d, f), m: statSync(join(d, f)).mtimeMs })
        } catch {
          /* ignore */
        }
      }
    } catch {
      /* ignore */
    }
  }
  cands.sort((a, b) => b.m - a.m)
  return cands[0] ? cands[0].path : ''
}
function buildPanel() {
  const s = publicStore()
  const enabled = s.providers.filter((p) => p.enabled)
  const modelCount = enabled.reduce((n, p) => n + (p.models || []).length, 0)
  const ls = listenState
  const statusText = ls.ok ? `监听中 ${ls.host}:${ls.port}` : ls.error || '未监听'
  const tone = ls.ok ? 'good' : 'bad'
  const providers = s.providers.length
    ? s.providers.map((p) => ({
        title: p.name + (p.enabled ? '' : '（停用）'),
        subtitle: `${p.baseURL} · key:${p.keySet ? p.keyTail : '无'} · 模型 ${p.models.length}`,
        tone: p.enabled ? 'good' : 'muted',
      }))
    : [{ title: '还没有供应商', subtitle: '在网页看板点「从 DSH 重新导入」，或手动添加' }]
  return {
    statusText,
    tone,
    port: String(ls.port || s.port),
    host: ls.host || s.host,
    providerCount: String(s.providers.length),
    enabledCount: String(enabled.length),
    modelCount: String(modelCount),
    requests: String(stats.total.requests),
    tokens: String(stats.total.tokens),
    failed: String(stats.total.failed),
    gatewayKey: s.gatewayKey,
    api: apiUrls().join('\n'),
    ...(() => {
      const t = tunnel.tunnelState()
      return {
        tunnelRunning: t.running,
        tunnelText: t.url ? '公网：' + t.shareUrl : t.running ? '连接中…（几秒后出链接）' : '未开启',
        tunnelShare: t.shareUrl || '',
      }
    })(),
    providers,
    out: ls.ok ? '外部客户端用 Bearer 网关口令访问 /v1。' : '监听失败：' + (ls.error || '未知'),
    ...(() => {
      let ck
      try {
        ck = checkin.snapshot()
      } catch {
        ck = { completed: 0, supported: 0, day: '', autoEnabled: true, accounts: [] }
      }
      const lines = (ck.accounts || []).slice(0, 8).map((a) => `· ${a.providerName} ${a.name}：${a.message || a.outcome}`)
      return {
        ckSummary: `${ck.completed}/${ck.supported} 已签 · ${ck.day}`,
        ckAuto: '自动签到：' + (ck.autoEnabled ? '开' : '关'),
        ckList: lines.length ? lines.join('\n') : '还没有签到账号（点「导入账号」从 All In 导出）',
      }
    })(),
  }
}

function stripLine() {
  const s = publicStore()
  const enabled = s.providers.filter((p) => p.enabled)
  if (!listenState.ok) return { text: '网关 · 未监听', tone: 'bad' }
  return { text: `网关 :${listenState.port} · ${enabled.length} 供应商`, tone: 'good' }
}

// ── 工具 ───────────────────────────────────────────────────────────────────
const TOOL_DESCRIPTION =
  '本机 OpenAI 兼容网关（local-gateway，自监听端口，不依赖 All In APK）。' +
  'action=status 状态（监听地址/端口/provider/模型/请求）；action=models 列可用模型（provider/model）；' +
  'action=providers 列供应商；action=endpoint 取接入端点与网关口令（给外部客户端用）；' +
  'action=usage 看用量。管理供应商/端口请用网页看板（侧栏「网关」）。'

const TOOL_PARAMETERS = {
  type: 'object',
  properties: { action: { type: 'string', enum: ['status', 'models', 'providers', 'endpoint', 'usage'], description: '要做什么。' } },
  required: ['action'],
  additionalProperties: false,
}

async function runTool(args) {
  const a = String(args?.action || 'status')
  if (a === 'status') {
    const p = buildPanel()
    return {
      ok: true,
      code: '',
      text: `本地网关：${p.statusText}\n供应商 ${p.enabledCount}/${p.providerCount} 启用 · 模型 ${p.modelCount}\n请求 ${p.requests} · Token ${p.tokens} · 失败 ${p.failed}`,
    }
  }
  if (a === 'providers') {
    const s = publicStore()
    if (!s.providers.length) return { ok: true, code: '', text: '还没有供应商（网页看板「从 DSH 重新导入」）。' }
    return { ok: true, code: '', text: s.providers.map((p) => `· ${p.id} ${p.enabled ? '' : '(停用) '}key:${p.keySet ? 'Y' : 'N'} 模型 ${p.models.length} → ${p.baseURL}`).join('\n') }
  }
  if (a === 'models') {
    const s = publicStore()
    const ids = []
    for (const p of s.providers.filter((x) => x.enabled)) for (const m of p.models) ids.push(`${p.id}/${m}`)
    return { ok: true, code: '', text: ids.length ? ids.join('\n') : '没有模型（给 provider 点「刷新模型」或手动加）。' }
  }
  if (a === 'endpoint') {
    const s = publicStore()
    const port = listenState.port || s.port
    return { ok: true, code: '', text: `Base URL: http://127.0.0.1:${port}/v1\n网关口令: ${s.gatewayKey}` }
  }
  if (a === 'usage') {
    const byP = Object.entries(stats.byProvider || {})
    return { ok: true, code: '', text: `总请求 ${stats.total.requests} · Token ${stats.total.tokens} · 失败 ${stats.total.failed}\n` + (byP.length ? byP.map(([id, v]) => `· ${id}: 请求 ${v.requests} tok ${v.tokens}`).join('\n') : '（暂无分供应商用量）') }
  }
  return { ok: false, code: 'E_ACTION', text: '未知 action：' + a }
}

function toolDefinition() {
  return {
    name: 'gateway',
    description: TOOL_DESCRIPTION,
    parameters: TOOL_PARAMETERS,
    output: {
      schema: { type: 'object', properties: { ok: { type: 'boolean' }, code: { type: 'string' }, text: { type: 'string' } }, required: ['ok', 'code', 'text'], additionalProperties: false },
      render(_a, v) {
        return [{ type: 'text', text: String(v?.text ?? '') }]
      },
    },
    async execute(rawArgs) {
      try {
        const r = await runTool(rawArgs ?? {})
        return { ok: r.ok, code: r.code || '', text: r.ok ? r.text : '⚠️ ' + r.text }
      } catch (e) {
        return { ok: false, code: 'E_INTERNAL', text: '执行出错：' + String(e?.message || e) }
      }
    },
  }
}

// ── 装配 ───────────────────────────────────────────────────────────────────
export function apply(ctx) {
  logger = ctx?.logger ?? null
  // 签到：启动时导入手机上的 All In 账号导出 + 启动自动签到调度
  try {
    importLatestAllIn()
  } catch (e) {
    log('导入签到账号失败：' + (e?.message || e))
  }
  try {
    checkin.startAuto((m) => log(m))
  } catch (e) {
    log('启动签到调度失败：' + (e?.message || e))
  }
  // 启动独立网关
  startServer()
    .then(() => autoRefreshModels())
    .catch((e) => log('startServer 失败：' + (e?.message || e)))
  try {
    ctx.effect(() => () => stopServer(), 'local-gateway: server')
  } catch {
    /* 某些上下文没有 effect */
  }

  // 模型工具
  ctx.inject(['tools'], (inner) => {
    inner.tools.register(toolDefinition())
  })

  // harness 同源管理路由 + 看板
  ctx.inject(['webServer'], (webCtx) => {
    const handler = createRoutes(ctl)
    webCtx.effect(
      () => webCtx.webServer.register({ kind: 'prefix', path: PREFIX, handler: (req, res) => handler(req, res) }),
      'local-gateway: /local-gateway routes',
    )
  })

  // 原生界面
  ctx.inject(['dshGo'], (inner) => {
    inner.dshGo.on('gw-status', () => ({
      pending: { label: '查询网关', timeoutMs: 8000 },
      result: async () => {
        const p = buildPanel()
        return { toast: p.tone === 'good' ? `网关 :${p.port} · ${p.modelCount} 模型` : '网关未监听' }
      },
    }))
    inner.dshGo.on('gw-endpoint', () => {
      const s = publicStore()
      const port = listenState.port || s.port
      return { copy: `Base URL: http://127.0.0.1:${port}/v1\nAuthorization: Bearer ${s.gatewayKey}`, toast: '接入信息已复制' }
    })

    inner.dshGo.strip('gw-strip', (scope, emit) => {
      let stopped = false
      const tick = () => {
        if (stopped) return
        const l = stripLine()
        emit({ text: l.text, icon: 'server', tone: l.tone })
      }
      tick()
      const t = setInterval(tick, 20000)
      t.unref?.()
      return () => {
        stopped = true
        clearInterval(t)
      }
    })

    inner.dshGo.panel('gateway', {
      view: () => ({
        v: 2,
        type: 'stack',
        title: '本地网关',
        children: [
          { type: 'callout', text: { $: 'data.statusText' }, tone: { $: 'data.tone' } },
          { type: 'keyValue', items: [
            ['地址', { $: 'data.host' }],
            ['端口', { $: 'data.port' }],
            ['模型', { $: 'data.modelCount' }],
            ['请求', { $: 'data.requests' }],
            ['Token', { $: 'data.tokens' }],
            ['网关口令', { $: 'data.gatewayKey' }],
          ] },
          { type: 'text', text: '接入地址（外部客户端填）', style: { weight: 'bold' } },
          { type: 'text', text: { $: 'data.api' } },
          { type: 'actions', items: [
            { label: '复制网关口令', action: 'copy-key' },
            { label: '复制 Base URL', action: 'copy-api' },
            { label: '复制接入信息', action: 'copy-access' },
          ] },
          { type: 'text', text: '局域网共享（让别的设备也能用）', style: { weight: 'bold' } },
          { type: 'actions', items: [
            { label: '开启局域网 0.0.0.0', action: 'lan-on' },
            { label: '仅本机', action: 'lan-off' },
          ] },
          { type: 'text', text: '导入 All In 账号 / 配置', style: { weight: 'bold' } },
          { type: 'textField', label: '导出文件路径', bind: 'data.form.allinPath', placeholder: '/sdcard/Download/DSH-Go/loomy/AllIn-....json' },
          { type: 'actions', items: [
            { label: '导入账号', action: 'import-allin', args: { $: 'data.form' } },
            { label: '导入最新导出', action: 'import-latest' },
          ] },
          { type: 'textField', label: '配置链接 / 账号链接', bind: 'data.form.importUrl', placeholder: 'https://...' },
          { type: 'actions', items: [
            { label: '从链接导入', action: 'import-url', args: { $: 'data.form' } },
            { label: '复制配置', action: 'copy-config' },
            { label: '导出配置到手机', action: 'export-config' },
            { label: '刷新', action: 'refresh' },
          ] },
          { type: 'text', text: '内网穿透（公网分享，不局限局域网）', style: { weight: 'bold' } },
          { type: 'text', text: { $: 'data.tunnelText' } },
          { type: 'actions', items: [
            { label: '开启穿透', action: 'tunnel-on' },
            { label: '关闭穿透', action: 'tunnel-off' },
            { label: '复制公网链接', action: 'copy-tunnel' },
          ] },
          { type: 'text', text: { $: 'data.ckSummary' }, style: { weight: 'bold' } },
          { type: 'text', text: { $: 'data.ckList' } },
          { type: 'actions', items: [
            { label: '全部查询', action: 'ck-queryall' },
            { label: '全部签到', action: 'ck-runall' },
            { label: '自动开关', action: 'ck-toggleauto' },
            { label: '导入账号', action: 'ck-import' },
          ] },
          { type: 'text', text: { $: 'data.out' }, tone: 'muted' },
        ],
      }),
      data: (scope, emit) => {
        let stopped = false
        let first = true
        const tick = () => {
          if (stopped) return
          const d = buildPanel()
          if (first) {
            d.form = { allinPath: '', importUrl: '' }
            first = false
          }
          emit(d)
        }
        tick()
        const t = setInterval(tick, 20000)
        t.unref?.()
        return () => {
          stopped = true
          clearInterval(t)
        }
      },
      actions: {
        refresh: async () => ({ patch: buildPanel(), toast: '已刷新' }),
        'copy-key': () => {
          const s = publicStore()
          return { copy: s.gatewayKey, toast: '网关口令已复制' }
        },
        'copy-api': () => ({ copy: apiUrls().join('\n'), toast: 'Base URL 已复制' }),
        'copy-access': () => {
          const s = publicStore()
          return { copy: `Base URL: ${apiUrls()[0]}\nAuthorization: Bearer ${s.gatewayKey}`, toast: '接入信息已复制' }
        },
        'tunnel-on': () => ({
          pending: { label: '开启穿透', timeoutMs: 25000 },
          result: async () => {
            const port = listenState.port || publicStore().port
            tunnel.startTunnel(port, () => {})
            const deadline = Date.now() + 18000
            while (Date.now() < deadline) {
              const st = tunnel.tunnelState()
              if (st.url || st.error) break
              await new Promise((r) => setTimeout(r, 1000))
            }
            const st = tunnel.tunnelState()
            return { patch: buildPanel(), toast: st.url ? '公网已就绪' : st.error ? st.error.slice(0, 40) : '还在连接，稍后刷新看链接' }
          },
        }),
        'tunnel-off': () => {
          tunnel.stopTunnel()
          return { patch: buildPanel(), toast: '已关闭穿透' }
        },
        'ck-queryall': () => ({
          pending: { label: '签到查询中', timeoutMs: 60000 },
          result: async () => {
            const snap = checkin.snapshot()
            for (const a of snap.accounts.filter((x) => x.supported)) {
              try {
                await checkin.query(a.provider, a.accountId)
              } catch {
                /* ignore single */
              }
            }
            return { patch: buildPanel(), toast: '查询完成' }
          },
        }),
        'ck-runall': () => ({
          pending: { label: '签到中', timeoutMs: 60000 },
          result: async () => {
            const r = await checkin.enqueue('', '', false)
            return { patch: buildPanel(), toast: r.accepted ? '已签到 ' + ((r.results || []).length) + ' 个' : '有任务在跑' }
          },
        }),
        'ck-toggleauto': () => {
          const s = checkin.snapshot()
          const st = checkin.setAuto(!s.autoEnabled)
          return { patch: buildPanel(), toast: '自动签到 ' + (st.autoEnabled ? '开' : '关') }
        },
        'ck-import': () => ({
          pending: { label: '导入中', timeoutMs: 30000 },
          result: async () => {
            const r = importLatestAllIn()
            return { patch: buildPanel(), toast: '导入文件 ' + r.files + ' 个' }
          },
        }),
        'copy-tunnel': () => {
          const t = tunnel.tunnelState()
          if (!t.shareUrl) return { toast: '还没开启或链接未就绪' }
          const s = publicStore()
          return { copy: `Base URL: ${t.shareUrl}\nAuthorization: Bearer ${s.gatewayKey}`, toast: '公网链接+口令已复制' }
        },
        'lan-on': () => ({
          pending: { label: '开启局域网', timeoutMs: 10000 },
          result: async () => {
            saveStore({ host: '0.0.0.0' })
            const l = await restart()
            return { patch: buildPanel(), toast: l.ok ? '已开启：' + (apiUrls()[1] || apiUrls()[0]) : '监听失败：' + (l.error || '') }
          },
        }),
        'lan-off': () => ({
          pending: { label: '改回本机', timeoutMs: 10000 },
          result: async () => {
            saveStore({ host: '127.0.0.1' })
            const l = await restart()
            return { patch: buildPanel(), toast: l.ok ? '已改回仅本机' : '监听失败：' + (l.error || '') }
          },
        }),
        'import-allin': (scope, event) => {
          const v = event?.value && typeof event.value === 'object' ? event.value : {}
          const path = String(v.allinPath || '').trim()
          if (!path) return { toast: '先填导出文件路径' }
          return {
            pending: { label: '导入账号', timeoutMs: 20000 },
            result: async () => {
              try {
                const obj = JSON.parse(readFileSync(path, 'utf8'))
                const r = importAllInAccounts(obj)
                if (!r.ok) return { toast: '导入失败：' + (r.error || '') }
                const d = buildPanel()
                d.form = { allinPath: '', importUrl: '' }
                return { patch: d, toast: '已导入 ' + (r.imported || []).length + ' 个供应商' }
              } catch (e) {
                return { toast: '读取失败：' + String(e?.message || e).slice(0, 30) }
              }
            },
          }
        },
        'import-latest': () => ({
          pending: { label: '找并导入', timeoutMs: 20000 },
          result: async () => {
            const path = findLatestAllIn()
            if (!path) return { toast: '没找到 AllIn-*.json 导出文件' }
            try {
              const obj = JSON.parse(readFileSync(path, 'utf8'))
              const r = importAllInAccounts(obj)
              if (!r.ok) return { toast: '导入失败：' + (r.error || '') }
              const d = buildPanel()
              d.form = { allinPath: '', importUrl: '' }
              return { patch: d, toast: '已导入 ' + (r.imported || []).length + ' 个（' + path.split('/').pop().slice(0, 22) + '）' }
            } catch (e) {
              return { toast: '读取失败：' + String(e?.message || e).slice(0, 30) }
            }
          },
        }),
        'import-url': (scope, event) => {
          const v = event?.value && typeof event.value === 'object' ? event.value : {}
          const url = String(v.importUrl || '').trim()
          if (!url) return { toast: '先填链接' }
          return {
            pending: { label: '拉取导入', timeoutMs: 20000 },
            result: async () => {
              try {
                const res = await fetch(url, { signal: AbortSignal.timeout(10000) })
                if (!res.ok) return { toast: '链接 HTTP ' + res.status }
                const obj = await res.json()
                if (obj.format === 'all-in-accounts') {
                  const r = importAllInAccounts(obj)
                  if (!r.ok) return { toast: '导入失败：' + (r.error || '') }
                  const d = buildPanel()
                  d.form = { allinPath: '', importUrl: '' }
                  return { patch: d, toast: '已导入账号 ' + (r.imported || []).length }
                }
                if (obj.format === 'local-gateway-config') {
                  const r = importConfig(obj)
                  if (!r.ok) return { toast: '导入失败：' + (r.error || '') }
                  await restart()
                  const d = buildPanel()
                  d.form = { allinPath: '', importUrl: '' }
                  return { patch: d, toast: '配置已导入' }
                }
                return { toast: '无法识别的配置' }
              } catch (e) {
                return { toast: '失败：' + String(e?.message || e).slice(0, 30) }
              }
            },
          }
        },
        'copy-config': () => {
          const j = JSON.stringify(exportConfig())
          if (j.length > 7800) return { toast: '配置较大，用「导出配置到手机」' }
          return { copy: j, toast: '配置已复制' }
        },
        'export-config': () => {
          try {
            const dir = '/sdcard/Download/DSH-Go'
            try {
              mkdirSync(dir, { recursive: true })
            } catch {
              /* ignore */
            }
            const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
            const file = join(dir, `local-gateway-config-${ts}.json`)
            writeFileSync(file, JSON.stringify(exportConfig(), null, 2))
            return { copy: file, toast: '已导出到手机，路径已复制' }
          } catch (e) {
            return { toast: '导出失败：' + String(e?.message || e).slice(0, 30) }
          }
        },
      },
    })
  })
}

export { runTool, buildPanel }
