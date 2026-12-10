// local-gateway 离线自测：不联网，起一个内存配置的网关，验证鉴权 / 模型清单 / 路由解析。
//   node selftest.mjs
import { writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert'

const dir = mkdtempSync(join(tmpdir(), 'lgw-selftest-'))
const cfgPath = join(dir, 'gw.json')
writeFileSync(
  cfgPath,
  JSON.stringify({
    host: '127.0.0.1',
    port: 0,
    gatewayKey: 'sk-test-key',
    providers: [
      { id: 'p1', name: 'P1', api: 'openai-completions', baseURL: 'http://127.0.0.1:1', apiKey: 'k', models: ['m1', 'm2'], enabled: true },
      { id: 'p2', name: 'P2', api: 'openai-completions', baseURL: 'http://127.0.0.1:2', apiKey: '', models: [], enabled: false },
    ],
  }),
)
process.env.LOCAL_GATEWAY_CONFIG = cfgPath

const store = await import('./lib/store.js')
const gw = await import('./lib/gateway.js')

// 配置读取 + 掩码
const pub = store.publicStore()
assert.equal(pub.gatewayKey, 'sk-test-key')
assert.ok(pub.providers[0].keySet)
assert.ok(pub.providers[0].keyTail.startsWith('…'))
console.log('[1] store/publicStore OK')

// 路由解析
const cfg = store.loadStore()
assert.equal(gw.resolveRoute(cfg, 'p1/m1').provider.id, 'p1')
assert.equal(gw.resolveRoute(cfg, 'p1/m1').model, 'm1')
assert.equal(gw.resolveRoute(cfg, 'm2').provider.id, 'p1') // 裸模型名按 provider.models 命中
assert.equal(gw.resolveRoute(cfg, 'nope'), null)
assert.equal(gw.resolveRoute(cfg, 'p2/x'), null) // 停用的不参与
console.log('[2] resolveRoute OK')

// 起网关，真正打 HTTP
const server = gw.createGatewayServer(() => store.loadStore())
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const port = server.address().port
const base = `http://127.0.0.1:${port}`

const health = await (await fetch(base + '/health')).json()
assert.equal(health.ok, true)
console.log('[3] /health OK ->', JSON.stringify(health))

const noauth = await fetch(base + '/v1/models')
assert.equal(noauth.status, 401)
console.log('[4] /v1/models 无口令 401 OK')

const models = await (await fetch(base + '/v1/models', { headers: { authorization: 'Bearer sk-test-key' } })).json()
const ids = models.data.map((m) => m.id)
assert.ok(ids.includes('m1') && ids.includes('m2'), '模型清单应含裸名 m1,m2')
assert.equal(ids.length, 2, '停用 provider 不应出现')
console.log('[5] /v1/models 鉴权通过 ->', ids.join(','))

await new Promise((r) => server.close(r))
console.log('ALL PASS')
