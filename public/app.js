import { Globe } from './globe.js?v=20261129c';
import { sparkline, TimeChart } from './charts.js';
import {
  ACCENTS,
  DEFAULT_PREFERENCES,
  FONT_OPTIONS,
  RADIUS_OPTIONS,
  STYLE_PRESETS,
  accentColor,
  applyPreferences,
  loadPreferences,
  normalizePreferences,
  savePreferences,
} from './theme.js';

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

const STATUS_LABEL = {
  online: '正常',
  warning: '注意',
  offline: '离线',
  pending: '待探测',
};

const TYPE_LABEL = {
  https: 'HTTPS',
  http: 'HTTP',
  tcp: 'TCP',
  agent: 'Agent',
};

const STATE_ORDER = { offline: 0, warning: 1, pending: 2, online: 3 };

const state = {
  overview: null,
  incidents: [],
  filter: 'all',
  search: '',
  selectedId: null,
  range: '24h',
  detail: null,
  chart: null,
  metricChart: null,
  refreshing: false,
  booted: false,
  lastFocus: null,
  auth: null,
  authMode: 'login',
  authGate: false,
  prefs: { ...DEFAULT_PREFERENCES },
  prefSaveTimer: null,
};

const els = {
  clock: $('#clock'),
  refresh: $('#refresh-button'),
  probeCommandButtons: $$('[data-probe-command]'),
  updateAllAgents: $('#update-all-agents'),
  appearanceButton: $('#appearance-button'),
  appearancePopover: $('#appearance-popover'),
  accountButton: $('#account-button'),
  accountAvatar: $('#account-avatar'),
  accountPopover: $('#account-popover'),
  accountPopoverBody: $('#account-popover-body'),
  authModal: $('#auth-modal'),
  authForm: $('#auth-form'),
  authFields: $('#auth-fields'),
  authTitle: $('#auth-title'),
  authSubtitle: $('#auth-subtitle'),
  authSubmit: $('#auth-submit'),
  authAlt: $('#auth-alt'),
  authError: $('#auth-error'),
  authClose: $('#auth-close'),
  dialogModal: $('#dialog-modal'),
  dialogKicker: $('#dialog-kicker'),
  dialogTitle: $('#dialog-title'),
  dialogSubtitle: $('#dialog-subtitle'),
  dialogBody: $('#dialog-body'),
  prefScope: $('#pref-scope'),
  heroState: $('#hero-state'),
  heroTitle: $('#hero-title'),
  heroDesc: $('#hero-description'),
  heroAvailability: $('#hero-availability'),
  heroLatency: $('#hero-latency'),
  heroNodes: $('#hero-nodes'),
  heroUpdated: $('#hero-updated'),
  banner: $('#status-banner'),
  kpiTotal: $('#kpi-total'),
  kpiTotalFoot: $('#kpi-total-foot'),
  kpiTotal2: $('#kpi-total-2'),
  kpiOnline: $('#kpi-online'),
  kpiOnlineFoot: $('#kpi-online-foot'),
  kpiOnlineBar: $('#kpi-online-bar'),
  kpiLatency: $('#kpi-latency'),
  kpiLatencyFoot: $('#kpi-latency-foot'),
  kpiLatencyBars: $('#kpi-latency-bars'),
  kpiAvailability: $('#kpi-availability'),
  kpiAvailabilityFoot: $('#kpi-availability-foot'),
  kpiRing: $('#kpi-ring-value'),
  kpiDots: $('#kpi-status-dots'),
  filters: $('#filters'),
  search: $('#node-search'),
  grid: $('#node-grid'),
  empty: $('#node-empty'),
  nodesNote: $('#nodes-note'),
  incidentList: $('#incident-list'),
  incidentMeta: $('#incident-meta'),
  infoNodes: $('#info-nodes'),
  infoChecks: $('#info-checks'),
  infoHistory: $('#info-history'),
  infoUser: $('#info-user'),
  infoSync: $('#info-sync'),
  infoVersion: $('#info-version'),
  footerText: $('#footer-text'),
  footerRefresh: $('#footer-refresh'),
  globeToggle: $('#globe-toggle'),
  globeCoord: $('#globe-coord'),
  hubName: $('#hub-name'),
  legendOnline: $('#legend-online'),
  legendWarning: $('#legend-warning'),
  legendOffline: $('#legend-offline'),
  drawer: $('#drawer'),
  drawerBackdrop: $('#drawer-backdrop'),
  drawerContent: $('#drawer-content'),
};

let globe = null;
let detailSeq = 0;
let pollTimer = null;
let drawerHideTimer = null;

// ------------------------------------------------------------------ helpers

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[ch]));
}

function formatNumber(value) {
  if (value == null || !Number.isFinite(Number(value))) return '—';
  return Number(value).toLocaleString('en-US');
}

function maskAddress(value) {
  const text = String(value || '');
  if (!text) return '—';
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(text)) {
    return text.replace(/\.\d+$/, '.x');
  }
  if (text.includes(':')) {
    return `${text.split(':').slice(0, 3).join(':')}::x`;
  }
  return '已隐藏';
}

function agentLocationText(location) {
  if (!location) return '—';
  return [location.city, location.region, location.country].filter(Boolean).join(' · ') || '—';
}

async function copyText(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
  } catch {
    // Some HTTP origins expose the API but reject the write; use the fallback.
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.top = '-9999px';
  document.body.append(area);
  area.select();
  const copied = document.execCommand('copy');
  area.remove();
  if (!copied) throw new Error('copy failed');
}

function formatLatency(value) {
  if (value == null || !Number.isFinite(Number(value))) return '—';
  return Number(value) < 100 ? Number(value).toFixed(1) : String(Math.round(Number(value)));
}

function formatPercent(value) {
  if (value == null || !Number.isFinite(Number(value))) return '—';
  return Number(value).toFixed(2);
}

function formatRelative(ms, now = Date.now()) {
  if (!ms) return '—';
  const diff = Math.max(0, now - ms);
  if (diff < 10_000) return '刚刚';
  if (diff < 60_000) return `${Math.floor(diff / 1000)} 秒前`;
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return `${Math.floor(diff / 86_400_000)} 天前`;
}

function formatDuration(ms) {
  if (ms == null || !Number.isFinite(ms)) return '—';
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时${minutes % 60 ? ` ${minutes % 60} 分` : ''}`;
  return `${Math.floor(hours / 24)} 天${hours % 24 ? ` ${hours % 24} 小时` : ''}`;
}

function formatShortUptime(ms) {
  if (!ms) return '—';
  const diff = Math.max(0, Date.now() - ms);
  if (diff < 3_600_000) return `${Math.max(1, Math.floor(diff / 60_000))} 分钟`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时`;
  return `${Math.floor(diff / 86_400_000)} 天`;
}

function formatUptimeSeconds(seconds) {
  if (!seconds) return '—';
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3600);
  return days > 0 ? `${days} 天 ${hours} 小时` : `${hours} 小时`;
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value >= 100 || index === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[index]}`;
}

function formatMbps(bytesPerSecond) {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return '—';
  const bits = bytesPerSecond * 8;
  if (bits >= 1e9) return `${(bits / 1e9).toFixed(2)} Gbps`;
  if (bits >= 1e6) return `${(bits / 1e6).toFixed(1)} Mbps`;
  if (bits >= 1e3) return `${(bits / 1e3).toFixed(0)} Kbps`;
  return `${bits.toFixed(0)} bps`;
}

function formatRate(bytesPerSecond) {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond < 0) return '—';
  if (bytesPerSecond < 1024) return `${Math.round(bytesPerSecond)} B/s`;
  const units = ['KB/s', 'MB/s', 'GB/s'];
  let value = bytesPerSecond / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} ${units[index]}`;
}

function statusPill(status) {
  const label = STATUS_LABEL[status] || status;
  return `<span class="status-pill ${status}"><i></i>${label}</span>`;
}

function iconAlert() {
  return '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 4 2.8 20h18.4L12 4Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M12 9.5v4.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><circle cx="12" cy="17" r=".9" fill="currentColor"/></svg>';
}

function iconPause() {
  return '<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M6.5 5v10M13.5 5v10" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
}

function iconPlay() {
  return '<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="m7 5 8 5-8 5V5Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>';
}

function relativePillAgo(ms) {
  return formatRelative(ms);
}

// ------------------------------------------------------------------ network

async function api(path, options = {}) {
  const response = await fetch(path, {
    credentials: 'same-origin',
    headers: { accept: 'application/json', ...(options.body ? { 'content-type': 'application/json' } : {}) },
    ...options,
  });
  if (response.status === 401) {
    const error = new Error('需要登录');
    error.loginRequired = true;
    throw error;
  }
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.error || `请求失败（${response.status}）`);
  }
  return response.json();
}

let lastErrorToast = 0;

function toast(message) {
  const now = Date.now();
  if (now - lastErrorToast < 5000) return;
  lastErrorToast = now;
  let node = $('#toast');
  if (!node) {
    node = document.createElement('div');
    node.id = 'toast';
    node.className = 'toast';
    document.body.append(node);
  }
  node.textContent = message;
  node.classList.add('is-visible');
  clearTimeout(node._timer);
  node._timer = setTimeout(() => node.classList.remove('is-visible'), 4200);
}

// ------------------------------------------------------------------ clock

function tickClock() {
  const date = new Date();
  const pad = (value) => String(value).padStart(2, '0');
  const weeks = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const dateEl = $('#clock-date');
  if (dateEl) {
    dateEl.textContent = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${weeks[date.getDay()]}`;
  }
  if (els.clock) {
    els.clock.textContent = `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  }
}

// ------------------------------------------------------------------ rendering

function renderShell(overview) {
  const { site, summary, targets } = overview;
  document.title = `${site.title} — ${site.subtitle}`;
  els.heroDesc.textContent = site.description || '';
  els.footerText.textContent = site.footer || 'Eleganza';
  els.footerRefresh.textContent = '每 60 秒同步';
  const hub = site.hub;
  const hubLabel = hub
    ? [hub.name, hub.city].filter(Boolean).join(' · ')
    : '';
  els.hubName.textContent = hubLabel || hub?.name || '探针中枢';
  els.hubName.title = hub?.ip ? `面板服务器公网 IP：${hub.ip}` : '';

  const stateText = {
    operational: '系统运行正常',
    degraded: '部分服务器需注意',
    critical: '存在离线服务器',
    pending: '等待首批数据',
  }[summary.overall] || '正在探测';
  els.heroState.textContent = stateText;
  els.heroState.classList.toggle('is-warn', summary.overall === 'degraded');
  els.heroState.classList.toggle('is-bad', summary.overall === 'critical');

  els.heroAvailability.textContent = summary.availability30d == null ? '—' : `${summary.availability30d.toFixed(2)}%`;
  els.heroLatency.textContent = summary.avgLatency == null ? '—' : `${formatLatency(summary.avgLatency)} ms`;
  els.heroNodes.textContent = `${summary.online} / ${summary.total}`;
  els.heroUpdated.textContent = summary.lastUpdated ? formatRelative(summary.lastUpdated) : '—';

  els.legendOnline.textContent = summary.online;
  els.legendWarning.textContent = summary.warning;
  els.legendOffline.textContent = summary.offline;

  renderKpis(overview);
  renderBanner(overview);
  renderFilters(overview);
  renderNodes();
  renderInfoPanel(overview);
  if (globe) {
    if (site.hub) globe.hub = site.hub;
    globe.setData(targets);
  }
}

function renderBanner(overview) {
  const { summary, targets } = overview;
  const offline = targets.filter((target) => target.status === 'offline');
  const warnings = targets.filter((target) => target.status === 'warning');
  if (!offline.length && !warnings.length) {
    els.banner.hidden = true;
    els.banner.innerHTML = '';
    return;
  }
  els.banner.hidden = false;
  els.banner.classList.toggle('is-warning', !offline.length);
  if (offline.length) {
    const first = offline[0];
    const more = offline.length > 1 ? `，另有 ${offline.length - 1} 台服务器离线` : '';
    els.banner.innerHTML = `
      <span class="banner-icon">${iconAlert()}</span>
      <div class="banner-copy">
        <strong>${escapeHtml(first.name)} 当前无法连通</strong>
        <span>${escapeHtml(first.error || '探测失败')} · 已持续 ${formatDuration(Date.now() - (first.since || Date.now()))}${more}</span>
      </div>
      <button class="banner-action" type="button" data-filter="offline">查看离线服务器</button>`;
  } else {
    const reasons = [...new Set(warnings.flatMap((target) => target.reasons))].join('、');
    els.banner.innerHTML = `
      <span class="banner-icon">${iconAlert()}</span>
      <div class="banner-copy">
        <strong>${warnings.length} 台服务器处于注意状态</strong>
        <span>${escapeHtml(reasons || '指标接近阈值')} · 服务仍在正常响应</span>
      </div>
      <button class="banner-action" type="button" data-filter="warning">查看相关服务器</button>`;
  }
}

