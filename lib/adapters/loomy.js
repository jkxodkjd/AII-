// Loomy（讯飞 loomyad）协议适配器 —— 移植自 All-in v1.3.10-test（LoomyAuth.java + GatewayServer.java）
// 聊天端点固定走 gateway 域；session token 既放 token 头也放 Bearer。
import crypto from 'node:crypto'

const GATEWAY = 'https://loomyad.xunfei.cn'

function randomHex(n) {
  return crypto.randomBytes(Math.ceil(n / 2)).toString('hex').slice(0, n)
}

/** Loomy 2.0.0 桌面设备 ID：按账号 uid 确定性派生（SHA-256），与 All-in 客户端一致。 */
export function loomyDeviceId(uid) {
  const who = String(uid || '').trim()
  if (!who) return ''
  const h = crypto.createHash('sha256').update(`loomy-device:${who}`).digest('hex')
  const variant = (parseInt(h[16], 16) & 0x3) | 0x8
  return `desktop-${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${variant.toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`
}

/** 聊天请求头：token 头 + Bearer + 桌面客户端指纹（X-Loomy-* / traceparent / TurnId）。 */
export function loomyHeaders(token, account = {}) {
  const headers = {
    'content-type': 'application/json',
    token,
    authorization: `Bearer ${token}`,
    'x-loomy-client': 'loomy-desktop/2.0.0',
    'x-loomy-kernel': 'pi/1.4.0',
    traceparent: `00-${randomHex(32)}-${randomHex(16)}-01`,
    turnid: crypto.randomUUID(),
  }
  const uid = String(account.uid || account.userId || account.accountId || '')
  const device = loomyDeviceId(uid)
  if (device) headers['x-loomy-device-id'] = device
  return headers
}

export function loomyChatUrl() {
  return `${GATEWAY}/api/v1/chat/completions`
}

export function loomyModelsUrl() {
  return `${GATEWAY}/api/v1/models`
}
