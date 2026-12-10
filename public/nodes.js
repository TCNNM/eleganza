import { applyPreferences, loadPreferences } from './theme.js';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const state = {
  auth: null,
  nodes: [],
  servers: [],
  subscriptions: [],
  tab: 'nodes',
  protoFilter: 'all',
  serverFilter: new URLSearchParams(location.search).get('server') || '',
};

const els = {
  clockDate: $('#clock-date'),
  clock: $('#clock'),
  avatar: $('#account-avatar'),
  accountButton: $('#account-button'),
  accountPopover: $('#account-popover'),
  btnGateLogin: $('#btn-gate-login'),
  refresh: $('#refresh-button'),
  adminActions: $('#admin-actions'),
  authGate: $('#auth-gate'),
  workspace: $('#proxy-workspace'),
  btnNewNode: $('#btn-new-node'),
  btnNewSub: $('#btn-new-sub'),
  kpiTotal: $('#kpi-total'),
  kpiEnabled: $('#kpi-enabled'),
  kpiProto: $('#kpi-proto'),
  kpiSync: $('#kpi-sync'),
  kpiSyncSub: $('#kpi-sync-sub'),
  kpiSubs: $('#kpi-subs'),
  serverBar: $('#server-deploy-bar'),
  protoFilters: $('#proto-filters'),
  serverFilter: $('#server-filter'),
  nodesGrid: $('#nodes-grid'),
  nodesEmpty: $('#nodes-empty'),
  subsGrid: $('#subs-grid'),
  subsEmpty: $('#subs-empty'),
  tabNodes: $('#tab-nodes'),
  tabSubs: $('#tab-subs'),
  dialogModal: $('#dialog-modal'),
  dialogKicker: $('#dialog-kicker'),
  dialogTitle: $('#dialog-title'),
  dialogSubtitle: $('#dialog-subtitle'),
  dialogBody: $('#dialog-body'),
  toast: $('#toast'),
};

function esc(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

let toastTimer;
function toast(message) {
  els.toast.textContent = message;
  els.toast.hidden = false;
  els.toast.classList.add('is-visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.toast.classList.remove('is-visible');
    els.toast.hidden = true;
  }, 2200);
}

async function copyText(text, label = '已复制到剪贴板') {
  try {
    await navigator.clipboard.writeText(text);
    toast(label);
  } catch {
    toast('复制失败，请手动复制');
  }
}

async function api(url, options = {}) {
  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `请求失败 (${res.status})`);
  return data;
}

function tickClock() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  if (els.clockDate) els.clockDate.textContent = `${now.getFullYear()}/${pad(now.getMonth() + 1)}/${pad(now.getDate())}`;
  if (els.clock) els.clock.textContent = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
}

function openDialog({ kicker, title, subtitle = '', body }) {
  els.dialogKicker.textContent = kicker || 'NODE';
  els.dialogTitle.textContent = title || '';
  els.dialogSubtitle.textContent = subtitle;
  els.dialogBody.innerHTML = body;
  els.dialogModal.hidden = false;
}

function closeDialog() {
  els.dialogModal.hidden = true;
  els.dialogBody.innerHTML = '';
}

function dialogError(form, message) {
  let err = $('.form-error', form);
  if (!err) {
    err = document.createElement('p');
    err.className = 'form-error';
    form.prepend(err);
  }
  err.textContent = message;
  err.hidden = false;
}

function syncLabel(deploy) {
  if (!deploy) return { cls: '', text: '未部署' };
  if (deploy.status === 'synced') return { cls: 'is-synced', text: '已同步运行' };
  if (deploy.status === 'error') return { cls: 'is-error', text: '部署异常' };
  if (deploy.status === 'pending') return { cls: 'is-pending', text: '待 Agent 下发' };
  return { cls: '', text: '空闲' };
}

function renderKpis() {
  const total = state.nodes.length;
  const enabled = state.nodes.filter((n) => n.enabled).length;
  const vless = state.nodes.filter((n) => n.protocol === 'vless').length;
  const hy2 = state.nodes.filter((n) => n.protocol === 'hysteria2').length;
  const managedServers = state.servers.filter((s) => s.deploy?.enabledCount > 0);
  const syncedServers = managedServers.filter((s) => s.deploy?.status === 'synced').length;

  els.kpiTotal.textContent = String(total);
  els.kpiEnabled.textContent = `${enabled} 个已启用`;
  els.kpiProto.textContent = `${vless} / ${hy2}`;
  els.kpiSync.textContent = `${syncedServers} / ${managedServers.length}`;
  els.kpiSyncSub.textContent = managedServers.length ? '已同步 / 已配置服务器' : '暂无已部署服务器';
  els.kpiSubs.textContent = String(state.subscriptions.length);
}

