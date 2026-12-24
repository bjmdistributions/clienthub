#!/usr/bin/env node
/**
 * Playbook 8: Pre-Release E2E QA Sentinel for Ecliptr + NOCA Controllers.
 *
 * Zero-dependency Node 22 ESM script.
 *
 * Usage:
 *   node scripts/ecliptr-noca-qa-sentinel.mjs --smoke-url https://ecliptr.app
 *   node scripts/ecliptr-noca-qa-sentinel.mjs --smoke-url https://ecliptr.app --with-noca
 *   node scripts/ecliptr-noca-qa-sentinel.mjs --dry-run
 *   node scripts/ecliptr-noca-qa-sentinel.mjs --self-test
 */

import { Buffer } from 'node:buffer';
import * as console from 'node:console';
import http from 'node:http';
import https from 'node:https';
import { resolve } from 'node:path';
import process from 'node:process';
import { URL, fileURLToPath } from 'node:url';

const PROTECTED_AGENT_ENDPOINTS = [
  { method: 'GET', path: '/api/agent/pulse', id: 'auth_pulse' },
  { method: 'GET', path: '/api/agent/skills', id: 'auth_skills' },
  { method: 'GET', path: '/api/agent/tasks', id: 'auth_tasks' },
  { method: 'POST', path: '/api/agent/pump/claim', id: 'auth_pump_claim' },
];

// Guideline 3.1.1 purchase-surface phrases (matches ecliptr-mobile/scripts/check-bundle.mjs).
const GUIDELINE_311_PATTERNS = [
  { name: 'price_39', re: /\$\s?39(?!\d)/gi },
  { name: 'price_99', re: /\$\s?99(?!\d)/gi },
  { name: 'pricing_route', re: /\/pricing(?![A-Za-z0-9_-])/gi },
  { name: 'upgrade_in_app', re: /upgrade in-app/gi },
  { name: 'paid_plans', re: /paid plans/gi },
  { name: 'coming_soon', re: /coming soon/gi },
];

// Stripped automatically by ecliptr-mobile/scripts/sync-web.mjs mutation 5 for iOS builds.
const IOS_MUTATION_5_LITERAL =
  /'<(div|p) class="[^"']*">Paid plans with more storage and seats are coming soon\.<\/\1>'/g;

// Regex lookbehind (?<= or (?<! breaks older Safari / WKWebView builds.
const LOOKBEHIND_RE = /\(\?<[=!]/g;
const ANY_LOOKBEHIND_PREFIX_RE = /\(\?</g;

export function isLoopbackUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const h = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    return h === '127.0.0.1' || h === 'localhost' || h === '::1';
  } catch {
    return false;
  }
}

export function httpRequest(rawUrl, options = {}) {
  const {
    method = 'GET',
    headers = {},
    body = null,
    timeoutMs = 12000,
    allowSelfSignedLoopback = false,
  } = options;

  return new Promise((resolveReq, rejectReq) => {
    const u = new URL(rawUrl);
    const isHttps = u.protocol === 'https:';
    const transport = isHttps ? https : http;
    const loopback = isLoopbackUrl(rawUrl);
    if (allowSelfSignedLoopback && !loopback) {
      rejectReq(new Error(`Refusing self-signed TLS bypass for non-loopback URL: ${rawUrl}`));
      return;
    }

    let payload = null;
    const reqHeaders = {
      'user-agent': 'Ecliptr-NOCA-QA-Sentinel/1.0',
      ...headers,
    };
    if (body !== null && body !== undefined) {
      payload = typeof body === 'string' ? body : JSON.stringify(body);
      if (!reqHeaders['content-type']) {
        reqHeaders['content-type'] = 'application/json';
      }
      reqHeaders['content-length'] = Buffer.byteLength(payload);
    }

    const reqOpts = {
      method,
      hostname: u.hostname,
      port: u.port || (isHttps ? 443 : 80),
      path: `${u.pathname}${u.search}`,
      headers: reqHeaders,
      timeout: timeoutMs,
    };
    if (isHttps && allowSelfSignedLoopback && loopback) {
      reqOpts.rejectUnauthorized = false;
    }

    const req = transport.request(reqOpts, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        resolveReq({
          status: res.statusCode || 0,
          headers: res.headers,
          text: Buffer.concat(chunks).toString('utf8'),
        });
      });
    });

    req.on('timeout', () => {
      req.destroy(new Error(`Request timed out after ${timeoutMs}ms: ${method} ${rawUrl}`));
    });
    req.on('error', rejectReq);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

