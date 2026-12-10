import crypto from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { renderQrSvg } from './qr.mjs';

const PROTOCOLS = new Set(['vless', 'hysteria2']);
const VLESS_NETWORKS = new Set(['raw', 'ws', 'grpc']);
const VLESS_SECURITY = new Set(['reality', 'tls', 'none']);
const FINGERPRINTS = new Set(['chrome', 'firefox', 'safari', 'ios', 'edge', 'random', 'qq', '360']);

export function generateRealityKeypair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
  // PKCS8 DER for X25519 is 48 bytes; raw 32-byte private key is the last 32 bytes.
  const privDer = privateKey.export({ format: 'der', type: 'pkcs8' });
  const rawPriv = privDer.subarray(privDer.length - 32);
  // SPKI DER for X25519 is 44 bytes; raw 32-byte public key is the last 32 bytes.
  const pubDer = publicKey.export({ format: 'der', type: 'spki' });
  const rawPub = pubDer.subarray(pubDer.length - 32);
  return {
    privateKey: rawPriv.toString('base64url'),
    publicKey: rawPub.toString('base64url'),
  };
}

export function generateKeyBundle() {
  const reality = generateRealityKeypair();
  return {
    uuid: crypto.randomUUID(),
    realityPrivateKey: reality.privateKey,
    realityPublicKey: reality.publicKey,
    realityShortId: crypto.randomBytes(4).toString('hex'),
    password: crypto.randomBytes(18).toString('base64url'),
    obfsPassword: crypto.randomBytes(12).toString('base64url'),
  };
}

function cleanStr(val, max = 160) {
  return String(val ?? '').trim().slice(0, max);
}

function cleanPort(val, fallback = 443) {
  const n = Number(val);
  if (!Number.isInteger(n) || n < 1 || n > 65535) return fallback;
  return n;
}

function cleanExpiresAt(val) {
  const s = String(val ?? '').trim();
  if (!s) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new Error('到期时间格式必须为 YYYY-MM-DD');
  return s;
}

function normalizeNode(raw, existing = null) {
  const protocol = PROTOCOLS.has(raw?.protocol) ? raw.protocol : (existing?.protocol || 'vless');
  const targetId = cleanStr(raw?.targetId ?? existing?.targetId, 80);
  if (!targetId) throw new Error('请选择落地机（出口服务器）');
  const name = cleanStr(raw?.name ?? existing?.name, 60);
  if (!name) throw new Error('请填写节点名称');

  const port = cleanPort(raw?.port ?? existing?.port, protocol === 'hysteria2' ? 8443 : 443);
  const host = cleanStr(raw?.host ?? existing?.host, 120);
  const relayTargetId = raw?.relayTargetId !== undefined
    ? cleanStr(raw.relayTargetId, 80)
    : cleanStr(existing?.relayTargetId, 80);
  if (relayTargetId && relayTargetId === targetId) {
    throw new Error('中转机与落地机不能是同一台服务器');
  }
  const relayPort = relayTargetId
    ? cleanPort(raw?.relayPort ?? existing?.relayPort, port)
    : null;
  const relayHost = relayTargetId
    ? cleanStr(raw?.relayHost ?? existing?.relayHost, 120)
    : '';
  const enabled = raw?.enabled !== undefined ? Boolean(raw.enabled) : (existing ? existing.enabled !== false : true);
  const now = Date.now();

  const base = {
    id: existing?.id || `px_${crypto.randomBytes(6).toString('hex')}`,
    targetId,
    relayTargetId,
    relayPort,
    relayHost,
    name,
    protocol,
    enabled,
    host,
    port,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };

  if (protocol === 'vless') {
    const network = VLESS_NETWORKS.has(raw?.network) ? raw.network : (existing?.network || 'raw');
    const security = VLESS_SECURITY.has(raw?.security) ? raw.security : (existing?.security || 'reality');
    const fingerprint = FINGERPRINTS.has(raw?.fingerprint) ? raw.fingerprint : (existing?.fingerprint || 'chrome');
    const uuid = cleanStr(raw?.uuid ?? existing?.uuid, 64) || crypto.randomUUID();
    let realityPrivateKey = cleanStr(raw?.realityPrivateKey ?? existing?.realityPrivateKey, 128);
    let realityPublicKey = cleanStr(raw?.realityPublicKey ?? existing?.realityPublicKey, 128);
    let realityShortId = cleanStr(raw?.realityShortId ?? existing?.realityShortId, 32).replace(/[^0-9a-fA-F]/g, '');

    if (security === 'reality' && (!realityPrivateKey || !realityPublicKey)) {
      const kp = generateRealityKeypair();
      realityPrivateKey = kp.privateKey;
      realityPublicKey = kp.publicKey;
    }
    if (security === 'reality' && !realityShortId) {
      realityShortId = crypto.randomBytes(4).toString('hex');
    }

    const sni = cleanStr(raw?.sni ?? existing?.sni, 120) || (security === 'reality' ? 'www.microsoft.com' : '');
    const realityDest = cleanStr(raw?.realityDest ?? existing?.realityDest, 140) || (sni ? `${sni}:443` : 'www.microsoft.com:443');
    const flowDefault = (network === 'raw' && (security === 'reality' || security === 'tls')) ? 'xtls-rprx-vision' : '';
    const flow = raw?.flow !== undefined ? cleanStr(raw.flow, 40) : (existing?.flow ?? flowDefault);

    return {
      ...base,
      uuid,
      network,
      security,
      flow: network === 'raw' ? flow : '',
      sni,
      fingerprint,
      realityDest,
      realityPrivateKey,
      realityPublicKey,
      realityShortId,
      wsPath: cleanStr(raw?.wsPath ?? existing?.wsPath, 120) || '/ws',
      wsHost: cleanStr(raw?.wsHost ?? existing?.wsHost, 120),
      grpcServiceName: cleanStr(raw?.grpcServiceName ?? existing?.grpcServiceName, 80) || 'grpc',
      certPath: cleanStr(raw?.certPath ?? existing?.certPath, 200),
      keyPath: cleanStr(raw?.keyPath ?? existing?.keyPath, 200),
    };
  }

  // Hysteria2
  const password = cleanStr(raw?.password ?? existing?.password, 128) || crypto.randomBytes(18).toString('base64url');
  const obfs = raw?.obfs === 'salamander' || (!raw?.obfs && existing?.obfs === 'salamander') ? 'salamander' : 'none';
  const obfsPassword = obfs === 'salamander'
    ? (cleanStr(raw?.obfsPassword ?? existing?.obfsPassword, 96) || crypto.randomBytes(12).toString('base64url'))
    : '';
  const portHoppingRaw = cleanStr(raw?.portHopping ?? existing?.portHopping, 40);
  if (portHoppingRaw && !/^\d{1,5}-\d{1,5}$/.test(portHoppingRaw)) {
    throw new Error('端口跳跃格式必须为 起始端口-结束端口（例如 20000-40000）');
  }
  const upMbps = Math.max(1, Math.min(10000, Math.round(Number(raw?.upMbps ?? existing?.upMbps ?? 100) || 100)));
  const downMbps = Math.max(1, Math.min(10000, Math.round(Number(raw?.downMbps ?? existing?.downMbps ?? 500) || 500)));

  return {
    ...base,
    password,
    sni: cleanStr(raw?.sni ?? existing?.sni, 120) || 'bing.com',
    insecure: raw?.insecure !== undefined ? Boolean(raw.insecure) : (existing ? existing.insecure !== false : true),
    portHopping: portHoppingRaw,
    obfs,
    obfsPassword,
    upMbps,
    downMbps,
    certPath: cleanStr(raw?.certPath ?? existing?.certPath, 200),
    keyPath: cleanStr(raw?.keyPath ?? existing?.keyPath, 200),
  };
}