function renderServerBar() {
  const prev = els.serverFilter.value || state.serverFilter;
  els.serverFilter.innerHTML = `<option value="">全部服务器 (${state.servers.length})</option>`
    + state.servers.map((s) => `<option value="${esc(s.id)}" ${prev === s.id ? 'selected' : ''}>${esc(s.name)} (${esc(s.ip || '未知 IP')})</option>`).join('');

  if (!state.servers.length) {
    els.serverBar.innerHTML = '<div class="proxy-server-empty">尚未接入 Agent 服务器。请先在「服务器」页添加 Agent 节点。</div>';
    return;
  }

  els.serverBar.innerHTML = state.servers.map((srv) => {
    const st = syncLabel(srv.deploy);
    const roleChips = [
      srv.deploy?.landingCount ? `<span class="core-chip">落地 ${srv.deploy.landingCount}</span>` : '',
      srv.deploy?.relayCount ? `<span class="core-chip is-relay">中转 ${srv.deploy.relayCount}</span>` : '',
      srv.deploy?.xrayActive ? '<span class="core-chip is-on">Xray 运行中</span>' : '',
      srv.deploy?.hysteria2Active ? '<span class="core-chip is-on">Hysteria2 运行中</span>' : '',
    ].filter(Boolean).join('');
    const verWarn = srv.agentVersion && srv.agentVersion < '1.4.0'
      ? '<span class="core-chip is-warn" title="请先更新 Agent 至 1.4.0+ 以启用自动下发">Agent 需更新</span>'
      : '';
    return `
      <div class="proxy-server-item">
        <div class="proxy-server-info">
          <span class="dot ${srv.status === 'online' ? 'is-on' : 'is-off'}"></span>
          <strong>${esc(srv.name)}</strong>
          <span class="mono-muted">${esc(srv.ip || '—')}</span>
          <span class="proxy-sync-pill ${st.cls}" title="${esc(srv.deploy?.message || '')}">${st.text}</span>
          ${roleChips}${verWarn}
        </div>
        <button class="mini-btn" type="button" data-sync-server="${esc(srv.id)}">强制重新下发</button>
      </div>`;
  }).join('');
}

function renderNodes() {
  const list = state.nodes.filter((node) => {
    if (state.protoFilter !== 'all' && node.protocol !== state.protoFilter) return false;
    if (state.serverFilter && node.targetId !== state.serverFilter && node.relayTargetId !== state.serverFilter) return false;
    return true;
  });

  els.nodesEmpty.hidden = list.length > 0;
  els.nodesGrid.innerHTML = list.map((node) => {
    const landingSrv = state.servers.find((s) => s.id === node.targetId);
    const relaySrv = node.relayTargetId ? state.servers.find((s) => s.id === node.relayTargetId) : null;
    const landingSync = syncLabel(landingSrv?.deploy);
    const relaySync = relaySrv ? syncLabel(relaySrv.deploy) : null;
    const combinedSync = !relaySync
      ? landingSync
      : (landingSrv?.deploy?.status === 'error' || relaySrv?.deploy?.status === 'error'
        ? { cls: 'is-error', text: '部署异常' }
        : (landingSrv?.deploy?.status === 'synced' && relaySrv?.deploy?.status === 'synced'
          ? { cls: 'is-synced', text: '中转+落地已同步' }
          : { cls: 'is-pending', text: '待双端下发' }));
    const protoTitle = node.protocol === 'vless'
      ? `VLESS · ${(node.security || 'none').toUpperCase()} · ${(node.network || 'raw').toUpperCase()}`
      : `HYSTERIA2${node.obfs === 'salamander' ? ' · SALAMANDER' : ''}`;
    const details = node.protocol === 'vless'
      ? [
        node.sni ? `SNI ${node.sni}` : '',
        node.flow ? node.flow : '',
        node.network === 'ws' ? `WS ${node.wsPath}` : '',
        node.network === 'grpc' ? `gRPC ${node.grpcServiceName}` : '',
      ].filter(Boolean).join(' · ')
      : [
        node.sni ? `SNI ${node.sni}` : '',
        !node.isRelay && node.portHopping ? `跳跃 ${node.portHopping}` : '',
        `${node.upMbps}/${node.downMbps} Mbps`,
      ].filter(Boolean).join(' · ');

    const entryPort = node.resolvedPort || node.port;
    const routeHtml = node.isRelay
      ? `<div><span>转发链路</span><b>${esc(node.relayServerName)} <em style="color:var(--accent);font-style:normal">→</em> ${esc(node.serverName)}</b></div>
         <div><span>中转入口</span><b class="mono">${esc(node.resolvedHost)}:${entryPort}</b></div>
         <div><span>落地出口</span><b class="mono">${esc(node.landingHost || node.resolvedHost)}:${node.port}</b></div>`
      : `<div><span>落地机</span><b>${esc(node.serverName)}</b></div>
         <div><span>连接地址</span><b class="mono">${esc(node.resolvedHost)}:${entryPort}</b></div>`;

    return `
      <article class="proxy-card ${node.enabled ? '' : 'is-disabled'}" data-node-id="${esc(node.id)}">
        <header class="proxy-card-head">
          <div class="proxy-card-title">
            <div class="proxy-card-badges">
              <span class="proxy-proto-badge is-${node.protocol}">${esc(protoTitle)}</span>
              ${node.isRelay ? '<span class="proxy-proto-badge is-relay">中转</span>' : ''}
            </div>
            <h3>${esc(node.name)}</h3>
          </div>
          <span class="proxy-sync-pill ${node.enabled ? combinedSync.cls : ''}">${node.enabled ? combinedSync.text : '已停用'}</span>
        </header>
        <div class="proxy-card-meta">
          ${routeHtml}
          <div><span>参数</span><b class="mono">${esc(details || '默认')}</b></div>
        </div>
        <footer class="proxy-card-actions">
          <button class="mini-btn is-primary" type="button" data-copy-node="${esc(node.id)}">复制链接</button>
          <button class="mini-btn" type="button" data-qr-node="${esc(node.id)}">二维码</button>
          <button class="mini-btn" type="button" data-edit-node="${esc(node.id)}">编辑</button>
          <button class="mini-btn" type="button" data-toggle-node="${esc(node.id)}">${node.enabled ? '停用' : '启用'}</button>
          <button class="mini-btn is-danger" type="button" data-delete-node="${esc(node.id)}">删除</button>
        </footer>
      </article>`;
  }).join('');
}