export function extractAppBundles(html) {
  const scripts = [];
  const styles = [];
  for (const m of html.matchAll(/<script[^>]+src=["']([^"']+)["']/gi)) {
    scripts.push(m[1]);
  }
  for (const m of html.matchAll(/<link[^>]+rel=["']stylesheet["'][^>]+href=["']([^"']+)["']/gi)) {
    styles.push(m[1]);
  }
  for (const m of html.matchAll(/<link[^>]+href=["']([^"']+)["'][^>]+rel=["']stylesheet["']/gi)) {
    if (!styles.includes(m[1])) styles.push(m[1]);
  }
  const hasCacheBustedAppJs = scripts.some((s) => /(?:^|\/)app\.js\?v=[A-Za-z0-9._-]+/.test(s));
  const hasCacheBustedStyleCss = styles.some((s) => /(?:^|\/)style\.css\?v=[A-Za-z0-9._-]+/.test(s));
  return { scripts, styles, hasCacheBustedAppJs, hasCacheBustedStyleCss };
}

export function scanBundleContent(name, text, options = {}) {
  const { allowIosMutation5Literal = true } = options;
  const lookbehindHits = [];
  for (const m of text.matchAll(ANY_LOOKBEHIND_PREFIX_RE)) {
    const line = text.slice(0, m.index).split('\n').length;
    lookbehindHits.push(`${name}:${line} (${text.slice(m.index, m.index + 16)})`);
  }
  for (const m of text.matchAll(LOOKBEHIND_RE)) {
    const line = text.slice(0, m.index).split('\n').length;
    const entry = `${name}:${line} (${text.slice(m.index, m.index + 16)})`;
    if (!lookbehindHits.includes(entry)) lookbehindHits.push(entry);
  }

  let sanitized = text;
  let strippedIosMutation5Count = 0;
  if (allowIosMutation5Literal) {
    const matches = text.match(IOS_MUTATION_5_LITERAL);
    strippedIosMutation5Count = matches ? matches.length : 0;
    sanitized = text.replace(IOS_MUTATION_5_LITERAL, "''");
  }

  const bannedHits = [];
  for (const pat of GUIDELINE_311_PATTERNS) {
    for (const m of sanitized.matchAll(pat.re)) {
      const line = sanitized.slice(0, m.index).split('\n').length;
      bannedHits.push(`${name}:${line} [${pat.name}: ${m[0]}]`);
    }
  }

  return {
    lookbehindHits,
    bannedHits,
    strippedIosMutation5Count,
  };
}

export function verifyEvidenceGatedReport(report) {
  const errors = [];
  const obsIds = new Set((report.observations || []).map((o) => o.id));
  for (const req of report.requirements || []) {
    if (req.status === 'passed') {
      if (!Array.isArray(req.observation_ids) || req.observation_ids.length === 0) {
        errors.push(`Requirement '${req.id}' marked passed without citing an observation_id.`);
      } else {
        for (const oid of req.observation_ids) {
          if (!obsIds.has(oid)) {
            errors.push(`Requirement '${req.id}' cites unknown observation_id '${oid}'.`);
          }
        }
      }
    }
  }
  return {
    valid: errors.length === 0,
    errors,
  };
}

async function runNocaControllerChecks({
  smokeUrl,
  browserUrl,
  computerUrl,
  bearerToken,
  recordObs,
  recordReq,
}) {
  if (!isLoopbackUrl(browserUrl)) {
    throw new Error(`NOCA_BROWSER_URL must be loopback (127.0.0.1/localhost), got: ${browserUrl}`);
  }
  if (!isLoopbackUrl(computerUrl)) {
    throw new Error(`NOCA_COMPUTER_URL must be loopback (127.0.0.1/localhost), got: ${computerUrl}`);
  }

  const authHeaders = bearerToken ? { authorization: `Bearer ${bearerToken}` } : {};
  const callBrowser = (path, body) =>
    httpRequest(`${browserUrl.replace(/\/$/, '')}${path}`, {
      method: 'POST',
      headers: authHeaders,
      body,
      allowSelfSignedLoopback: true,
    });

  const callComputer = (path) =>
    httpRequest(`${computerUrl.replace(/\/$/, '')}${path}`, {
      method: 'GET',
      headers: authHeaders,
      allowSelfSignedLoopback: true,
    });

  const appTargetUrl = `${smokeUrl.replace(/\/$/, '')}/app`;
  const viewports = [
    { name: 'desktop', width: 1440, height: 900, reqId: 'noca_desktop_no_overflow' },
    { name: 'mobile', width: 390, height: 844, reqId: 'noca_mobile_no_overflow' },
  ];

  const initRes = await callBrowser('/session/initiate', {});
  if (initRes.status < 200 || initRes.status >= 300) {
    throw new Error(`NOCA Browser /session/initiate failed with HTTP ${initRes.status}`);
  }
  const initJson = JSON.parse(initRes.text || '{}');
  const sessionId = initJson.session_id || initJson.id || 'session-1';

  try {
    for (const vp of viewports) {
      const navRes = await callBrowser('/navigation/go-to-url', {
        session_id: sessionId,
        url: appTargetUrl,
        viewport: { width: vp.width, height: vp.height },
      });
      if (navRes.status < 200 || navRes.status >= 300) {
        recordReq(vp.reqId, `NOCA ${vp.name} (${vp.width}x${vp.height}) navigation`, 'failed', [], `HTTP ${navRes.status}`);
        continue;
      }
      const stateRes = await callBrowser('/state/get-current-state', {
        session_id: sessionId,
        viewport: { width: vp.width, height: vp.height },
      });
      const stateJson = JSON.parse(stateRes.text || '{}');
      const shotRes = await callBrowser('/screenshot', { session_id: sessionId }).catch(() => null);
      const shotJson = shotRes && shotRes.text ? JSON.parse(shotRes.text || '{}') : {};

      const scrollWidth = Number(stateJson.scrollWidth ?? stateJson.scroll_width ?? vp.width);
      const innerWidth = Number(stateJson.innerWidth ?? stateJson.inner_width ?? vp.width);
      const overflowOk = Number.isFinite(scrollWidth) && Number.isFinite(innerWidth) && scrollWidth <= innerWidth;

      const obsId = stateJson.observation_id || `obs-noca-${vp.name}-${vp.width}x${vp.height}`;
      recordObs({
        id: obsId,
        kind: `noca_browser_${vp.name}`,
        target: appTargetUrl,
        viewport: `${vp.width}x${vp.height}`,
        scrollWidth,
        innerWidth,
        has_screenshot: Boolean(shotJson.image || shotJson.screenshot || shotJson.path || shotRes?.status === 200),
      });

      recordReq(
        vp.reqId,
        `NOCA ${vp.name} (${vp.width}x${vp.height}) zero horizontal overflow (scrollWidth <= innerWidth)`,
        overflowOk ? 'passed' : 'failed',
        [obsId],
        `scrollWidth=${scrollWidth}, innerWidth=${innerWidth}`
      );
    }
  } finally {
    await callBrowser('/session/cleanup', { session_id: sessionId }).catch(() => {});
  }

  // Probe Computer Controller snapshot + accessibility tree when attached.
  try {
    const cShot = await callComputer('/screenshot');
    const cAcc = await callComputer('/accessibility/snapshot');
    const accJson = JSON.parse(cAcc.text || '{}');
    const compObsId = accJson.observation_id || 'obs-noca-computer-snapshot';
    const ok = cShot.status >= 200 && cShot.status < 300 && cAcc.status >= 200 && cAcc.status < 300;
    recordObs({
      id: compObsId,
      kind: 'noca_computer_controller',
      target: computerUrl,
      screenshot_status: cShot.status,
      accessibility_status: cAcc.status,
    });
    recordReq(
      'noca_computer_observation',
      'NOCA Computer Controller screenshot & accessibility snapshot captured',
      ok ? 'passed' : 'failed',
      [compObsId],
      `screenshot=${cShot.status}, accessibility=${cAcc.status}`
    );
  } catch (err) {
    const errObsId = 'obs-noca-computer-error';
    recordObs({ id: errObsId, kind: 'noca_computer_controller_error', error: String(err.message || err) });
    recordReq(
      'noca_computer_observation',
      'NOCA Computer Controller screenshot & accessibility snapshot captured',
      'failed',
      [errObsId],
      String(err.message || err)
    );
  }
}

export async function runSentinel(opts = {}) {
  const smokeUrl = (opts.smokeUrl || 'https://ecliptr.app').replace(/\/$/, '');
  const withNoca = Boolean(opts.withNoca);
  const browserUrl = opts.browserUrl || process.env.NOCA_BROWSER_URL || 'https://127.0.0.1:8001';
  const computerUrl = opts.computerUrl || process.env.NOCA_COMPUTER_URL || 'https://127.0.0.1:8000';
  const bearerToken = opts.bearerToken ?? process.env.NOCA_BEARER_TOKEN ?? '';

  const observations = [];
  const requirements = [];
  const recordObs = (obs) => {
    observations.push({ recorded_at: new Date().toISOString(), ...obs });
  };
  const recordReq = (id, title, status, observation_ids, detail) => {
    requirements.push({ id, title, status, observation_ids, detail });
  };

  // 1. /api/health -> 200
  try {
    const health = await httpRequest(`${smokeUrl}/api/health`);
    const obsId = 'obs-api-health';
    recordObs({
      id: obsId,
      kind: 'http_check',
      url: `${smokeUrl}/api/health`,
      status: health.status,
    });
    recordReq(
      'api_health_200',
      '/api/health returns HTTP 200',
      health.status === 200 ? 'passed' : 'failed',
      [obsId],
      `HTTP ${health.status}`
    );
  } catch (err) {
    const obsId = 'obs-api-health-err';
    recordObs({ id: obsId, kind: 'http_error', url: `${smokeUrl}/api/health`, error: String(err.message || err) });
    recordReq('api_health_200', '/api/health returns HTTP 200', 'failed', [obsId], String(err.message || err));
  }

  // 2. Protected /api/agent/* endpoints enforce 401 unauthenticated
  for (const ep of PROTECTED_AGENT_ENDPOINTS) {
    const url = `${smokeUrl}${ep.path}`;
    try {
      const res = await httpRequest(url, {
        method: ep.method,
        body: ep.method === 'POST' ? {} : null,
      });
      const obsId = `obs-${ep.id}`;
      recordObs({
        id: obsId,
        kind: 'auth_gate_check',
        method: ep.method,
        url,
        status: res.status,
      });
      recordReq(
        ep.id,
        `${ep.method} ${ep.path} enforces HTTP 401 unauthenticated`,
        res.status === 401 ? 'passed' : 'failed',
        [obsId],
        `HTTP ${res.status}`
      );
    } catch (err) {
      const obsId = `obs-${ep.id}-err`;
      recordObs({ id: obsId, kind: 'auth_gate_error', url, error: String(err.message || err) });
      recordReq(ep.id, `${ep.method} ${ep.path} enforces HTTP 401 unauthenticated`, 'failed', [obsId], String(err.message || err));
    }
  }

  // 3. /app serves cache-busted JS/CSS bundles with zero regex lookbehinds (?<) and zero Guideline 3.1.1 phrases
  try {
    const appRes = await httpRequest(`${smokeUrl}/app`);
    const appObsId = 'obs-app-html';
    const bundles = extractAppBundles(appRes.text || '');
    recordObs({
      id: appObsId,
      kind: 'html_bundle_discovery',
      url: `${smokeUrl}/app`,
      status: appRes.status,
      scripts: bundles.scripts,
      styles: bundles.styles,
      hasCacheBustedAppJs: bundles.hasCacheBustedAppJs,
      hasCacheBustedStyleCss: bundles.hasCacheBustedStyleCss,
    });

    const bundleReady = appRes.status === 200 && bundles.hasCacheBustedAppJs && bundles.hasCacheBustedStyleCss;
    recordReq(
      'app_cache_busted_bundles',
      '/app serves HTTP 200 with cache-busted app.js?v= and style.css?v= bundles',
      bundleReady ? 'passed' : 'failed',
      [appObsId],
      `status=${appRes.status}, scripts=${bundles.scripts.length}, styles=${bundles.styles.length}`
    );

    const localAssets = [...bundles.scripts, ...bundles.styles].filter((s) => !/^https?:\/\//i.test(s) || s.startsWith(smokeUrl));
    const lookbehindViolations = [];
    const bannedViolations = [];
    const assetObsIds = [appObsId];
    let strippedNoteCount = 0;

    for (const asset of localAssets) {
      const resolvedUrl = new URL(asset, `${smokeUrl}/`).toString();
      const assetRes = await httpRequest(resolvedUrl);
      const safeName = asset.replace(/[^A-Za-z0-9._-]+/g, '_');
      const assetObsId = `obs-asset-${safeName}`;
      assetObsIds.push(assetObsId);

      if (assetRes.status !== 200 || !assetRes.text.trim()) {
        recordObs({ id: assetObsId, kind: 'asset_fetch', url: resolvedUrl, status: assetRes.status, bytes: assetRes.text.length });
        lookbehindViolations.push(`${asset}: HTTP ${assetRes.status}`);
        continue;
      }

      const scan = scanBundleContent(asset, assetRes.text, { allowIosMutation5Literal: !opts.strict311 });
      strippedNoteCount += scan.strippedIosMutation5Count;
      lookbehindViolations.push(...scan.lookbehindHits);
      bannedViolations.push(...scan.bannedHits);

      recordObs({
        id: assetObsId,
        kind: 'asset_scan',
        url: resolvedUrl,
        status: assetRes.status,
        bytes: Buffer.byteLength(assetRes.text, 'utf8'),
        lookbehind_hits: scan.lookbehindHits.length,
        guideline_311_hits: scan.bannedHits.length,
        ios_stripped_footer_hits: scan.strippedIosMutation5Count,
      });
    }

    recordReq(
      'bundle_no_lookbehind',
      'Served JS/CSS bundles contain zero regex lookbehinds (?<)',
      assetObsIds.length > 1 && lookbehindViolations.length === 0 ? 'passed' : 'failed',
      assetObsIds,
      lookbehindViolations.length === 0 ? '0 lookbehind hits' : lookbehindViolations.slice(0, 5).join('; ')
    );

    recordReq(
      'bundle_no_guideline_311',
      'Served JS/CSS bundles contain zero Guideline 3.1.1 banned phrases',
      assetObsIds.length > 1 && bannedViolations.length === 0 ? 'passed' : 'failed',
      assetObsIds,
      bannedViolations.length === 0
        ? `0 banned phrase hits (ios-stripped footer literal: ${strippedNoteCount})`
        : bannedViolations.slice(0, 5).join('; ')
    );
  } catch (err) {
    const obsId = 'obs-app-bundle-err';
    recordObs({ id: obsId, kind: 'app_bundle_error', error: String(err.message || err) });
    recordReq('app_cache_busted_bundles', '/app serves HTTP 200 with cache-busted bundles', 'failed', [obsId], String(err.message || err));
    recordReq('bundle_no_lookbehind', 'Served JS/CSS bundles contain zero regex lookbehinds (?<)', 'failed', [obsId], String(err.message || err));
    recordReq('bundle_no_guideline_311', 'Served JS/CSS bundles contain zero Guideline 3.1.1 banned phrases', 'failed', [obsId], String(err.message || err));
  }

  // 4. Optional NOCA Browser & Computer controller observation checks
  if (withNoca) {
    try {
      await runNocaControllerChecks({
        smokeUrl,
        browserUrl,
        computerUrl,
        bearerToken,
        recordObs,
        recordReq,
      });
    } catch (err) {
      const obsId = 'obs-noca-err';
      recordObs({ id: obsId, kind: 'noca_error', error: String(err.message || err) });
      recordReq('noca_desktop_no_overflow', 'NOCA desktop observation', 'failed', [obsId], String(err.message || err));
      recordReq('noca_mobile_no_overflow', 'NOCA mobile (390x844) observation', 'failed', [obsId], String(err.message || err));
    }
  } else {
    recordReq(
      'noca_desktop_no_overflow',
      'NOCA desktop (1440x900) zero horizontal overflow',
      'skipped',
      [],
      'Pass --with-noca when NOCA Browser/Computer controllers are attached'
    );
    recordReq(
      'noca_mobile_no_overflow',
      'NOCA mobile (390x844) zero horizontal overflow',
      'skipped',
      [],
      'Pass --with-noca when NOCA Browser/Computer controllers are attached'
    );
  }

  const failed = requirements.filter((r) => r.status === 'failed');
  const report = {
    playbook: 'Playbook 8: Pre-Release E2E QA Sentinel',
    smoke_url: smokeUrl,
    with_noca: withNoca,
    generated_at: new Date().toISOString(),
    passed: failed.length === 0,
    summary: {
      total: requirements.length,
      passed: requirements.filter((r) => r.status === 'passed').length,
      failed: failed.length,
      skipped: requirements.filter((r) => r.status === 'skipped').length,
      observations: observations.length,
    },
    requirements,
    observations,
  };

  const gate = verifyEvidenceGatedReport(report);
  report.evidence_gate = gate;
  if (!gate.valid) {
    report.passed = false;
  }
  return report;
}

async function runSelfTest() {
  // Negative unit checks on bundle scanner & evidence gate
  const badLookbehind = scanBundleContent('bad.js', 'const re = /(?<=foo)bar/;');
  if (badLookbehind.lookbehindHits.length === 0) {
    throw new Error('Self-test failed: regex lookbehind (?<=foo) was not detected');
  }
  const bad311 = scanBundleContent('bad311.js', 'const msg = "Upgrade for $39/mo at /pricing — coming soon!";');
  if (bad311.bannedHits.length < 3) {
    throw new Error(`Self-test failed: expected >=3 Guideline 3.1.1 hits, got ${bad311.bannedHits.length}`);
  }
  const webFooterOnly = scanBundleContent(
    'app.js',
    "const s = '<p class=\"st-foot\">Paid plans with more storage and seats are coming soon.</p>';",
    { allowIosMutation5Literal: true }
  );
  if (webFooterOnly.bannedHits.length !== 0) {
    throw new Error('Self-test failed: known iOS-stripped footer literal should be allowed in web mode');
  }
  const invalidGate = verifyEvidenceGatedReport({
    observations: [{ id: 'obs-1' }],
    requirements: [{ id: 'r1', status: 'passed', observation_ids: [] }],
  });
  if (invalidGate.valid) {
    throw new Error('Self-test failed: evidence gate allowed a passed requirement without observation_id');
  }

  // Ephemeral local mock servers for smoke + NOCA Browser + NOCA Computer
  let overflowWidth = 390;
  const mockApp = http.createServer((req, res) => {
    const p = req.url.split('?')[0];
    if (p === '/api/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    } else if (p.startsWith('/api/agent/')) {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end('{"error":"Unauthorized"}');
    } else if (p === '/app') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<!doctype html><html><head><link rel="stylesheet" href="style.css?v=999"></head><body><script src="app.js?v=999"></script></body></html>');
    } else if (p === '/app.js') {
      res.writeHead(200, { 'content-type': 'application/javascript' });
      res.end('const ok = true; const priceRange = "$1 - $999";');
    } else if (p === '/style.css') {
      res.writeHead(200, { 'content-type': 'text/css' });
      res.end('body { margin: 0; }');
    } else {
      res.writeHead(404);
      res.end('not found');
    }
  });

  const mockBrowser = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
      const p = req.url.split('?')[0];
      res.writeHead(200, { 'content-type': 'application/json' });
      if (p === '/session/initiate') {
        res.end(JSON.stringify({ session_id: 'mock-sess-1' }));
      } else if (p === '/navigation/go-to-url') {
        res.end(JSON.stringify({ ok: true }));
      } else if (p === '/state/get-current-state') {
        const w = body.viewport?.width || 1440;
        const sw = w === 390 ? overflowWidth : w;
        res.end(JSON.stringify({
          observation_id: `obs-mock-${w}`,
          title: 'Ecliptr',
          innerWidth: w,
          scrollWidth: sw,
        }));
      } else if (p === '/screenshot') {
        res.end(JSON.stringify({ ok: true, image: 'base64-stub' }));
      } else if (p === '/session/cleanup') {
        res.end(JSON.stringify({ ok: true }));
      } else {
        res.end('{}');
      }
    });
  });

  const mockComputer = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    if (req.url === '/screenshot') {
      res.end(JSON.stringify({ ok: true }));
    } else if (req.url === '/accessibility/snapshot') {
      res.end(JSON.stringify({ observation_id: 'obs-mock-computer-1', tree: [] }));
    } else {
      res.end('{}');
    }
  });

  await new Promise((r) => mockApp.listen(0, '127.0.0.1', r));
  await new Promise((r) => mockBrowser.listen(0, '127.0.0.1', r));
  await new Promise((r) => mockComputer.listen(0, '127.0.0.1', r));

  try {
    const appPort = mockApp.address().port;
    const browserPort = mockBrowser.address().port;
    const computerPort = mockComputer.address().port;

    const passReport = await runSentinel({
      smokeUrl: `http://127.0.0.1:${appPort}`,
      withNoca: true,
      browserUrl: `http://127.0.0.1:${browserPort}`,
      computerUrl: `http://127.0.0.1:${computerPort}`,
    });
    if (!passReport.passed || !passReport.evidence_gate.valid) {
      throw new Error(`Self-test expected PASS report, got: ${JSON.stringify(passReport, null, 2)}`);
    }

    // Verify horizontal overflow failure detection at 390x844
    overflowWidth = 432;
    const failReport = await runSentinel({
      smokeUrl: `http://127.0.0.1:${appPort}`,
      withNoca: true,
      browserUrl: `http://127.0.0.1:${browserPort}`,
      computerUrl: `http://127.0.0.1:${computerPort}`,
    });
    const mobReq = failReport.requirements.find((r) => r.id === 'noca_mobile_no_overflow');
    if (failReport.passed || mobReq?.status !== 'failed') {
      throw new Error('Self-test expected mobile overflow failure when scrollWidth=432 > innerWidth=390');
    }

    return passReport;
  } finally {
    mockApp.close();
    mockBrowser.close();
    mockComputer.close();
  }
}

