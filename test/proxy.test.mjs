import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  ProxyStore,
  buildAgentManifest,
  buildBase64Subscription,
  buildClashYaml,
  buildHysteria2Config,
  buildShareLink,
  buildSingBoxJson,
  buildXrayConfig,
  generateRealityKeypair,
  renderSubscriptionPage,
} from '../src/proxy.mjs';
import { renderQrSvg } from '../src/qr.mjs';

test('generateRealityKeypair produces valid 32-byte raw base64url keys', () => {
  const kp = generateRealityKeypair();
  assert.equal(Buffer.from(kp.privateKey, 'base64url').length, 32);
  assert.equal(Buffer.from(kp.publicKey, 'base64url').length, 32);
  assert.notEqual(kp.privateKey, kp.publicKey);
});

test('ProxyStore CRUD, Xray/Hysteria2 configs, and agent manifest sync lifecycle', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'eleganza-proxy-'));
  try {
    const ps = new ProxyStore({ dataDir: dir });
    await ps.load();

    const vless = await ps.createNode({
      targetId: 'hk-1',
      name: 'HK-VLESS-REALITY',
      protocol: 'vless',
      port: 443,
      security: 'reality',
      network: 'raw',
      sni: 'www.microsoft.com',
    });
    assert.equal(vless.protocol, 'vless');
    assert.ok(vless.uuid);
    assert.ok(vless.realityPrivateKey);
    assert.ok(vless.realityPublicKey);
    assert.equal(vless.flow, 'xtls-rprx-vision');

    const hy2 = await ps.createNode({
      targetId: 'hk-1',
      name: 'HK-HY2',
      protocol: 'hysteria2',
      port: 8443,
      sni: 'bing.com',
      portHopping: '20000-30000',
      obfs: 'salamander',
    });
    assert.equal(hy2.protocol, 'hysteria2');
    assert.ok(hy2.password);
    assert.ok(hy2.obfsPassword);

    // Reload from disk
    const ps2 = new ProxyStore({ dataDir: dir });
    await ps2.load();
    assert.equal(ps2.listNodes('hk-1').length, 2);

    // Agent manifest & sync tracking
    const rev = ps2.revisionForTarget('hk-1');
    assert.notEqual(rev, 'empty');
    assert.equal(ps2.needsSync('hk-1', ''), true);

    const manifest = buildAgentManifest(ps2, 'hk-1');
    assert.match(manifest, new RegExp(`REVISION=${rev}`));
    assert.match(manifest, /XRAY_ENABLED=1/);
    assert.match(manifest, /HY2_COUNT=1/);
    assert.match(manifest, /HY2_0_HOP=20000-30000/);

    ps2.recordAgentStatus('hk-1', { revision: rev, status: 'synced', xrayActive: true, hysteria2Active: true });
    assert.equal(ps2.needsSync('hk-1', rev), false);
    assert.equal(ps2.targetDeploySummary('hk-1').status, 'synced');

    // Config builders
    const xrayCfg = buildXrayConfig([vless]);
    assert.equal(xrayCfg.inbounds.length, 1);
    assert.equal(xrayCfg.inbounds[0].streamSettings.security, 'reality');

    const hy2Yaml = buildHysteria2Config(hy2);
    assert.match(hy2Yaml, /listen: :8443/);
    assert.match(hy2Yaml, /type: salamander/);

    // Share links & subscription exports
    const items = [
      { node: vless, host: '1.2.3.4', link: buildShareLink(vless, '1.2.3.4'), server: { name: 'HK', status: 'online' } },
      { node: hy2, host: '1.2.3.4', link: buildShareLink(hy2, '1.2.3.4'), server: { name: 'HK', status: 'online' } },
    ];
    assert.match(items[0].link, /^vless:\/\//);
    assert.match(items[0].link, /security=reality/);
    assert.match(items[1].link, /^hysteria2:\/\//);
    assert.match(items[1].link, /mport=20000-30000/);

    const b64 = buildBase64Subscription(items);
    assert.equal(Buffer.from(b64, 'base64').toString('utf8').split('\n').length, 2);

    const clash = buildClashYaml(items, 'TestSub');
    assert.match(clash, /type: vless/);
    assert.match(clash, /type: hysteria2/);

    const sb = JSON.parse(buildSingBoxJson(items));
    assert.ok(sb.outbounds.some((o) => o.type === 'vless'));
    assert.ok(sb.outbounds.some((o) => o.type === 'hysteria2'));

    const sub = await ps2.createSubscription({ name: 'Alice', expiresAt: '2027-01-01' });
    const html = renderSubscriptionPage({ sub, items, subUrl: `https://panel.example.com/sub/${sub.token}`, siteTitle: 'Eleganza' });
    assert.match(html, /Alice/);
    assert.match(html, /<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    assert.match(html, /\/sub-page\.js/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('renderQrSvg generates valid SVG for long VLESS REALITY link', () => {
  const link = 'vless://12345678-1234-1234-1234-1234567890ab@203.0.113.10:443?encryption=none&type=tcp&security=reality&sni=www.microsoft.com&fp=chrome&pbk=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA&sid=1a2b3c4d&flow=xtls-rprx-vision#HK-Node';
  const svg = renderQrSvg(link, { size: 220 });
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.match(svg, /<path d="M/);
});

test('Relay + Landing node generates dokodemo-door on relay and routes client links to relay entry', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'eleganza-relay-'));
  try {
    const ps = new ProxyStore({ dataDir: dir });
    await ps.load();

    // Same server as relay and landing must be rejected
    await assert.rejects(
      () => ps.createNode({ targetId: 'jp-1', relayTargetId: 'jp-1', name: 'Bad', protocol: 'vless', port: 443 }),
      /不能是同一台服务器/,
    );

    const relayed = await ps.createNode({
      targetId: 'jp-1',
      relayTargetId: 'sz-1',
      relayPort: 10443,
      relayHost: 'sz.example.com',
      name: 'SZ->JP-VLESS',
      protocol: 'vless',
      port: 443,
      security: 'reality',
      sni: 'www.microsoft.com',
    });
    assert.equal(relayed.relayTargetId, 'sz-1');
    assert.equal(relayed.relayPort, 10443);

    const resolveLandingHost = (node) => (node.targetId === 'jp-1' ? '203.0.113.99' : '127.0.0.1');
    const relayManifest = buildAgentManifest(ps, 'sz-1', resolveLandingHost);
    assert.match(relayManifest, /XRAY_ENABLED=1/);
    const b64 = /^XRAY_CONFIG_B64=(.+)$/m.exec(relayManifest)[1];
    const relayXray = JSON.parse(Buffer.from(b64, 'base64').toString('utf8'));
    assert.equal(relayXray.inbounds.length, 1);
    assert.equal(relayXray.inbounds[0].protocol, 'dokodemo-door');
    assert.equal(relayXray.inbounds[0].port, 10443);
    assert.equal(relayXray.inbounds[0].settings.address, '203.0.113.99');
    assert.equal(relayXray.inbounds[0].settings.port, 443);

    // Client share link, Clash, sing-box must point to relay entry sz.example.com:10443
    const link = buildShareLink(relayed, 'sz.example.com', 10443);
    assert.match(link, /@sz\.example\.com:10443\?/);

    const items = [{ node: relayed, host: 'sz.example.com', port: 10443, link, server: { name: 'JP', status: 'online' }, relayServer: { name: 'SZ', status: 'online' } }];
    const clash = buildClashYaml(items, 'RelaySub');
    assert.match(clash, /server: "sz\.example\.com"/);
    assert.match(clash, /port: 10443/);

    const sb = JSON.parse(buildSingBoxJson(items));
    const vlessOut = sb.outbounds.find((o) => o.type === 'vless');
    assert.equal(vlessOut.server, 'sz.example.com');
    assert.equal(vlessOut.server_port, 10443);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