function normalizeSubscription(raw, existing = null) {
  const name = cleanStr(raw?.name ?? existing?.name, 60);
  if (!name) throw new Error('请填写订阅名称');
  const enabled = raw?.enabled !== undefined ? Boolean(raw.enabled) : (existing ? existing.enabled !== false : true);
  const nodeIds = Array.isArray(raw?.nodeIds)
    ? [...new Set(raw.nodeIds.map((id) => cleanStr(id, 60)).filter(Boolean))]
    : (existing?.nodeIds || []);
  const expiresAt = raw?.expiresAt !== undefined ? cleanExpiresAt(raw.expiresAt) : (existing?.expiresAt || null);
  const note = raw?.note !== undefined ? cleanStr(raw.note, 200) : (existing?.note || '');
  const now = Date.now();
  return {
    id: existing?.id || `sub_${crypto.randomBytes(6).toString('hex')}`,
    name,
    token: raw?.rotateToken ? crypto.randomBytes(24).toString('base64url') : (existing?.token || crypto.randomBytes(24).toString('base64url')),
    enabled,
    nodeIds,
    expiresAt,
    note,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };
}

export class ProxyStore {
  constructor({ dataDir, log = console }) {
    this.dataDir = dataDir;
    this.file = path.join(dataDir, 'proxies.json');
    this.log = log;
    this.nodes = [];
    this.subscriptions = [];
    this.deployStatus = new Map();
    this.syncSalt = new Map();
  }

  async load() {
    try {
      const raw = await readFile(this.file, 'utf8');
      const parsed = JSON.parse(raw);
      this.nodes = Array.isArray(parsed.nodes) ? parsed.nodes : [];
      this.subscriptions = Array.isArray(parsed.subscriptions) ? parsed.subscriptions : [];
      this.deployStatus.clear();
      if (parsed.deployStatus && typeof parsed.deployStatus === 'object') {
        for (const [targetId, status] of Object.entries(parsed.deployStatus)) {
          this.deployStatus.set(targetId, status);
        }
      }
    } catch (error) {
      if (error.code !== 'ENOENT') {
        this.log.warn?.(`[Eleganza] 读取 proxies.json 失败: ${error.message}`);
      }
    }
  }

  async save() {
    await mkdir(this.dataDir, { recursive: true });
    const tmp = `${this.file}.tmp-${process.pid}-${Date.now()}`;
    const body = JSON.stringify({
      version: 1,
      nodes: this.nodes,
      subscriptions: this.subscriptions,
      deployStatus: Object.fromEntries(this.deployStatus),
    }, null, 2);
    await writeFile(tmp, body, 'utf8');
    await rename(tmp, this.file);
  }

  listNodes(targetId = '') {
    return targetId ? this.nodes.filter((n) => n.targetId === targetId) : [...this.nodes];
  }