function renderKpis(overview) {
  const { summary, targets } = overview;
  const regions = new Set(targets.map((target) => target.country || target.group).filter(Boolean)).size;
  els.kpiTotal.textContent = summary.total;
  els.kpiTotalFoot.textContent = `覆盖 ${regions} 个地区 · ${summary.pending} 个待探测`;
  els.kpiOnline.textContent = summary.online;
  els.kpiTotal2.textContent = summary.total;
  els.kpiOnlineFoot.textContent = summary.offline
    ? `${summary.offline} 个离线 · ${summary.warning} 个注意`
    : (summary.warning ? `${summary.warning} 台服务器需要注意` : '全部服务器运行正常');
  const onlineRatio = summary.total ? (summary.online / summary.total) * 100 : 0;
  els.kpiOnlineBar.style.width = `${Math.min(100, onlineRatio)}%`;
  if (els.kpiLatency) {
    const tr = summary.traffic;
    const totalRate = tr ? ((tr.rxRate || 0) + (tr.txRate || 0)) : null;
    els.kpiLatency.textContent = totalRate != null ? formatRate(totalRate) : '—';
  }
  if (els.kpiLatencyFoot) {
    const tr = summary.traffic;
    els.kpiLatencyFoot.textContent = tr
      ? `↓ ${formatRate(tr.rxRate || 0)} · ↑ ${formatRate(tr.txRate || 0)}`
      : '等待网卡流量上报';
  }

  const dots = targets.map((target) => `<i class="${target.status}" title="${escapeHtml(target.name)}"></i>`).join('');
  els.kpiDots.innerHTML = dots;

  if (els.kpiLatencyBars) els.kpiLatencyBars.hidden = true;
  const ispKpi = document.getElementById('kpi-isp');
  if (ispKpi) ispKpi.hidden = true;

  els.kpiAvailability.textContent = formatPercent(summary.availability30d);
  els.kpiAvailabilityFoot.textContent = summary.checks30d
    ? `累计 ${formatNumber(summary.checks30d)} 次检查`
    : '尚无检查记录';
  const circumference = 2 * Math.PI * 18;
  const ratio = summary.availability30d == null ? 0 : summary.availability30d / 100;
  els.kpiRing.style.strokeDasharray = `${circumference}`;
  els.kpiRing.style.strokeDashoffset = `${circumference * (1 - ratio)}`;
}

function renderFilters(overview) {
  const counts = { all: overview.summary.total };
  for (const target of overview.targets) counts[target.status] = (counts[target.status] || 0) + 1;
  const options = [
    ['all', '全部'],
    ['online', '正常'],
    ['warning', '注意'],
    ['offline', '离线'],
    ['pending', '待探测'],
  ];
  els.filters.innerHTML = options
    .filter(([key]) => key === 'all' || counts[key])
    .map(([key, label]) => `<button type="button" data-filter="${key}" role="tab" aria-selected="${state.filter === key}" class="${state.filter === key ? 'is-active' : ''}">${label}<b>${counts[key] || 0}</b></button>`)
    .join('');
}

function nodeMatches(target) {
  if (state.filter !== 'all' && target.status !== state.filter) return false;
  if (!state.search) return true;
  const needle = state.search.toLowerCase();
  return [target.name, target.group, target.city, target.country, target.type, ...(target.tags || [])]
    .filter(Boolean)
    .some((value) => String(value).toLowerCase().includes(needle));
}

function renderNodes() {
  const overview = state.overview;
  if (!overview) return;
  const nodes = overview.targets
    .filter(nodeMatches)
    .sort((a, b) => (STATE_ORDER[a.status] ?? 9) - (STATE_ORDER[b.status] ?? 9));

  els.grid.innerHTML = nodes.map(nodeCard).join('');
  els.empty.hidden = nodes.length > 0;
  els.nodesNote.textContent = overview.targets.length
    ? `共 ${overview.targets.length} 台服务器 · 最后探测 ${formatRelative(overview.summary.lastUpdated)} · 每 60 秒同步`
    : '还没有配置服务器，编辑 config.json 后重启即可。';

  for (const card of $$('.node-card', els.grid)) {
    const target = overview.targets.find((node) => node.id === card.dataset.id);
    if (!target) continue;
    const spark = $('.spark', card);
    if (spark) spark.innerHTML = sparkline(target.sparkline, { accent: accentColor(state.prefs) });
  }
}

function nodeCard(target) {
  const status = target.status;
  const latency = target.latencyMs;
  const availability = target.availability30d;
  const third = thirdStat(target);
  const reasonText = status === 'offline'
    ? (target.error || '服务器当前不可达')
    : (target.reasons || []).join('、');
  const typeLabel = TYPE_LABEL[target.type] || target.type;
  const autoPlace = target.agent?.location?.city || target.agent?.location?.country;
  const metaParts = [autoPlace || target.city || target.group || '未知地区', typeLabel, ...(target.tags || []).slice(0, 1)];
  const daily = (target.daily || []).map((day) => {
    const label = `${day.date} · ${day.availability == null ? '无数据' : `${day.availability}%`}${day.total ? ` · ${formatNumber(day.total)} 次检查` : ''}`;
    return `<i class="${day.level}" title="${escapeHtml(label)}"></i>`;
  }).join('');

  const meters = target.type === 'agent' && target.metrics ? `
    <div class="meters">
      ${meterRow('CPU', target.metrics.cpu, 80)}
      ${meterRow('MEM', target.metrics.mem, 85)}
      ${meterRow('DISK', target.metrics.disk, 90)}
    </div>` : '';

  const note = (status === 'offline' || status === 'warning') && reasonText
    ? `<div class="node-note" title="${escapeHtml(reasonText)}">${escapeHtml(reasonText)}</div>`
    : '';

  return `
  <article class="node-card" data-id="${escapeHtml(target.id)}" data-status="${status}" tabindex="0" role="button" aria-label="${escapeHtml(target.name)}，${STATUS_LABEL[status] || status}">
    <header class="node-head">
      <div class="node-identity">
        <span class="node-flag">${escapeHtml(target.country || '··')}</span>
        <div class="node-title">
          <h3>${escapeHtml(target.name)}</h3>
          <p>${metaParts.map((part) => `<span>${escapeHtml(part)}</span>`).join('<i>·</i>')}</p>
        </div>
      </div>
      <div class="node-head-side">
        <div class="node-head-badges">
          ${statusPill(status)}
          ${target.updateRequested ? '<span class="agent-update-pill">待更新</span>' : ''}
        </div>
        ${expiryBadge(target)}
      </div>
    </header>
    <div class="node-stats node-stats-2">
      <div class="stat">
        <span>30 天可用率</span>
        <strong class="${availability == null ? 'is-muted' : ''}">${availability == null ? '—' : `${formatPercent(availability)}<em>%</em>`}</strong>
      </div>
      <div class="stat">
        <span>${third.label}</span>
        <strong class="${third.className}">${third.html}</strong>
      </div>
    </div>
    <div class="daily">
      <div class="daily-meta"><span>最近 30 天</span><b>${availability == null ? '—' : `${formatPercent(availability)}%`}</b></div>
      <div class="daily-bars">${daily}</div>
    </div>
    ${meters}
    ${trafficStrip(target)}
    ${note}
    <footer class="node-foot">
      <span class="endpoint" title="${escapeHtml(target.endpoint)}">${escapeHtml(target.endpoint)}</span>
      <span class="last-seen">${relativePillAgo(target.lastCheck)}</span>
    </footer>
  </article>`;
}

const TRAFFIC_MODE_LABEL = {
  both: '双向',
  up: '仅上行',
  down: '仅下行',
  max: '取大',
};

function expiryBadge(target) {
  if (!target.expiresAt || target.expiresIn == null) {
    return '<span class="expiry-tag" title="永不到期">∞</span>';
  }
  const days = target.expiresIn;
  if (days < 0) {
    return `<span class="expiry-tag is-expired" title="到期时间 ${escapeHtml(target.expiresAt)}">已过期 ${-days} 天</span>`;
  }
  if (days === 0) {
    return `<span class="expiry-tag is-soon" title="到期时间 ${escapeHtml(target.expiresAt)}">今日到期</span>`;
  }
  if (days <= 7) {
    return `<span class="expiry-tag is-soon" title="到期时间 ${escapeHtml(target.expiresAt)}">${days} 天后到期</span>`;
  }
  return `<span class="expiry-tag" title="到期时间 ${escapeHtml(target.expiresAt)}">${days} 天后到期</span>`;
}

function formatResetCountdown(remainingMs) {
  if (!Number.isFinite(remainingMs) || remainingMs <= 0) return '即将重置';
  const totalMinutes = Math.floor(remainingMs / 60000);
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const minutes = totalMinutes % 60;
  if (days >= 1) return `${days}天${hours}时`;
  if (hours >= 1) return `${hours}时${minutes}分`;
  return `${Math.max(1, minutes)}分`;
}

function trafficQuotaBar(percent) {
  if (percent == null || !Number.isFinite(percent)) return '';
  const clamped = Math.max(0, Math.min(100, percent));
  const tone = clamped >= 90 ? 'is-hot' : (clamped >= 75 ? 'is-warm' : '');
  return `<div class="traffic-quota-bar"><span class="${tone}" style="width:${clamped}%"></span></div>`;
}

function trafficStrip(target) {
  const tr = target.traffic;
  if (!tr) return '';
  const down = tr.rxRate != null ? formatRate(tr.rxRate) : '—';
  const up = tr.txRate != null ? formatRate(tr.txRate) : '—';
  const usedBytes = tr.monthUsed != null ? tr.monthUsed : ((tr.bootRx || 0) + (tr.bootTx || 0));
  const usedText = formatBytes(usedBytes);
  const limitText = tr.limitBytes ? formatBytes(tr.limitBytes) : '∞';
  const modeLabel = TRAFFIC_MODE_LABEL[tr.mode] || '双向';
  const nicRx = tr.bootRx != null ? formatBytes(tr.bootRx) : '0 B';
  const nicTx = tr.bootTx != null ? formatBytes(tr.bootTx) : '0 B';
  const todayTotal = (tr.todayRx || 0) + (tr.todayTx || 0);
  const nicTag = tr.iface ? `[${tr.iface}] ` : '';
  const reset = tr.reset;
  const resetTime = reset?.time || '00:00';
  const resetText = reset ? formatResetCountdown(reset.remainingMs) : '';
  const resetTip = reset ? ` · 每月 ${reset.day} 日 ${resetTime} 重置（剩余 ${resetText}）` : '';
  const totalTip = `${nicTag}本周期已用 ${usedText} / ${limitText}（${modeLabel}）· 网卡累计 ↓${nicRx} / ↑${nicTx}${todayTotal > 0 ? ` · 今日 ${formatBytes(todayTotal)}` : ''}${resetTip}`;
  return `
    <div class="traffic-strip" title="${escapeHtml(totalTip)}">
      <div class="traffic-strip-main">
        <div class="traffic-speed">
          <span class="tr-rx"><i>↓</i><b>${down}</b></span>
          <span class="tr-tx"><i>↑</i><b>${up}</b></span>
        </div>
        <div class="traffic-vol">
          <span class="traffic-used" title="本周期流量（${modeLabel}）"><b>${usedText}</b> / ${limitText}</span>
          ${resetText ? `<span class="traffic-reset-tag" title="每月 ${reset.day} 日 ${escapeHtml(resetTime)} 重置">重置 <b>${resetText}</b></span>` : ''}
        </div>
      </div>
      ${trafficQuotaBar(tr.percent)}
    </div>`;
}

