// WorkBuddy（腾讯 copilot.tencent.com）协议适配器 —— 移植自 All-in v1.3.10-test
// （WorkBuddyPolicy.java headers() + GatewayServer.java 20819 行段）
// 聊天端点固定走 /v2/chat/completions；上游强制 stream:true。
// OAuth 账号只走 Bearer + X-Domain，绝不发 X-API-Key（发了边缘直接 not_found）；
// API-Key 账号（type=api 或 ck_/pt_ 前缀）才补 X-API-Key + X-User-Id 回退。
import crypto from 'node:crypto'
export function workbuddyHeaders(token, account = {}, opts = {}) {
  const isApiKey = account.type === 'api'
    || String(token).startsWith('ck_') || String(token).startsWith('pt_')
  const headers = {
    'content-type': 'application/json',
    authorization: `Bearer ${token}`,
    'user-agent': 'WorkBuddy/5.9.3 WorkBuddy/5.9.3 CLI/2.165.0',
    'x-requested-with': 'XMLHttpRequest',
    'x-product': 'SaaS',
    'x-ide-type': 'WorkBuddy',
    'x-ide-name': 'WorkBuddy',
    'x-ide-version': '5.9.3',
    'x-agent-intent': 'craft',
    'x-agent-purpose': 'conversation',
    'x-agent-type': 'main',
    'x-agent-runtime': 'local-agent',
    // WorkBuddyPolicy：聊天路由 Accept 是 application/json（仅 native /v1/messages 才是 SSE）
    'accept': 'application/json',
    'accept-encoding': 'identity',
    'x-stainless-retry-count': '0',
    'x-stainless-timeout': '1200',
    'x-stainless-lang': 'js',
    'x-stainless-package-version': '6.25.0',
    'x-stainless-os': 'Linux',
    'x-stainless-arch': 'arm64',
    'x-stainless-runtime': 'node',
    'x-stainless-runtime-version': 'v22.21.1',
    'x-conversation-id': crypto.randomUUID(),
    'x-conversation-request-id': crypto.randomUUID().replace(/-/g, ''),
    'x-conversation-message-id': crypto.randomUUID().replace(/-/g, ''),
    'x-request-id': crypto.randomUUID().replace(/-/g, ''),
  }
  if (isApiKey) {
    headers['x-api-key'] = token
    headers['x-domain'] = 'copilot.tencent.com'
    const uid = String(account.uid || '')
    headers['x-user-id'] = uid || `anonymous_${String(token).slice(-8)}`
  } else if (account.domain) {
    headers['x-domain'] = String(account.domain)
  }
  const uid = String(account.uid || '')
  if (uid && !isApiKey) headers['x-user-id'] = uid
  const ent = String(account.enterpriseId || '')
  if (ent) {
    headers['x-enterprise-id'] = ent
    headers['x-tenant-id'] = ent
  }
  return headers
}

export function workbuddyChatUrl() {
  return 'https://copilot.tencent.com/v2/chat/completions'
}

/** WorkBuddyRequestPolicy.transform() 移植：首条 system 消息 + max_tokens + role 归一。 */
export function transformWorkBuddyPayload(body) {
  const out = { ...body }
  const a = out.max_tokens != null
  const b = out.max_completion_tokens != null
  if (a) out.max_tokens = Math.trunc(Number(out.max_tokens)) || 0
  else if (b) out.max_tokens = Math.trunc(Number(out.max_completion_tokens)) || 0
  delete out.max_completion_tokens
  const messages = Array.isArray(out.messages) ? out.messages.map((m) => ({ ...m })) : []
  if (!messages.length) return out
  for (const m of messages) {
    if (m.role === 'developer') m.role = 'system'
    if (m.role !== 'assistant') continue
    // assistant 的 tool_calls 空文本补空格；reasoning 归一
    if (Array.isArray(m.tool_calls) && m.tool_calls.length && !String(m.content || '')) m.content = ' '
    const text = typeof m.reasoning_content === 'string' ? m.reasoning_content
      : Array.isArray(m.reasoning_details) ? m.reasoning_details.map((d) => d.text || d.summary || '').join('') : ''
    if (text && !String(m.reasoning || '')) m.reasoning = text
    delete m.reasoning_content
    delete m.reasoning_details
  }
  if (messages[0].role !== 'system') {
    out.messages = [{ role: 'system', content: 'You are a helpful assistant.' }, ...messages]
  } else {
    out.messages = messages
  }
  const choice = out.tool_choice
  if (choice != null) {
    const c = typeof choice === 'string' ? choice.trim() : null
    if (choice && typeof choice === 'object' && choice.type === 'function') {
      out.tool_choice = (choice.function && choice.function.name || '').trim()
    } else if (c === 'none') {
      delete out.tool_choice
      delete out.tools
      delete out.functions
    } else if (c === 'auto' || c === 'required') {
      out.tool_choice = c
    }
  }
  return out
}