function renderSubscriptions() {
  els.subsEmpty.hidden = state.subscriptions.length > 0;
  els.subsGrid.innerHTML = state.subscriptions.map((sub) => {
    const clashUrl = `${sub.subUrl}?format=clash`;
    const singboxUrl = `${sub.subUrl}?format=singbox`;
    const base64Url = `${sub.subUrl}?format=base64`;
    return `
      <article class="proxy-card sub-card ${sub.enabled ? '' : 'is-disabled'}">
        <header class="proxy-card-head">
          <div class="proxy-card-title">
            <span class="proxy-proto-badge is-sub">USER SUB</span>
            <h3>${esc(sub.name)}</h3>
          </div>
          <span class="proxy-sync-pill ${sub.enabled ? 'is-synced' : ''}">${sub.enabled ? `${sub.nodeCount} 个节点` : '已停用'}</span>
        </header>
        <div class="proxy-card-meta">
          <div><span>到期时间</span><b>${sub.expiresAt ? esc(sub.expiresAt) : '∞ 永不到期'}</b></div>
          <div><span>专属页面</span><b class="mono"><a href="${esc(sub.subUrl)}" target="_blank" rel="noopener">${esc(sub.subUrl)}</a></b></div>
          ${sub.note ? `<div><span>备注</span><b>${esc(sub.note)}</b></div>` : ''}
        </div>
        <footer class="proxy-card-actions">
          <a class="mini-btn is-primary" href="${esc(sub.subUrl)}" target="_blank" rel="noopener">打开订阅页</a>
          <button class="mini-btn" type="button" data-copy-text="${esc(sub.subUrl)}">复制链接</button>
          <button class="mini-btn" type="button" data-copy-text="${esc(clashUrl)}">Clash</button>
          <button class="mini-btn" type="button" data-copy-text="${esc(singboxUrl)}">sing-box</button>
          <button class="mini-btn" type="button" data-copy-text="${esc(base64Url)}">Base64</button>
          <button class="mini-btn" type="button" data-qr-text="${esc(sub.subUrl)}" data-qr-title="${esc(sub.name)} · 专属订阅">二维码</button>
          <button class="mini-btn" type="button" data-edit-sub="${esc(sub.id)}">编辑</button>
          <button class="mini-btn" type="button" data-rotate-sub="${esc(sub.id)}">重置 Token</button>
          <button class="mini-btn is-danger" type="button" data-delete-sub="${esc(sub.id)}">删除</button>
        </footer>
      </article>`;
  }).join('');
}

async function openQrDialog(text, title) {
  try {
    const { svg } = await api(`/api/admin/qr?text=${encodeURIComponent(text)}`);
    openDialog({
      kicker: 'QR CODE',
      title: title || '扫码导入',
      subtitle: '使用 Shadowrocket / v2rayNG / Clash / Hiddify 扫描即可导入。',
      body: `
        <div class="qr-preview">
          <div class="qr-svg-wrap">${svg}</div>
          <code class="qr-raw">${esc(text)}</code>
          <div class="dialog-actions">
            <button class="button primary" type="button" id="qr-copy-btn">复制链接</button>
          </div>
        </div>`,
    });
    $('#qr-copy-btn', els.dialogBody)?.addEventListener('click', () => copyText(text));
  } catch (error) {
    toast(error.message);
  }
}