  getNode(id) {
    return this.nodes.find((n) => n.id === id) || null;
  }

  async createNode(raw) {
    const node = normalizeNode(raw);
    this.nodes.push(node);
    await this.save();
    return node;
  }

  async updateNode(id, raw) {
    const idx = this.nodes.findIndex((n) => n.id === id);
    if (idx < 0) return null;
    const updated = normalizeNode(raw, this.nodes[idx]);
    this.nodes[idx] = updated;
    await this.save();
    return updated;
  }

  async deleteNode(id) {
    const idx = this.nodes.findIndex((n) => n.id === id);
    if (idx < 0) return null;
    const [removed] = this.nodes.splice(idx, 1);
    for (const sub of this.subscriptions) {
      if (sub.nodeIds.includes(id)) {
        sub.nodeIds = sub.nodeIds.filter((nid) => nid !== id);
      }
    }
    await this.save();
    return removed;
  }

  listRelayNodes(relayTargetId) {
    return this.nodes.filter((n) => n.enabled && n.relayTargetId === relayTargetId);
  }

  async removeNodesForTarget(targetId) {
    let changed = false;
    const before = this.nodes.length;
    this.nodes = this.nodes.filter((n) => n.targetId !== targetId);
    if (this.nodes.length !== before) changed = true;
    for (const node of this.nodes) {
      if (node.relayTargetId === targetId) {
        node.relayTargetId = '';
        node.relayPort = null;
        node.relayHost = '';
        node.updatedAt = Date.now();
        changed = true;
      }
    }
    this.deployStatus.delete(targetId);
    if (changed) await this.save();
  }

  listSubscriptions() {
    return [...this.subscriptions];
  }

  getSubscription(id) {
    return this.subscriptions.find((s) => s.id === id) || null;
  }

  findSubscriptionByToken(token) {
    if (!token || typeof token !== 'string') return null;
    const bufA = Buffer.from(token);
    for (const sub of this.subscriptions) {
      const bufB = Buffer.from(String(sub.token || ''));
      if (bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB)) {
        return sub;
      }
    }
    return null;
  }

  async createSubscription(raw) {
    const sub = normalizeSubscription(raw);
    this.subscriptions.push(sub);
    await this.save();
    return sub;
  }

  async updateSubscription(id, raw) {
    const idx = this.subscriptions.findIndex((s) => s.id === id);
    if (idx < 0) return null;
    const updated = normalizeSubscription(raw, this.subscriptions[idx]);
    this.subscriptions[idx] = updated;
    await this.save();
    return updated;
  }

  async deleteSubscription(id) {
    const idx = this.subscriptions.findIndex((s) => s.id === id);
    if (idx < 0) return null;
    const [removed] = this.subscriptions.splice(idx, 1);
    await this.save();
    return removed;
  }

  relaySpecsForTarget(targetId, resolveLandingHost = null) {
    return this.listRelayNodes(targetId)
      .map((node) => {
        const targetHost = typeof resolveLandingHost === 'function'
          ? resolveLandingHost(node)
          : (node.host || '127.0.0.1');
        return {
          id: node.id,
          relayPort: node.relayPort || node.port,
          targetHost,
          targetPort: node.port,
          network: node.protocol === 'hysteria2' ? 'udp' : 'tcp,udp',
        };
      })
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  revisionForTarget(targetId, resolveLandingHost = null) {
    const landingNodes = this.nodes
      .filter((n) => n.targetId === targetId && n.enabled)
      .sort((a, b) => a.id.localeCompare(b.id));
    const relaySpecs = this.relaySpecsForTarget(targetId, resolveLandingHost);
    const salt = this.syncSalt.get(targetId) || '';
    if (!landingNodes.length && !relaySpecs.length && !salt) return 'empty';
    const hash = crypto.createHash('sha256');
    hash.update(JSON.stringify({ landingNodes, relaySpecs }));
    if (salt) hash.update(`:${salt}`);
    return hash.digest('hex').slice(0, 16);
  }

  forceSync(targetId, resolveLandingHost = null) {
    this.syncSalt.set(targetId, String(Date.now()));
    return this.revisionForTarget(targetId, resolveLandingHost);
  }

  needsSync(targetId, reportedRevision = '', resolveLandingHost = null) {
    const desired = this.revisionForTarget(targetId, resolveLandingHost);
    const hasEverManaged = desired !== 'empty' || this.deployStatus.has(targetId) || (reportedRevision && reportedRevision !== 'empty');
    if (!hasEverManaged) return false;
    return desired !== String(reportedRevision || '');
  }

  recordAgentStatus(targetId, report = {}, now = Date.now(), resolveLandingHost = null) {
    const desired = this.revisionForTarget(targetId, resolveLandingHost);
    const applied = cleanStr(report.revision, 40);
    const statusRaw = cleanStr(report.status, 24);
    const prev = this.deployStatus.get(targetId);
    const status = statusRaw === 'error'
      ? 'error'
      : (applied && applied === desired ? 'synced' : (desired === 'empty' && (!applied || applied === 'empty') ? 'idle' : 'pending'));
    const entry = {
      desiredRevision: desired,
      appliedRevision: applied || prev?.appliedRevision || '',
      status,
      message: cleanStr(report.message, 240) || prev?.message || '',
      xrayActive: report.xrayActive !== undefined ? Boolean(report.xrayActive) : Boolean(prev?.xrayActive),
      hysteria2Active: report.hysteria2Active !== undefined ? Boolean(report.hysteria2Active) : Boolean(prev?.hysteria2Active),
      updatedAt: now,
    };
    this.deployStatus.set(targetId, entry);
    return entry;
  }

  targetDeploySummary(targetId, resolveLandingHost = null) {
    const desired = this.revisionForTarget(targetId, resolveLandingHost);
    const entry = this.deployStatus.get(targetId);
    const landingCount = this.nodes.filter((n) => n.targetId === targetId && n.enabled).length;
    const relayCount = this.nodes.filter((n) => n.relayTargetId === targetId && n.enabled).length;
    const count = landingCount + relayCount;
    if (!entry) {
      return {
        targetId,
        enabledCount: count,
        landingCount,
        relayCount,
        desiredRevision: desired,
        appliedRevision: '',
        status: count > 0 ? 'pending' : 'idle',
        message: count > 0 ? '等待 Agent 拉取并部署配置' : '未配置代理节点',
        xrayActive: false,
        hysteria2Active: false,
        updatedAt: null,
      };
    }
    const status = entry.status === 'error'
      ? 'error'
      : (entry.appliedRevision === desired ? (count > 0 ? 'synced' : 'idle') : 'pending');
    return {
      targetId,
      enabledCount: count,
      landingCount,
      relayCount,
      desiredRevision: desired,
      appliedRevision: entry.appliedRevision,
      status,
      message: status === 'pending' ? '配置已变更，等待 Agent 下发同步' : entry.message,
      xrayActive: entry.xrayActive,
      hysteria2Active: entry.hysteria2Active,
      updatedAt: entry.updatedAt,
    };
  }
}