function trafficDrawerSection(detail) {
  const tr = detail.traffic;
  if (!tr) return '';
  const nicRx = tr.bootRx != null ? formatBytes(tr.bootRx) : '0 B';
  const nicTx = tr.bootTx != null ? formatBytes(tr.bootTx) : '0 B';
  const usedBytes = tr.monthUsed != null ? tr.monthUsed : ((tr.bootRx || 0) + (tr.bootTx || 0));
  const usedText = formatBytes(usedBytes);
  const limitText = tr.limitBytes ? formatBytes(tr.limitBytes) : '∞';
  const modeLabel = TRAFFIC_MODE_LABEL[tr.mode] || '双向';
  const reset = tr.reset;
  const resetTime = reset?.time || '00:00';
  const resetText = reset ? formatResetCountdown(reset.remainingMs) : '';
  const hourly = Array.isArray(tr.hourly) ? tr.hourly : [];
  const maxRate = Math.max(
    1024,
    ...hourly.map((h) => Math.max(h.rxRate || 0, h.txRate || 0)),
  );
  const width = 460;
  const height = 110;
  const padX = 6;
  const padY = 10;
  const plotW = width - padX * 2;
  const plotH = height - padY * 2;
  const toPath = (key) => {
    if (!hourly.length) return '';
    return hourly.map((h, i) => {
      const x = padX + (hourly.length === 1 ? plotW / 2 : (i / (hourly.length - 1)) * plotW);
      const y = padY + plotH - Math.min(1, (h[key] || 0) / maxRate) * plotH;
      return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
    }).join(' ');
  };
  const rxPath = toPath('rxRate');
  const txPath = toPath('txRate');
  const peakText = `峰值 ${formatRate(maxRate)}`;
  const nicHint = tr.iface ? `网卡 ${escapeHtml(tr.iface)}` : '服务器网卡';
  const resetBadge = reset
    ? (state.auth?.user?.role === 'admin'
      ? `<button class="traffic-reset-btn" type="button" data-action="node-billing" title="点击修改流量配额、重置时间与到期时间">距重置 ${resetText}（${reset.day}日 ${escapeHtml(resetTime)}）</button>`
      : `<span class="traffic-reset-pill">距重置 ${resetText}（${reset.day}日 ${escapeHtml(resetTime)}）</span>`)
    : '';

  return `
    <section class="drawer-section traffic-section">
      <div class="section-row">
        <h3>网卡流量监测</h3>
        <div class="traffic-head-meta">
          <span class="hint">${nicHint}</span>
          ${resetBadge}
        </div>
      </div>
      <div class="traffic-tiles">
        <div class="traffic-tile is-rx">
          <span>实时下载 ↓</span>
          <strong>${tr.rxRate != null ? formatRate(tr.rxRate) : '—'}</strong>
          <small>${tr.rxRate != null ? formatMbps(tr.rxRate) : '等待上报'}</small>
        </div>
        <div class="traffic-tile is-tx">
          <span>实时上传 ↑</span>
          <strong>${tr.txRate != null ? formatRate(tr.txRate) : '—'}</strong>
          <small>${tr.txRate != null ? formatMbps(tr.txRate) : '等待上报'}</small>
        </div>
        <div class="traffic-tile">
          <span>本周期流量（${modeLabel}）</span>
          <strong>${usedText}<em class="traffic-limit-sep"> / ${limitText}</em></strong>
          ${trafficQuotaBar(tr.percent)}
          <small>↓ ${formatBytes(tr.monthRx || 0)} · ↑ ${formatBytes(tr.monthTx || 0)}${tr.percent != null ? ` · ${tr.percent}%` : ''}</small>
        </div>
        <div class="traffic-tile">
          <span>网卡累计</span>
          <strong>↓ ${nicRx}</strong>
          <small>↑ ${nicTx} · 今日 +${formatBytes((tr.todayRx || 0) + (tr.todayTx || 0))}</small>
        </div>
      </div>
      ${hourly.length ? `
      <div class="traffic-chart">
        <svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" aria-label="24 小时流量趋势">
          <line class="isp-grid" x1="0" y1="${padY}" x2="${width}" y2="${padY}" />
          <line class="isp-grid" x1="0" y1="${padY + plotH / 2}" x2="${width}" y2="${padY + plotH / 2}" />
          <line class="isp-grid" x1="0" y1="${padY + plotH}" x2="${width}" y2="${padY + plotH}" />
          ${rxPath ? `<path class="traffic-line is-rx" d="${rxPath}" />` : ''}
          ${txPath ? `<path class="traffic-line is-tx" d="${txPath}" />` : ''}
        </svg>
      </div>
      <div class="chart-legend traffic-legend">
        <span><i style="background:#4f9dff"></i>下载速率 (RX)</span>
        <span><i style="background:#3ee0a4"></i>上传速率 (TX)</span>
        <span>24h ${peakText}</span>
      </div>` : ''}
    </section>`;
}

function thirdStat(target) {
  if (target.status === 'offline') {
    return { label: '离线时长', html: formatShortUptime(target.since), className: 'is-offline' };
  }
  if (target.status === 'pending') {
    return { label: '状态', html: '等待数据', className: 'is-muted' };
  }
  if (target.type === 'agent') {
    const cpu = target.metrics?.cpu;
    return {
      label: 'CPU',
      html: cpu == null ? '—' : `${formatLatency(cpu)}<em>%</em>`,
      className: cpu != null && cpu >= 80 ? 'is-warning' : (cpu == null ? 'is-muted' : ''),
    };
  }
  if (target.type === 'https' || target.type === 'http') {
    const days = target.tls?.daysLeft;
    if (target.type === 'https' && days != null) {
      return {
        label: '证书剩余',
        html: `${Math.max(0, Math.round(days))}<em>天</em>`,
        className: days <= 14 ? 'is-warning' : (days < 0 ? 'is-offline' : ''),
      };
    }
    return { label: '检查间隔', html: `${target.intervalSeconds}<em>秒</em>`, className: '' };
  }
  return { label: '持续在线', html: `${formatShortUptime(target.since)}`, className: '' };
}

function meterRow(label, value, warnAt) {
  const percent = value == null ? 0 : Math.max(0, Math.min(100, value));
  return `<div class="meter ${value != null && value >= warnAt ? 'is-warn' : ''}">
    <span>${label}</span>
    <div class="meter-track"><span style="width:${percent}%"></span></div>
    <span class="meter-value">${value == null ? '—' : `${percent.toFixed(0)}%`}</span>
  </div>`;
}

// ------------------------------------------------------- three-network latency

const ISP_ORDER = [
  ['ct', '电信', 'CT'],
  ['cu', '联通', 'CU'],
  ['cm', '移动', 'CM'],
];

function ispLevel(ms, loss) {
  if (ms == null || loss >= 100) return 'is-lost';
  if (loss >= 30) return 'is-bad';
  if (ms < 80) return 'is-good';
  if (ms < 180) return 'is-fair';
  return 'is-bad';
}

function ispMiniBars(history = []) {
  const values = history.slice(-16);
  const valid = values.filter(Number.isFinite);
  const max = Math.max(...valid, 1);
  return values.map((value) => (Number.isFinite(value)
    ? `<i style="height:${Math.max(18, (value / max) * 100).toFixed(0)}%"></i>`
    : '<i class="is-lost"></i>')).join('');
}

function ispRow(isp, target) {
  const isAgent = target?.type === 'agent';
  if (!isp && !isAgent) return '';
  if (!isp && document.body.dataset.page !== 'servers') return '';
  const cells = ISP_ORDER.map(([key, name]) => {
    const item = isp?.[key];
    if (!item) {
      return `<div class="isp-cell is-pending" data-isp="${key}" title="${name} · 等待 Agent 上报">
        <span class="isp-name"><i></i>${name}</span>
        <strong>—</strong>
        <span class="isp-bars" aria-hidden="true"></span>
      </div>`;
    }
    const level = ispLevel(item.ms, item.loss);
    const value = item.ms == null ? '超时' : `${formatLatency(item.ms)}<em>ms</em>`;
    const title = `${name} · 当前 ${item.ms == null ? '超时' : `${item.ms} ms`} · 均值 ${item.avg == null ? '—' : `${item.avg} ms`} · 连接失败 ${item.loss ?? 0}%`;
    return `<div class="isp-cell ${level}" data-isp="${key}" title="${escapeHtml(title)}">
      <span class="isp-name"><i></i>${name}</span>
      <strong>${value}</strong>
      <span class="isp-bars" aria-hidden="true">${ispMiniBars(item.history)}</span>
    </div>`;
  }).join('');
  const pending = !isp ? '<div class="isp-empty">更新 Agent 后开始上报三网延迟</div>' : '';
  return `<div class="isp-row" aria-label="三网延迟">${cells}</div>${pending}`;
}

function ispChartSvg(history = []) {
  const points = history.filter((point) => point && Number.isFinite(point.t));
  if (points.length < 2) return '<div class="spark-empty">等待三网数据</div>';
  const width = 600;
  const height = 150;
  const pad = { top: 10, right: 8, bottom: 18, left: 34 };
  const values = points.flatMap((point) => ISP_ORDER.map(([key]) => point[key])).filter(Number.isFinite);
  const max = Math.max(...values, 10) * 1.15;
  const t0 = points[0].t;
  const t1 = points[points.length - 1].t;
  const x = (t) => pad.left + ((t - t0) / Math.max(1, t1 - t0)) * (width - pad.left - pad.right);
  const y = (v) => pad.top + (1 - v / max) * (height - pad.top - pad.bottom);
  const grid = [0, 0.5, 1].map((ratio) => {
    const value = max * ratio;
    const gy = y(value);
    return `<line x1="${pad.left}" x2="${width - pad.right}" y1="${gy.toFixed(1)}" y2="${gy.toFixed(1)}" class="isp-grid"/>
      <text x="${pad.left - 6}" y="${(gy + 3).toFixed(1)}" text-anchor="end" class="isp-axis">${Math.round(value)}</text>`;
  }).join('');
  const lines = ISP_ORDER.map(([key]) => {
    let d = '';
    let pen = false;
    for (const point of points) {
      const value = point[key];
      if (!Number.isFinite(value)) { pen = false; continue; }
      d += `${pen ? 'L' : 'M'}${x(point.t).toFixed(1)} ${y(value).toFixed(1)} `;
      pen = true;
    }
    return d ? `<path d="${d.trim()}" class="isp-line" data-isp="${key}"/>` : '';
  }).join('');
  const span = formatDuration(t1 - t0);
  return `<svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" role="img" aria-label="三网延迟趋势">
    ${grid}${lines}
    <text x="${pad.left}" y="${height - 4}" class="isp-axis">${escapeHtml(span)}前</text>
    <text x="${width - pad.right}" y="${height - 4}" text-anchor="end" class="isp-axis">现在</text>
  </svg>`;
}

function ispDrawerSection(detail) {
  const isp = detail.isp;
  if (!isp) return '';
  const tiles = ISP_ORDER.filter(([key]) => isp[key]).map(([key, name, code]) => {
    const item = isp[key];
    const level = ispLevel(item.ms, item.loss);
    return `<div class="isp-tile ${level}" data-isp="${key}">
      <div class="isp-tile-head"><span class="isp-badge">${code}</span><b>${name}</b></div>
      <strong>${item.ms == null ? '超时' : `${formatLatency(item.ms)}<em>ms</em>`}</strong>
      <span class="isp-tile-meta">均值 ${item.avg == null ? '—' : `${formatLatency(item.avg)} ms`} · 连接失败 ${item.loss ?? 0}%</span>
    </div>`;
  }).join('');
  return `
    <section class="drawer-section isp-section">
      <div class="section-row"><h3>三网延迟</h3><span class="hint">电信 / 联通 / 移动 · TCP 连接耗时</span></div>
      <div class="isp-tiles">${tiles}</div>
      <div class="isp-chart">${ispChartSvg(detail.ispHistory)}</div>
      <div class="chart-legend isp-legend">
        ${ISP_ORDER.map(([key, name]) => `<span data-isp="${key}"><i></i>${name}</span>`).join('')}
        <span>最近 ${detail.ispHistory?.length || 0} 次上报</span>
      </div>
    </section>`;
}

function ispAverages(targets) {
  const sums = {};
  for (const target of targets) {
    if (!target.isp || target.status === 'offline') continue;
    for (const [key] of ISP_ORDER) {
      const ms = target.isp[key]?.ms;
      if (!Number.isFinite(ms)) continue;
      sums[key] = sums[key] || { total: 0, n: 0 };
      sums[key].total += ms;
      sums[key].n += 1;
    }
  }
  return ISP_ORDER.map(([key, name]) => ({
    key,
    name,
    ms: sums[key]?.n ? sums[key].total / sums[key].n : null,
  }));
}

function renderIncidents() {
  const incidents = state.incidents || [];
  const ongoing = incidents.filter((incident) => incident.ongoing).length;
  const eventOpen = $('#event-open');
  if (eventOpen) {
    eventOpen.textContent = String(ongoing);
    $('#event-resolved').textContent = String(incidents.length - ongoing);
    $('#event-total').textContent = String(incidents.length);
  }
  if (!incidents.length) {
    els.incidentList.innerHTML = '<li class="incident-empty">最近没有故障记录。所有服务器运行平稳。</li>';
    els.incidentMeta.textContent = '最近 0 条';
    return;
  }
  els.incidentMeta.textContent = ongoing ? `进行中 ${ongoing} · 共 ${incidents.length} 条` : `最近 ${incidents.length} 条`;
  const limit = document.body.dataset.page === 'events' ? 20 : 8;
  els.incidentList.innerHTML = incidents.slice(0, limit).map((incident) => {
    const started = new Date(incident.startedAt);
    const pad = (value) => String(value).padStart(2, '0');
    const dotClass = incident.ongoing ? 'ongoing' : '';
    const date = `${pad(started.getMonth() + 1)}-${pad(started.getDate())}`;
    const time = `${pad(started.getHours())}:${pad(started.getMinutes())}`;
    return `<li class="incident-item" data-target="${escapeHtml(incident.targetId)}">
      <div class="incident-rail"><span class="incident-dot ${dotClass}"></span></div>
      <div class="incident-main">
        <strong>${escapeHtml(incident.targetName)} ${incident.ongoing ? '<em>进行中</em>' : ''}</strong>
        <p>${escapeHtml(incident.error)} · <span>持续 ${formatDuration(incident.durationMs)}</span></p>
      </div>
      <div class="incident-time"><b>${time}</b>${date}</div>
    </li>`;
  }).join('');
}

function renderInfoPanel(overview) {
  if (!els.infoNodes) return;
  const user = state.auth?.user;
  els.infoNodes.textContent = `${overview.summary.total} 台`;
  els.infoChecks.textContent = formatNumber(overview.summary.checks30d);
  els.infoHistory.textContent = `${overview.site.historyDays || 35} 天`;
  els.infoUser.textContent = user
    ? `${user.displayName} · ${user.role === 'admin' ? '管理员' : '成员'}`
    : (state.auth?.required ? '需要登录' : '访客');
  els.infoSync.textContent = formatRelative(overview.summary.lastUpdated);
  els.infoVersion.textContent = `v${overview.version || '1.2.0'}`;
  const tr = overview.summary.traffic;
  const rateEl = $('#info-traffic-rate');
  if (rateEl) {
    rateEl.textContent = tr ? `↓ ${formatRate(tr.rxRate)} / ↑ ${formatRate(tr.txRate)}` : '—';
  }
  const todayEl = $('#info-traffic-today');
  if (todayEl) {
    const total = tr ? (tr.todayRx || 0) + (tr.todayTx || 0) : 0;
    todayEl.textContent = tr ? (total > 0 ? formatBytes(total) : '0 B') : '—';
  }
}

