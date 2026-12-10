// local-gateway / lib/tunnel.js
// 内网穿透：spawn cloudflared quick tunnel（无需账号），把本机网关端口暴露成公网 https 链接。
// 外部客户端用  <public>/v1  +  网关口令  即可访问。

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const PLUGIN_DIR = fileURLToPath(new URL('..', import.meta.url))

const state = { running: false, url: '', error: '', engine: '', target: '', at: 0 }
let child = null
let buf = ''

function findBin() {
  const local = join(PLUGIN_DIR, 'bin', 'cloudflared')
  if (existsSync(local)) return local
  return 'cloudflared'
}

export function tunnelState() {
  const s = { ...state }
  s.shareUrl = state.url ? state.url.replace(/\/+$/, '') + '/v1' : ''
  return s
}

export function startTunnel(port, log = () => {}) {
  if (child) return tunnelState()
  stopTunnel()
  const bin = findBin()
  const target = `http://127.0.0.1:${port}`
  Object.assign(state, { running: true, url: '', error: '', engine: 'cloudflared', target, at: Date.now() })
  buf = ''
  try {
    child = spawn(bin, ['tunnel', '--url', target, '--no-autoupdate', '--protocol', 'http2', '--edge-ip-version', '4'], { stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (e) {
    state.running = false
    state.error = '启动 cloudflared 失败：' + (e?.message || e)
    return tunnelState()
  }
  const onData = (d) => {
    buf += d.toString()
    if (buf.length > 200000) buf = buf.slice(-100000)
    const m = buf.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i)
    if (m && !state.url) {
      state.url = m[0]
      log('tunnel 已就绪 ' + state.url)
    }
  }
  child.stdout?.on('data', onData)
  child.stderr?.on('data', onData)
  child.on('exit', (code) => {
    state.running = false
    if (!state.url) state.error = 'cloudflared 退出（code ' + code + '），可能是网络无法连到 cloudflare'
    child = null
  })
  child.on('error', (e) => {
    state.running = false
    state.error = 'cloudflared 错误：' + (e?.message || e)
    child = null
  })
  return tunnelState()
}

export function stopTunnel() {
  try {
    if (child) {
      child.kill('SIGTERM')
      child = null
    }
  } catch {
    /* ignore */
  }
  state.running = false
  state.url = ''
}