function parseCliArgs(argv) {
  const args = {
    smokeUrl: 'https://ecliptr.app',
    withNoca: false,
    dryRun: false,
    selfTest: false,
    strict311: false,
    browserUrl: process.env.NOCA_BROWSER_URL || 'https://127.0.0.1:8001',
    computerUrl: process.env.NOCA_COMPUTER_URL || 'https://127.0.0.1:8000',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--smoke-url' && argv[i + 1]) {
      args.smokeUrl = argv[++i];
    } else if (a === '--browser-url' && argv[i + 1]) {
      args.browserUrl = argv[++i];
    } else if (a === '--computer-url' && argv[i + 1]) {
      args.computerUrl = argv[++i];
    } else if (a === '--with-noca') {
      args.withNoca = true;
    } else if (a === '--dry-run') {
      args.dryRun = true;
    } else if (a === '--self-test') {
      args.selfTest = true;
    } else if (a === '--strict-311') {
      args.strict311 = true;
    }
  }
  return args;
}

const isEntrypoint =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.selfTest) {
    runSelfTest()
      .then((report) => {
        console.log(JSON.stringify({ self_test: 'passed', sample_report: report }, null, 2));
        process.exit(0);
      })
      .catch((err) => {
        console.error(JSON.stringify({ self_test: 'failed', error: String(err.stack || err) }, null, 2));
        process.exit(1);
      });
  } else if (args.dryRun) {
    console.log(
      JSON.stringify(
        {
          dry_run: true,
          playbook: 'Playbook 8: Pre-Release E2E QA Sentinel',
          smoke_url: args.smokeUrl,
          with_noca: args.withNoca,
          browser_url: args.browserUrl,
          computer_url: args.computerUrl,
          planned_checks: [
            'GET /api/health == 200',
            ...PROTECTED_AGENT_ENDPOINTS.map((e) => `${e.method} ${e.path} == 401 (unauthenticated)`),
            'GET /app -> cache-busted app.js?v= & style.css?v=, 0 regex lookbehinds (?<), 0 Guideline 3.1.1 banned phrases',
            ...(args.withNoca
              ? ['NOCA Browser 1440x900 & 390x844 scrollWidth <= innerWidth', 'NOCA Computer screenshot & accessibility snapshot']
              : []),
          ],
          evidence_gated: true,
        },
        null,
        2
      )
    );
    process.exit(0);
  } else {
    runSentinel(args)
      .then((report) => {
        console.log(JSON.stringify(report, null, 2));
        process.exit(report.passed ? 0 : 1);
      })
      .catch((err) => {
        console.error(JSON.stringify({ passed: false, error: String(err.stack || err) }, null, 2));
        process.exit(1);
      });
  }
}