// ------------------------------------------------------------------ drawer

function openDrawer(id) {
  state.selectedId = id;
  state.range = '24h';
  state.lastFocus = document.activeElement;
  clearTimeout(drawerHideTimer);
  els.drawer.hidden = false;
  els.drawerBackdrop.hidden = false;
  requestAnimationFrame(() => {
    els.drawer.classList.add('is-open');
    els.drawerBackdrop.classList.add('is-open');
    document.body.classList.add('drawer-open');
    els.drawer.setAttribute('aria-hidden', 'false');
  });
  if (globe) globe.setSelected(id);
  els.drawerContent.innerHTML = skeletonDrawer();
  loadDetail(false);
  setTimeout(() => $('.drawer-close', els.drawerContent)?.focus({ preventScroll: true }), 420);
}

function closeDrawer() {
  if (!state.selectedId) return;
  state.selectedId = null;
  state.detail = null;
  state.chart?.destroy();
  state.metricChart?.destroy();
  state.chart = null;
  state.metricChart = null;
  els.drawer.classList.remove('is-open');
  els.drawerBackdrop.classList.remove('is-open');
  els.drawer.setAttribute('aria-hidden', 'true');
  document.body.classList.remove('drawer-open');
  if (globe) globe.setSelected(null);
  clearTimeout(drawerHideTimer);
  drawerHideTimer = setTimeout(() => {
    if (state.selectedId) return;
    els.drawer.hidden = true;
    els.drawerBackdrop.hidden = true;
    els.drawerContent.innerHTML = '';
  }, 400);
  state.lastFocus?.focus?.({ preventScroll: true });
}

function skeletonDrawer() {
  return `<div class="drawer-head"><div class="skeleton-line" style="width:60%;height:22px"></div><div class="skeleton-line short"></div></div>
    <div class="drawer-body"><div class="drawer-skeleton">
      <div class="skeleton-line" style="width:80%"></div>
      <div class="skeleton-line tall"></div>
      <div class="skeleton-line"></div>
      <div class="skeleton-line short"></div>
    </div></div>`;
}

async function loadDetail(silent = true) {
  const id = state.selectedId;
  if (!id) return;
  const seq = ++detailSeq;
  try {
    const detail = await api(`/api/targets/${encodeURIComponent(id)}?range=${state.range}`);
    if (seq !== detailSeq || state.selectedId !== id) return;
    state.detail = detail;
    renderDrawer(detail, silent);
  } catch (error) {
    if (error.loginRequired) return showAuthGate();
    if (!silent) {
      els.drawerContent.innerHTML = `<div class="drawer-head"><button class="drawer-close" type="button" data-action="close">×</button></div><div class="drawer-body"><p class="incident-empty">加载失败：${escapeHtml(error.message)}</p></div>`;
      bindDrawer();
    }
    toast(error.message);
  }
}

function renderDrawer(detail, preserveScroll = true) {
  const target = detail.target;
  const previousScroll = preserveScroll ? els.drawerContent.scrollTop || 0 : 0;
  state.chart?.destroy();
  state.metricChart?.destroy();
  state.chart = null;
  state.metricChart = null;

  const typeLabel = TYPE_LABEL[target.type] || target.type;
  const summary = detail.summary;
  const tabs = ['1h', '24h', '7d', '30d']
    .map((range) => `<button type="button" data-range="${range}" class="${state.range === range ? 'is-active' : ''}">${range}</button>`)
    .join('');

  const metricsSection = target.type === 'agent' && detail.metrics ? `
    <section class="drawer-section">
      <div class="section-row"><h3>系统负载</h3><span class="hint">Agent 实时上报</span></div>
      <div class="drawer-meters">
        ${drawerMeter('CPU', detail.metrics.cpu, 80)}
        ${drawerMeter('内存', detail.metrics.mem, 85)}
        ${drawerMeter('磁盘', detail.metrics.disk, 90)}
      </div>
      <div class="chart-wrap" style="height:150px;margin-top:14px">
        <canvas id="metric-chart"></canvas>
        <div class="chart-tooltip" id="metric-tooltip"></div>
      </div>
      <div class="chart-legend"><span><i style="background:#ffb85c"></i>CPU 使用率</span><span>${detail.range} 平均</span></div>
      <div class="agent-grid">
        <div class="agent-cell"><span>主机名</span><strong>${escapeHtml(detail.agent?.hostname || '—')}</strong></div>
        <div class="agent-cell"><span>系统</span><strong>${escapeHtml(detail.agent?.platform || '—')}</strong></div>
        <div class="agent-cell"><span>内核</span><strong>${escapeHtml(detail.agent?.kernel || '—')}</strong></div>
        <div class="agent-cell"><span>CPU 核心</span><strong>${detail.agent?.cores ? `${detail.agent.cores} vCPU` : '—'}</strong></div>
        <div class="agent-cell"><span>公网 IP</span><strong>${escapeHtml(detail.agent?.publicIp ? (state.overview?.site?.showAddress ? detail.agent.publicIp : maskAddress(detail.agent.publicIp)) : '—')}</strong></div>
        <div class="agent-cell"><span>IP 位置</span><strong>${escapeHtml(agentLocationText(detail.agent?.location))}</strong></div>
        <div class="agent-cell"><span>运行时长</span><strong>${formatUptimeSeconds(detail.agent?.uptimeSeconds)}</strong></div>
        <div class="agent-cell"><span>负载 (1/5/15)</span><strong>${Array.isArray(detail.metrics.load) ? detail.metrics.load.map((value) => Number(value).toFixed(2)).join(' / ') : '—'}</strong></div>
        <div class="agent-cell"><span>入站速率</span><strong>${formatMbps(detail.metrics.net?.rxRate)}</strong></div>
        <div class="agent-cell"><span>出站速率</span><strong>${formatMbps(detail.metrics.net?.txRate)}</strong></div>
        <div class="agent-cell"><span>累计流量</span><strong>${formatBytes(detail.metrics.net?.rxBytes)} ↓ / ${formatBytes(detail.metrics.net?.txBytes)} ↑</strong></div>
        <div class="agent-cell"><span>最近上报</span><strong>${formatRelative(detail.agent?.lastSeen)}</strong></div>
      </div>
    </section>` : '';

  const tlsSection = target.tls ? `
    <section class="drawer-section">
      <div class="section-row"><h3>TLS 证书</h3><span class="hint">${escapeHtml(target.tls.protocol || '')}</span></div>
      <div class="tls-card">
        <div class="tls-days">
          <strong style="${target.tls.daysLeft <= 14 ? 'color:var(--amber)' : ''}">${target.tls.daysLeft == null ? '—' : Math.max(0, Math.round(target.tls.daysLeft))}</strong>
          <span>天后续期</span>
        </div>
        <div class="tls-meta">
          签发者 <b>${escapeHtml(target.tls.issuer || '—')}</b><br>
          有效期至 <b>${target.tls.validTo ? new Date(target.tls.validTo).toLocaleDateString('zh-CN') : '—'}</b><br>
          ${target.tls.authorized ? '证书链验证通过' : '证书链验证失败'}
        </div>
      </div>
    </section>` : '';

  const servicesSection = detail.services?.length ? `
    <section class="drawer-section">
      <div class="section-row"><h3>服务检查</h3><span class="hint">${detail.services.filter((service) => service.active).length}/${detail.services.length} 运行中</span></div>
      <div class="service-chips">
        ${detail.services.map((service) => `<span class="service-chip ${service.active ? '' : 'is-off'}"><i></i>${escapeHtml(service.name)}</span>`).join('')}
      </div>
    </section>` : '';

  const incidentsSection = `
    <section class="drawer-section">
      <div class="section-row"><h3>历史事件</h3><span class="hint">${detail.incidents.length} 条</span></div>
      ${detail.incidents.length ? `<div class="drawer-incidents">
        ${detail.incidents.map((incident) => `<div class="drawer-incident ${incident.ongoing ? '' : 'is-resolved'}">
          <i></i>
          <div>
            <strong>${escapeHtml(incident.error || '探测失败')}</strong>
            <span>${new Date(incident.startedAt).toLocaleString('zh-CN', { hour12: false })} · ${incident.ongoing ? '进行中' : `持续 ${formatDuration(incident.durationMs)}`}</span>
          </div>
        </div>`).join('')}
      </div>` : '<p style="font-size:11.5px;color:var(--text-3);margin:0">该服务器近期没有异常记录。</p>'}
    </section>`;

  const tags = target.tags?.length
    ? `<div class="service-chips" style="margin-top:8px">${target.tags.map((tag) => `<span class="service-chip"><i></i>${escapeHtml(tag)}</span>`).join('')}</div>`
    : '';

  els.drawerContent.innerHTML = `
    <div class="drawer-head">
      <div class="drawer-head-main">
        <span class="node-flag big">${escapeHtml(target.country || '··')}</span>
        <div>
          <p class="drawer-kicker">${escapeHtml(target.city || target.group || '未知地区')} · ${typeLabel}</p>
          <h2>${escapeHtml(target.name)}</h2>
        </div>
      </div>
      <div class="drawer-head-actions">
        ${state.auth?.user?.role === 'admin' ? '<button class="drawer-rename" type="button" data-action="node-billing">流量与到期</button>' : ''}
        ${state.auth?.user?.role === 'admin' ? '<button class="drawer-rename" type="button" data-action="rename">重命名</button>' : ''}
        ${state.auth?.user?.role === 'admin' ? '<button class="drawer-delete" type="button" data-action="delete">删除</button>' : ''}
        ${statusPill(target.status)}
        <button class="drawer-close" type="button" data-action="close" aria-label="关闭详情">
          <svg viewBox="0 0 20 20" fill="none"><path d="m5 5 10 10M15 5 5 15" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>
        </button>
      </div>
    </div>
    <div class="drawer-body">
      <div class="drawer-summary">
        <div><span>区间可用率</span><strong>${summary.availability == null ? '—' : `${formatPercent(summary.availability)}<em>%</em>`}</strong></div>
        <div><span>检查次数</span><strong>${formatNumber(summary.checks)}</strong></div>
      </div>

      ${target.type === 'agent' ? trafficDrawerSection(detail) : ''}
      ${target.type === 'agent' && detail.proxies ? proxyDrawerSection(detail) : ''}
      ${target.type === 'agent' ? metricsSection : tlsSection}
      ${servicesSection}
      ${incidentsSection}

      <section class="drawer-section">
        <div class="section-row"><h3>服务器信息</h3><span class="hint">只读</span></div>
        ${tags}
        <div class="meta-rows" style="margin-top:8px">
          <div class="meta-row"><span>到期时间</span><b>${target.expiresAt ? `${escapeHtml(target.expiresAt)} · ${expiryBadge(target)}` : expiryBadge(target)}</b></div>
          ${detail.traffic?.reset ? `<div class="meta-row"><span>流量重置</span><b>每月 ${detail.traffic.reset.day} 日 ${escapeHtml(detail.traffic.reset.time || '00:00')}（剩余 ${formatResetCountdown(detail.traffic.reset.remainingMs)}）</b></div>` : ''}
          <div class="meta-row"><span>探测类型</span><b>${typeLabel}</b></div>
          <div class="meta-row"><span>探测地址</span><b title="${escapeHtml(target.endpoint)}">${escapeHtml(target.endpoint)}</b></div>
          <div class="meta-row"><span>探测间隔</span><b>${detail.config.intervalSeconds} 秒</b></div>
          <div class="meta-row"><span>超时阈值</span><b>${detail.config.timeoutMs} ms</b></div>
          <div class="meta-row"><span>最近成功</span><b>${formatRelative(target.lastOk)}</b></div>
          <div class="meta-row"><span>状态自</span><b>${target.since ? formatRelative(target.since) : '—'}</b></div>
          ${detail.note ? `<div class="meta-row"><span>备注</span><b>${escapeHtml(detail.note)}</b></div>` : ''}
        </div>
      </section>
    </div>`;

  bindDrawer();
  els.drawerContent.scrollTop = previousScroll;

  const latencyCanvas = $('#latency-chart', els.drawerContent);
  if (latencyCanvas) {
    state.chart = new TimeChart(latencyCanvas, $('#latency-tooltip', els.drawerContent));
    state.chart.setData({
      points: detail.points,
      range: detail.range,
      valueKey: 'latency',
      label: '延迟',
      unit: ' ms',
      color: accentColor(state.prefs),
    });
  }
  const metricCanvas = $('#metric-chart', els.drawerContent);
  if (metricCanvas) {
    state.metricChart = new TimeChart(metricCanvas, $('#metric-tooltip', els.drawerContent));
    state.metricChart.setData({
      points: detail.points,
      range: detail.range,
      valueKey: 'cpu',
      label: 'CPU',
      unit: '%',
      color: '#ffb85c',
    });
  }
}

function drawerMeter(label, value, warnAt) {
  const percent = value == null ? 0 : Math.max(0, Math.min(100, value));
  return `<div class="drawer-meter ${value != null && value >= warnAt ? 'meter is-warn' : 'meter'}" style="display:grid">
    <span>${label}</span>
    <div class="meter-track"><span style="width:${percent}%"></span></div>
    <span class="meter-value">${value == null ? '—' : `${percent.toFixed(1)}%`}</span>
  </div>`;
}

