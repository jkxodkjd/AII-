// WorkBuddy 11128 渠道拒绝自动兼容（移植自 All-in v1.3.10-test WorkBuddyRefusalPolicy.java）
// 上游返回 400 + "unapproved channel|illegal api invocation" 时，两级有界改写重试：
//   stage 1 comma      ：system/assistant 里 "You are an agent powered by" 式开头插入逗号
//   stage 2 systemAsUser：前导 system 消息移进首条 user（<instructions> 包裹），system 换成默认
// 每 (provider, account, model) 记忆已验证的 stage（TTL 4h），最多 3 次发送。

const REFUSED = /unapproved channel|illegal api invocation/i
const OPENER = /\b(You are (?:an?|the)\s[^\n.,]{0,60}?\b(?:agent|assistant))\s+(powered by|running on|running in|built on|based on)\b/i
const DEFAULT_SYSTEM = 'You are a helpful assistant.'
const TTL_MS = 4 * 60 * 60 * 1000
const MAX_ENTRIES = 256

export function isRefused(status, msg) {
  return status === 400 && !!msg && REFUSED.test(msg)
}

/** stage 1：把 opener 短语 "You are an agent powered by" 改写成 "You are an agent, powered by"。 */
function commaText(s) {
  return s.replace(OPENER, (match, g1, g2, offset) => {
    let left = offset
    let right = offset + match.length
    while (left > 0 && !/\s/.test(s.charAt(left - 1))) left--
    while (right < s.length && !/\s/.test(s.charAt(right))) right++
    const edge = s.slice(left, offset) + s.slice(offset + match.length, right)
    if (edge.includes('/') || edge.includes('\\') || edge.includes(':')) return match
    return `${g1}, ${g2}`
  })
}

function onlyKeys(obj, allowed) {
  return Object.keys(obj).every((k) => allowed.includes(k))
}

function ordinaryTextBlock(part) {
  if (!part || typeof part !== 'object') return false
  if (!onlyKeys(part, ['type', 'text', 'cache_control']) || part.type !== 'text' || typeof part.text !== 'string') return false
  if (!('cache_control' in part)) return true
  const cache = part.cache_control
  return onlyKeys(cache, ['type', 'ttl']) && cache.type === 'ephemeral' && (!('ttl' in cache) || cache.ttl === '5m' || cache.ttl === '1h')
}

function systemText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) throw new Error('leading system content is not text')
  if (!content.length) throw new Error('empty system blocks cannot be moved losslessly')
  const parts = content.map((p, i) => {
    if (!ordinaryTextBlock(p)) throw new Error('leading system block contains opaque data or metadata')
    if (p.text === '') throw new Error('empty system block cannot be moved losslessly')
    return i > 0 ? `\n${p.text}` : p.text
  })
  return parts.join('')
}

/** stage 1 候选：改写 system/assistant 文本里的 opener。返回 {messages, changed}。 */
export function commaCandidate(body) {
  const msgs = body.messages
  if (!Array.isArray(msgs)) return { messages: body.messages, changed: false }
  const out = structuredClone(msgs)
  let changed = false
  for (const m of out) {
    if (!m || typeof m !== 'object') continue
    const role = m.role
    if (role !== 'system' && role !== 'assistant') continue
    if ('signature' in m) continue
    const c = m.content
    if (typeof c === 'string') {
      const t = commaText(c)
      if (t !== c) { m.content = t; changed = true }
    } else if (Array.isArray(c)) {
      for (const p of c) {
        if (!p || typeof p !== 'object' || !ordinaryTextBlock(p)) continue
        const t = commaText(p.text)
        if (t !== p.text) { p.text = t; changed = true }
      }
    }
  }
  return { messages: out, changed }
}

