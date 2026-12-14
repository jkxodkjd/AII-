#!/usr/bin/env node
// import-allin.mjs —— 把 All In 账号导出 JSON 导入 local-gateway
// 用法: node import-allin.mjs <导出文件路径>     或     cat export.json | node import-allin.mjs -
import { readFileSync } from 'node:fs'
import { importAllInAccounts } from './lib/accounts.js'

let raw
try {
  raw = readFileSync(process.argv[2] || '-', 'utf8')
} catch {
  console.error('用法: node import-allin.mjs <all-in-accounts 导出 JSON 路径>')
  process.exit(1)
}

let obj
try {
  obj = JSON.parse(raw)
} catch {
  console.error('文件不是合法 JSON')
  process.exit(1)
}

const res = importAllInAccounts(obj)
if (!res.ok) {
  console.error('导入失败:', res.error)
  process.exit(1)
}

console.log('导入成功：')
for (const s of res.imported) {
  const flag = s.routable ? '可路由' : '需补 baseURL'
  console.log(
    `  [${flag}] ${s.id}  账号=${s.accounts} keys=${s.keys} tokens=${s.tokens} models=${s.models} baseURL=${s.baseURL || '(空)'}`
  )
}
console.log(`\n配置已写入: ~/.dsh/local-gateway.config.json`)