function proxyDrawerSection(detail) {
  const px = detail.proxies;
  if (!px) return '';
  const nodes = px.nodes || [];
  const deploy = px.deploy || {};
  const syncText = deploy.status === 'synced'
    ? '已同步'
    : (deploy.status === 'error' ? '部署异常' : (deploy.status === 'pending' ? '待下发' : '未配置'));
  const syncCls = deploy.status === 'synced' ? 'is-synced' : (deploy.status === 'error' ? 'is-error' : (deploy.status === 'pending' ? 'is-pending' : ''));
  const listHtml = nodes.length
    ? `<div class="drawer-proxy-list">${nodes.map((node) => `
      <div class="drawer-proxy-item">
        <div>
          <span class="proxy-proto-badge is-${node.protocol}">${node.protocol.toUpperCase()}</span>
          <strong>${escapeHtml(node.name)}</strong>
          <small>${escapeHtml(node.resolvedHost)}:${node.port}</small>
        </div>
        <button class="mini-btn" type="button" data-copy-proxy-link="${escapeHtml(node.link)}">复制链接</button>
      </div>`).join('')}</div>`
    : '<p style="font-size:11.5px;color:var(--text-3);margin:0">该服务器尚未配置代理节点。</p>';
  return `
    <section class="drawer-section">
      <div class="section-row">
        <h3>代理节点</h3>
        <div class="traffic-head-meta">
          <span class="proxy-sync-pill ${syncCls}">${syncText}</span>
          <a class="traffic-reset-btn" href="/nodes.html?server=${encodeURIComponent(detail.target.id)}">配置节点 →</a>
        </div>
      </div>
      ${listHtml}
    </section>`;
}

function bindDrawer() {
  $('.drawer-close', els.drawerContent)?.addEventListener('click', closeDrawer);
  $('[data-action="rename"]', els.drawerContent)?.addEventListener('click', openRenameTargetDialog);
  $('[data-action="delete"]', els.drawerContent)?.addEventListener('click', openDeleteTargetDialog);
  $$('[data-action="node-billing"]', els.drawerContent).forEach((button) => {
    button.addEventListener('click', openNodeBillingDialog);
  });
  $$('[data-copy-proxy-link]', els.drawerContent).forEach((button) => {
    button.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(button.dataset.copyProxyLink || '');
        toast('已复制节点链接');
      } catch {
        toast('复制失败');
      }
    });
  });
  $$('[data-range]', els.drawerContent).forEach((button) => {
    button.addEventListener('click', () => {
      if (state.range === button.dataset.range) return;
      state.range = button.dataset.range;
      $$('[data-range]', els.drawerContent).forEach((item) => item.classList.toggle('is-active', item === button));
      loadDetail(false);
    });
  });
}

function openNodeBillingDialog() {
  if (state.auth?.user?.role !== 'admin' || !state.detail) return;
  const target = state.detail.target;
  const tr = state.detail.traffic || {};
  const currentExpires = target.expiresAt || '';
  const currentMode = tr.mode || 'both';
  const currentLimit = tr.limitGB != null ? String(tr.limitGB) : '';
  const currentDay = tr.reset?.day ? String(tr.reset.day) : '';
  const currentTime = tr.reset?.time || '00:00';
  const isAgent = target.type === 'agent';

  openDialog({
    kicker: 'TRAFFIC & EXPIRY',
    title: `流量与到期设置 · ${target.name}`,
    subtitle: '参照 monitor-probe 计费规范配置服务器到期时间、月流量配额、计费方向及每月重置时间。',
    body: `
      <form id="node-billing-form" class="modal-form" novalidate>
        <div class="form-field">
          <label for="billing-expires">到期时间（留空表示永不到期 ∞）</label>
          <input id="billing-expires" name="expiresAt" type="date" value="${escapeHtml(currentExpires)}" />
        </div>
        ${isAgent ? `
        <div class="form-field-row">
          <div class="form-field">
            <label for="billing-mode">流量计费方向</label>
            <select id="billing-mode" name="trafficMode">
              <option value="both" ${currentMode === 'both' ? 'selected' : ''}>双向合计 (RX + TX)</option>
              <option value="up" ${currentMode === 'up' ? 'selected' : ''}>仅上行 (TX)</option>
              <option value="down" ${currentMode === 'down' ? 'selected' : ''}>仅下行 (RX)</option>
              <option value="max" ${currentMode === 'max' ? 'selected' : ''}>上下行取大 (Max)</option>
            </select>
          </div>
          <div class="form-field">
            <label for="billing-limit">月流量配额 (GB)</label>
            <input id="billing-limit" name="trafficLimitGB" type="number" min="0" step="any" placeholder="留空表示不限 ∞" value="${escapeHtml(currentLimit)}" />
          </div>
        </div>
        <div class="form-field-row">
          <div class="form-field">
            <label for="billing-reset-day">每月重置日（1–31）</label>
            <input id="billing-reset-day" name="trafficResetDay" type="number" min="1" max="31" step="1" placeholder="默认跟随网卡或 1 日" value="${escapeHtml(currentDay)}" />
          </div>
          <div class="form-field">
            <label for="billing-reset-time">重置时间 (HH:MM)</label>
            <input id="billing-reset-time" name="trafficResetTime" type="time" value="${escapeHtml(currentTime)}" />
          </div>
        </div>` : ''}
        <div class="dialog-actions">
          <button class="button primary" type="submit">保存设置</button>
        </div>
      </form>`,
  });

  const form = $('#node-billing-form', els.dialogBody);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = new FormData(form);
    const expiresRaw = String(data.get('expiresAt') || '').trim();
    const payload = { expiresAt: expiresRaw || null };

    if (isAgent) {
      payload.trafficMode = String(data.get('trafficMode') || 'both');
      const limitRaw = String(data.get('trafficLimitGB') || '').trim();
      if (!limitRaw || Number(limitRaw) === 0) {
        payload.trafficLimitGB = null;
      } else {
        const limitNum = Number(limitRaw);
        if (!Number.isFinite(limitNum) || limitNum < 0) {
          dialogError(form, '月流量配额必须为大于 0 的数字');
          return;
        }
        payload.trafficLimitGB = limitNum;
      }

      const dayRaw = String(data.get('trafficResetDay') || '').trim();
      if (!dayRaw) {
        payload.trafficResetDay = null;
      } else {
        const dayNum = Number(dayRaw);
        if (!Number.isInteger(dayNum) || dayNum < 1 || dayNum > 31) {
          dialogError(form, '每月重置日必须为 1–31 的整数');
          return;
        }
        payload.trafficResetDay = dayNum;
      }

      const timeRaw = String(data.get('trafficResetTime') || '').trim();
      payload.trafficResetTime = timeRaw || '00:00';
    }

    try {
      await api(`/api/admin/targets/${encodeURIComponent(target.id)}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      closeDialog();
      toast('已更新流量与到期设置');
      await refreshOverview();
      if (state.selectedId === target.id) await loadDetail(false);
    } catch (error) {
      dialogError(form, error.message);
    }
  });
}

function openRenameTargetDialog() {
  if (state.auth?.user?.role !== 'admin' || !state.detail) return;
  const target = state.detail.target;
  openDialog({
    kicker: 'SERVER NAME',
    title: '更改服务器显示名称',
    subtitle: '仅修改面板中的显示名称，不会改变服务器主机名或 Agent 配置。',
    body: `
      <form id="rename-target-form" class="modal-form" novalidate>
        <div class="form-field">
          <label for="rename-target-name">显示名称</label>
          <input id="rename-target-name" name="name" type="text" maxlength="60" value="${escapeHtml(target.name)}" required autocomplete="off" />
        </div>
        <div class="dialog-actions">
          <button class="button primary" type="submit">保存名称</button>
        </div>
      </form>`,
  });
  const form = $('#rename-target-form', els.dialogBody);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const name = String(new FormData(form).get('name') || '').trim();
    if (!name) {
      dialogError(form, '名称不能为空');
      return;
    }
    try {
      await api(`/api/admin/targets/${encodeURIComponent(target.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ name }),
      });
      closeDialog();
      toast('服务器名称已更新');
      await refreshOverview();
      if (state.selectedId === target.id) await loadDetail(false);
    } catch (error) {
      dialogError(form, error.message);
    }
  });
}

function openDeleteTargetDialog() {
  if (state.auth?.user?.role !== 'admin' || !state.detail) return;
  const target = state.detail.target;
  const agentNote = target.type === 'agent'
    ? `<p class="probe-footnote">这里只删除面板记录，不会远程卸载目标机上的 Agent。停止上报可在目标机执行：<br />
       systemd：<code>systemctl disable --now eleganza-agent</code><br />
       Alpine / OpenRC：<code>rc-service eleganza-agent stop && rc-update del eleganza-agent default</code></p>`
    : '';

  openDialog({
    kicker: 'DANGER ZONE',
    title: '删除服务器',
    subtitle: '从面板移除这台服务器及其历史状态。',
    body: `
      <div class="info-cell probe-site-cell">
        <span>即将删除</span>
        <strong>${escapeHtml(target.name)}</strong>
      </div>
      <p class="dialog-lead">删除后该服务器不再出现在总览和服务器列表中，历史状态与事件记录也会一并移除。此操作不可撤销。</p>
      ${agentNote}
      <div class="dialog-actions">
        <button class="button ghost" type="button" id="cancel-delete-target">取消</button>
        <button class="button danger" type="button" id="confirm-delete-target">删除服务器</button>
      </div>`,
  });

  const confirm = $('#confirm-delete-target', els.dialogBody);
  $('#cancel-delete-target', els.dialogBody)?.addEventListener('click', closeDialog);
  confirm.addEventListener('click', async () => {
    confirm.disabled = true;
    confirm.textContent = '正在删除…';
    try {
      await api(`/api/admin/targets/${encodeURIComponent(target.id)}`, { method: 'DELETE' });
      closeDialog();
      closeDrawer();
      toast('服务器已删除');
      refreshOverview().catch(() => {});
    } catch (error) {
      confirm.disabled = false;
      confirm.textContent = '删除服务器';
      dialogError(els.dialogBody, error.message);
    }
  });
}

function versionAtLeast(value, minimum) {
  const left = String(value || '').split('.').map(Number);
  const right = String(minimum || '').split('.').map(Number);
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const a = Number.isFinite(left[i]) ? left[i] : 0;
    const b = Number.isFinite(right[i]) ? right[i] : 0;
    if (a !== b) return a > b;
  }
  return true;
}

function openAgentUpdateDialog() {
  if (state.auth?.user?.role !== 'admin') return;
  const agents = (state.overview?.targets || []).filter((target) => target.type === 'agent');
  if (!agents.length) {
    toast('当前没有可更新的 Agent 服务器');
    return;
  }
  const outdated = agents.filter((target) => !versionAtLeast(target.agent?.version, '1.3.0')).length;

  openDialog({
    kicker: 'AGENT UPDATE',
    title: '更新所有探针',
    subtitle: '向所有 Agent 下发最新探针版本。',
    body: `
      <div class="info-cell probe-site-cell">
        <span>将通知</span>
        <strong>${agents.length} 台 Agent 服务器</strong>
      </div>
      <p class="dialog-lead">Agent 会在下一次上报时从 GitHub 下载最新探针脚本，并原地重启。服务器列表会显示「待更新」，完成后自动消失。</p>
      <p class="probe-footnote">请确保目标机可以访问 GitHub，且 Agent 服务正在运行。更新期间不会影响面板和其他服务器。</p>
      ${outdated ? `<p class="probe-footnote">其中 ${outdated} 台仍是旧版 Agent，无法处理自动更新；请先在对应机器执行一次覆盖安装，之后再使用一键更新。</p>` : ''}
      <div class="dialog-actions">
        <button class="button ghost" type="button" id="cancel-agent-update">取消</button>
        <button class="button primary" type="button" id="confirm-agent-update">确认更新全部</button>
      </div>`,
  });

  const confirm = $('#confirm-agent-update', els.dialogBody);
  $('#cancel-agent-update', els.dialogBody)?.addEventListener('click', closeDialog);
  confirm.addEventListener('click', async () => {
    confirm.disabled = true;
    confirm.textContent = '正在下发…';
    try {
      const result = await api('/api/admin/agents/update', { method: 'POST' });
      closeDialog();
      toast(`已请求 ${result.count} 台 Agent 更新`);
      refreshOverview().catch(() => {});
    } catch (error) {
      confirm.disabled = false;
      confirm.textContent = '确认更新全部';
      dialogError(els.dialogBody, error.message);
    }
  });
}

// ------------------------------------------------------------------ globe setup

function setupGlobe() {
  if (document.body.dataset.page && document.body.dataset.page !== 'overview') return;
  const canvas = $('#globe');
  if (!canvas) return;
  globe = new Globe(canvas, {
    hub: { lat: 31.23, lon: 121.47, name: '探针中枢' },
    style: state.prefs.style,
    accent: accentColor(state.prefs),
    onSelect: (id) => openDrawer(id),
    onCoordChange: (lat, lon) => {
      if (!els.globeCoord) return;
      const latLabel = `${Math.abs(lat).toFixed(1)}°${lat >= 0 ? 'N' : 'S'}`;
      const lonLabel = `${Math.abs(lon).toFixed(1)}°${lon >= 0 ? 'E' : 'W'}`;
      els.globeCoord.innerHTML = `${latLabel}&nbsp;&nbsp;${lonLabel}`;
    },
  });
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const paused = !state.prefs.motion || reduceMotion;
  globe.setPaused(paused);
  els.globeToggle.innerHTML = paused ? iconPlay() : iconPause();
  els.globeToggle.setAttribute('aria-label', paused ? '继续旋转' : '暂停旋转');
  els.globeToggle.title = paused ? '继续旋转' : '暂停旋转';
}