// ------------------------------------------------------------------ Config builders

export function buildXrayConfig(vlessNodes, relaySpecs = []) {
  const inbounds = vlessNodes.map((node) => {
    const streamSettings = {
      network: node.network === 'raw' ? 'tcp' : node.network,
      security: node.security,
    };

    if (node.security === 'reality') {
      const serverName = node.sni || (node.realityDest || 'www.microsoft.com:443').split(':')[0];
      streamSettings.realitySettings = {
        show: false,
        dest: node.realityDest || `${serverName}:443`,
        xver: 0,
        serverNames: [serverName],
        privateKey: node.realityPrivateKey,
        shortIds: [node.realityShortId || ''],
      };
    } else if (node.security === 'tls') {
      streamSettings.tlsSettings = {
        alpn: node.network === 'grpc' ? ['h2'] : ['h2', 'http/1.1'],
        certificates: [
          {
            certificateFile: node.certPath || '/etc/eleganza/certs/selfsigned.crt',
            keyFile: node.keyPath || '/etc/eleganza/certs/selfsigned.key',
          },
        ],
      };
    }

    if (node.network === 'ws') {
      streamSettings.wsSettings = {
        path: node.wsPath || '/ws',
        ...(node.wsHost ? { headers: { Host: node.wsHost } } : {}),
      };
    } else if (node.network === 'grpc') {
      streamSettings.grpcSettings = {
        serviceName: node.grpcServiceName || 'grpc',
      };
    }

    return {
      tag: `in-${node.id}`,
      listen: '0.0.0.0',
      port: node.port,
      protocol: 'vless',
      settings: {
        clients: [
          {
            id: node.uuid,
            ...(node.network === 'raw' && node.flow ? { flow: node.flow } : {}),
          },
        ],
        decryption: 'none',
      },
      streamSettings,
      sniffing: {
        enabled: true,
        destOverride: ['http', 'tls', 'quic'],
      },
    };
  });

  for (const spec of relaySpecs) {
    inbounds.push({
      tag: `relay-${spec.id}`,
      listen: '0.0.0.0',
      port: spec.relayPort,
      protocol: 'dokodemo-door',
      settings: {
        address: spec.targetHost,
        port: spec.targetPort,
        network: spec.network || 'tcp,udp',
      },
    });
  }

  return {
    log: { loglevel: 'warning' },
    inbounds,
    outbounds: [
      { protocol: 'freedom', tag: 'direct' },
      { protocol: 'blackhole', tag: 'block' },
    ],
  };
}

function yamlStr(val) {
  return JSON.stringify(String(val ?? ''));
}

export function buildHysteria2Config(node) {
  const cert = node.certPath || '/etc/eleganza/certs/selfsigned.crt';
  const key = node.keyPath || '/etc/eleganza/certs/selfsigned.key';
  const lines = [
    `listen: :${node.port}`,
    'tls:',
    `  cert: ${yamlStr(cert)}`,
    `  key: ${yamlStr(key)}`,
    'auth:',
    '  type: password',
    `  password: ${yamlStr(node.password)}`,
    'bandwidth:',
    `  up: ${node.upMbps || 100} mbps`,
    `  down: ${node.downMbps || 500} mbps`,
    'masquerade:',
    '  type: proxy',
    '  proxy:',
    `    url: ${yamlStr(`https://${node.sni || 'bing.com'}`)}`,
    '    rewriteHost: true',
  ];
  if (node.obfs === 'salamander' && node.obfsPassword) {
    lines.push(
      'obfs:',
      '  type: salamander',
      '  salamander:',
      `    password: ${yamlStr(node.obfsPassword)}`,
    );
  }
  return `${lines.join('\n')}\n`;
}