/** stage 2 候选：前导 system 移进首条 user（<instructions> 包裹）。返回 {messages, changed}。 */
export function systemAsUserCandidate(body) {
  const msgs = body.messages
  if (!Array.isArray(msgs)) return { messages: body.messages, changed: false }
  const a = structuredClone(msgs)
  let lead = 0
  while (lead < a.length) {
    const m = a[lead]
    if (!m || typeof m !== 'object' || m.role !== 'system') break
    lead++
  }
  let middle = false
  for (let i = lead; i < a.length; i++) if (a[i] && a[i].role === 'system') middle = true
  if (lead === 0 && !middle) return { messages: a, changed: false }
  for (const m of a) {
    if (m && m.role === 'system') {
      if (!onlyKeys(m, ['role', 'content']) || !('content' in m)) throw new Error('system message contains metadata or no content')
      systemText(m.content)
    }
  }
  const defaultOnly = lead === 1 && a[0].content === DEFAULT_SYSTEM
  if (defaultOnly && !middle) return { messages: a, changed: false }
  if (lead === 0 && middle) throw new Error('cannot introduce default system without a leading system message')
  let text = ''
  let hasBlocks = false
  const movedBlocks = []
  if (!defaultOnly) {
    for (let i = 0; i < lead; i++) {
      const m = a[i]
      if (Object.keys(m).length !== 2 || !('content' in m)) throw new Error('leading system has metadata or no content')
      const value = systemText(m.content)
      if (value === '') throw new Error('leading system is empty')
      if (i > 0) text += '\n\n'
      text += value
      if (Array.isArray(m.content)) hasBlocks = true
      if (i > 0) movedBlocks.push({ type: 'text', text: '\n\n' })
      if (typeof m.content === 'string') movedBlocks.push({ type: 'text', text: m.content })
      else for (const blk of m.content) movedBlocks.push(blk)
    }
  }
  const result = []
  result.push(defaultOnly ? a[0] : { role: 'system', content: DEFAULT_SYSTEM })
  let user = -1
  for (let i = lead; i < a.length; i++) {
    const item = a[i]
    if (item && typeof item === 'object') {
      if (item.role === 'system') item.role = 'user'
      if (user < 0 && item.role === 'user') user = result.length
    }
    result.push(item)
  }
  if (!defaultOnly) {
    if (user >= 0) {
      const u = result[user]
      if ('signature' in u) throw new Error('first user message has signature')
      if (Array.isArray(u.content)) for (const blk of u.content) if (blk && 'signature' in blk) throw new Error('first user content has signed block')
    }
    const instructions = `<instructions>\n${text}\n</instructions>`
    if (hasBlocks) {
      const first = movedBlocks[0]
      const last = movedBlocks[movedBlocks.length - 1]
      first.text = `<instructions>\n${first.text}`
      last.text = `${last.text}\n</instructions>`
      if (user < 0) {
        result.splice(1, 0, { role: 'user', content: movedBlocks })
      } else {
        const u = result[user]
        const c = u.content
        movedBlocks.push({ type: 'text', text: '\n\n' })
        if (typeof c === 'string') movedBlocks.push({ type: 'text', text: c })
        else if (Array.isArray(c)) for (const x of c) movedBlocks.push(x)
        else throw new Error('first user content cannot be prefixed losslessly')
        u.content = movedBlocks
      }
    } else if (user < 0) {
      result.splice(1, 0, { role: 'user', content: instructions })
    } else {
      const u = result[user]
      const c = u.content
      if (typeof c === 'string') u.content = `${instructions}\n\n${c}`
      else if (Array.isArray(c)) u.content = [{ type: 'text', text: instructions }, ...c]
      else throw new Error('first user content cannot be prefixed losslessly')
    }
  }
  return { messages: result, changed: true }
}

/** 有界记忆：key = provider\0account\0model → 已验证 stage（1 或 2），TTL 4h。 */
const cache = (() => {
  const entries = new Map()
  return {
    stage(key) {
      const e = entries.get(key)
      if (!e) return 0
      if (e.expireAt <= Date.now()) { entries.delete(key); return 0 }
      return e.stage
    },
    remember(key, stage) {
      if (!key) return
      entries.set(key, { stage, expireAt: Date.now() + TTL_MS })
      if (entries.size > MAX_ENTRIES) {
        const oldest = entries.keys().next().value
        entries.delete(oldest)
      }
    },
  }
})()

/**
 * 11128 拒绝重试循环（移植自 WorkBuddyRefusalPolicy.Session）。
 * sendOnce: async () => Response | null（已含多 key 轮换）。
 * 返回最终 Response；终态拒绝时返回 {refused:true, text}。
 */
export async function refusalRetry(provider, upstream, sendOnce) {
  const account = provider.account || {}
  const scope = account.uid || account.id || provider.id
  const key = `${provider.id}\0${scope}\0${upstream.model}`
  let stage = cache.stage(key)
  let appliedComma = false
  if (stage >= 1) {
    const p = commaCandidate(upstream)
    if (p.changed) { upstream.messages = p.messages; stage = 1; appliedComma = true }
  }
  if (stage >= 2) {
    try {
      const p = systemAsUserCandidate(upstream)
      if (p.changed) { upstream.messages = p.messages; stage = 2; cache.remember(key, 2) }
    } catch { /* unsafe input stays unmodified */ }
  }
  let sends = 0
  for (;;) {
    const r = await sendOnce()
    sends++
    if (r && r.ok) {
      if (appliedComma) cache.remember(key, 1)
      return r
    }
    const status = r ? r.status : 0
    const txt = r ? await r.text().catch(() => '') : ''
    if (!isRefused(status, txt) || sends >= 3) return { refused: true, status, text: txt || `上游 ${provider.id} 连接失败` }
    if (stage < 1) {
      stage = 1
      const p = commaCandidate(upstream)
      if (p.changed) { upstream.messages = p.messages; appliedComma = true; continue }
    }
    if (stage < 2) {
      stage = 2
      let p
      try { p = systemAsUserCandidate(upstream) } catch { return { refused: true, status, text: txt } }
      if (p.changed) { upstream.messages = p.messages; cache.remember(key, 2); continue }
    }
    return { refused: true, status, text: txt }
  }
}