// ------------------------------------------------------------------ polling

async function refreshOverview() {
  if (state.refreshing) return;
  state.refreshing = true;
  els.refresh.classList.add('is-spinning');
  try {
    const overview = await api('/api/overview');
    state.overview = overview;
    renderShell(overview);
    try {
      const incidents = await api('/api/incidents?limit=20');
      state.incidents = incidents.incidents || [];
      renderIncidents();
    } catch {
      // incidents are decorative; keep the page alive if this one fails
    }
    if (state.selectedId) loadDetail(true);
  } catch (error) {
    if (error.loginRequired) {
      stopPolling();
      return showAuthGate();
    }
    toast(`刷新失败：${error.message}`);
  } finally {
    state.refreshing = false;
    els.refresh.classList.remove('is-spinning');
  }
}

function startPolling() {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(() => {
    if (document.hidden) return;
    refreshOverview();
  }, 60000);
}

function stopPolling() {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = null;
}

// ------------------------------------------------------------------ appearance

const GUEST_AVATAR = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="12" cy="8.5" r="3.1" stroke="currentColor" stroke-width="1.5"/><path d="M5.8 19.1c.8-3.1 3.3-4.9 6.2-4.9s5.4 1.8 6.2 4.9" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';

function initials(value) {
  const text = String(value || '').trim();
  if (!text) return '?';
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length > 1) return `${words[0][0]}${words[1][0]}`.toUpperCase();
  if (/[\u3400-\u9fff]/.test(text)) return text.slice(0, 1);
  return text.slice(0, 2).toUpperCase();
}

function formatDate(ms) {
  if (!ms) return '—';
  return new Date(ms).toLocaleString('zh-CN', { hour12: false });
}

function renderAppearancePopover() {
  if (!els.appearancePopover || els.appearancePopover.dataset.studioReady === '1') return;
  const styleCards = Object.entries(STYLE_PRESETS).map(([key, preset]) => `
    <button type="button" class="style-card" data-pref="style" data-value="${key}">
      <span class="style-preview ${key}" aria-hidden="true">
        <span class="sp-bar"><i></i><i></i><i></i></span>
        <span class="sp-body">
          <span class="sp-orb"></span>
          <span class="sp-lines"><i></i><i></i></span>
        </span>
      </span>
      <span class="style-meta">
        <b>${preset.label}</b>
        <small>${preset.description}</small>
      </span>
    </button>
  `).join('');

  const swatches = Object.entries(ACCENTS).map(([key, item]) => `
    <button type="button" class="swatch" data-pref="accent" data-value="${key}"
      style="--swatch:${item.color};--swatch-2:${item.second}"
      title="${item.label}" aria-label="${item.label}">
      <svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3.5 8.2 6.5 11.2 12.5 5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
    </button>
  `).join('');

  const radiusBtns = RADIUS_OPTIONS.map((opt) => `
    <button type="button" data-pref="radius" data-value="${opt.value}">${opt.label}</button>
  `).join('');

  const fontBtns = FONT_OPTIONS.map((opt) => `
    <button type="button" data-pref="font" data-value="${opt.value}">${opt.label}</button>
  `).join('');

  els.appearancePopover.innerHTML = `
    <div class="popover-head studio-head">
      <div>
        <span class="popover-kicker">APPEARANCE STUDIO</span>
        <strong>外观与显示</strong>
      </div>
      <button class="popover-close" type="button" data-close-popover aria-label="关闭外观设置">
        <svg viewBox="0 0 20 20" fill="none"><path d="m5 5 10 10M15 5 5 15" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>
      </button>
    </div>

    <div class="studio-scroll">
      <div class="pref-group">
        <div class="pref-head">
          <span class="pref-label">主题风格</span>
          <span class="pref-current" id="pref-style-name">深空</span>
        </div>
        <div class="style-grid" data-pref-group="style" role="group" aria-label="主题风格">
          ${styleCards}
        </div>
      </div>

      <div class="pref-group">
        <div class="pref-head">
          <span class="pref-label">强调色</span>
          <span class="pref-current" id="pref-accent-name">薄荷</span>
        </div>
        <div class="swatch-row" data-pref-group="accent" role="group" aria-label="强调色">
          ${swatches}
        </div>
      </div>

      <div class="pref-grid-2">
        <div class="pref-group">
          <span class="pref-label">信息密度</span>
          <div class="segmented" data-pref-group="density" role="group" aria-label="信息密度">
            <button type="button" data-pref="density" data-value="comfortable">舒适</button>
            <button type="button" data-pref="density" data-value="compact">紧凑</button>
          </div>
        </div>
        <div class="pref-group">
          <span class="pref-label">圆角风格</span>
          <div class="segmented" data-pref-group="radius" role="group" aria-label="圆角风格">
            ${radiusBtns}
          </div>
        </div>
      </div>

      <div class="pref-group">
        <span class="pref-label">界面字体</span>
        <div class="segmented" data-pref-group="font" role="group" aria-label="界面字体">
          ${fontBtns}
        </div>
      </div>

      <div class="pref-toggles">
        <label class="switch-row">
          <span><b>背景光效</b><small>极光、点阵网格与微噪点</small></span>
          <input type="checkbox" data-toggle="effects" />
          <i aria-hidden="true"></i>
        </label>
        <label class="switch-row">
          <span><b>动效与地球旋转</b><small>关闭后减少页面动态效果</small></span>
          <input type="checkbox" data-toggle="motion" />
          <i aria-hidden="true"></i>
        </label>
        <label class="switch-row">
          <span><b>玻璃磨砂质感</b><small>关闭可降低低配设备 GPU 占用</small></span>
          <input type="checkbox" data-toggle="blur" />
          <i aria-hidden="true"></i>
        </label>
      </div>
    </div>

    <div class="popover-foot">
      <span class="pref-scope-badge" id="pref-scope">偏好保存在本机</span>
      <button class="text-button" id="pref-reset" type="button">恢复默认</button>
    </div>
  `;
  els.appearancePopover.dataset.studioReady = '1';
  els.prefScope = $('#pref-scope', els.appearancePopover);
}

function syncAppearanceControls() {
  if (!els.appearancePopover) return;
  renderAppearancePopover();
  const prefs = state.prefs || DEFAULT_PREFERENCES;
  $$('[data-pref]', els.appearancePopover).forEach((button) => {
    const active = String(prefs[button.dataset.pref]) === button.dataset.value;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-pressed', String(active));
  });
  $$('[data-toggle]', els.appearancePopover).forEach((input) => {
    input.checked = Boolean(prefs[input.dataset.toggle]);
  });
  const styleName = $('#pref-style-name', els.appearancePopover);
  if (styleName) styleName.textContent = STYLE_PRESETS[prefs.style]?.label || prefs.style;
  const accentName = $('#pref-accent-name', els.appearancePopover);
  if (accentName) accentName.textContent = ACCENTS[prefs.accent]?.label || prefs.accent;
  if (els.prefScope) {
    els.prefScope.textContent = state.auth?.user ? `已同步至 @${state.auth.user.username}` : '偏好保存在本机';
  }
}

function setGlobeMotion(enabled) {
  if (!globe) return;
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const paused = !enabled || reduceMotion;
  globe.setPaused(paused);
  els.globeToggle.innerHTML = paused ? iconPlay() : iconPause();
  els.globeToggle.setAttribute('aria-label', paused ? '继续旋转' : '暂停旋转');
  els.globeToggle.title = paused ? '继续旋转' : '暂停旋转';
}

function applyAppearance(preferences, { persist = true, forceMotion = false } = {}) {
  const previousMotion = state.prefs?.motion;
  const next = normalizePreferences(preferences, state.prefs || DEFAULT_PREFERENCES);
  state.prefs = next;
  applyPreferences(next);
  if (persist) savePreferences(next);
  syncAppearanceControls();
  if (globe) {
    globe.setTheme(next.style);
    globe.setAccent(accentColor(next));
    if (forceMotion || previousMotion !== next.motion) setGlobeMotion(next.motion);
  }
  if (state.overview) renderNodes();
  if (state.selectedId) loadDetail(true);
}

function schedulePreferenceSync() {
  if (!state.auth?.user) return;
  clearTimeout(state.prefSaveTimer);
  state.prefSaveTimer = setTimeout(async () => {
    try {
      const result = await api('/api/account', {
        method: 'PATCH',
        body: JSON.stringify({ preferences: state.prefs }),
      });
      if (result.user) state.auth.user = result.user;
    } catch (error) {
      if (error.loginRequired) return showAuthGate();
      toast(`外观偏好同步失败：${error.message}`);
    }
  }, 500);
}

function setPreference(key, value) {
  const next = { ...state.prefs, [key]: value };
  if (key === 'style') {
    const preset = STYLE_PRESETS[value];
    if (preset) next.accent = preset.accent;
  }
  applyAppearance(next);
  schedulePreferenceSync();
}

function closePopovers(except = null) {
  const pairs = [
    [els.appearancePopover, els.appearanceButton],
    [els.accountPopover, els.accountButton],
  ];
  for (const [popover, button] of pairs) {
    if (!popover || popover === except) continue;
    popover.hidden = true;
    button?.setAttribute('aria-expanded', 'false');
  }
}

function togglePopover(popover, button) {
  if (!popover) return;
  const wasOpen = !popover.hidden;
  closePopovers(popover);
  popover.hidden = wasOpen;
  button?.setAttribute('aria-expanded', String(!wasOpen));
  return !wasOpen;
}

// ------------------------------------------------------------------ account ui

function updateAccountUI() {
  const user = state.auth?.user;
  for (const button of els.probeCommandButtons) {
    button.hidden = user?.role !== 'admin';
  }
  if (els.updateAllAgents) {
    els.updateAllAgents.hidden = user?.role !== 'admin';
  }
  if (!user) {
    els.accountAvatar.innerHTML = GUEST_AVATAR;
    els.accountAvatar.classList.add('guest');
    els.accountButton.classList.remove('is-authed');
    els.accountButton.title = '登录 / 账号';
    els.accountButton.setAttribute('aria-label', '登录或账号设置');
  } else {
    els.accountAvatar.textContent = initials(user.displayName || user.username);
    els.accountAvatar.classList.remove('guest');
    els.accountButton.classList.add('is-authed');
    els.accountButton.title = `${user.displayName} · @${user.username}`;
    els.accountButton.setAttribute('aria-label', `账号：${user.displayName}`);
  }
  syncAppearanceControls();
  if (state.overview) renderInfoPanel(state.overview);
}

function renderAccountPopover() {
  const auth = state.auth || { required: false, setupRequired: false, user: null, demoAccounts: [] };
  const user = auth.user;
  if (user) {
    els.accountPopoverBody.innerHTML = `
      <div class="account-head">
        <span class="account-avatar">${escapeHtml(initials(user.displayName || user.username))}</span>
        <div class="account-meta">
          <strong>${escapeHtml(user.displayName)}</strong>
          <span>@${escapeHtml(user.username)} · <span class="role-badge">${user.role === 'admin' ? 'ADMIN' : 'MEMBER'}</span></span>
        </div>
      </div>
      <div class="account-actions">
        <button type="button" data-account-action="settings">账号设置</button>
        ${user.role === 'admin' ? '<button type="button" data-account-action="admin">用户管理</button>' : ''}
        <button type="button" data-account-action="logout" class="danger">退出登录</button>
      </div>`;
    return;
  }
  const demo = auth.demo && auth.demoAccounts?.length
    ? `<div class="demo-hint">演示账号<br>${auth.demoAccounts.map((account) => `<b>${escapeHtml(account.username)}</b> / ${escapeHtml(account.password)} <span>(${account.role === 'admin' ? '管理员' : '成员'})</span>`).join('<br>')}</div>`
    : '';
  const actions = [];
  actions.push('<button type="button" class="button primary" data-account-action="login">登录</button>');
  if (auth.allowRegistration) actions.push('<button type="button" class="text-button" data-account-action="register">创建账号</button>');
  if (auth.setupRequired) actions.push('<button type="button" class="text-button" data-account-action="setup">初始化管理员</button>');
  els.accountPopoverBody.innerHTML = `
    <div class="account-head">
      <span class="account-avatar guest">?</span>
      <div class="account-meta">
        <strong>访客</strong>
        <span>${auth.required ? '此面板需要登录' : '未登录 · 公开浏览'}</span>
      </div>
    </div>
    <p class="account-note">${auth.required ? '账号由管理员创建。' : '登录后可保存外观偏好、管理账号；不影响匿名查看公开状态。'}</p>
    <div class="account-actions">${actions.join('')}</div>
    ${demo}`;
}

async function fetchAuthStatus() {
  const response = await fetch('/api/auth/status', { credentials: 'same-origin', cache: 'no-store' });
  if (!response.ok) throw new Error(`无法读取登录状态（${response.status}）`);
  return response.json();
}

