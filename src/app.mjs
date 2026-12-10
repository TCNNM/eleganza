import http from 'node:http';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { parseCookies, readJsonBody, safeEqual } from './util.mjs';
import { LATEST_AGENT_VERSION } from './store.mjs';
import { AccountError, SESSION_COOKIE } from './accounts.mjs';
import {
  ProxyStore,
  buildAgentManifest,
  buildBase64Subscription,
  buildClashYaml,
  buildShareLink,
  buildSingBoxJson,
  generateKeyBundle,
  renderSubscriptionPage,
  resolveNodeEndpoint,
  resolveNodeHost,
} from './proxy.mjs';
import { renderQrSvg } from './qr.mjs';

export const VERSION = '1.3.0';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

export function createEleganzaServer({ config, store, accounts, proxies: injectedProxies, publicDir, version = VERSION, log = console }) {
  const staticDir = path.resolve(publicDir);
  const proxies = injectedProxies || new ProxyStore({ dataDir: config.dataDir, log });
  const loginAttempts = new Map();
  const agentAttempts = new Map();

  function rateLimit(map, key, limit, windowMs) {
    const now = Date.now();
    const entry = map.get(key);
    if (!entry || now > entry.reset) {
      map.set(key, { count: 1, reset: now + windowMs });
      return true;
    }
    entry.count += 1;
    return entry.count <= limit;
  }

  function isSecure(req) {
    if (req.socket.encrypted) return true;
    if (config.site.trustProxy !== true) return false;
    return String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
  }

  function securityHeaders(req, res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
    if (isSecure(req)) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }

  function send(res, status, body, headers = {}) {
    const buffer = Buffer.isBuffer(body) ? body : Buffer.from(String(body));
    res.writeHead(status, { 'Content-Length': buffer.length, ...headers });
    if (res.req?.method === 'HEAD') res.end();
    else res.end(buffer);
  }

  function sendJson(req, res, status, data, headers = {}) {
    let body = Buffer.from(JSON.stringify(data));
    const extra = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
    if (body.length > 1024 && /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''))) {
      body = gzipSync(body);
      extra['Content-Encoding'] = 'gzip';
      extra.Vary = 'Accept-Encoding';
    }
    send(res, status, body, { ...extra, ...headers });
  }

  function clientIp(req) {
    const forwarded = config.site.trustProxy === true
      ? String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()
      : '';
    return forwarded || req.socket.remoteAddress || 'unknown';
  }

  function parseUrl(req) {
    return new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  }

  function cookieToken(req) {
    return parseCookies(req.headers.cookie)[SESSION_COOKIE] || '';
  }

  function currentSession(req) {
    const token = cookieToken(req);
    if (!token) return null;
    const resolved = accounts.resolveSession(token);
    return resolved ? { ...resolved, token } : null;
  }

  function currentUser(req) {
    return currentSession(req)?.user || null;
  }

  function sessionCookie(token, expiresAt, req) {
    const maxAge = Math.max(0, Math.floor((expiresAt - Date.now()) / 1000));
    return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${isSecure(req) ? '; Secure' : ''}`;
  }

  function clearCookie(req) {
    return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${isSecure(req) ? '; Secure' : ''}`;
  }

  function readAllowed(req) {
    return !accounts.required || Boolean(currentUser(req));
  }

  function sameOrigin(req) {
    const origin = req.headers.origin;
    if (!origin) return true;
    try {
      return new URL(origin).host === String(req.headers.host || '');
    } catch {
      return false;
    }
  }

  async function readBody(req, res, limit) {
    try {
      return await readJsonBody(req, { limit });
    } catch (error) {
      sendJson(req, res, error.statusCode || 400, { error: error.message });
      return null;
    }
  }

  function fail(req, res, error) {
    if (error instanceof AccountError) {
      return sendJson(req, res, error.status, { error: error.message });
    }
    log.error?.('[Eleganza] 账号操作失败:', error);
    return sendJson(req, res, 500, { error: '服务器内部错误' });
  }

  function authContext(req) {
    return {
      ip: clientIp(req),
      userAgent: String(req.headers['user-agent'] || '').slice(0, 200),
    };
  }

  async function handleAuthStatus(req, res) {
    const session = currentSession(req);
    return sendJson(req, res, 200, {
      required: accounts.required,
      setupRequired: accounts.setupRequired,
      allowRegistration: accounts.allowRegistration,
      sessionHours: accounts.sessionHours,
      demo: config.isDemo === true,
      demoAccounts: accounts.demoCredentials,
      user: session?.user || null,
      site: { title: config.site.title, subtitle: config.site.subtitle },
    });
  }

  async function handleSetup(req, res) {
    if (!rateLimit(loginAttempts, `setup|${clientIp(req)}`, 8, 5 * 60 * 1000)) {
      return sendJson(req, res, 429, { error: '尝试次数过多，请稍后再试' });
    }
    const body = await readBody(req, res, 8 * 1024);
    if (!body) return;
    try {
      const result = await accounts.setup({
        username: body.username,
        password: body.password,
        displayName: body.displayName,
        token: body.token,
      }, authContext(req));
      res.setHeader('Set-Cookie', sessionCookie(result.token, result.expiresAt, req));
      return sendJson(req, res, 200, {
        user: result.user,
        expiresAt: result.expiresAt,
        setupRequired: false,
        required: accounts.required,
      });
    } catch (error) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      return fail(req, res, error);
    }
  }

  async function handleLogin(req, res) {
    const body = await readBody(req, res, 8 * 1024);
    if (!body) return;
    const username = String(body.username || '').trim();
    const ip = clientIp(req);
    if (!rateLimit(loginAttempts, `${ip}|${username.toLowerCase()}`, 10, 5 * 60 * 1000)) {
      return sendJson(req, res, 429, { error: '尝试次数过多，请稍后再试' });
    }
    try {
      const result = await accounts.login(username, String(body.password || ''), authContext(req));
      res.setHeader('Set-Cookie', sessionCookie(result.token, result.expiresAt, req));
      return sendJson(req, res, 200, {
        user: result.user,
        expiresAt: result.expiresAt,
        required: accounts.required,
        setupRequired: accounts.setupRequired,
      });
    } catch (error) {
      await new Promise((resolve) => setTimeout(resolve, 300));
      return fail(req, res, error);
    }
  }

  async function handleRegister(req, res) {
    if (!accounts.allowRegistration) {
      return sendJson(req, res, 403, { error: '当前未开放注册' });
    }
    if (!rateLimit(loginAttempts, `register|${clientIp(req)}`, 5, 10 * 60 * 1000)) {
      return sendJson(req, res, 429, { error: '尝试次数过多，请稍后再试' });
    }
    const body = await readBody(req, res, 8 * 1024);
    if (!body) return;
    try {
      const result = await accounts.register({
        username: body.username,
        password: body.password,
        displayName: body.displayName,
      }, authContext(req));
      res.setHeader('Set-Cookie', sessionCookie(result.token, result.expiresAt, req));
      return sendJson(req, res, 200, { user: result.user, expiresAt: result.expiresAt });
    } catch (error) {
      return fail(req, res, error);
    }
  }

  async function handleLogout(req, res) {
    const token = cookieToken(req);
    if (token) {
      accounts.revokeSession(token);
      await accounts.save();
    }
    res.setHeader('Set-Cookie', clearCookie(req));
    return sendJson(req, res, 200, { ok: true });
  }

  async function handleAccount(req, res, user) {
    if (req.method === 'GET') {
      return sendJson(req, res, 200, { user });
    }
    if (req.method !== 'PATCH') {
      res.setHeader('Allow', 'GET, PATCH');
      return sendJson(req, res, 405, { error: 'Method Not Allowed' });
    }
    const body = await readBody(req, res, 16 * 1024);
    if (!body) return;
    try {
      if (body.newPassword) {
        await accounts.changeOwnPassword(user.id, body.currentPassword, body.newPassword);
        const session = accounts.createSession(accounts.findById(user.id), authContext(req));
        await accounts.save();
        res.setHeader('Set-Cookie', sessionCookie(session.token, session.expiresAt, req));
        return sendJson(req, res, 200, {
          user: accounts.publicUser(accounts.findById(user.id)),
          passwordChanged: true,
        });
      }
      const updated = accounts.updateOwnProfile(user.id, {
        displayName: body.displayName,
        preferences: body.preferences,
      });
      await accounts.save();
      return sendJson(req, res, 200, { user: updated });
    } catch (error) {
      return fail(req, res, error);
    }
  }

  async function handleAdminCreateTarget(req, res, user) {
    if (user.role !== 'admin') return sendJson(req, res, 403, { error: '需要管理员权限' });
    const body = await readBody(req, res, 8 * 1024);
    if (!body) return;
    const requestedName = typeof body.name === 'string' ? body.name.trim() : '';
    if (requestedName.length > 60 || /[\r\n]/.test(requestedName)) {
      return sendJson(req, res, 400, { error: '名称长度必须为 1-60 个字符，且不能包含换行' });
    }
    const id = `server-${randomBytes(4).toString('hex')}`;
    const target = {
      id,
      name: requestedName || `新服务器 ${id.slice(-4)}`,
      type: 'agent',
      agentKey: randomBytes(24).toString('hex'),
      services: [],
      intervalSeconds: 20,
      hidden: false,
    };

    try {
      const raw = JSON.parse(await readFile(config.file, 'utf8'));
      raw.targets = Array.isArray(raw.targets) ? raw.targets : [];
      raw.targets.push(target);
      await writeFile(config.file, `${JSON.stringify(raw, null, 2)}\n`, 'utf8');
      config.targets.push(target);
      store.addTarget(target);
    } catch (error) {
      log.warn?.(`[Eleganza] 创建服务器失败: ${error.message}`);
      return sendJson(req, res, 500, { error: '无法写入配置文件' });
    }

    log.info?.(`[Eleganza] 已创建待接入服务器 ${target.name} (${target.id})`);
    return sendJson(req, res, 201, {
      target: { id: target.id, name: target.name, agentKey: target.agentKey },
    });
  }

  async function handleAdminTarget(req, res, user, pathname, method) {
    if (user.role !== 'admin') return sendJson(req, res, 403, { error: '需要管理员权限' });
    const match = /^\/api\/admin\/targets\/([a-zA-Z0-9._-]+)$/.exec(pathname);
    if (!match) return sendJson(req, res, 404, { error: '接口不存在' });
    if (method !== 'PATCH' && method !== 'DELETE') {
      res.setHeader('Allow', 'PATCH, DELETE');
      return sendJson(req, res, 405, { error: 'Method Not Allowed' });
    }
    const state = store.targets.get(match[1]);
    if (!state) return sendJson(req, res, 404, { error: '服务器不存在' });

    if (method === 'DELETE') {
      try {
        const raw = JSON.parse(await readFile(config.file, 'utf8'));
        const rawTargets = Array.isArray(raw.targets) ? raw.targets : [];
        const index = rawTargets.findIndex((target) => target.id === match[1]);
        if (index < 0) return sendJson(req, res, 404, { error: '服务器不在配置文件中' });
        rawTargets.splice(index, 1);
        raw.targets = rawTargets;
        await writeFile(config.file, `${JSON.stringify(raw, null, 2)}\n`, 'utf8');
        config.targets = rawTargets;
      } catch (error) {
        log.warn?.(`[Eleganza] 删除服务器失败: ${error.message}`);
        return sendJson(req, res, 500, { error: '无法写入配置文件' });
      }

      const removed = store.removeTarget(match[1]);
      await proxies.removeNodesForTarget(match[1]);
      await store.save();
      log.info?.(`[Eleganza] 服务器 ${match[1]} 已删除`);
      return sendJson(req, res, 200, {
        ok: true,
        target: { id: match[1], name: removed?.target?.name || '' },
      });
    }

    const body = await readBody(req, res, 8 * 1024);
    if (!body) return;
    const hasName = body.name !== undefined;
    const hasResetDay = body.trafficResetDay !== undefined;
    const hasResetTime = body.trafficResetTime !== undefined;
    const hasMode = body.trafficMode !== undefined;
    const hasLimit = body.trafficLimitGB !== undefined;
    const hasExpires = body.expiresAt !== undefined;
    if (!hasName && !hasResetDay && !hasResetTime && !hasMode && !hasLimit && !hasExpires) {
      return sendJson(req, res, 400, { error: '缺少可更新的字段' });
    }
    let name;
    if (hasName) {
      if (typeof body.name !== 'string') {
        return sendJson(req, res, 400, { error: '名称必须是字符串' });
      }
      name = body.name.trim();
      if (!name || name.length > 60 || /[\r\n]/.test(name)) {
        return sendJson(req, res, 400, { error: '名称长度必须为 1-60 个字符，且不能包含换行' });
      }
    }
    let trafficResetDay;
    if (hasResetDay) {
      if (body.trafficResetDay === null || body.trafficResetDay === '') {
        trafficResetDay = null;
      } else {
        const d = Number(body.trafficResetDay);
        if (!Number.isInteger(d) || d < 1 || d > 31) {
          return sendJson(req, res, 400, { error: '每月重置日必须为 1-31 的整数' });
        }
        trafficResetDay = d;
      }
    }
    let trafficResetTime;
    if (hasResetTime) {
      const t = String(body.trafficResetTime || '').trim();
      if (!t) trafficResetTime = '00:00';
      else if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(t)) {
        return sendJson(req, res, 400, { error: '重置时间格式必须为 HH:MM（例如 00:00）' });
      } else {
        trafficResetTime = t;
      }
    }
    let trafficMode;
    if (hasMode) {
      if (!['both', 'up', 'down', 'max'].includes(body.trafficMode)) {
        return sendJson(req, res, 400, { error: '计费方向仅支持 both / up / down / max' });
      }
      trafficMode = body.trafficMode;
    }
    let trafficLimitGB;
    if (hasLimit) {
      if (body.trafficLimitGB === null || body.trafficLimitGB === '' || Number(body.trafficLimitGB) === 0) {
        trafficLimitGB = null;
      } else {
        const g = Number(body.trafficLimitGB);
        if (!Number.isFinite(g) || g < 0) {
          return sendJson(req, res, 400, { error: '月流量配额必须为非负数字' });
        }
        trafficLimitGB = Math.round(g * 100) / 100;
      }
    }
    let expiresAt;
    if (hasExpires) {
      const e = String(body.expiresAt || '').trim();
      if (!e) expiresAt = null;
      else if (!/^\d{4}-\d{2}-\d{2}$/.test(e)) {
        return sendJson(req, res, 400, { error: '到期日期格式必须为 YYYY-MM-DD' });
      } else {
        expiresAt = e;
      }
    }

    try {
      const raw = JSON.parse(await readFile(config.file, 'utf8'));
      const rawTarget = Array.isArray(raw.targets) ? raw.targets.find((target) => target.id === match[1]) : null;
      if (!rawTarget) return sendJson(req, res, 404, { error: '服务器不在配置文件中' });
      if (hasName) rawTarget.name = name;
      if (hasResetDay) {
        if (trafficResetDay) rawTarget.trafficResetDay = trafficResetDay;
        else delete rawTarget.trafficResetDay;
      }
      if (hasResetTime) {
        if (trafficResetTime && trafficResetTime !== '00:00') rawTarget.trafficResetTime = trafficResetTime;
        else delete rawTarget.trafficResetTime;
      }
      if (hasMode) {
        if (trafficMode !== 'both') rawTarget.trafficMode = trafficMode;
        else delete rawTarget.trafficMode;
      }
      if (hasLimit) {
        if (trafficLimitGB) rawTarget.trafficLimitGB = trafficLimitGB;
        else delete rawTarget.trafficLimitGB;
      }
      if (hasExpires) {
        if (expiresAt) rawTarget.expiresAt = expiresAt;
        else delete rawTarget.expiresAt;
      }
      await writeFile(config.file, `${JSON.stringify(raw, null, 2)}\n`, 'utf8');
    } catch (error) {
      log.warn?.(`[Eleganza] 更新服务器配置失败: ${error.message}`);
      return sendJson(req, res, 500, { error: '无法写入配置文件' });
    }

    if (hasName) state.target.name = name;
    if (hasResetDay) state.target.trafficResetDay = trafficResetDay;
    if (hasResetTime) state.target.trafficResetTime = trafficResetTime;
    if (hasMode) state.target.trafficMode = trafficMode;
    if (hasLimit) state.target.trafficLimitGB = trafficLimitGB;
    if (hasExpires) state.target.expiresAt = expiresAt;
    log.info?.(`[Eleganza] 服务器 ${match[1]} 配置已更新`);
    return sendJson(req, res, 200, {
      ok: true,
      target: {
        id: match[1],
        name: state.target.name,
        expiresAt: state.target.expiresAt || null,
        trafficMode: state.target.trafficMode || 'both',
        trafficLimitGB: state.target.trafficLimitGB || null,
        trafficResetDay: state.target.trafficResetDay || null,
        trafficResetTime: state.target.trafficResetTime || '00:00',
      },
    });
  }

  async function handleAdminUsers(req, res, user, pathname, method) {
    if (user.role !== 'admin') return sendJson(req, res, 403, { error: '需要管理员权限' });
    if (pathname === '/api/admin/users') {
      if (method === 'GET') {
        return sendJson(req, res, 200, { users: accounts.listUsers() });
      }
      if (method !== 'POST') {
        res.setHeader('Allow', 'GET, POST');
        return sendJson(req, res, 405, { error: 'Method Not Allowed' });
      }
      const body = await readBody(req, res, 8 * 1024);
      if (!body) return;
      try {
        const created = await accounts.adminCreateUser(user.id, {
          username: body.username,
          password: body.password,
          displayName: body.displayName,
          role: body.role,
        });
        return sendJson(req, res, 201, { user: created });
      } catch (error) {
        return fail(req, res, error);
      }
    }
    const match = /^\/api\/admin\/users\/([a-zA-Z0-9._-]+)$/.exec(pathname);
    if (!match) return sendJson(req, res, 404, { error: '接口不存在' });
    const targetId = match[1];
    if (method === 'PATCH') {
      const body = await readBody(req, res, 16 * 1024);
      if (!body) return;
      try {
        const updated = await accounts.adminUpdateUser(user.id, targetId, body);
        return sendJson(req, res, 200, { user: updated });
      } catch (error) {
        return fail(req, res, error);
      }
    }
    if (method === 'DELETE') {
      try {
        await accounts.adminDeleteUser(user.id, targetId);
        return sendJson(req, res, 200, { ok: true });
      } catch (error) {
        return fail(req, res, error);
      }
    }
    res.setHeader('Allow', 'PATCH, DELETE');
    return sendJson(req, res, 405, { error: 'Method Not Allowed' });
  }

  async function serveStatic(req, res, pathname) {
    let rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    if (rel === 'favicon.ico') rel = 'favicon.svg';
    if (rel.includes('\0')) return send(res, 400, 'Bad request', { 'Content-Type': 'text/plain' });
    const file = path.resolve(staticDir, rel);
    if (file !== path.join(staticDir, 'index.html') && !file.startsWith(`${staticDir}${path.sep}`)) {
      return send(res, 403, 'Forbidden', { 'Content-Type': 'text/plain' });
    }
    let info;
    try {
      info = await stat(file);
      if (!info.isFile()) throw new Error('not a file');
    } catch {
      return send(res, 404, 'Not found', { 'Content-Type': 'text/plain; charset=utf-8' });
    }
    const etag = `W/"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`;
    const isDynamicAsset = file.endsWith('.html') || file.endsWith('.css') || file.endsWith('.js');
    const headers = {
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': isDynamicAsset ? 'no-cache' : 'public, max-age=300',
      ETag: etag,
    };
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, headers);
      return res.end();
    }
    let body = await readFile(file);
    if (body.length > 1024 && /\bgzip\b/.test(String(req.headers['accept-encoding'] || '')) && !file.endsWith('.png') && !file.endsWith('.woff2')) {
      body = gzipSync(body);
      headers['Content-Encoding'] = 'gzip';
      headers.Vary = 'Accept-Encoding';
    }
    headers['Content-Length'] = body.length;
    res.writeHead(200, headers);
    if (req.method === 'HEAD') res.end();
    else res.end(body);
  }

  function authenticateAgent(req, res) {
    const ip = clientIp(req);
    if (!rateLimit(agentAttempts, ip, 300, 60 * 1000)) {
      sendJson(req, res, 429, { error: '上报过于频繁' });
      return null;
    }
    const match = /^Bearer\s+(.+)$/i.exec(String(req.headers.authorization || ''));
    if (!match) {
      sendJson(req, res, 401, { error: '缺少 Agent Token' });
      return null;
    }
    const token = match[1].trim();
    for (const state of store.targets.values()) {
      if (state.target.type !== 'agent') continue;
      if (safeEqual(state.target.agentKey, token)) return state.target;
    }
    sendJson(req, res, 401, { error: 'Agent Token 无效' });
    return null;
  }

  function requestOrigin(req) {
    const proto = isSecure(req) ? 'https' : 'http';
    const host = String(req.headers.host || '127.0.0.1').split(',')[0].trim();
    return `${proto}://${host}`;
  }

  function resolveLandingHost(node) {
    const state = store.targets.get(node.targetId);
    const summary = state ? store.targetSummary(state) : null;
    return resolveNodeHost(node, summary);
  }

  function enrichProxyNode(node) {
    const landingState = store.targets.get(node.targetId);
    const landingSummary = landingState ? store.targetSummary(landingState) : null;
    const relayState = node.relayTargetId ? store.targets.get(node.relayTargetId) : null;
    const relaySummary = relayState ? store.targetSummary(relayState) : null;
    const ep = resolveNodeEndpoint(node, landingSummary, relaySummary);
    const link = buildShareLink(node, ep.host, ep.port);
    return {
      ...node,
      resolvedHost: ep.host,
      resolvedPort: ep.port,
      landingHost: ep.landingHost,
      landingPort: ep.landingPort,
      isRelay: ep.isRelay,
      link,
      serverName: landingSummary?.name || node.targetId,
      serverCountry: landingSummary?.country || '',
      serverStatus: landingSummary?.status || 'offline',
      relayServerName: relaySummary?.name || node.relayTargetId || '',
      relayServerStatus: relaySummary?.status || '',
    };
  }

  async function handleAgentReport(req, res) {
    const target = authenticateAgent(req, res);
    if (!target) return;
    let report;
    try {
      report = await readJsonBody(req, { limit: 64 * 1024 });
    } catch (error) {
      return sendJson(req, res, error.statusCode || 400, { error: error.message });
    }
    if (!report || typeof report !== 'object') {
      return sendJson(req, res, 400, { error: '上报内容必须是 JSON 对象' });
    }
    const receivedAt = Date.now();
    const agent = store.recordAgent(target.id, report, receivedAt);
    const agentState = store.targets.get(target.id);
    if (report.proxy && typeof report.proxy === 'object') {
      proxies.recordAgentStatus(target.id, report.proxy, receivedAt, resolveLandingHost);
      proxies.save().catch(() => {});
    }
    const reportedProxyRev = String(report.proxy?.revision || '');
    const proxyRevision = proxies.revisionForTarget(target.id, resolveLandingHost);
    const proxySync = proxies.needsSync(target.id, reportedProxyRev, resolveLandingHost);
    return sendJson(req, res, 200, {
      ok: true,
      node: { id: target.id, name: target.name },
      serverTime: receivedAt,
      intervalSeconds: target.intervalSeconds,
      hostname: agent?.hostname || '',
      update: agentState?.updateRequested === true,
      proxyRevision,
      proxySync,
    });
  }

  async function handleAgentProxyBundle(req, res) {
    const target = authenticateAgent(req, res);
    if (!target) return;
    const manifest = buildAgentManifest(proxies, target.id, resolveLandingHost);
    return send(res, 200, manifest, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
    });
  }

  async function handleAgentProxyStatus(req, res) {
    const target = authenticateAgent(req, res);
    if (!target) return;
    let body;
    try {
      body = await readJsonBody(req, { limit: 16 * 1024 });
    } catch (error) {
      return sendJson(req, res, error.statusCode || 400, { error: error.message });
    }
    const entry = proxies.recordAgentStatus(target.id, body || {}, Date.now(), resolveLandingHost);
    await proxies.save();
    return sendJson(req, res, 200, { ok: true, deploy: entry });
  }

  async function handleAdminProxies(req, res, user, pathname, method) {
    if (user.role !== 'admin') return sendJson(req, res, 403, { error: '需要管理员权限' });

    if (pathname === '/api/admin/proxies/keygen' && method === 'POST') {
      return sendJson(req, res, 200, generateKeyBundle());
    }

    const syncMatch = /^\/api\/admin\/proxies\/sync\/([a-zA-Z0-9._-]+)$/.exec(pathname);
    if (syncMatch && method === 'POST') {
      const targetId = syncMatch[1];
      if (!store.targets.has(targetId)) return sendJson(req, res, 404, { error: '服务器不存在' });
      const revision = proxies.forceSync(targetId, resolveLandingHost);
      return sendJson(req, res, 200, { ok: true, targetId, revision });
    }

    if (pathname === '/api/admin/proxies') {
      if (method === 'GET' || method === 'HEAD') {
        const nodes = proxies.listNodes().map(enrichProxyNode);
        const servers = [...store.targets.values()]
          .filter((s) => s.target.type === 'agent')
          .map((s) => {
            const summary = store.targetSummary(s);
            return {
              id: s.target.id,
              name: s.target.name,
              country: summary.country || '',
              status: summary.status,
              ip: summary.agent?.publicIp || '',
              agentVersion: summary.agent?.version || '',
              deploy: proxies.targetDeploySummary(s.target.id, resolveLandingHost),
            };
          });
        return sendJson(req, res, 200, { nodes, servers });
      }
      if (method === 'POST') {
        let body;
        try {
          body = await readJsonBody(req, { limit: 32 * 1024 });
        } catch (error) {
          return sendJson(req, res, error.statusCode || 400, { error: error.message });
        }
        if (!store.targets.has(String(body?.targetId || ''))) {
          return sendJson(req, res, 400, { error: '落地机服务器不存在' });
        }
        const relayId = String(body?.relayTargetId || '').trim();
        if (relayId && !store.targets.has(relayId)) {
          return sendJson(req, res, 400, { error: '中转机服务器不存在' });
        }
        try {
          const node = await proxies.createNode(body);
          log.info?.(`[Eleganza] 管理员 ${user.username} 创建代理节点 ${node.name} (${node.protocol}) -> ${node.relayTargetId ? `${node.relayTargetId} -> ` : ''}${node.targetId}`);
          return sendJson(req, res, 201, { ok: true, node: enrichProxyNode(node) });
        } catch (error) {
          return sendJson(req, res, 400, { error: error.message });
        }
      }
      res.setHeader('Allow', 'GET, POST');
      return sendJson(req, res, 405, { error: 'Method Not Allowed' });
    }

    const idMatch = /^\/api\/admin\/proxies\/([a-zA-Z0-9._-]+)$/.exec(pathname);
    if (!idMatch) return sendJson(req, res, 404, { error: '节点不存在' });
    const id = idMatch[1];

    if (method === 'PATCH') {
      let body;
      try {
        body = await readJsonBody(req, { limit: 32 * 1024 });
      } catch (error) {
        return sendJson(req, res, error.statusCode || 400, { error: error.message });
      }
      if (body?.targetId && !store.targets.has(String(body.targetId))) {
        return sendJson(req, res, 400, { error: '落地机服务器不存在' });
      }
      const relayId = String(body?.relayTargetId || '').trim();
      if (relayId && !store.targets.has(relayId)) {
        return sendJson(req, res, 400, { error: '中转机服务器不存在' });
      }
      try {
        const updated = await proxies.updateNode(id, body);
        if (!updated) return sendJson(req, res, 404, { error: '代理节点不存在' });
        return sendJson(req, res, 200, { ok: true, node: enrichProxyNode(updated) });
      } catch (error) {
        return sendJson(req, res, 400, { error: error.message });
      }
    }

    if (method === 'DELETE') {
      const removed = await proxies.deleteNode(id);
      if (!removed) return sendJson(req, res, 404, { error: '代理节点不存在' });
      log.info?.(`[Eleganza] 管理员 ${user.username} 删除代理节点 ${removed.name}`);
      return sendJson(req, res, 200, { ok: true, id });
    }

    res.setHeader('Allow', 'PATCH, DELETE');
    return sendJson(req, res, 405, { error: 'Method Not Allowed' });
  }

  async function handleAdminSubscriptions(req, res, user, pathname, method) {
    if (user.role !== 'admin') return sendJson(req, res, 403, { error: '需要管理员权限' });
    const origin = requestOrigin(req);

    const decorateSub = (sub) => {
      const enabledNodes = proxies.listNodes().filter((n) => n.enabled);
      const count = sub.nodeIds.length
        ? enabledNodes.filter((n) => sub.nodeIds.includes(n.id)).length
        : enabledNodes.length;
      return {
        ...sub,
        nodeCount: count,
        subUrl: `${origin}/sub/${encodeURIComponent(sub.token)}`,
      };
    };

    if (pathname === '/api/admin/subscriptions') {
      if (method === 'GET' || method === 'HEAD') {
        return sendJson(req, res, 200, {
          subscriptions: proxies.listSubscriptions().map(decorateSub),
        });
      }
      if (method === 'POST') {
        let body;
        try {
          body = await readJsonBody(req, { limit: 16 * 1024 });
        } catch (error) {
          return sendJson(req, res, error.statusCode || 400, { error: error.message });
        }
        try {
          const sub = await proxies.createSubscription(body);
          return sendJson(req, res, 201, { ok: true, subscription: decorateSub(sub) });
        } catch (error) {
          return sendJson(req, res, 400, { error: error.message });
        }
      }
      res.setHeader('Allow', 'GET, POST');
      return sendJson(req, res, 405, { error: 'Method Not Allowed' });
    }

    const idMatch = /^\/api\/admin\/subscriptions\/([a-zA-Z0-9._-]+)$/.exec(pathname);
    if (!idMatch) return sendJson(req, res, 404, { error: '订阅不存在' });
    const id = idMatch[1];

    if (method === 'PATCH') {
      let body;
      try {
        body = await readJsonBody(req, { limit: 16 * 1024 });
      } catch (error) {
        return sendJson(req, res, error.statusCode || 400, { error: error.message });
      }
      try {
        const updated = await proxies.updateSubscription(id, body);
        if (!updated) return sendJson(req, res, 404, { error: '订阅不存在' });
        return sendJson(req, res, 200, { ok: true, subscription: decorateSub(updated) });
      } catch (error) {
        return sendJson(req, res, 400, { error: error.message });
      }
    }

    if (method === 'DELETE') {
      const removed = await proxies.deleteSubscription(id);
      if (!removed) return sendJson(req, res, 404, { error: '订阅不存在' });
      return sendJson(req, res, 200, { ok: true, id });
    }

    res.setHeader('Allow', 'PATCH, DELETE');
    return sendJson(req, res, 405, { error: 'Method Not Allowed' });
  }

  async function handlePublicSubscription(req, res, url, token) {
    const sub = proxies.findSubscriptionByToken(token);
    if (!sub || !sub.enabled) {
      return send(res, 404, '订阅不存在或已停用', { 'Content-Type': 'text/plain; charset=utf-8' });
    }
    if (sub.expiresAt) {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(sub.expiresAt);
      if (m) {
        const expTs = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 23, 59, 59, 999).getTime();
        if (Date.now() > expTs) {
          return send(res, 403, '订阅已过期', { 'Content-Type': 'text/plain; charset=utf-8' });
        }
      }
    }

    const enabledNodes = proxies.listNodes().filter((n) => n.enabled);
    const selected = sub.nodeIds.length
      ? enabledNodes.filter((n) => sub.nodeIds.includes(n.id))
      : enabledNodes;

    const seenServers = new Set();
    let totalUpload = 0;
    let totalDownload = 0;
    let totalUsed = 0;
    let totalLimit = 0;
    let allHaveLimit = selected.length > 0;

    const items = selected.map((node) => {
      const landingState = store.targets.get(node.targetId);
      const server = landingState ? store.targetSummary(landingState) : null;
      const relayState = node.relayTargetId ? store.targets.get(node.relayTargetId) : null;
      const relayServer = relayState ? store.targetSummary(relayState) : null;
      const ep = resolveNodeEndpoint(node, server, relayServer);
      const link = buildShareLink(node, ep.host, ep.port);
      if (server && !seenServers.has(node.targetId)) {
        seenServers.add(node.targetId);
        const tr = server.traffic;
        if (tr) {
          totalUpload += tr.monthTx || 0;
          totalDownload += tr.monthRx || 0;
          totalUsed += tr.monthUsed || 0;
          if (tr.limitBytes) totalLimit += tr.limitBytes;
          else allHaveLimit = false;
        } else {
          allHaveLimit = false;
        }
      }
      return { node, host: ep.host, port: ep.port, link, server, relayServer };
    });

    let expireUnix = 0;
    if (sub.expiresAt) {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(sub.expiresAt);
      if (m) expireUnix = Math.floor(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 23, 59, 59).getTime() / 1000);
    }
    const userinfo = `upload=${Math.round(totalUpload)}; download=${Math.round(totalDownload)}; total=${allHaveLimit ? Math.round(totalLimit) : 0}; expire=${expireUnix}`;
    const commonHeaders = {
      'Cache-Control': 'no-store',
      'Subscription-Userinfo': userinfo,
      'Profile-Title': Buffer.from(sub.name, 'utf8').toString('base64'),
      'Profile-Update-Interval': '12',
    };

    const formatParam = String(url.searchParams.get('format') || '').toLowerCase();
    const ua = String(req.headers['user-agent'] || '').toLowerCase();
    let format = formatParam;
    if (!format) {
      if (/clash|mihomo|stash|flclash/.test(ua)) format = 'clash';
      else if (/sing-box|sfa|sfi|sfm|nekobox|karing|hiddify/.test(ua)) format = 'singbox';
      else if (/v2ray|shadowrocket|quantumult|loon|surge|curl|wget/.test(ua)) format = 'base64';
      else format = 'html';
    }

    if (format === 'clash') {
      const yaml = buildClashYaml(items, sub.name);
      return send(res, 200, yaml, {
        ...commonHeaders,
        'Content-Type': 'text/yaml; charset=utf-8',
        'Content-Disposition': `attachment; filename="${encodeURIComponent(sub.name)}.yaml"`,
      });
    }
    if (format === 'singbox') {
      const json = buildSingBoxJson(items);
      return send(res, 200, json, {
        ...commonHeaders,
        'Content-Type': 'application/json; charset=utf-8',
      });
    }
    if (format === 'base64') {
      const b64 = buildBase64Subscription(items);
      return send(res, 200, b64, {
        ...commonHeaders,
        'Content-Type': 'text/plain; charset=utf-8',
      });
    }

    const subUrl = `${requestOrigin(req)}/sub/${encodeURIComponent(sub.token)}`;
    const html = renderSubscriptionPage({
      sub,
      items,
      subUrl,
      siteTitle: config.site.title || 'Eleganza',
      traffic: { used: totalUsed, limit: allHaveLimit ? totalLimit : 0 },
    });
    return send(res, 200, html, {
      ...commonHeaders,
      'Content-Type': 'text/html; charset=utf-8',
    });
  }

  async function route(req, res) {
    securityHeaders(req, res);
    const url = parseUrl(req);
    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      return sendJson(req, res, 400, { error: '请求路径不合法' });
    }

    if (pathname === '/healthz' || pathname === '/api/healthz') {
      return sendJson(req, res, 200, {
        ok: true,
        version,
        demo: config.isDemo === true,
        accountsRequired: accounts.required,
        uptimeSeconds: Math.floor((Date.now() - store.startedAt) / 1000),
        nodes: store.targets.size,
        time: new Date().toISOString(),
      });
    }

    const subMatch = /^\/sub\/([a-zA-Z0-9._-]+)$/.exec(pathname);
    if (subMatch && (req.method === 'GET' || req.method === 'HEAD')) {
      return handlePublicSubscription(req, res, url, subMatch[1]);
    }

    if (pathname === '/api/auth/status' && (req.method === 'GET' || req.method === 'HEAD')) {
      return handleAuthStatus(req, res);
    }

    if (!sameOrigin(req) && req.method !== 'GET' && req.method !== 'HEAD') {
      return sendJson(req, res, 403, { error: '跨站请求被拒绝' });
    }

    if (pathname === '/api/auth/setup' && req.method === 'POST') return handleSetup(req, res);
    if (pathname === '/api/auth/login' && req.method === 'POST') return handleLogin(req, res);
    if (pathname === '/api/auth/register' && req.method === 'POST') return handleRegister(req, res);
    if (pathname === '/api/auth/logout' && req.method === 'POST') return handleLogout(req, res);

    if (pathname === '/api/auth/setup' || pathname === '/api/auth/login' || pathname === '/api/auth/register') {
      res.setHeader('Allow', 'POST');
      return sendJson(req, res, 405, { error: 'Method Not Allowed' });
    }

    if (pathname === '/api/agent/report') {
      if (req.method !== 'POST') {
        res.setHeader('Allow', 'POST');
        return sendJson(req, res, 405, { error: 'Method Not Allowed' });
      }
      return handleAgentReport(req, res);
    }

    if (pathname === '/api/agent/proxy-bundle') {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.setHeader('Allow', 'GET');
        return sendJson(req, res, 405, { error: 'Method Not Allowed' });
      }
      return handleAgentProxyBundle(req, res);
    }

    if (pathname === '/api/agent/proxy-status') {
      if (req.method !== 'POST') {
        res.setHeader('Allow', 'POST');
        return sendJson(req, res, 405, { error: 'Method Not Allowed' });
      }
      return handleAgentProxyStatus(req, res);
    }

    const user = currentUser(req);

    if (pathname === '/api/account') {
      if (!user) return sendJson(req, res, 401, { error: '需要登录', loginRequired: true });
      return handleAccount(req, res, user);
    }

    if (pathname === '/api/admin/users' || pathname.startsWith('/api/admin/users/')) {
      if (!user) return sendJson(req, res, 401, { error: '需要登录', loginRequired: true });
      return handleAdminUsers(req, res, user, pathname, req.method);
    }

    if (pathname === '/api/admin/proxies' || pathname.startsWith('/api/admin/proxies/')) {
      if (!user) return sendJson(req, res, 401, { error: '需要登录', loginRequired: true });
      return handleAdminProxies(req, res, user, pathname, req.method);
    }

    if (pathname === '/api/admin/subscriptions' || pathname.startsWith('/api/admin/subscriptions/')) {
      if (!user) return sendJson(req, res, 401, { error: '需要登录', loginRequired: true });
      return handleAdminSubscriptions(req, res, user, pathname, req.method);
    }

    if (pathname === '/api/admin/qr' && (req.method === 'GET' || req.method === 'HEAD')) {
      if (!user) return sendJson(req, res, 401, { error: '需要登录', loginRequired: true });
      if (user.role !== 'admin') return sendJson(req, res, 403, { error: '需要管理员权限' });
      const text = String(url.searchParams.get('text') || '');
      if (!text) return sendJson(req, res, 400, { error: '缺少 text 参数' });
      try {
        return sendJson(req, res, 200, { svg: renderQrSvg(text, { size: 220, margin: 3 }) });
      } catch (error) {
        return sendJson(req, res, 400, { error: error.message });
      }
    }

    if (pathname === '/api/admin/targets') {
      if (!user) return sendJson(req, res, 401, { error: '需要登录', loginRequired: true });
      if (req.method !== 'POST') {
        res.setHeader('Allow', 'POST');
        return sendJson(req, res, 405, { error: 'Method Not Allowed' });
      }
      return handleAdminCreateTarget(req, res, user);
    }

    if (pathname === '/api/admin/agents/update') {
      if (!user) return sendJson(req, res, 401, { error: '需要登录', loginRequired: true });
      if (user.role !== 'admin') return sendJson(req, res, 403, { error: '需要管理员权限' });
      if (req.method !== 'POST') {
        res.setHeader('Allow', 'POST');
        return sendJson(req, res, 405, { error: 'Method Not Allowed' });
      }
      const ids = store.requestAgentUpdates();
      await store.save();
      log.info?.(`[Eleganza] 已请求 ${ids.length} 台 Agent 更新`);
      return sendJson(req, res, 200, { ok: true, count: ids.length, ids });
    }

    if (pathname.startsWith('/api/admin/targets/')) {
      if (!user) return sendJson(req, res, 401, { error: '需要登录', loginRequired: true });
      return handleAdminTarget(req, res, user, pathname, req.method);
    }

    if (pathname.startsWith('/api/')) {
      if (!readAllowed(req)) {
        return sendJson(req, res, 401, { error: '需要登录', loginRequired: true });
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return sendJson(req, res, 405, { error: 'Method Not Allowed' });
      }
      if (pathname === '/api/overview') {
        return sendJson(req, res, 200, { ...store.overview(), version, agentLatestVersion: LATEST_AGENT_VERSION });
      }
      if (pathname === '/api/incidents') {
        const limit = Number(url.searchParams.get('limit') || 50);
        return sendJson(req, res, 200, { incidents: store.incidentsList(limit) });
      }
      const detailMatch = /^\/api\/targets\/([a-zA-Z0-9._-]+)$/.exec(pathname);
      if (detailMatch) {
        const detail = store.detail(detailMatch[1], url.searchParams.get('range') || '24h');
        if (!detail) return sendJson(req, res, 404, { error: '节点不存在' });
        const targetProxies = user?.role === 'admin'
          ? {
            nodes: proxies.listNodes().filter((n) => n.targetId === detailMatch[1] || n.relayTargetId === detailMatch[1]).map(enrichProxyNode),
            deploy: proxies.targetDeploySummary(detailMatch[1], resolveLandingHost),
          }
          : null;
        return sendJson(req, res, 200, targetProxies ? { ...detail, proxies: targetProxies } : detail);
      }
      return sendJson(req, res, 404, { error: '接口不存在' });
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return send(res, 405, 'Method Not Allowed', { 'Content-Type': 'text/plain', Allow: 'GET, HEAD' });
    }
    return serveStatic(req, res, pathname);
  }

  const server = http.createServer((req, res) => {
    route(req, res).catch((error) => {
      log.error?.('[Eleganza] 请求处理失败:', error);
      if (!res.headersSent) sendJson(req, res, 500, { error: '服务器内部错误' });
      else res.end();
    });
  });
  server.app = { config, store, accounts, proxies };
  return server;
}