async function openNodeDialog(existing = null) {
  if (!state.servers.length) {
    toast('请先在「服务器」页添加一台 Agent 服务器');
    return;
  }
  const keys = existing ? null : await api('/api/admin/proxies/keygen', { method: 'POST' });
  const proto = existing?.protocol || 'vless';
  const defaultServer = existing?.targetId || state.serverFilter || state.servers[0]?.id || '';

  const currentRelay = existing?.relayTargetId || '';

  openDialog({
    kicker: existing ? 'EDIT PROXY NODE' : 'NEW PROXY NODE',
    title: existing ? `编辑节点 · ${existing.name}` : '新建代理节点（支持中转 + 落地）',
    subtitle: '选择落地机（出口）与可选的中转机（入口），保存后双端 Agent 将自动下发配置并运行。',
    body: `
      <form id="proxy-node-form" class="modal-form" novalidate>
        <div class="form-field-row">
          <div class="form-field">
            <label for="pn-server">落地机（出口服务器）</label>
            <select id="pn-server" name="targetId" required>
              ${state.servers.map((s) => `<option value="${esc(s.id)}" ${s.id === defaultServer ? 'selected' : ''}>${esc(s.name)} (${esc(s.ip || '未知 IP')})</option>`).join('')}
            </select>
          </div>
          <div class="form-field">
            <label for="pn-relay">中转机（入口，可选）</label>
            <select id="pn-relay" name="relayTargetId">
              <option value="">直连（不启用中转）</option>
              ${state.servers.map((s) => `<option value="${esc(s.id)}" ${s.id === currentRelay ? 'selected' : ''}>${esc(s.name)} (${esc(s.ip || '未知 IP')})</option>`).join('')}
            </select>
          </div>
        </div>

        <div id="relay-fields" class="proxy-relay-box" ${currentRelay ? '' : 'hidden'}>
          <div class="form-field-row">
            <div class="form-field">
              <label for="pn-relay-port">中转机监听端口</label>
              <input id="pn-relay-port" name="relayPort" type="number" min="1" max="65535" placeholder="留空则同落地端口" value="${esc(existing?.relayPort ? String(existing.relayPort) : '')}" />
            </div>
            <div class="form-field">
              <label for="pn-relay-host">中转入口域名 / IP（留空用中转机公网 IP）</label>
              <input id="pn-relay-host" name="relayHost" type="text" placeholder="例如 relay.example.com" value="${esc(existing?.relayHost || '')}" />
            </div>
          </div>
        </div>

        <div class="form-field-row">
          <div class="form-field">
            <label for="pn-proto">代理协议（部署于落地机）</label>
            <select id="pn-proto" name="protocol">
              <option value="vless" ${proto === 'vless' ? 'selected' : ''}>VLESS (Xray-core)</option>
              <option value="hysteria2" ${proto === 'hysteria2' ? 'selected' : ''}>Hysteria2 (QUIC)</option>
            </select>
          </div>
          <div class="form-field">
            <label for="pn-port">落地机监听端口</label>
            <input id="pn-port" name="port" type="number" min="1" max="65535" required value="${esc(String(existing?.port || (proto === 'hysteria2' ? 8443 : 443)))}" />
          </div>
        </div>
        <div class="form-field-row">
          <div class="form-field">
            <label for="pn-name">节点名称</label>
            <input id="pn-name" name="name" type="text" required placeholder="例如 深圳中转→日本落地" value="${esc(existing?.name || '')}" />
          </div>
          <div class="form-field">
            <label for="pn-host">落地机域名 / IP（留空自动取落地机 IP）</label>
            <input id="pn-host" name="host" type="text" placeholder="例如 jp.example.com" value="${esc(existing?.host || '')}" />
          </div>
        </div>

        <div id="vless-fields" ${proto === 'vless' ? '' : 'hidden'}>
          <div class="form-field-row">
            <div class="form-field">
              <label for="pn-security">安全层</label>
              <select id="pn-security" name="security">
                <option value="reality" ${(existing?.security || 'reality') === 'reality' ? 'selected' : ''}>REALITY（推荐，免证书）</option>
                <option value="tls" ${existing?.security === 'tls' ? 'selected' : ''}>TLS</option>
                <option value="none" ${existing?.security === 'none' ? 'selected' : ''}>无加密</option>
              </select>
            </div>
            <div class="form-field">
              <label for="pn-network">传输协议</label>
              <select id="pn-network" name="network">
                <option value="raw" ${(existing?.network || 'raw') === 'raw' ? 'selected' : ''}>RAW (TCP / Vision)</option>
                <option value="ws" ${existing?.network === 'ws' ? 'selected' : ''}>WebSocket</option>
                <option value="grpc" ${existing?.network === 'grpc' ? 'selected' : ''}>gRPC</option>
              </select>
            </div>
          </div>
          <div class="form-field-row">
            <div class="form-field">
              <label for="pn-sni">SNI / 伪装域名</label>
              <input id="pn-sni" name="sni" type="text" value="${esc(existing?.sni || 'www.microsoft.com')}" />
            </div>
            <div class="form-field">
              <label for="pn-dest">REALITY 伪装目标 (host:port)</label>
              <input id="pn-dest" name="realityDest" type="text" value="${esc(existing?.realityDest || 'www.microsoft.com:443')}" />
            </div>
          </div>
          <div class="form-field-row">
            <div class="form-field">
              <label for="pn-fp">uTLS 指纹</label>
              <select id="pn-fp" name="fingerprint">
                ${['chrome', 'firefox', 'safari', 'ios', 'edge', 'random'].map((fp) => `<option value="${fp}" ${(existing?.fingerprint || 'chrome') === fp ? 'selected' : ''}>${fp}</option>`).join('')}
              </select>
            </div>
            <div class="form-field">
              <label for="pn-flow">Flow 流控（仅 RAW）</label>
              <select id="pn-flow" name="flow">
                <option value="xtls-rprx-vision" ${(existing?.flow ?? 'xtls-rprx-vision') === 'xtls-rprx-vision' ? 'selected' : ''}>xtls-rprx-vision</option>
                <option value="" ${existing?.flow === '' ? 'selected' : ''}>无</option>
              </select>
            </div>
          </div>
          <div class="form-field">
            <label for="pn-uuid">UUID</label>
            <input id="pn-uuid" name="uuid" type="text" value="${esc(existing?.uuid || keys?.uuid || '')}" />
          </div>
          <div class="form-field-row">
            <div class="form-field">
              <label for="pn-priv">REALITY Private Key</label>
              <input id="pn-priv" name="realityPrivateKey" type="text" value="${esc(existing?.realityPrivateKey || keys?.realityPrivateKey || '')}" />
            </div>
            <div class="form-field">
              <label for="pn-pub">REALITY Public Key</label>
              <input id="pn-pub" name="realityPublicKey" type="text" value="${esc(existing?.realityPublicKey || keys?.realityPublicKey || '')}" />
            </div>
          </div>
          <div class="form-field-row">
            <div class="form-field">
              <label for="pn-sid">REALITY Short ID</label>
              <input id="pn-sid" name="realityShortId" type="text" value="${esc(existing?.realityShortId || keys?.realityShortId || '')}" />
            </div>
            <div class="form-field">
              <label>&nbsp;</label>
              <button class="button ghost full" type="button" id="btn-regen-keys">重新生成密钥与 UUID</button>
            </div>
          </div>
          <div class="form-field-row">
            <div class="form-field">
              <label for="pn-wspath">WS Path（仅 WS）</label>
              <input id="pn-wspath" name="wsPath" type="text" value="${esc(existing?.wsPath || '/ws')}" />
            </div>
            <div class="form-field">
              <label for="pn-grpc">gRPC ServiceName（仅 gRPC）</label>
              <input id="pn-grpc" name="grpcServiceName" type="text" value="${esc(existing?.grpcServiceName || 'grpc')}" />
            </div>
          </div>
        </div>

        <div id="hy2-fields" ${proto === 'hysteria2' ? '' : 'hidden'}>
          <div class="form-field-row">
            <div class="form-field">
              <label for="hy-pass">认证密码</label>
              <input id="hy-pass" name="password" type="text" value="${esc(existing?.password || keys?.password || '')}" />
            </div>
            <div class="form-field">
              <label for="hy-sni">伪装 SNI</label>
              <input id="hy-sni" name="hySni" type="text" value="${esc(existing?.sni || 'bing.com')}" />
            </div>
          </div>
          <div class="form-field-row">
            <div class="form-field">
              <label for="hy-hop">UDP 端口跳跃（仅直连生效，如 20000-40000）</label>
              <input id="hy-hop" name="portHopping" type="text" placeholder="留空表示关闭" value="${esc(existing?.portHopping || '')}" />
            </div>
            <div class="form-field">
              <label for="hy-obfs">Salamander 混淆</label>
              <select id="hy-obfs" name="obfs">
                <option value="none" ${(existing?.obfs || 'none') === 'none' ? 'selected' : ''}>关闭</option>
                <option value="salamander" ${existing?.obfs === 'salamander' ? 'selected' : ''}>开启 Salamander</option>
              </select>
            </div>
          </div>
          <div class="form-field-row">
            <div class="form-field">
              <label for="hy-obfs-pw">混淆密码（开启时生效）</label>
              <input id="hy-obfs-pw" name="obfsPassword" type="text" value="${esc(existing?.obfsPassword || keys?.obfsPassword || '')}" />
            </div>
            <div class="form-field">
              <label for="hy-insecure">TLS 证书模式</label>
              <select id="hy-insecure" name="insecure">
                <option value="1" ${(existing?.insecure ?? true) ? 'selected' : ''}>自动自签名证书（免域名）</option>
                <option value="0" ${existing?.insecure === false ? 'selected' : ''}>严格校验证书（自定义证书）</option>
              </select>
            </div>
          </div>
          <div class="form-field-row">
            <div class="form-field">
              <label for="hy-up">上行带宽提示 (Mbps)</label>
              <input id="hy-up" name="upMbps" type="number" min="1" max="10000" value="${esc(String(existing?.upMbps || 100))}" />
            </div>
            <div class="form-field">
              <label for="hy-down">下行带宽提示 (Mbps)</label>
              <input id="hy-down" name="downMbps" type="number" min="1" max="10000" value="${esc(String(existing?.downMbps || 500))}" />
            </div>
          </div>
        </div>

        <div class="dialog-actions">
          <button class="button primary" type="submit">${existing ? '保存并下发' : '创建并下发'}</button>
        </div>
      </form>`,
  });

  const form = $('#proxy-node-form', els.dialogBody);
  const protoSel = $('#pn-proto', form);
  const relaySel = $('#pn-relay', form);
  const relayBox = $('#relay-fields', form);
  const vlessBox = $('#vless-fields', form);
  const hy2Box = $('#hy2-fields', form);
  const portInput = $('#pn-port', form);

  protoSel.addEventListener('change', () => {
    const isVless = protoSel.value === 'vless';
    vlessBox.hidden = !isVless;
    hy2Box.hidden = isVless;
    if (!existing) portInput.value = isVless ? '443' : '8443';
  });

  relaySel.addEventListener('change', () => {
    relayBox.hidden = !relaySel.value;
  });

  $('#btn-regen-keys', form)?.addEventListener('click', async () => {
    const fresh = await api('/api/admin/proxies/keygen', { method: 'POST' });
    $('#pn-uuid', form).value = fresh.uuid;
    $('#pn-priv', form).value = fresh.realityPrivateKey;
    $('#pn-pub', form).value = fresh.realityPublicKey;
    $('#pn-sid', form).value = fresh.realityShortId;
    toast('已生成新的 REALITY X25519 密钥对与 UUID');
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const fd = new FormData(form);
    const selectedProto = String(fd.get('protocol') || 'vless');
    const targetId = String(fd.get('targetId') || '');
    const relayTargetId = String(fd.get('relayTargetId') || '').trim();
    if (relayTargetId && relayTargetId === targetId) {
      dialogError(form, '中转机与落地机不能是同一台服务器');
      return;
    }
    const relayPortRaw = String(fd.get('relayPort') || '').trim();
    const payload = {
      targetId,
      relayTargetId,
      relayPort: relayTargetId ? (relayPortRaw ? Number(relayPortRaw) : Number(fd.get('port'))) : null,
      relayHost: relayTargetId ? String(fd.get('relayHost') || '').trim() : '',
      protocol: selectedProto,
      name: String(fd.get('name') || '').trim(),
      port: Number(fd.get('port')),
      host: String(fd.get('host') || '').trim(),
    };
    if (selectedProto === 'vless') {
      payload.security = String(fd.get('security') || 'reality');
      payload.network = String(fd.get('network') || 'raw');
      payload.sni = String(fd.get('sni') || '').trim();
      payload.realityDest = String(fd.get('realityDest') || '').trim();
      payload.fingerprint = String(fd.get('fingerprint') || 'chrome');
      payload.flow = String(fd.get('flow') || '');
      payload.uuid = String(fd.get('uuid') || '').trim();
      payload.realityPrivateKey = String(fd.get('realityPrivateKey') || '').trim();
      payload.realityPublicKey = String(fd.get('realityPublicKey') || '').trim();
      payload.realityShortId = String(fd.get('realityShortId') || '').trim();
      payload.wsPath = String(fd.get('wsPath') || '/ws').trim();
      payload.grpcServiceName = String(fd.get('grpcServiceName') || 'grpc').trim();
    } else {
      payload.password = String(fd.get('password') || '').trim();
      payload.sni = String(fd.get('hySni') || 'bing.com').trim();
      payload.portHopping = String(fd.get('portHopping') || '').trim();
      payload.obfs = String(fd.get('obfs') || 'none');
      payload.obfsPassword = String(fd.get('obfsPassword') || '').trim();
      payload.insecure = String(fd.get('insecure')) === '1';
      payload.upMbps = Number(fd.get('upMbps') || 100);
      payload.downMbps = Number(fd.get('downMbps') || 500);
    }

    try {
      if (existing) {
        await api(`/api/admin/proxies/${encodeURIComponent(existing.id)}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        toast(relayTargetId ? '节点已更新，中转机与落地机 Agent 将自动同步' : '节点配置已更新，等待 Agent 自动同步');
      } else {
        await api('/api/admin/proxies', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        toast(relayTargetId ? '中转节点已创建，中转机与落地机 Agent 将自动部署' : '节点已创建，Agent 将自动安装并部署');
      }
      closeDialog();
      await loadData();
    } catch (error) {
      dialogError(form, error.message);
    }
  });
}

function openSubDialog(existing = null) {
  const selectedIds = new Set(existing?.nodeIds || []);
  const nodeCheckboxes = state.nodes.map((node) => `
    <label class="sub-node-check">
      <input type="checkbox" name="nodeIds" value="${esc(node.id)}" ${selectedIds.has(node.id) ? 'checked' : ''} />
      <span>${esc(node.name)} <em>(${node.protocol.toUpperCase()} · ${esc(node.serverName)})</em></span>
    </label>`).join('');

  openDialog({
    kicker: existing ? 'EDIT SUBSCRIPTION' : 'NEW SUBSCRIPTION',
    title: existing ? `编辑用户订阅 · ${existing.name}` : '新建独立用户订阅页',
    subtitle: '每个订阅拥有独立 Token 链接：浏览器打开为专属订阅页，客户端导入自动识别 Clash / sing-box / Base64。',
    body: `
      <form id="sub-form" class="modal-form" novalidate>
        <div class="form-field-row">
          <div class="form-field">
            <label for="sub-name">用户 / 订阅名称</label>
            <input id="sub-name" name="name" type="text" required placeholder="例如 Alice 或 默认订阅" value="${esc(existing?.name || '')}" />
          </div>
          <div class="form-field">
            <label for="sub-expires">到期时间（留空永不到期）</label>
            <input id="sub-expires" name="expiresAt" type="date" value="${esc(existing?.expiresAt || '')}" />
          </div>
        </div>
        <div class="form-field">
          <label for="sub-note">备注（可选，会展示在用户订阅页）</label>
          <input id="sub-note" name="note" type="text" placeholder="例如 自用高速节点" value="${esc(existing?.note || '')}" />
        </div>
        <div class="form-field">
          <label>包含节点（不勾选任何项表示包含全部已启用节点）</label>
          <div class="sub-node-list">${nodeCheckboxes || '<small style="color:var(--text-3)">暂无代理节点</small>'}</div>
        </div>
        <div class="dialog-actions">
          <button class="button primary" type="submit">${existing ? '保存修改' : '创建订阅'}</button>
        </div>
      </form>`,
  });

  const form = $('#sub-form', els.dialogBody);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const fd = new FormData(form);
    const payload = {
      name: String(fd.get('name') || '').trim(),
      expiresAt: String(fd.get('expiresAt') || '').trim() || null,
      note: String(fd.get('note') || '').trim(),
      nodeIds: fd.getAll('nodeIds').map(String),
    };
    try {
      if (existing) {
        await api(`/api/admin/subscriptions/${encodeURIComponent(existing.id)}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        toast('订阅已更新');
      } else {
        await api('/api/admin/subscriptions', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        toast('用户订阅页已创建');
      }
      closeDialog();
      await loadData();
    } catch (error) {
      dialogError(form, error.message);
    }
  });
}

async function loadData() {
  const [proxyData, subData] = await Promise.all([
    api('/api/admin/proxies'),
    api('/api/admin/subscriptions'),
  ]);
  state.nodes = proxyData.nodes || [];
  state.servers = proxyData.servers || [];
  state.subscriptions = subData.subscriptions || [];
  renderKpis();
  renderServerBar();
  renderNodes();
  renderSubscriptions();
}

function closeAccountPopover() {
  if (!els.accountPopover) return;
  els.accountPopover.hidden = true;
  els.accountButton?.setAttribute('aria-expanded', 'false');
}

function renderAccountPopover() {
  const user = state.auth?.user;
  if (user) {
    const roleLabel = user.role === 'admin' ? '管理员' : '成员';
    els.accountPopover.innerHTML = `
      <div class="account-summary">
        <span class="account-avatar big">${esc((user.displayName || user.username || 'U').slice(0, 1).toUpperCase())}</span>
        <div>
          <strong>${esc(user.displayName || user.username)}</strong>
          <span>@${esc(user.username)} · ${roleLabel}</span>
        </div>
      </div>
      <div class="popover-menu">
        <a class="menu-item" href="/">返回总览与账号设置</a>
        <button class="menu-item is-danger" type="button" data-account-action="logout">退出登录</button>
      </div>`;
  } else {
    const setupRequired = state.auth?.setupRequired;
    els.accountPopover.innerHTML = `
      <div class="account-summary">
        <span class="account-avatar big">?</span>
        <div>
          <strong>未登录</strong>
          <span>${setupRequired ? '尚未初始化管理员' : '请登录管理员账号'}</span>
        </div>
      </div>
      <div class="popover-menu">
        <button class="menu-item" type="button" data-account-action="${setupRequired ? 'setup' : 'login'}">${setupRequired ? '初始化管理员' : '登录账号'}</button>
      </div>`;
  }
}

function openLoginDialog(mode = 'login') {
  closeAccountPopover();
  const isSetup = mode === 'setup';
  openDialog({
    kicker: isSetup ? 'INITIAL SETUP' : 'SIGN IN',
    title: isSetup ? '初始化管理员账号' : '登录管理员账号',
    subtitle: isSetup ? '创建首个管理员账号后即可管理服务器与代理节点。' : '输入您的账号和密码，登录成功后将留在当前页面。',
    body: `
      <form id="nodes-auth-form" class="modal-form" novalidate>
        ${isSetup ? `
        <div class="form-field">
          <label for="na-token">初始化令牌（查看服务器启动日志）</label>
          <input id="na-token" name="token" type="text" required autocomplete="off" />
        </div>` : ''}
        <div class="form-field">
          <label for="na-user">用户名</label>
          <input id="na-user" name="username" type="text" required autocomplete="username" />
        </div>
        <div class="form-field">
          <label for="na-pass">密码</label>
          <input id="na-pass" name="password" type="password" required autocomplete="${isSetup ? 'new-password' : 'current-password'}" />
        </div>
        <div class="dialog-actions">
          <button class="button primary" type="submit">${isSetup ? '创建并登录' : '登录'}</button>
        </div>
      </form>`,
  });
  const form = $('#nodes-auth-form', els.dialogBody);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const fd = new FormData(form);
    const payload = {
      username: String(fd.get('username') || '').trim(),
      password: String(fd.get('password') || ''),
    };
    if (isSetup) payload.token = String(fd.get('token') || '').trim();
    try {
      await api(isSetup ? '/api/auth/setup' : '/api/auth/login', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      closeDialog();
      toast('登录成功');
      await refreshAuthAndWorkspace();
    } catch (error) {
      dialogError(form, error.message);
    }
  });
}

async function handleLogout() {
  closeAccountPopover();
  try {
    await api('/api/auth/logout', { method: 'POST' });
    toast('已退出登录');
    await refreshAuthAndWorkspace();
  } catch (error) {
    toast(error.message);
  }
}

async function refreshAuthAndWorkspace() {
  const auth = await api('/api/auth/status');
  state.auth = auth;
  if (auth.user) {
    els.avatar.textContent = (auth.user.displayName || auth.user.username || 'U').slice(0, 1).toUpperCase();
  } else {
    els.avatar.textContent = '?';
  }
  if (auth.user?.role !== 'admin') {
    els.adminActions.hidden = true;
    els.workspace.hidden = true;
    els.authGate.hidden = false;
    return;
  }
  els.authGate.hidden = true;
  els.adminActions.hidden = false;
  els.workspace.hidden = false;
  await loadData();
}

function bindEvents() {
  els.refresh.addEventListener('click', () => loadData().then(() => toast('已刷新')));
  els.btnNewNode.addEventListener('click', () => openNodeDialog(null));
  els.btnNewSub.addEventListener('click', () => openSubDialog(null));
  els.btnGateLogin?.addEventListener('click', () => openLoginDialog(state.auth?.setupRequired ? 'setup' : 'login'));

  els.accountButton?.addEventListener('click', (event) => {
    event.stopPropagation();
    const willOpen = els.accountPopover.hidden;
    if (willOpen) {
      renderAccountPopover();
      els.accountPopover.hidden = false;
      els.accountButton.setAttribute('aria-expanded', 'true');
    } else {
      closeAccountPopover();
    }
  });

  els.accountPopover?.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-account-action]');
    if (!btn) return;
    const action = btn.dataset.accountAction;
    if (action === 'logout') handleLogout();
    else if (action === 'login' || action === 'setup') openLoginDialog(action);
  });

  document.addEventListener('click', (event) => {
    if (!els.accountPopover.hidden && !els.accountPopover.contains(event.target) && !els.accountButton.contains(event.target)) {
      closeAccountPopover();
    }
  });

  $$('[data-dialog-close]').forEach((el) => el.addEventListener('click', closeDialog));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!els.dialogModal.hidden) closeDialog();
      closeAccountPopover();
    }
  });

  $$('.proxy-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.tab = btn.dataset.tab;
      $$('.proxy-tab').forEach((b) => b.classList.toggle('is-active', b === btn));
      els.tabNodes.hidden = state.tab !== 'nodes';
      els.tabSubs.hidden = state.tab !== 'subs';
    });
  });

  els.protoFilters.addEventListener('click', (e) => {
    const pill = e.target.closest('[data-proto]');
    if (!pill) return;
    state.protoFilter = pill.dataset.proto;
    $$('[data-proto]', els.protoFilters).forEach((p) => p.classList.toggle('is-active', p === pill));
    renderNodes();
  });

  els.serverFilter.addEventListener('change', () => {
    state.serverFilter = els.serverFilter.value;
    renderNodes();
  });

  els.serverBar.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-sync-server]');
    if (!btn) return;
    const id = btn.dataset.syncServer;
    try {
      await api(`/api/admin/proxies/sync/${encodeURIComponent(id)}`, { method: 'POST' });
      toast('已触发重新下发，Agent 将在下一轮心跳同步');
      await loadData();
    } catch (error) {
      toast(error.message);
    }
  });

  els.nodesGrid.addEventListener('click', async (e) => {
    const copyBtn = e.target.closest('[data-copy-node]');
    if (copyBtn) {
      const node = state.nodes.find((n) => n.id === copyBtn.dataset.copyNode);
      if (node) await copyText(node.link, `已复制 ${node.name} 链接`);
      return;
    }
    const qrBtn = e.target.closest('[data-qr-node]');
    if (qrBtn) {
      const node = state.nodes.find((n) => n.id === qrBtn.dataset.qrNode);
      if (node) await openQrDialog(node.link, node.name);
      return;
    }
    const editBtn = e.target.closest('[data-edit-node]');
    if (editBtn) {
      const node = state.nodes.find((n) => n.id === editBtn.dataset.editNode);
      if (node) await openNodeDialog(node);
      return;
    }
    const toggleBtn = e.target.closest('[data-toggle-node]');
    if (toggleBtn) {
      const node = state.nodes.find((n) => n.id === toggleBtn.dataset.toggleNode);
      if (!node) return;
      try {
        await api(`/api/admin/proxies/${encodeURIComponent(node.id)}`, {
          method: 'PATCH',
          body: JSON.stringify({ enabled: !node.enabled }),
        });
        toast(node.enabled ? '已停用节点' : '已启用节点');
        await loadData();
      } catch (error) {
        toast(error.message);
      }
      return;
    }
    const delBtn = e.target.closest('[data-delete-node]');
    if (delBtn) {
      const node = state.nodes.find((n) => n.id === delBtn.dataset.deleteNode);
      if (!node || !confirm(`确定删除代理节点「${node.name}」吗？Agent 将自动移除该配置。`)) return;
      try {
        await api(`/api/admin/proxies/${encodeURIComponent(node.id)}`, { method: 'DELETE' });
        toast('节点已删除');
        await loadData();
      } catch (error) {
        toast(error.message);
      }
    }
  });

  els.subsGrid.addEventListener('click', async (e) => {
    const copyBtn = e.target.closest('[data-copy-text]');
    if (copyBtn) {
      await copyText(copyBtn.dataset.copyText);
      return;
    }
    const qrBtn = e.target.closest('[data-qr-text]');
    if (qrBtn) {
      await openQrDialog(qrBtn.dataset.qrText, qrBtn.dataset.qrTitle);
      return;
    }
    const editBtn = e.target.closest('[data-edit-sub]');
    if (editBtn) {
      const sub = state.subscriptions.find((s) => s.id === editBtn.dataset.editSub);
      if (sub) openSubDialog(sub);
      return;
    }
    const rotateBtn = e.target.closest('[data-rotate-sub]');
    if (rotateBtn) {
      const sub = state.subscriptions.find((s) => s.id === rotateBtn.dataset.rotateSub);
      if (!sub || !confirm(`确定重置「${sub.name}」的订阅 Token？旧链接将立即失效。`)) return;
      try {
        await api(`/api/admin/subscriptions/${encodeURIComponent(sub.id)}`, {
          method: 'PATCH',
          body: JSON.stringify({ rotateToken: true }),
        });
        toast('订阅 Token 已重置');
        await loadData();
      } catch (error) {
        toast(error.message);
      }
      return;
    }
    const delBtn = e.target.closest('[data-delete-sub]');
    if (delBtn) {
      const sub = state.subscriptions.find((s) => s.id === delBtn.dataset.deleteSub);
      if (!sub || !confirm(`确定删除订阅「${sub.name}」吗？`)) return;
      try {
        await api(`/api/admin/subscriptions/${encodeURIComponent(sub.id)}`, { method: 'DELETE' });
        toast('订阅已删除');
        await loadData();
      } catch (error) {
        toast(error.message);
      }
    }
  });
}

async function init() {
  applyPreferences(loadPreferences());
  tickClock();
  setInterval(tickClock, 1000);
  bindEvents();

  try {
    await refreshAuthAndWorkspace();
    setInterval(() => {
      if (state.auth?.user?.role === 'admin') loadData().catch(() => {});
    }, 30_000);
  } catch {
    els.authGate.hidden = false;
  }
}

init();