function authField(name, label, type = 'text', options = {}) {
  const { placeholder = '', autocomplete = 'off', hint = '' } = options;
  return `<div class="form-field">
    <label for="auth-${name}">${label}</label>
    <input id="auth-${name}" name="${name}" type="${type}" autocomplete="${autocomplete}" placeholder="${escapeHtml(placeholder)}" />
    ${hint ? `<p class="form-hint">${hint}</p>` : ''}
  </div>`;
}

function openAuthModal(mode = 'login', { gate = false } = {}) {
  const auth = state.auth || {};
  if (auth.setupRequired && mode === 'login') mode = 'setup';
  state.authMode = mode;
  state.authGate = gate || Boolean(auth.required && !auth.user);
  const titles = {
    login: ['登录', '使用账号进入 Eleganza。'],
    setup: ['初始化管理员', '创建第一个管理员账号。'],
    register: ['创建账号', '注册一个成员账号。'],
  };
  els.authTitle.textContent = titles[mode]?.[0] || '登录';
  els.authSubtitle.textContent = titles[mode]?.[1] || '';
  const fields = [];
  if (mode === 'setup') {
    fields.push(authField('token', '初始化令牌', 'text', {
      placeholder: '服务器启动日志中的 setup token',
      hint: '首次启动时面板会在终端打印初始化令牌；也可以运行 <code>node tools/create-admin.mjs</code> 创建账号。',
    }));
  }
  if (mode !== 'login') {
    fields.push(authField('displayName', '显示名称', 'text', { placeholder: '例如：运营同学' }));
  }
  fields.push(authField('username', '用户名', 'text', {
    autocomplete: 'username',
    placeholder: '3–32 位字母、数字、点、下划线',
  }));
  fields.push(authField('password', '密码', 'password', {
    autocomplete: mode === 'login' ? 'current-password' : 'new-password',
    placeholder: '至少 8 位',
  }));
  if (mode !== 'login') {
    fields.push(authField('confirm', '确认密码', 'password', { autocomplete: 'new-password', placeholder: '再输入一次' }));
  }
  if (mode === 'login' && state.auth?.demoAccounts?.length) {
    fields.push(`<div class="demo-hint">演示账号<br>${state.auth.demoAccounts.map((account) => `<b>${escapeHtml(account.username)}</b> / ${escapeHtml(account.password)}`).join('<br>')}</div>`);
  }
  els.authFields.innerHTML = fields.join('');
  els.authError.hidden = true;
  els.authSubmit.textContent = mode === 'setup' ? '创建并登录' : (mode === 'register' ? '创建账号' : '登录');
  els.authSubmit.disabled = false;
  els.authModal.hidden = false;
  els.authModal.classList.toggle('is-gate', state.authGate);
  els.authClose.hidden = state.authGate;
  document.body.classList.add('modal-open');

  const links = [];
  if (mode === 'login') {
    if (state.auth?.allowRegistration) links.push(['register', '还没有账号？注册']);
    if (state.auth?.setupRequired) links.push(['setup', '首次使用？初始化管理员']);
  } else if (!state.auth?.setupRequired) {
    links.push(['login', '已有账号？登录']);
  }
  els.authAlt.innerHTML = links.map(([nextMode, label]) => `<button type="button" data-auth-mode="${nextMode}">${label}</button>`).join('');
  setTimeout(() => {
    const first = els.authFields.querySelector('input');
    first?.focus({ preventScroll: true });
  }, 100);
}

function closeAuthModal(force = false) {
  if (!force && (state.authGate || (state.auth?.required && !state.auth?.user))) return;
  els.authModal.hidden = true;
  els.authModal.classList.remove('is-gate');
  state.authGate = false;
  document.body.classList.remove('modal-open');
}

function showAuthGate() {
  stopPolling();
  if (!state.auth) {
    state.auth = { required: true, setupRequired: false, allowRegistration: false, user: null, demoAccounts: [] };
  }
  updateAccountUI();
  openAuthModal(state.auth.setupRequired ? 'setup' : 'login', { gate: true });
}

async function submitAuthForm(event) {
  event.preventDefault();
  const wasGated = state.authGate;
  const data = new FormData(els.authForm);
  const mode = state.authMode;
  const password = String(data.get('password') || '');
  const confirm = String(data.get('confirm') || '');
  if (mode !== 'login' && password !== confirm) {
    els.authError.textContent = '两次输入的密码不一致';
    els.authError.hidden = false;
    return;
  }
  if (mode !== 'login' && password.length < 8) {
    els.authError.textContent = '密码至少需要 8 位';
    els.authError.hidden = false;
    return;
  }
  const endpoints = {
    login: '/api/auth/login',
    setup: '/api/auth/setup',
    register: '/api/auth/register',
  };
  const payload = {
    username: String(data.get('username') || '').trim(),
    password,
    displayName: String(data.get('displayName') || '').trim(),
    token: String(data.get('token') || '').trim(),
  };
  els.authError.hidden = true;
  els.authSubmit.disabled = true;
  const original = els.authSubmit.textContent;
  els.authSubmit.textContent = '请稍候…';
  try {
    const response = await fetch(endpoints[mode], {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(payload),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || '操作失败');
    state.auth = {
      ...state.auth,
      user: result.user,
      setupRequired: false,
      required: result.required ?? state.auth.required,
    };
    state.authGate = false;
    els.authModal.hidden = true;
    els.authModal.classList.remove('is-gate');
    document.body.classList.remove('modal-open');
    updateAccountUI();
    if (result.user?.preferences) {
      applyAppearance(result.user.preferences, { persist: true, forceMotion: true });
    }
    toast(`欢迎，${result.user?.displayName || result.user?.username || ''}`);
    closePopovers();
    if (!state.booted || wasGated) {
      state.booted = true;
      await refreshOverview();
      startPolling();
    } else {
      await refreshOverview();
    }
  } catch (error) {
    els.authError.textContent = error.message;
    els.authError.hidden = false;
  } finally {
    els.authSubmit.disabled = false;
    els.authSubmit.textContent = original;
  }
}

async function handleLogout() {
  closePopovers();
  try {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
  } catch {
    // ignore; the cookie is cleared server-side when possible
  }
  state.auth = { ...(state.auth || {}), user: null };
  updateAccountUI();
  if (state.auth.required) {
    stopPolling();
    showAuthGate();
  } else {
    toast('已退出登录');
    if (state.booted) refreshOverview();
  }
}

// ------------------------------------------------------------------ dialogs

function openDialog({ kicker = 'ACCOUNT', title, subtitle = '', body }) {
  els.dialogKicker.textContent = kicker;
  els.dialogTitle.textContent = title;
  els.dialogSubtitle.textContent = subtitle;
  els.dialogBody.innerHTML = body;
  els.dialogModal.hidden = false;
  document.body.classList.add('modal-open');
}

function closeDialog() {
  els.dialogModal.hidden = true;
  els.dialogBody.innerHTML = '';
  if (els.authModal.hidden) document.body.classList.remove('modal-open');
}

function panelBaseUrl() {
  const configured = state.overview?.site?.publicUrl;
  try {
    const parsed = new URL(configured || location.origin);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed.origin;
  } catch {
    // Fall through to the address currently serving the panel.
  }
  return location.origin;
}

function openProbeCommandDialog() {
  if (state.auth?.user?.role !== 'admin') return;
  const base = panelBaseUrl();
  const fromConfig = Boolean(state.overview?.site?.publicUrl);
  const fallbackNote = fromConfig
    ? ''
    : '<p class="probe-footnote">当前使用浏览器访问地址。如果这是 127.0.0.1 或 SSH 隧道地址，请在 config.json 中设置 <code>site.publicUrl</code>。</p>';
  let host = '';
  let isHttps = false;
  try {
    const parsed = new URL(base);
    host = parsed.hostname.replace(/^\[|\]$/g, '');
    isHttps = parsed.protocol === 'https:';
  } catch {
    // Keep the command usable even if the URL is unusual.
  }
  const isIpHost = /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':');
  const internalTls = isHttps && isIpHost;
  const tlsNote = internalTls
    ? '<p class="probe-footnote">当前是 IP + Caddy 内部证书，命令会自动加入 <code>ELEGANZA_INSECURE=1</code>。</p>'
    : '';

  openDialog({
    kicker: 'AGENT ENROLL',
    title: '接入探针',
    subtitle: `管理员 · 当前站点：${base}`,
    body: `
      <div class="dialog-section">
        <p class="dialog-lead">点击生成接入命令。面板会自动创建一台待接入服务器并生成专属 agentKey，不需要手动编辑 config.json，也不需要输入 Token。</p>
        <div class="info-cell probe-site-cell">
          <span>当前绑定站点${fromConfig ? ' · site.publicUrl' : ' · 当前访问地址'}</span>
          <strong>${escapeHtml(base)}</strong>
        </div>
        <button class="button primary" id="generate-probe-command" type="button">生成接入命令</button>
        <p class="probe-footnote" id="probe-generate-note">生成后把命令粘贴到目标服务器的 SSH 中执行即可。</p>
      </div>
      <div class="dialog-section" id="probe-command-result" hidden></div>`,
  });

  const generate = $('#generate-probe-command', els.dialogBody);
  const result = $('#probe-command-result', els.dialogBody);
  generate.addEventListener('click', async () => {
    generate.disabled = true;
    generate.textContent = '正在创建服务器…';
    try {
      const data = await api('/api/admin/targets', {
        method: 'POST',
        body: '{}',
      });
      const target = data.target;
      const insecureEnv = internalTls ? ' ELEGANZA_INSECURE=1' : '';
      const buildCommand = (force) => `curl -fsSL https://raw.githubusercontent.com/TCNNM/eleganza/refs/heads/main/agent/install-agent.sh \\
  | sudo env${force ? ' FORCE=1' : ''} ELEGANZA_TOKEN='${target.agentKey}'${insecureEnv} \\
    bash -s -- '${base}'`;
      const command = buildCommand(false);
      const overwriteCommand = buildCommand(true);
      const alpineCommand = `apk add --no-cache bash curl ca-certificates
curl -fsSL https://raw.githubusercontent.com/TCNNM/eleganza/refs/heads/main/agent/install-agent.sh \\
  | env ELEGANZA_TOKEN='${target.agentKey}'${insecureEnv} \\
    bash -s -- '${base}'`;

      result.innerHTML = `
        <div class="info-cell probe-site-cell">
          <span>已创建服务器</span>
          <strong>${escapeHtml(target.name)}</strong>
        </div>
        <div class="code-block">
          <div class="code-head">
            <span>AGENT INSTALL · SYSTEMD（Debian/Ubuntu）</span>
            <button class="copy-button" type="button" data-copy-target="probe-command-code" data-label="复制命令">复制命令</button>
          </div>
          <pre id="probe-command-code" tabindex="0">${escapeHtml(command)}</pre>
        </div>
        <details class="probe-advanced">
          <summary>需要覆盖旧安装？显示强制重装命令</summary>
          <div class="code-block">
            <div class="code-head">
              <span>AGENT OVERWRITE · FORCE=1</span>
              <button class="copy-button" type="button" data-copy-target="probe-overwrite-code" data-label="复制覆盖命令">复制覆盖命令</button>
            </div>
            <pre id="probe-overwrite-code" tabindex="0">${escapeHtml(overwriteCommand)}</pre>
          </div>
        </details>
        <details class="probe-advanced">
          <summary>Alpine Linux / OpenRC 安装命令</summary>
          <p class="probe-footnote">在 Alpine 上用 root 执行；安装脚本会自动注册 OpenRC 服务。</p>
          <div class="code-block">
            <div class="code-head">
              <span>ALPINE · OPENRC</span>
              <button class="copy-button" type="button" data-copy-target="probe-alpine-code" data-label="复制 Alpine 命令">复制 Alpine 命令</button>
            </div>
            <pre id="probe-alpine-code" tabindex="0">${escapeHtml(alpineCommand)}</pre>
          </div>
        </details>
        <p class="probe-footnote">在目标服务器执行后，约 60 秒内出现新服务器。之后可在服务器详情中重命名。</p>
        ${fallbackNote}
        ${tlsNote}`;
      result.hidden = false;
      generate.disabled = false;
      generate.textContent = '再接入一台';
      refreshOverview().catch(() => {});
    } catch (error) {
      generate.disabled = false;
      generate.textContent = '生成接入命令';
      dialogError(els.dialogBody, error.message);
    }
  });
}

function dialogError(container, message) {
  let box = container.querySelector('.form-error');
  if (!box) {
    box = document.createElement('p');
    box.className = 'form-error';
    container.prepend(box);
  }
  box.textContent = message;
  box.hidden = false;
}

