# local-gateway — 纯插件的 OpenAI 兼容网关（不依赖 All In APK）

把 DSH 变成**自己会监听端口的多模型 API 网关**：插件在引擎（Node/proot）里起 HTTP 服务，
对外提供 OpenAI 兼容接口，转发到你配置的上游 provider。不需要 All In App。

## 能力总览

| 能力 | 状态 |
|---|---|
| `/v1/models` `/v1/chat/completions`（流式+非流式）`/v1/embeddings` `/health` | ✅ |
| 网关口令鉴权（Bearer） | ✅ |
| 供应商 增/删/改/启停/刷新模型 | ✅ |
| **从 DSH profile 自动导入**（reseed） | ✅ |
| **导入 All In 账号导出 JSON**（API key / OAuth 令牌 / 模型清单） | ✅ |
| **配置导出（文件/下载）+ 导入** → 分享给别人 | ✅ |
| **局域网共享**（一键 0.0.0.0，显示局域网地址） | ✅ |
| 多 key / 多账号轮换（遇 401 换下一个） | ✅ |
| 原生面板 + 网页看板 + 工具 `gateway` | ✅ |

## 三件事怎么做（对应你的诉求）

### 1) 导入 All In 里已登录的账号
网页看板「分享 / 导入」→「从 All In 导入已登录账号」：
- 填手机上的导出文件路径（All In App「账号迁移」导出的 `all-in-accounts` JSON），或直接粘贴 JSON。
- 例：`/sdcard/Download/DSH-Go/loomy/AllIn-workbuddy-....json`
- 后端会解析 `providers[].keys[]`（API key）、`providers[].accounts[].token/access`（OAuth 令牌）、
  `accounts[].models`，合并进网关 provider。

**能不能真用，取决于上游类型**（详见下面「边界」）：
- API-Key / 自定义 baseURL 类 → 导入即可路由。
- OAuth 网页账号类 → 令牌和模型能导入，但通用网关不知道那家的私有请求协议；需给该 provider 补 `baseURL`（以及必要 header），或针对该供应商做适配器，才能转发。

### 2) 分享给别人用
两种方式：
- **分享服务**（别人连你的网关）：看板点「开启局域网共享 (0.0.0.0)」，下面会显示局域网地址（如 `http://192.168.x.x:8848/v1`）+ 你的网关口令，发给对方即可。要公网需自己做端口映射/内网穿透。
- **分享配置**（对方在自己设备跑同款插件）：看板「导出配置文件到手机」/「下载配置 JSON」，把文件发给对方，对方在本插件「导入配置」粘贴即可（含上游 key；只发信任的人）。

### 3) 在插件里登录供应商
- API-Key 类：看板「添加供应商」填 Base URL + Key 即等于登录。
- 验证码 / 网页 OAuth 类：插件侧不能替你在对方网站/客户端登录（各家私有协议）。

## 配置
- 文件：`~/.dsh/local-gateway.config.json`（明文存上游 key/令牌，注意保护）。
- 首启自动从 `profiles/web/cordis.patch.yml` 的 `providers` + `~/.dsh/.credentials.yaml` 的 `refs` 播种。
- 端口默认 `8848`。要顶替 All In 的 3425：先卸载 APK，再设 `0.0.0.0:3425`。

## 安装 / 生效
```sh
dsh plugin --profile web add /root/.dsh/dsh-go/plugins/local-gateway
```
- 安装后热生效（`/health` 立即 200）。
- 改 `lib/` 后本机会 HMR 热重载；若某次没生效，App「引擎」页重启一次引擎即可。

## 验证
```sh
node selftest.mjs
KEY=$(python3 -c "import json;print(json.load(open('/root/.dsh/local-gateway.config.json'))['gatewayKey'])")
curl -s http://127.0.0.1:8848/v1/models -H "authorization: Bearer $KEY"
curl -s http://127.0.0.1:8848/v1/chat/completions -H "authorization: Bearer $KEY" \
  -H "content-type: application/json" \
  -d '{"model":"custom-2/DeepSeek-V4.1-Flash","messages":[{"role":"user","content":"你好"}]}'
```

## 边界（必须说清楚）
- **API-Key / 自定义 baseURL 类上游**：登录(填key)、导入、转发、分享、局域网 —— 全通。
- **OAuth 网页/客户端账号类**（workbuddy=www.codebuddy.cn、loomy、raccoon、Trae、ZCode、Qoder …）：
  All In 靠**每家私有协议**适配。通用网关没有这些适配器，因此这些账号**导入后不能自动转发**，
  需要：① 给 provider 补上该家真实的 `baseURL`（若它本身是 OpenAI 兼容）；或 ② 按供应商逐个做适配器。
  这两条我都能帮你做——只要明确要哪几家。

## 从仓库安装 / 内网穿透二进制

本仓库只放源码（不含 37MB 的 cloudflared）。安装后拉一次穿透二进制：

```sh
dsh plugin --profile web add <本仓库目录>   # 或把目录放到 $DSH_HOME/dsh-go/plugins/ 再 add
./scripts/fetch-cloudflared.sh               # 下载 cloudflared 到 bin/（内网穿透用；没装则穿透按钮会走 PATH）
```

许可证：MIT。
