// 独立测试网关：加载真实配置 + 新适配器代码，监听 8855，用于不重启引擎验证。
import { createGatewayServer } from './lib/gateway.js'
import { readFileSync } from 'node:fs'

const cfgPath = '/home/user/.dsh/local-gateway.config.json'
const getConfig = () => JSON.parse(readFileSync(cfgPath, 'utf8'))
const srv = createGatewayServer(getConfig, (...a) => console.log('[gw]', ...a))
srv.listen(8855, '127.0.0.1', () => console.log('测试网关 127.0.0.1:8855 就绪'))
