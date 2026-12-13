// local-gateway / lib/pages.js
// 网页看板（harness 同源路由 /local-gateway/dashboard 提供）。
// 完全自包含：状态 + 端点 + 网关口令 + provider 增删改 / 启停 / 刷新模型 + 用量。

export function dashboardHtml() {
  return `<!doctype html><html lang="zh"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>Local Gateway</title>
<style>
 :root{color-scheme:dark}
 *{box-sizing:border-box}
 html,body{margin:0;height:100%;background:#0b0f14;color:#d7e0ea;font:13px/1.5 system-ui,-apple-system,"PingFang SC",sans-serif}
 body{display:flex;flex-direction:column;overflow:auto}
 header{position:sticky;top:0;z-index:2;display:flex;gap:8px;align-items:center;padding:9px 11px;background:#111823;border-bottom:1px solid #1d2733}
 .title{font-weight:700;font-size:14px}
 .pill{font-size:11px;padding:2px 9px;border-radius:999px;background:#1b2530;border:1px solid #2b3a4a;color:#9fb0c2}
 .pill.good{background:#12351f;border-color:#1f6b3a;color:#7ee2a2}
 .pill.bad{background:#3a1517;border-color:#6b1f24;color:#e28a8a}
 .pill.warn{background:#3a2f12;border-color:#6b551f;color:#e2c97e}
 header .sp{flex:1}
 button{background:#1b2530;border:1px solid #2b3a4a;border-radius:8px;color:#d7e0ea;padding:5px 10px;font-size:12.5px;cursor:pointer}
 button:hover{background:#243141}
 button.pri{background:#2f6fd0;border-color:#2f6fd0;color:#fff;font-weight:600}
 button.mini{padding:3px 8px;font-size:11.5px;border-radius:6px}
 main{padding:10px;max-width:900px;width:100%;margin:0 auto}
 .grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
 .card{background:#111823;border:1px solid #1d2733;border-radius:10px;padding:9px 11px}
 .card .k{font-size:11px;color:#8b9bad}
 .card .v{font-size:16px;font-weight:700;margin-top:2px;word-break:break-all}
 h3{font-size:12.5px;color:#9fb0c2;margin:14px 0 6px}
 code,.mono{font-family:ui-monospace,Menlo,monospace;font-size:12px}
 .endpoint{background:#0e141d;border:1px solid #1d2733;border-radius:10px;padding:9px 11px;margin-bottom:6px;display:flex;gap:8px;align-items:center;flex-wrap:wrap}
 .endpoint .u{flex:1;min-width:120px;word-break:break-all;color:#cfe0f0}
 .prov{background:#111823;border:1px solid #1d2733;border-radius:10px;padding:8px 11px;margin-bottom:6px}
 .prov .top{display:flex;gap:8px;align-items:center}
 .prov .nm{font-weight:600}
 .prov .sub{font-size:11px;color:#8b9bad;word-break:break-all}
 .dot{width:8px;height:8px;border-radius:50%;background:#3a4757;flex:none}
 .dot.on{background:#3ecf77}
 .prov .acts{display:flex;gap:6px;flex-wrap:wrap;margin-top:6px}
 label{display:block;font-size:11px;color:#8b9bad;margin:4px 0 2px}
 input,select,textarea{width:100%;background:#131b24;border:1px solid #263241;border-radius:8px;color:#d7e0ea;padding:6px 9px;font-size:12.5px;font-family:inherit}
 .row2{display:grid;grid-template-columns:1fr 1fr;gap:8px}
 .form{background:#0e141d;border:1px solid #1d2733;border-radius:10px;padding:10px}
 .hint{font-size:11px;color:#8b9bad}
 .del{color:#e28a8a}
 .hidden{display:none!important}
</style></head><body>
<header>
  <span class="title">Local Gateway</span>
  <span id="pill" class="pill">连接中…</span>
  <span class="sp"></span>
  <button id="reseed">从 DSH 重新导入</button>
  <button id="refresh">刷新</button>
</header>
<main>
  <div class="grid" id="metrics"></div>

  <h3>接入端点（外部客户端填这里）</h3>
  <div id="endpoints"></div>

  <h3 class="hidden">供应商 <span class="hint" id="provHint"></span></h3>
  <div id="providers" class="hidden"></div>

  <h3 class="hidden">添加 / 修改供应商</h3>
  <div class="form hidden">
    <div class="row2">
      <div><label>ID（路由前缀，如 custom-2）</label><input id="f_id" placeholder="custom-2"></div>
      <div><label>显示名</label><input id="f_name" placeholder="AMD"></div>
    </div>
    <div class="row2">
      <div><label>Base URL（含 /v1）</label><input id="f_base" placeholder="https://host/v1"></div>
      <div><label>API Key</label><input id="f_key" type="password" placeholder="留空=不改/新建必填"></div>
    </div>
    <div class="row2">
      <div><label>协议</label><select id="f_api"><option value="openai-completions">openai-completions</option></select></div>
      <div><label>模型（逗号分隔，可留空稍后刷新）</label><input id="f_models" placeholder="model-a,model-b"></div>
    </div>
    <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:8px">
      <button id="f_clear">清空</button><button id="f_save" class="pri">保存供应商</button>
    </div>
    <div class="hint" id="fhint">保存后 gateway 立即生效；上游 /v1/models 可点 provider 的「刷新模型」拉取。</div>
  </div>

  <h3>分享 / 导入</h3>
  <div class="form">
    <div class="hint"><b style="color:#7ee2a2">内网穿透（公网分享，不局限局域网）</b>：生成公网 https 链接，别人在任何网络都能用。链接记得带 <code>/v1</code> 后缀，并附网关口令。</div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:6px">
      <button id="tn_on" class="pri">开启内网穿透</button>
      <button id="tn_off">关闭</button>
    </div>
    <div id="tn_state" class="hint" style="margin-top:6px"></div>
    <div id="tn_share" style="margin-top:6px"></div>
    <hr style="border-color:#1d2733;margin:10px 0">
    <div class="hint">局域网共享：让同网段的手机/电脑也能用你的网关（否则只有本机 127.0.0.1）。开启后下面显示局域网地址。</div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:6px">
      <button id="sh_lan" class="pri">开启局域网共享 (0.0.0.0)</button>
      <button id="sh_local">仅本机 (127.0.0.1)</button>
    </div>
    <div id="lanList" class="hint" style="margin-top:6px"></div>
    <hr style="border-color:#1d2733;margin:10px 0">
    <div class="hint">导出整份配置（含上游 key/令牌）发给别人，对方在自己设备的本插件「导入」即可用；可直接复制或下载。</div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:6px">
      <button id="sh_copycfg" class="pri">复制配置 JSON</button>
      <button id="sh_export">导出配置文件到手机</button>
      <a href="/local-gateway/api/export" target="_blank" style="text-decoration:none"><button>下载配置 JSON</button></a>
    </div>
    <div class="hint" id="exportOut" style="margin-top:4px"></div>
    <label>导入配置（粘贴配置/账号 JSON，自动识别；也可填一个链接）</label>
    <textarea id="imp_cfg" rows="3" placeholder="粘贴：local-gateway-config / all-in-accounts / 或 {id,baseURL,apiKey}，也可粘贴 https://... 链接"></textarea>
    <div style="display:flex;gap:8px;align-items:center;margin-top:6px">
      <input id="imp_url" placeholder="或填配置链接 https://..." style="flex:1">
      <button id="imp_url_btn">从链接导入</button>
      <button id="imp_cfg_btn" class="pri">导入粘贴内容</button>
    </div>
    <hr style="border-color:#1d2733;margin:10px 0">
    <div class="hint">从 All In 导入已登录账号：填手机上的导出文件路径（All In「账号迁移」导出），或粘贴 JSON。API-Key 类导入即可路由；OAuth 账号导入后带令牌+模型，补 baseURL 才能转发。</div>
    <label>All In 账号导出文件路径</label>
    <input id="allin_path" placeholder="/sdcard/Download/DSH-Go/loomy/AllIn-workbuddy-....json">
    <label>或粘贴 All In 账号 JSON</label>
    <textarea id="allin_json" rows="3" placeholder='{"format":"all-in-accounts",...}'></textarea>
    <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:6px">
      <button id="allin_path_btn">导入文件</button>
      <button id="allin_json_btn" class="pri">导入粘贴内容</button>
    </div>
    <div class="hint" id="allinOut" style="margin-top:4px"></div>
  </div>

  <h3>每日签到 <span class="hint" id="ck_summary"></span></h3>
  <div class="form">
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      <button id="ck_queryall">全部查询</button>
      <button id="ck_runall" class="pri">全部签到</button>
      <button id="ck_auto">自动签到</button>
      <button id="ck_import">导入手机账号</button>
    </div>
    <div id="ck_list" style="margin-top:8px"></div>
    <div class="hint" id="ck_out" style="margin-top:4px"></div>
  </div>

  <h3>网关设置</h3>
  <div class="form">
    <div class="row2">
      <div><label>监听地址</label><input id="c_host" placeholder="127.0.0.1 或 0.0.0.0"></div>
      <div><label>端口</label><input id="c_port" placeholder="8848"></div>
    </div>
    <label>网关口令（客户端 Bearer）</label>
    <div style="display:flex;gap:8px"><input id="c_key" class="mono"><button id="c_regen" class="mini">重新生成</button></div>
    <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:8px">
      <button id="c_save" class="pri">保存并重启监听</button>
    </div>
    <div class="hint" id="chint">改地址/端口会重启网关监听。要接管 3425，先卸载 All In APK 再设为 0.0.0.0:3425。</div>
  </div>
</main>
<script>
(function(){
  var P='/local-gateway';
  var $=function(id){return document.getElementById(id)};
  var state=null;
  function esc(s){return String(s==null?'':s).replace(/[&<>"]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]})}
  function fmt(n){if(n==null)return '—';n=Number(n);if(n>=1e6)return (n/1e6).toFixed(2)+'M';if(n>=1e4)return (n/1e3).toFixed(1)+'K';return String(n)}
  function card(k,v){return '<div class="card"><div class="k">'+esc(k)+'</div><div class="v">'+esc(v)+'</div></div>'}
  async function api(path,opt){var r=await fetch(P+path,Object.assign({cache:'no-store'},opt||{}));return await r.json()}
  function render(s){
    state=s;
    var l=s.listen||{};
    var pill=$('pill');
    if(l.ok){pill.className='pill good';pill.textContent='监听中 · '+l.host+':'+l.port}
    else{pill.className='pill bad';pill.textContent='未监听'+(l.error?(' · '+l.error):'')}
    var allin=s.config.providers.find(function(p){return /127\.0\.0\.1:3425/.test(p.baseURL)&&p.enabled&&(p.models||[]).length});
    var modelCount= allin? allin.models.length : s.config.providers.reduce(function(n,p){return n+((p.enabled&&p.models)?p.models.length:0)},0);
    var st=s.stats||{total:{requests:0,tokens:0,failed:0}};
    $('metrics').innerHTML=[
      card('模型', modelCount),
      card('累计请求', fmt(st.total.requests)),
      card('累计 Token', fmt(st.total.tokens)),
      card('失败', fmt(st.total.failed)),
      card('协议', 'OpenAI 兼容 (/v1)')
    ].join('');

    var ep=s.endpoints||{};
    $('endpoints').innerHTML=(ep.list||[]).map(function(u){
      return '<div class="endpoint"><span class="u mono">'+esc(u)+'</span><button class="mini" data-copy="'+esc(u)+'">复制</button></div>';
    }).join('') + '<div class="endpoint"><span class="u">网关口令：<span class="mono">'+esc(s.config.gatewayKey)+'</span></span><button class="mini" data-copy="'+esc(s.config.gatewayKey)+'">复制口令</button></div>';

    $('provHint').textContent='（'+s.config.providers.filter(function(p){return p.enabled}).length+' 启用）';
    $('providers').innerHTML=s.config.providers.length?s.config.providers.map(function(p){
      var ub=s.stats&&s.stats.byProvider&&s.stats.byProvider[p.id];
      return '<div class="prov"><div class="top"><span class="dot '+(p.enabled?'on':'')+'"></span>'+
        '<div style="flex:1;min-width:0"><div class="nm">'+esc(p.name)+' <span class="hint">('+esc(p.id)+')</span></div>'+
        '<div class="sub">'+(p.baseURL?esc(p.baseURL):'<span style="color:#e2c97e">⚠ 缺上游地址（导入的 OAuth 账号需补 baseURL 才能转发）</span>')+' · key '+(p.keysCount||0)+' · 账号 '+(p.accountCount||0)+' · 模型 '+p.models.length+(p.source?(' · '+esc(p.source)):'')+(ub?(' · 请求 '+ub.requests+' / tok '+fmt(ub.tokens)):'')+'</div></div></div>'+
        '<div class="acts">'+
          '<button class="mini" data-act="toggle" data-id="'+esc(p.id)+'">'+(p.enabled?'停用':'启用')+'</button>'+
          '<button class="mini" data-act="refresh" data-id="'+esc(p.id)+'">刷新模型</button>'+
          '<button class="mini" data-act="edit" data-id="'+esc(p.id)+'">编辑</button>'+
          '<button class="mini del" data-act="del" data-id="'+esc(p.id)+'">删除</button>'+
        '</div></div>';
    }).join(''):'<div class="hint">还没有供应商，点右上「从 DSH 重新导入」或下面添加。</div>';

    if(document.activeElement!==$('c_host')) $('c_host').value=s.config.host;
    if(document.activeElement!==$('c_port')) $('c_port').value=s.config.port;
    if(document.activeElement!==$('c_key')) $('c_key').value=s.config.gatewayKey;
    renderLan();
    renderTunnel(s.tunnel);
  }
  function renderTunnel(t){
    t=t||{};
    var el=$('tn_state'); if(!el)return;
    if(t.url){ el.innerHTML='公网就绪：<span class="mono">'+esc(t.shareUrl)+'</span>'; }
    else if(t.running){ el.textContent='连接中…（约 10–20 秒出链接，点刷新）'; }
    else if(t.error){ el.textContent='未开启（上次错误：'+esc(t.error)+'）'; }
    else el.textContent='未开启';
    var sh=$('tn_share');
    if(t.url){ var k=(state&&state.config&&state.config.gatewayKey)||'';
      sh.innerHTML='<div class="endpoint"><span class="u mono">'+esc(t.shareUrl)+'</span><button class="mini" data-copy="'+esc(t.shareUrl)+'">复制 Base URL</button></div>'+
        '<div class="endpoint"><span class="u">网关口令 <span class="mono">'+esc(k)+'</span></span><button class="mini" data-copy="'+esc(k)+'">复制口令</button></div>';
    } else sh.innerHTML='';
  }
  async function pollTunnel(n){
    for(var i=0;i<n;i++){
      var t=await (await fetch(P+'/api/tunnel/state',{cache:'no-store'})).json();
      if(t.url){ await load(); return }
      if(t.error){ $('tn_state').textContent='失败：'+t.error; return }
      await new Promise(function(r){setTimeout(r,2000)});
    }
    $('tn_state').textContent='还在连接，稍后点「刷新」看链接';
  }
  $('tn_on').onclick=async function(){ $('tn_state').textContent='正在开启（约 10–20 秒）…'; await postJSON('/api/tunnel/start',{}); pollTunnel(20); };
  $('tn_off').onclick=async function(){ await postJSON('/api/tunnel/stop',{}); await load(); };
  function renderLan(){
    var ep=(state&&state.endpoints&&state.endpoints.list)||[];
    $('lanList').innerHTML=ep.map(function(u){return '<div class="mono">'+esc(u)+'</div>'}).join('')||('仅本机 http://127.0.0.1:'+(state?state.config.port:''));
  }
  async function postJSON(url,obj){return await (await fetch(P+url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(obj||{})})).json()}
  $('sh_lan').onclick=async function(){await postJSON('/api/config',{host:'0.0.0.0',port:Number($('c_port').value)||state.config.port,gatewayKey:$('c_key').value});await load()};
  $('sh_local').onclick=async function(){await postJSON('/api/config',{host:'127.0.0.1',port:Number($('c_port').value)||state.config.port,gatewayKey:$('c_key').value});await load()};
  $('sh_export').onclick=async function(){var r=await postJSON('/api/export-file',{});$('exportOut').textContent=r&&r.ok?('已导出到：'+r.path):('导出失败：'+(r&&r.error||''))};
  $('sh_copycfg').onclick=async function(){try{var t=await (await fetch(P+'/api/export',{cache:'no-store'})).text();await navigator.clipboard.writeText(t);$('exportOut').textContent='配置 JSON 已复制到剪贴板（'+t.length+' 字符）'}catch(e){$('exportOut').textContent='复制失败：'+e}};
  function impMsg(r){ if(!r||!r.ok) return '导入失败：'+(r&&r.error||''); if(r.kind==='accounts') return '已导入账号：'+(r.imported||[]).map(function(x){return x.id}).join(', '); if(r.kind==='config') return '配置已导入，provider '+r.providers+' 个'; if(r.kind==='provider') return '已添加供应商 '+r.id; return '已导入'; }
  $('imp_cfg_btn').onclick=async function(){var v=$('imp_cfg').value.trim();if(!v){$('exportOut').textContent='先粘贴内容';return}var r=await postJSON('/api/import-auto',{json:v});if(r&&r.ok){$('imp_cfg').value=''} $('exportOut').textContent=impMsg(r);if(r&&r.ok)await load()};
  $('imp_url_btn').onclick=async function(){var u=$('imp_url').value.trim();if(!u){$('exportOut').textContent='先填链接';return} $('exportOut').textContent='拉取中…';var r=await postJSON('/api/import-auto',{url:u});$('exportOut').textContent=impMsg(r);if(r&&r.ok){$('imp_url').value='';await load()}};
  async function doImportAllin(body){var r=await postJSON('/api/import-allin',body);if(r&&r.ok){var s=(r.imported||[]).map(function(x){return '· '+x.id+'：账号'+x.accounts+' / key'+x.keys+' / 模型'+x.models+(x.routable?' ✓可路由':' ⚠需补baseURL')});$('allinOut').innerHTML='导入完成：<br>'+s.join('<br>');await load()}else $('allinOut').textContent='导入失败：'+(r&&r.error||'')}
  $('allin_path_btn').onclick=function(){doImportAllin({path:$('allin_path').value.trim()})};
  $('allin_json_btn').onclick=function(){doImportAllin({json:$('allin_json').value})};
  async function load(){ try{render(await api('/api/state'))}catch(e){var p=$('pill');p.className='pill bad';p.textContent='连不上插件'} }

  document.addEventListener('click',async function(ev){
    var t=ev.target;
    if(t.dataset.copy){try{await navigator.clipboard.writeText(t.dataset.copy);t.textContent='已复制';setTimeout(function(){t.textContent=t.dataset.copy.length>20?'复制口令':'复制'},900)}catch(e){prompt('复制：',t.dataset.copy) }return}
    if(t.dataset.ck){var ck=t.dataset.ck,pv=t.dataset.p,aid=t.dataset.id;$('ck_out').textContent=(ck==='query'?'查询中…':'签到中…');if(ck==='query'){await postJSON('/checkin/query',{provider:pv,id:aid})}else{await postJSON('/checkin/run',{provider:pv,id:aid})}await loadCheckin();$('ck_out').textContent='完成';return}
    var act=t.dataset.act, id=t.dataset.id;
    if(!act)return;
    if(act==='toggle'){await api('/api/providers/toggle',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id:id,enabled:!findProv(id).enabled})});load()}
    else if(act==='del'){if(confirm('删除供应商 '+id+'？')){await api('/api/providers/delete',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id:id})});load()}}
    else if(act==='refresh'){t.textContent='刷新中…';var r=await api('/api/providers/refresh',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id:id})});load();if(r&&r.error)alert('刷新失败：'+r.error)}
    else if(act==='edit'){var p=findProv(id);$('f_id').value=p.id;$('f_name').value=p.name;$('f_base').value=p.baseURL;$('f_key').value='';$('f_models').value=(p.models||[]).join(',');$('fhint').textContent='编辑中：'+id+'（key 留空表示不改）';window.scrollTo(0,document.body.scrollHeight)}
  });
  function findProv(id){return state.config.providers.find(function(p){return p.id===id})}

  $('refresh').onclick=load;
  $('reseed').onclick=async function(){if(confirm('从 DSH profile 重新导入供应商（会替换当前 provider 列表，网关口令/端口不变）？')){var r=await api('/api/reseed',{method:'POST'});load();if(r&&r.error)alert(r.error)}};
  $('f_clear').onclick=function(){['f_id','f_name','f_base','f_key','f_models'].forEach(function(x){$(x).value=''});$('fhint').textContent=''}
  $('f_save').onclick=async function(){
    var p={id:$('f_id').value.trim(),name:$('f_name').value.trim(),baseURL:$('f_base').value.trim(),api:$('f_api').value,models:$('f_models').value.split(',').map(function(x){return x.trim()}).filter(Boolean)};
    if($('f_key').value)p.apiKey=$('f_key').value.trim();
    if(!p.id||!p.baseURL){$('fhint').textContent='ID 和 Base URL 必填';return}
    var r=await api('/api/providers',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({provider:p})});
    if(r&&r.ok){$('f_clear').onclick();$('fhint').textContent='已保存';load()}else{$('fhint').textContent='保存失败：'+(r&&r.error||'')}
  };
  $('c_regen').onclick=function(){$('c_key').value='sk-gw-'+Array.from(crypto.getRandomValues(new Uint8Array(18))).map(function(b){return b.toString(16).padStart(2,'0')}).join('')};
  $('c_save').onclick=async function(){
    var r=await api('/api/config',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({host:$('c_host').value.trim(),port:Number($('c_port').value),gatewayKey:$('c_key').value.trim()})});
    load();$('chint').textContent=r&&r.ok?('已保存，监听：'+(r.listen&&r.listen.ok?'成功':'失败 '+(r.listen&&r.listen.error||''))):('保存失败：'+(r&&r.error||''));
  };
  async function loadCheckin(){ try{ var s=await (await fetch(P+'/checkin/state',{cache:'no-store'})).json(); renderCheckin(s) }catch(e){} }
  function ckOutcome(o){ return {done:'已签到',claimed:'签到成功',inactive:'未开放',ineligible:'无资格',auth_required:'登录失效',failed:'失败',not_checked:'未签到',pending:'待联调',unknown:'待确认',idle:'等待',running:'进行中',disabled:'自动关'}[o]||o||'等待' }
  function renderCheckin(s){
    window.__ck=s; if(!$('ck_list'))return;
    $('ck_summary').textContent='（'+s.completed+'/'+s.supported+' 已签 · '+s.day+' UTC+8）';
    $('ck_auto').textContent='自动签到：'+(s.autoEnabled?'开':'关');
    $('ck_list').innerHTML=(s.accounts&&s.accounts.length)?s.accounts.map(function(a){
      var on=(a.outcome==='done'||a.outcome==='claimed');
      return '<div class="prov"><div class="top"><span class="dot '+(on?'on':'')+'"></span><div style="flex:1;min-width:0"><div class="nm">'+esc(a.providerName)+' · '+esc(a.name)+'</div><div class="sub">'+ckOutcome(a.outcome)+' · '+esc(a.message||'')+(a.credit!=null?' · +'+esc(a.credit):'')+(a.streak!=null?' · 连'+esc(a.streak):'')+(a.supported?'':'（不支持）')+'</div></div></div><div class="acts">'+
        '<button class="mini" data-ck="query" data-p="'+esc(a.provider)+'" data-id="'+esc(a.accountId)+'">查询</button>'+
        '<button class="mini" data-ck="run" data-p="'+esc(a.provider)+'" data-id="'+esc(a.accountId)+'">签到</button>'+
        '</div></div>';
    }).join(''):'<div class="hint">还没有签到账号，点「导入手机账号」（从 All In 导出 AllIn-*.json）。</div>';
  }
  $('ck_queryall').onclick=async function(){$('ck_out').textContent='查询中…';await postJSON('/checkin/query-all',{});await loadCheckin();$('ck_out').textContent='已查询'};
  $('ck_runall').onclick=async function(){$('ck_out').textContent='签到中…';var r=await postJSON('/checkin/run-all',{});await loadCheckin();$('ck_out').textContent=(r&&r.accepted)?('已执行，结果见上'):((r&&r.message)||'完成')};
  $('ck_auto').onclick=async function(){var on=!(window.__ck&&window.__ck.autoEnabled);await postJSON('/checkin/auto',{autoEnabled:on});await loadCheckin()};
  $('ck_import').onclick=async function(){var r=await postJSON('/checkin/import',{});await loadCheckin();$('ck_out').textContent=(r&&r.ok)?('已从手机导入文件 '+r.files+' 个'):('导入失败：'+((r&&r.error)||''))};
  loadCheckin();
  load();setInterval(function(){if(document.visibilityState!=='hidden')load()},20000);
})();
</script></body></html>`
}