// Line-delimited key=value manifest (base64 values) so bash agent parses it with zero jq/python.
export function buildAgentManifest(proxyStore, targetId, resolveLandingHost = null) {
  const revision = proxyStore.revisionForTarget(targetId, resolveLandingHost);
  const enabledNodes = proxyStore.listNodes(targetId).filter((n) => n.enabled);
  const vlessNodes = enabledNodes.filter((n) => n.protocol === 'vless');
  const hy2Nodes = enabledNodes.filter((n) => n.protocol === 'hysteria2');
  const relaySpecs = proxyStore.relaySpecsForTarget(targetId, resolveLandingHost);

  const needsSelfSigned = vlessNodes.some((n) => n.security === 'tls' && (!n.certPath || !n.keyPath))
    || hy2Nodes.some((n) => !n.certPath || !n.keyPath);
  const xrayEnabled = vlessNodes.length > 0 || relaySpecs.length > 0;

  const lines = [
    `REVISION=${revision}`,
    `NEEDS_SELF_SIGNED=${needsSelfSigned ? 1 : 0}`,
    `XRAY_ENABLED=${xrayEnabled ? 1 : 0}`,
  ];

  if (xrayEnabled) {
    const xrayJson = `${JSON.stringify(buildXrayConfig(vlessNodes, relaySpecs), null, 2)}\n`;
    lines.push(`XRAY_CONFIG_B64=${Buffer.from(xrayJson, 'utf8').toString('base64')}`);
  }

  lines.push(`HY2_COUNT=${hy2Nodes.length}`);
  hy2Nodes.forEach((node, index) => {
    const safeId = node.id.replace(/[^a-zA-Z0-9_-]/g, '');
    const yaml = buildHysteria2Config(node);
    lines.push(`HY2_${index}_ID=${safeId}`);
    lines.push(`HY2_${index}_PORT=${node.port}`);
    lines.push(`HY2_${index}_HOP=${node.portHopping || ''}`);
    lines.push(`HY2_${index}_CONFIG_B64=${Buffer.from(yaml, 'utf8').toString('base64')}`);
  });

  return `${lines.join('\n')}\n`;
}

// ------------------------------------------------------------------ Client exporters