function renderAccountSettings() {
  const user = state.auth?.user;
  if (!user) return;
  openDialog({
    kicker: 'ACCOUNT',
    title: '账号设置',
    subtitle: '修改显示名称或密码，外观偏好在右上角调色板中设置。',
    body: `
      <div class="dialog-section">
        <div class="dialog-grid">
          <div class="info-cell"><span>用户名</span><strong>@${escapeHtml(user.username)}</strong></div>
          <div class="info-cell"><span>角色</span><strong>${user.role === 'admin' ? '管理员' : '成员'}</strong></div>
          <div class="info-cell"><span>创建时间</span><strong>${formatDate(user.createdAt)}</strong></div>
          <div class="info-cell"><span>最近登录</span><strong>${formatDate(user.lastLoginAt)}</strong></div>
        </div>
      </div>
      <div class="dialog-section">
        <h3>显示名称</h3>
        <form id="profile-form">
          <div class="form-field">
            <label for="profile-display-name">显示名称</label>
            <input id="profile-display-name" name="displayName" maxlength="40" value="${escapeHtml(user.displayName)}" />
          </div>
          <div class="dialog-actions"><button class="button primary" type="submit">保存资料</button></div>
        </form>
      </div>
      <div class="dialog-section">
        <h3>修改密码</h3>
        <form id="password-form">
          <div class="form-field"><label for="current-password">当前密码</label><input id="current-password" name="currentPassword" type="password" autocomplete="current-password" /></div>
          <div class="form-field"><label for="new-password">新密码</label><input id="new-password" name="newPassword" type="password" autocomplete="new-password" placeholder="至少 8 位" /></div>
          <div class="form-field"><label for="confirm-password">确认新密码</label><input id="confirm-password" name="confirmPassword" type="password" autocomplete="new-password" /></div>
          <div class="dialog-actions"><button class="button primary" type="submit">更新密码</button></div>
        </form>
      </div>`,
  });

  const profileForm = $('#profile-form', els.dialogBody);
  profileForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = profileForm.querySelector('button');
    button.disabled = true;
    try {
      const result = await api('/api/account', {
        method: 'PATCH',
        body: JSON.stringify({ displayName: new FormData(profileForm).get('displayName') }),
      });
      state.auth.user = result.user;
      updateAccountUI();
      toast('资料已保存');
    } catch (error) {
      dialogError(profileForm, error.message);
    } finally {
      button.disabled = false;
    }
  });

  const passwordForm = $('#password-form', els.dialogBody);
  passwordForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = new FormData(passwordForm);
    if (data.get('newPassword') !== data.get('confirmPassword')) {
      dialogError(passwordForm, '两次输入的新密码不一致');
      return;
    }
    const button = passwordForm.querySelector('button');
    button.disabled = true;
    try {
      const result = await api('/api/account', {
        method: 'PATCH',
        body: JSON.stringify({
          currentPassword: data.get('currentPassword'),
          newPassword: data.get('newPassword'),
        }),
      });
      state.auth.user = result.user;
      updateAccountUI();
      closeDialog();
      toast('密码已更新，其他设备已退出登录');
    } catch (error) {
      dialogError(passwordForm, error.message);
    } finally {
      button.disabled = false;
    }
  });
}

async function loadAdminUsers() {
  const data = await api('/api/admin/users');
  const users = data.users || [];
  const rows = users.map((user) => {
    const isSelf = user.id === state.auth?.user?.id;
    return `<div class="user-row ${user.disabled ? 'is-disabled' : ''}">
      <span class="account-avatar">${escapeHtml(initials(user.displayName || user.username))}</span>
      <div class="user-meta">
        <strong>${escapeHtml(user.displayName)} ${user.role === 'admin' ? '<span class="role-badge">ADMIN</span>' : ''} ${user.disabled ? '<em>已禁用</em>' : ''}</strong>
        <span>@${escapeHtml(user.username)} · 最近登录 ${formatDate(user.lastLoginAt)}${isSelf ? ' · 当前账号' : ''}</span>
      </div>
      <div class="user-actions">
        <button class="chip-button" type="button" data-user-action="role" data-user-id="${escapeHtml(user.id)}" data-role="${user.role}" ${isSelf ? 'disabled' : ''}>${user.role === 'admin' ? '设为成员' : '设为管理员'}</button>
        <button class="chip-button" type="button" data-user-action="toggle" data-user-id="${escapeHtml(user.id)}" data-disabled="${user.disabled}" ${isSelf ? 'disabled' : ''}>${user.disabled ? '启用' : '禁用'}</button>
        <button class="chip-button" type="button" data-user-action="reset" data-user-id="${escapeHtml(user.id)}" data-username="${escapeHtml(user.username)}" ${isSelf ? 'disabled' : ''}>重置密码</button>
        <button class="chip-button danger" type="button" data-user-action="delete" data-user-id="${escapeHtml(user.id)}" data-username="${escapeHtml(user.username)}" ${isSelf ? 'disabled' : ''}>删除</button>
      </div>
    </div>`;
  }).join('');
  els.dialogBody.innerHTML = `
    <div class="dialog-section">
      <div class="users-toolbar"><span>${users.length} 个账号</span><span>管理员可创建、禁用或重置账号</span></div>
      <div class="user-list">${rows || '<div class="admin-empty">还没有账号。</div>'}</div>
      <form class="add-user" id="add-user-form">
        <h4>添加账号</h4>
        <div class="dialog-grid">
          <div class="form-field"><label for="new-username">用户名</label><input id="new-username" name="username" placeholder="3–32 位" /></div>
          <div class="form-field"><label for="new-display">显示名称</label><input id="new-display" name="displayName" placeholder="可选" /></div>
          <div class="form-field"><label for="new-user-password">初始密码</label><input id="new-user-password" name="password" type="password" placeholder="至少 8 位" /></div>
          <div class="form-field"><label for="new-role">角色</label><select id="new-role" name="role"><option value="member">成员</option><option value="admin">管理员</option></select></div>
        </div>
        <button class="button primary" type="submit">创建账号</button>
      </form>
    </div>`;

  const addForm = $('#add-user-form', els.dialogBody);
  addForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const payload = Object.fromEntries(new FormData(addForm));
    const button = addForm.querySelector('button[type=submit]');
    button.disabled = true;
    try {
      await api('/api/admin/users', { method: 'POST', body: JSON.stringify(payload) });
      toast(`已创建 @${payload.username}`);
      await loadAdminUsers();
    } catch (error) {
      dialogError(addForm, error.message);
    } finally {
      button.disabled = false;
    }
  });

  els.dialogBody.onclick = async (event) => {
    const button = event.target.closest('[data-user-action]');
    if (!button) return;
    const { userAction, userId, username } = button.dataset;
    if (button.disabled) return;
    try {
      if (userAction === 'role') {
        await api(`/api/admin/users/${encodeURIComponent(userId)}`, {
          method: 'PATCH',
          body: JSON.stringify({ role: button.dataset.role === 'admin' ? 'member' : 'admin' }),
        });
      } else if (userAction === 'toggle') {
        await api(`/api/admin/users/${encodeURIComponent(userId)}`, {
          method: 'PATCH',
          body: JSON.stringify({ disabled: button.dataset.disabled !== 'true' }),
        });
      } else if (userAction === 'reset') {
        const password = window.prompt(`为 @${username} 设置新密码（至少 8 位）`);
        if (!password) return;
        if (password.length < 8) return toast('密码至少需要 8 位');
        await api(`/api/admin/users/${encodeURIComponent(userId)}`, {
          method: 'PATCH',
          body: JSON.stringify({ password }),
        });
        toast(`已重置 @${username} 的密码`);
      } else if (userAction === 'delete') {
        if (!window.confirm(`确定删除 @${username}？该操作不可撤销。`)) return;
        await api(`/api/admin/users/${encodeURIComponent(userId)}`, { method: 'DELETE' });
        toast(`已删除 @${username}`);
      }
      await loadAdminUsers();
    } catch (error) {
      if (error.loginRequired) return showAuthGate();
      toast(error.message);
    }
  };
}

function openAdminUsers() {
  if (state.auth?.user?.role !== 'admin') return toast('需要管理员权限');
  openDialog({
    kicker: 'ADMIN',
    title: '用户管理',
    subtitle: '管理 Eleganza 的账号与角色。',
    body: '<div class="admin-empty">正在读取账号…</div>',
  });
  loadAdminUsers().catch((error) => {
    if (error.loginRequired) return showAuthGate();
    els.dialogBody.innerHTML = `<p class="form-error">${escapeHtml(error.message)}</p>`;
  });
}

// ------------------------------------------------------------------ boot

async function boot() {
  try {
    const auth = await fetchAuthStatus();
    state.auth = auth;
    if (auth.user?.preferences) {
      applyAppearance(auth.user.preferences, { persist: true, forceMotion: true });
    }
    updateAccountUI();
    if (auth.required && !auth.user) {
      showAuthGate();
      return;
    }
    if (state.booted) return;
    state.booted = true;
    await refreshOverview();
    startPolling();
  } catch (error) {
    toast(`初始化失败：${error.message}`);
  }
}

function init() {
  tickClock();
  setInterval(tickClock, 1000);
  state.prefs = loadPreferences();
  applyPreferences(state.prefs);
  syncAppearanceControls();
  const page = document.body.dataset.page || 'overview';
  for (const link of $$('.topnav a[data-nav]')) {
    link.classList.toggle('is-active', link.dataset.nav === page);
  }
  setupGlobe();

  els.refresh.addEventListener('click', () => refreshOverview());
  for (const button of els.probeCommandButtons) {
    button.addEventListener('click', openProbeCommandDialog);
  }
  els.updateAllAgents?.addEventListener('click', openAgentUpdateDialog);

  els.appearanceButton.addEventListener('click', (event) => {
    event.stopPropagation();
    togglePopover(els.appearancePopover, els.appearanceButton);
  });

  els.appearancePopover.addEventListener('click', (event) => {
    const pref = event.target.closest('[data-pref]');
    if (pref) {
      setPreference(pref.dataset.pref, pref.dataset.value);
      return;
    }
    if (event.target.closest('[data-close-popover]')) {
      closePopovers();
      return;
    }
    if (event.target.closest('#pref-reset')) {
      applyAppearance(DEFAULT_PREFERENCES, { forceMotion: true });
      schedulePreferenceSync();
    }
  });

  els.appearancePopover.addEventListener('change', (event) => {
    const toggle = event.target.closest('[data-toggle]');
    if (toggle) setPreference(toggle.dataset.toggle, toggle.checked);
  });

  els.accountButton.addEventListener('click', (event) => {
    event.stopPropagation();
    renderAccountPopover();
    togglePopover(els.accountPopover, els.accountButton);
  });

  els.accountPopover.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-account-action]');
    if (!button) return;
    const action = button.dataset.accountAction;
    closePopovers();
    if (action === 'settings') renderAccountSettings();
    else if (action === 'admin') openAdminUsers();
    else if (action === 'logout') await handleLogout();
    else if (action === 'login' || action === 'register' || action === 'setup') {
      openAuthModal(action);
    }
  });

  els.authForm.addEventListener('submit', submitAuthForm);

  els.authAlt.addEventListener('click', (event) => {
    const button = event.target.closest('[data-auth-mode]');
    if (!button) return;
    openAuthModal(button.dataset.authMode, { gate: state.authGate });
  });

  els.authModal.addEventListener('click', (event) => {
    if (event.target.closest('[data-auth-close]')) closeAuthModal();
  });

  els.dialogModal.addEventListener('click', (event) => {
    if (event.target.closest('[data-dialog-close]')) closeDialog();
  });

  els.globeToggle.addEventListener('click', () => {
    if (!globe) return;
    const paused = globe.toggle();
    els.globeToggle.innerHTML = paused ? iconPlay() : iconPause();
    els.globeToggle.setAttribute('aria-label', paused ? '继续旋转' : '暂停旋转');
    els.globeToggle.title = paused ? '继续旋转' : '暂停旋转';
  });
  els.filters.addEventListener('click', (event) => {
    const button = event.target.closest('[data-filter]');
    if (!button) return;
    state.filter = button.dataset.filter;
    renderFilters(state.overview);
    renderNodes();
  });
  els.banner.addEventListener('click', (event) => {
    const button = event.target.closest('[data-filter]');
    if (!button) return;
    state.filter = button.dataset.filter;
    renderFilters(state.overview);
    renderNodes();
    $('#nodes').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  let searchTimer = null;
  els.search.addEventListener('input', (event) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.search = event.target.value.trim();
      renderNodes();
    }, 100);
  });
  els.grid.addEventListener('click', (event) => {
    const card = event.target.closest('.node-card');
    if (card) openDrawer(card.dataset.id);
  });
  els.grid.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const card = event.target.closest('.node-card');
    if (!card) return;
    event.preventDefault();
    openDrawer(card.dataset.id);
  });
  els.incidentList.addEventListener('click', (event) => {
    const item = event.target.closest('[data-target]');
    if (item) openDrawer(item.dataset.target);
  });
  els.drawerBackdrop.addEventListener('click', closeDrawer);
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (!els.authModal.hidden && !state.authGate) {
      closeAuthModal();
      return;
    }
    if (!els.dialogModal.hidden) {
      closeDialog();
      return;
    }
    closePopovers();
    if (state.selectedId) closeDrawer();
  });
  document.addEventListener('click', (event) => {
    if (!event.target.closest('.popover') && !event.target.closest('#appearance-button') && !event.target.closest('#account-button')) {
      closePopovers();
    }
  });
  document.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-copy-target]');
    if (!button) return;
    const target = document.getElementById(button.dataset.copyTarget);
    if (!target) return;
    const label = button.dataset.label || button.textContent;
    try {
      await copyText(target.textContent);
      button.textContent = '已复制';
      button.classList.add('is-done');
      setTimeout(() => {
        button.textContent = label;
        button.classList.remove('is-done');
      }, 1600);
    } catch {
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(target);
      selection.removeAllRanges();
      selection.addRange(range);
      toast('复制失败，已选中命令，请按 Ctrl+C');
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && state.booted && !(state.auth?.required && !state.auth?.user)) refreshOverview();
  });

  boot();
}

init();