export function resolveServerAddress(targetSummary = null) {
  if (targetSummary?.agent?.publicIp) return targetSummary.agent.publicIp;
  if (targetSummary?.agent?.ip) return targetSummary.agent.ip;
  if (targetSummary?.endpoint) {
    return String(targetSummary.endpoint).replace(/^https?:\/\//i, '').replace(/[:/].*$/, '');
  }
  return '127.0.0.1';
}

export function resolveNodeHost(node, targetSummary = null) {
  if (node.host) return node.host;
  return resolveServerAddress(targetSummary);
}

export function resolveNodeEndpoint(node, landingSummary = null, relaySummary = null) {
  const landingHost = resolveNodeHost(node, landingSummary);
  if (node.relayTargetId) {
    const entryHost = node.relayHost || resolveServerAddress(relaySummary);
    const entryPort = node.relayPort || node.port;
    return { host: entryHost, port: entryPort, isRelay: true, landingHost, landingPort: node.port };
  }
  return { host: landingHost, port: node.port, isRelay: false, landingHost, landingPort: node.port };
}

function formatHostForUrl(host) {
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
}

export function buildShareLink(node, host, portOverride = null) {
  const h = formatHostForUrl(host || '127.0.0.1');
  const p = portOverride || node.port;
  const tag = encodeURIComponent(node.name);

  if (node.protocol === 'vless') {
    const params = new URLSearchParams();
    params.set('encryption', 'none');
    params.set('type', node.network === 'raw' ? 'tcp' : node.network);
    params.set('security', node.security || 'none');
    if (node.sni) params.set('sni', node.sni);
    if (node.security === 'reality') {
      if (node.fingerprint) params.set('fp', node.fingerprint);
      if (node.realityPublicKey) params.set('pbk', node.realityPublicKey);
      if (node.realityShortId) params.set('sid', node.realityShortId);
    } else if (node.security === 'tls') {
      if (node.fingerprint) params.set('fp', node.fingerprint);
      if (!node.certPath) params.set('allowInsecure', '1');
    }
    if (node.network === 'raw' && node.flow) params.set('flow', node.flow);
    if (node.network === 'ws') {
      params.set('path', node.wsPath || '/ws');
      if (node.wsHost) params.set('host', node.wsHost);
    } else if (node.network === 'grpc') {
      params.set('serviceName', node.grpcServiceName || 'grpc');
    }
    return `vless://${encodeURIComponent(node.uuid)}@${h}:${p}?${params.toString()}#${tag}`;
  }

  // Hysteria2
  const params = new URLSearchParams();
  if (node.sni) params.set('sni', node.sni);
  params.set('insecure', node.insecure ? '1' : '0');
  if (node.obfs === 'salamander' && node.obfsPassword) {
    params.set('obfs', 'salamander');
    params.set('obfs-password', node.obfsPassword);
  }
  if (!node.relayTargetId && node.portHopping) params.set('mport', node.portHopping);
  return `hysteria2://${encodeURIComponent(node.password)}@${h}:${p}/?${params.toString()}#${tag}`;
}

export function buildBase64Subscription(items) {
  const raw = items.map((item) => item.link).join('\n');
  return Buffer.from(raw, 'utf8').toString('base64');
}

export function buildClashYaml(items, title = 'Eleganza') {
  const proxies = items.map(({ node, host, port }) => {
    const entryPort = port || node.port;
    const lines = [];
    if (node.protocol === 'vless') {
      lines.push(`  - name: ${yamlStr(node.name)}`);
      lines.push('    type: vless');
      lines.push(`    server: ${yamlStr(host)}`);
      lines.push(`    port: ${entryPort}`);
      lines.push(`    uuid: ${yamlStr(node.uuid)}`);
      lines.push('    udp: true');
      lines.push(`    network: ${node.network === 'raw' ? 'tcp' : node.network}`);
      if (node.network === 'raw' && node.flow) lines.push(`    flow: ${yamlStr(node.flow)}`);
      if (node.security === 'reality' || node.security === 'tls') {
        lines.push('    tls: true');
        if (node.sni) lines.push(`    servername: ${yamlStr(node.sni)}`);
        if (node.fingerprint) lines.push(`    client-fingerprint: ${yamlStr(node.fingerprint)}`);
      }
      if (node.security === 'reality') {
        lines.push('    reality-opts:');
        lines.push(`      public-key: ${yamlStr(node.realityPublicKey)}`);
        if (node.realityShortId) lines.push(`      short-id: ${yamlStr(node.realityShortId)}`);
      } else if (node.security === 'tls' && !node.certPath) {
        lines.push('    skip-cert-verify: true');
      }
      if (node.network === 'ws') {
        lines.push('    ws-opts:');
        lines.push(`      path: ${yamlStr(node.wsPath || '/ws')}`);
        if (node.wsHost) {
          lines.push('      headers:');
          lines.push(`        Host: ${yamlStr(node.wsHost)}`);
        }
      } else if (node.network === 'grpc') {
        lines.push('    grpc-opts:');
        lines.push(`      grpc-service-name: ${yamlStr(node.grpcServiceName || 'grpc')}`);
      }
    } else {
      lines.push(`  - name: ${yamlStr(node.name)}`);
      lines.push('    type: hysteria2');
      lines.push(`    server: ${yamlStr(host)}`);
      lines.push(`    port: ${entryPort}`);
      lines.push(`    password: ${yamlStr(node.password)}`);
      if (!node.relayTargetId && node.portHopping) lines.push(`    ports: ${yamlStr(node.portHopping)}`);
      if (node.sni) lines.push(`    sni: ${yamlStr(node.sni)}`);
      lines.push(`    skip-cert-verify: ${node.insecure ? 'true' : 'false'}`);
      if (node.obfs === 'salamander' && node.obfsPassword) {
        lines.push('    obfs: salamander');
        lines.push(`    obfs-password: ${yamlStr(node.obfsPassword)}`);
      }
      if (node.upMbps) lines.push(`    up: ${yamlStr(`${node.upMbps} Mbps`)}`);
      if (node.downMbps) lines.push(`    down: ${yamlStr(`${node.downMbps} Mbps`)}`);
    }
    return lines.join('\n');
  });

  const names = items.map(({ node }) => `      - ${yamlStr(node.name)}`).join('\n');
  return `# ${title} · Clash / Mihomo Subscription
mixed-port: 7890
allow-lan: false
mode: rule
log-level: info

proxies:
${proxies.length ? proxies.join('\n') : '  []'}

proxy-groups:
  - name: "🚀 节点选择"
    type: select
    proxies:
      - "♻️ 自动选择"
${names}
      - DIRECT
  - name: "♻️ 自动选择"
    type: url-test
    url: http://www.gstatic.com/generate_204
    interval: 300
    proxies:
${names || '      - DIRECT'}

rules:
  - GEOIP,LAN,DIRECT
  - GEOIP,CN,DIRECT
  - MATCH,🚀 节点选择
`;
}

export function buildSingBoxJson(items) {
  const outbounds = items.map(({ node, host, port }) => {
    const entryPort = port || node.port;
    if (node.protocol === 'vless') {
      const out = {
        type: 'vless',
        tag: node.name,
        server: host,
        server_port: entryPort,
        uuid: node.uuid,
        ...(node.network === 'raw' && node.flow ? { flow: node.flow } : {}),
      };
      if (node.security === 'reality' || node.security === 'tls') {
        out.tls = {
          enabled: true,
          server_name: node.sni || host,
          utls: { enabled: true, fingerprint: node.fingerprint || 'chrome' },
          ...(node.security === 'reality' ? {
            reality: {
              enabled: true,
              public_key: node.realityPublicKey,
              short_id: node.realityShortId || '',
            },
          } : {
            insecure: !node.certPath,
          }),
        };
      }
      if (node.network === 'ws') {
        out.transport = {
          type: 'ws',
          path: node.wsPath || '/ws',
          ...(node.wsHost ? { headers: { Host: node.wsHost } } : {}),
        };
      } else if (node.network === 'grpc') {
        out.transport = {
          type: 'grpc',
          service_name: node.grpcServiceName || 'grpc',
        };
      }
      return out;
    }

    return {
      type: 'hysteria2',
      tag: node.name,
      server: host,
      server_port: entryPort,
      password: node.password,
      ...(node.upMbps ? { up_mbps: node.upMbps } : {}),
      ...(node.downMbps ? { down_mbps: node.downMbps } : {}),
      ...(node.obfs === 'salamander' && node.obfsPassword ? {
        obfs: { type: 'salamander', password: node.obfsPassword },
      } : {}),
      tls: {
        enabled: true,
        server_name: node.sni || host,
        insecure: Boolean(node.insecure),
      },
    };
  });

  const tags = outbounds.map((o) => o.tag);
  return JSON.stringify({
    outbounds: [
      { type: 'selector', tag: 'proxy', outbounds: ['auto', ...tags, 'direct'] },
      { type: 'urltest', tag: 'auto', outbounds: tags.length ? tags : ['direct'] },
      ...outbounds,
      { type: 'direct', tag: 'direct' },
    ],
  }, null, 2);
}

// ------------------------------------------------------------------ Standalone User Subscription Page

function escHtml(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function fmtBytes(bytes) {
  const n = Number(bytes) || 0;
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let val = n;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(2)} ${units[idx]}`;
}

export function renderSubscriptionPage({ sub, items, subUrl, siteTitle = 'Eleganza', traffic = {} }) {
  const clashUrl = `${subUrl}?format=clash`;
  const singboxUrl = `${subUrl}?format=singbox`;
  const base64Url = `${subUrl}?format=base64`;
  const subQrSvg = renderQrSvg(subUrl, { size: 176, margin: 3 });

  const usedText = fmtBytes(traffic.used || 0);
  const limitText = traffic.limit ? fmtBytes(traffic.limit) : '∞';
  const pct = traffic.limit ? Math.min(100, Math.round(((traffic.used || 0) / traffic.limit) * 100)) : null;

  const nodeCards = items.map(({ node, host, port, link, server, relayServer }) => {
    const entryPort = port || node.port;
    const protoBadge = node.protocol === 'vless'
      ? `VLESS · ${(node.security || 'none').toUpperCase()}`
      : `HYSTERIA2${node.obfs === 'salamander' ? ' · OBFS' : ''}`;
    const routeBadge = relayServer
      ? `<span class="badge" style="border-color:rgba(245,158,11,0.4);color:#fbbf24;background:rgba(245,158,11,0.1)">中转</span>`
      : '';
    const routeName = relayServer
      ? `${relayServer.name || node.relayTargetId} → ${server?.name || node.targetId}`
      : (server?.name || node.targetId);
    const online = server?.status === 'online' && (!relayServer || relayServer.status === 'online');
    const srvTraffic = server?.traffic;
    const srvUsed = srvTraffic ? fmtBytes(srvTraffic.monthUsed || 0) : '—';
    const srvLimit = srvTraffic?.limitBytes ? fmtBytes(srvTraffic.limitBytes) : '∞';
    const qrSvg = renderQrSvg(link, { size: 196, margin: 3 });
    const qrB64 = Buffer.from(qrSvg, 'utf8').toString('base64');

    return `
      <article class="node">
        <div class="node-top">
          <div>
            <div class="node-title">
              <span class="dot ${online ? 'is-on' : 'is-off'}"></span>
              <strong>${escHtml(node.name)}</strong>
              <span class="badge">${escHtml(protoBadge)}</span>
              ${routeBadge}
            </div>
            <p class="node-meta">${escHtml(routeName)} · ${escHtml(host)}:${entryPort}${node.sni ? ` · SNI ${escHtml(node.sni)}` : ''}</p>
          </div>
          <div class="node-actions">
            <button class="btn" type="button" data-copy="${escHtml(link)}">复制链接</button>
            <button class="btn ghost" type="button" data-qr="${qrB64}" data-title="${escHtml(node.name)}">二维码</button>
          </div>
        </div>
        <div class="node-foot">
          <span>落地机本周期流量：<b>${escHtml(srvUsed)}</b> / ${escHtml(srvLimit)}</span>
          ${srvTraffic?.reset ? `<span>每月 ${srvTraffic.reset.day} 日 ${escHtml(srvTraffic.reset.time || '00:00')} 重置</span>` : ''}
        </div>
      </article>`;
  }).join('');

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escHtml(sub.name)} · ${escHtml(siteTitle)} 订阅页</title>
  <style>
    :root { --bg:#0b0f17; --card:#121826; --line:rgba(148,163,184,0.16); --text:#f1f5f9; --muted:#94a3b8; --accent:#4f9dff; --ok:#3ee0a4; --warn:#f59e0b; }
    * { box-sizing:border-box; }
    body { margin:0; font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; background:radial-gradient(circle at top, #131d33, var(--bg) 55%); color:var(--text); min-height:100vh; padding:28px 16px 60px; }
    .wrap { max-width:860px; margin:0 auto; }
    .hero { display:grid; grid-template-columns:1fr auto; gap:20px; align-items:center; padding:24px; border:1px solid var(--line); border-radius:16px; background:rgba(18,24,38,0.88); backdrop-filter:blur(12px); }
    .kicker { font-size:11px; letter-spacing:0.14em; text-transform:uppercase; color:var(--accent); margin:0 0 6px; }
    h1 { margin:0 0 8px; font-size:24px; font-weight:600; }
    .sub-meta { margin:0; font-size:13px; color:var(--muted); display:flex; flex-wrap:wrap; gap:12px; }
    .qr-box { background:#fff; padding:10px; border-radius:12px; display:flex; flex-direction:column; align-items:center; gap:6px; color:#111827; font-size:11px; }
    .bar { height:6px; border-radius:999px; background:rgba(148,163,184,0.18); overflow:hidden; margin-top:12px; max-width:340px; }
    .bar span { display:block; height:100%; background:linear-gradient(90deg, var(--accent), var(--ok)); }
    .actions { display:flex; flex-wrap:wrap; gap:8px; margin-top:16px; }
    .btn { appearance:none; border:1px solid rgba(79,157,255,0.4); background:rgba(79,157,255,0.14); color:#e2efff; border-radius:8px; padding:8px 13px; font-size:12.5px; font-weight:500; cursor:pointer; text-decoration:none; display:inline-flex; align-items:center; gap:6px; }
    .btn:hover { background:rgba(79,157,255,0.24); }
    .btn.ghost { border-color:var(--line); background:rgba(148,163,184,0.08); color:var(--text); }
    .btn.ghost:hover { background:rgba(148,163,184,0.16); }
    h2 { font-size:14px; font-weight:600; letter-spacing:0.06em; color:var(--muted); margin:24px 0 12px; text-transform:uppercase; }
    .list { display:grid; gap:10px; }
    .node { border:1px solid var(--line); border-radius:12px; padding:14px 16px; background:rgba(18,24,38,0.72); }
    .node-top { display:flex; justify-content:space-between; align-items:center; gap:12px; flex-wrap:wrap; }
    .node-title { display:flex; align-items:center; gap:8px; font-size:15px; }
    .dot { width:8px; height:8px; border-radius:50%; background:var(--muted); }
    .dot.is-on { background:var(--ok); box-shadow:0 0 8px rgba(62,224,164,0.6); }
    .dot.is-off { background:#ef4444; }
    .badge { font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:10.5px; padding:2px 7px; border-radius:999px; border:1px solid rgba(79,157,255,0.3); color:var(--accent); background:rgba(79,157,255,0.08); }
    .node-meta { margin:5px 0 0; font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:12px; color:var(--muted); }
    .node-actions { display:flex; gap:8px; }
    .node-foot { margin-top:10px; padding-top:8px; border-top:1px solid var(--line); display:flex; justify-content:space-between; flex-wrap:wrap; gap:8px; font-size:12px; color:var(--muted); }
    .node-foot b { color:var(--text); }
    .toast { position:fixed; bottom:24px; left:50%; transform:translateX(-50%); background:#1e293b; border:1px solid var(--line); color:#fff; padding:9px 16px; border-radius:999px; font-size:13px; opacity:0; pointer-events:none; transition:opacity .2s; }
    .toast.show { opacity:1; }
    dialog { border:1px solid var(--line); border-radius:16px; background:var(--card); color:var(--text); padding:20px; max-width:300px; text-align:center; }
    dialog::backdrop { background:rgba(0,0,0,0.65); }
    .dlg-qr { background:#fff; padding:12px; border-radius:12px; display:inline-block; margin:12px 0; }
    @media (max-width:640px) { .hero { grid-template-columns:1fr; } .qr-box { justify-self:start; } }
  </style>
</head>
<body>
  <main class="wrap">
    <section class="hero">
      <div>
        <p class="kicker">${escHtml(siteTitle)} · 专属订阅页</p>
        <h1>${escHtml(sub.name)}</h1>
        <p class="sub-meta">
          <span>可用节点 <b>${items.length}</b> 个</span>
          <span>到期时间 <b>${sub.expiresAt ? escHtml(sub.expiresAt) : '∞ 永不到期'}</b></span>
          <span>节点累计流量 <b>${escHtml(usedText)} / ${escHtml(limitText)}</b></span>
        </p>
        ${pct != null ? `<div class="bar"><span style="width:${pct}%"></span></div>` : ''}
        ${sub.note ? `<p class="sub-meta" style="margin-top:8px">${escHtml(sub.note)}</p>` : ''}
        <div class="actions">
          <button class="btn" type="button" data-copy="${escHtml(subUrl)}">复制通用订阅</button>
          <a class="btn ghost" href="clash://install-config?url=${encodeURIComponent(clashUrl)}&name=${encodeURIComponent(sub.name)}">一键导入 Clash</a>
          <button class="btn ghost" type="button" data-copy="${escHtml(clashUrl)}">Clash 链接</button>
          <button class="btn ghost" type="button" data-copy="${escHtml(singboxUrl)}">sing-box 链接</button>
          <button class="btn ghost" type="button" data-copy="${escHtml(base64Url)}">Base64 链接</button>
        </div>
      </div>
      <div class="qr-box">
        ${subQrSvg}
        <span>扫码导入订阅</span>
      </div>
    </section>

    <h2>可用节点 (${items.length})</h2>
    <section class="list">
      ${nodeCards || '<p style="color:var(--muted)">当前订阅暂无可用节点。</p>'}
    </section>
  </main>

  <dialog id="qr-dlg">
    <strong id="qr-title"></strong>
    <div class="dlg-qr" id="qr-body"></div>
    <div><button class="btn ghost" type="button" data-close-qr>关闭</button></div>
  </dialog>
  <div class="toast" id="toast">已复制</div>

  <script src="/sub-page.js"></script>
</body>
</html>`;
}
