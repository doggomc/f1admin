#!/usr/bin/env node
'use strict';

/* Audience totals checks. The module is exercised on its own (summary parsing,
   agent classes, the visitor estimate, reconnect de-duplication, the per-address
   cap, day rollover, storage round trip), then through a real server: page opens
   ride on the live-update stream, the totals survive a restart, and nothing
   stored contains an address. */
const assert = require('assert');
const { spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const root = path.resolve(__dirname, '..');
const origin = 'https://freef1.netlify.app';
const { createAudience, classifyAgent, parseSummary, hllCount, dayKey, HLL_REGISTERS } = require('../analytics');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const checks = [];
const check = (label, pass, detail = '') => checks.push({ label, pass: Boolean(pass), detail });
const summary = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

function memoryStore() {
  const days = new Map();
  return { name: 'memory', days, async load(day) { return days.get(day) || null; }, async save(day, value) { days.set(day, JSON.parse(JSON.stringify(value))); } };
}

function startMockCounter() {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ days: [{ day: '2026-12-05', views: 3, seconds: 120, events: [['chip:BinTV|Sky Sports F1', 2]] }] }));
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise(done => server.close(done))
  })));
}

function startServer({ port, dataDir, counterUrl }) {
  const child = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      NODE_ENV: 'test',
      SITE_URL: origin,
      ADMIN_USER: 'audience-admin',
      ADMIN_PASS: 'audience-password-1234',
      ADMIN_SECRET: 'audience-test-secret',
      ADMIN_IP_ALLOWLIST: '',
      DATA_DIR: dataDir,
      UPSTASH_REDIS_REST_URL: '',
      UPSTASH_REDIS_REST_TOKEN: '',
      KV_REST_API_URL: '',
      KV_REST_API_TOKEN: '',
      ALLOWED_ORIGIN: origin,
      VIEWER_COUNTER_ORIGIN: counterUrl,
      RENDER_SERVICE_NAME: 'audience-check',
      DISCORD_BOT_TOKEN: '',
      DISCORD_GUILD_ID: '',
      DISCORD_OWNER_ID: '',
      DISCORD_TICKETS_ENABLED: 'false'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk.toString(); });
  child.stderr.on('data', chunk => { output += chunk.toString(); });
  const base = `http://127.0.0.1:${port}`;
  return {
    base,
    output: () => output,
    async waitForServer() {
      const deadline = Date.now() + 10000;
      while (Date.now() < deadline) {
        try { const response = await fetch(`${base}/healthz`); if (response.ok) return; } catch (_) {}
        await wait(100);
      }
      throw new Error(`Server did not start.\n${output}`);
    },
    stop() {
      return new Promise(done => {
        child.once('exit', () => done());
        child.kill('SIGTERM');
        setTimeout(() => child.kill('SIGKILL'), 3000).unref();
      });
    }
  };
}

/** The live-update stream never ends; the first bytes are enough. */
async function openStream(base, query, headers = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 400);
  try { await fetch(`${base}/api/site/updates${query}`, { headers: { Origin: origin, ...headers }, signal: controller.signal }); }
  catch (_) { /* aborted on purpose */ }
  finally { clearTimeout(timer); }
  await wait(60);
}

async function unitChecks() {
  // ── the page's summary ──
  const good = parseSummary(summary({ v: 1, p: 'cockpit', s: 'mobile', l: 'en' }));
  check('a valid summary yields page, screen and language', good && good.page === 'cockpit' && good.screen === 'mobile' && good.language === 'en', JSON.stringify(good));
  check('unknown fields and classes are dropped, not stored', JSON.stringify(parseSummary(summary({ v: 1, p: '../../etc/passwd', r: 'https://evil.example', s: 'tv', l: 'english', x: 1 }))) === '{}');
  check('a malformed or oversized summary is rejected', parseSummary('%%%') === null && parseSummary('a'.repeat(301)) === null && parseSummary(['a', 'b']) === null && parseSummary(summary({ v: 2, p: 'cockpit' })) === null && parseSummary('') === null);

  // ── user agents ──
  const mobile = classifyAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1');
  const tablet = classifyAgent('Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/604.1');
  const desktop = classifyAgent(CHROME);
  check('devices are classified from the user agent', mobile.device === 'mobile' && mobile.browser === 'Safari' && tablet.device === 'tablet' && desktop.device === 'desktop' && desktop.browser === 'Chrome' && !desktop.bot);
  check('crawlers are recognised', classifyAgent('Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)').bot && classifyAgent('curl/8.4.0').bot && !classifyAgent(CHROME).bot);

  // ── counts ──
  let clock = Date.UTC(2026, 11, 5, 12, 0, 0);
  const store = memoryStore();
  const audience = createAudience({ instance: 'unit', secret: 's', store, now: () => clock });
  const open = (address, extra = {}) => audience.recordPageOpen({ address, country: 'ZA', agent: CHROME, summary: summary({ v: 1, p: 'cockpit', s: 'desktop', l: 'en' }), ...extra });
  open('1.1.1.1');
  open('1.1.1.1');
  open('1.1.1.2');
  audience.recordPageOpen({ address: '1.1.1.3', country: 'GB', agent: 'Googlebot/2.1', summary: summary({ v: 1, p: 'cockpit' }) });
  let snap = await audience.snapshot(1);
  let day = snap.days[0];
  check('two addresses are two page opens, a reconnect is not a third', day.opens === 2 && day.visitors === 2, JSON.stringify({ opens: day.opens, visitors: day.visitors }));
  check('a crawler is counted apart from people', day.bots === 1 && day.visitors === 2, JSON.stringify(day.bots));
  check('country, device, browser, page, screen and language are counted', day.countries[0][0] === 'ZA' && day.devices[0][0] === 'desktop' && day.browsers[0][0] === 'Chrome' && day.pages[0][0] === 'cockpit' && day.screens[0][0] === 'desktop' && day.languages[0][0] === 'en', JSON.stringify(day));
  const unnamed = createAudience({ instance: 'u', secret: 's', store: memoryStore(), now: () => clock });
  unnamed.recordPageOpen({ address: '9.9.9.8', country: 'ZA', agent: CHROME });
  check('a page that sends no summary is counted as unknown', (await unnamed.snapshot(1)).days[0].pages[0][0] === 'unknown');

  const unknown = createAudience({ instance: 'u', secret: 's', store: memoryStore(), now: () => clock });
  unknown.recordPageOpen({ address: '9.9.9.9', country: '', agent: CHROME });
  check('an unknown country becomes XX', (await unknown.snapshot(1)).days[0].countries[0][0] === 'XX');

  clock += 11 * 60 * 1000;
  open('1.1.1.1');
  snap = await audience.snapshot(1);
  check('the same address eleven minutes later is a new page open, still one visitor', snap.days[0].opens === 3 && snap.days[0].visitors === 2, JSON.stringify(snap.days[0]));

  audience.recordCockpitPoll({ address: '1.1.1.1' });
  audience.recordCockpitPoll({ address: '1.1.1.1' });
  audience.recordPlayerLoad({ address: '1.1.1.2', route: 'ppv' });
  audience.recordPlayerLoad({ address: '1.1.1.2', route: 'not a route name that is allowed because it is far too long to be one' });
  snap = await audience.snapshot(1);
  check('cockpit polls and player loads are counted without double counting', snap.days[0].cockpitVisitors === 2 && snap.days[0].playerLoads.length === 1 && snap.days[0].playerLoads[0][0] === 'ppv', JSON.stringify(snap.days[0]));

  const capped = createAudience({ instance: 'cap', secret: 's', store: memoryStore(), now: () => clock, openDedupeMs: 0, addressDailyOpens: 200 });
  for (let i = 0; i < 400; i += 1) capped.recordPageOpen({ address: '2.2.2.2', country: 'ZA', agent: CHROME });
  check('one address cannot add more than its daily allowance of opens', (await capped.snapshot(1)).days[0].opens === 200);

  // ── the visitor estimate ──
  const blank = Buffer.alloc(HLL_REGISTERS);
  const many = createAudience({ instance: 'u', secret: 's', store: memoryStore(), now: () => clock });
  for (let i = 0; i < 20000; i += 1) many.recordPageOpen({ address: `10.0.${Math.floor(i / 256)}.${i % 256}`, country: 'ZA', agent: CHROME });
  const estimate = (await many.snapshot(1)).days[0].visitors;
  check('twenty thousand addresses estimate to within two percent', Math.abs(estimate - 20000) / 20000 < 0.02, String(estimate));
  const huge = createAudience({ instance: 'u', secret: 's', store: memoryStore(), now: () => clock });
  for (let i = 0; i < 400000; i += 1) huge.recordPageOpen({ address: `10.${Math.floor(i / 65536)}.${Math.floor(i / 256) % 256}.${i % 256}`, country: 'ZA', agent: CHROME });
  const big = (await huge.snapshot(1)).days[0].visitors;
  check('four hundred thousand addresses estimate to within two percent', Math.abs(big - 400000) / 400000 < 0.02, String(big));
  check('an empty sketch is zero visitors and a saturated one stays finite', hllCount(blank) === 0 && Number.isFinite(hllCount(Buffer.alloc(HLL_REGISTERS, 51))));

  // ── storage: nothing identifying, a clean restart, a clean rollover ──
  const saved = JSON.stringify([...store.days.values()]);
  check('nothing stored contains an address', !saved.includes('1.1.1.1') && !saved.includes('2.2.2.2') && !saved.includes('10.0.'));
  const again = createAudience({ instance: 'unit', secret: 's', store, now: () => clock });
  snap = await again.snapshot(1);
  check('a restart reads the same totals back', snap.days[0].opens === 3 && snap.days[0].visitors === 2 && snap.days[0].cockpitVisitors === 2 && snap.days[0].playerLoads[0][1] === 1, JSON.stringify(snap.days[0]));
  clock += 86400_000;
  again.recordPageOpen({ address: '1.1.1.1', country: 'ZA', agent: CHROME, summary: summary({ v: 1, p: 'cockpit' }) });
  snap = await again.snapshot(3);
  check('days are kept apart, newest first', snap.days.length === 3 && snap.days[0].day === dayKey(clock) && snap.days[0].opens === 1 && snap.days[1].opens === 3 && snap.days[2].opens === 0, JSON.stringify(snap.days.map(d => [d.day, d.opens])));

  // ── a slow store: the day is never written before it has been read back ──
  const slow = memoryStore();
  slow.days.set('20261205', { day: '20261205', opens: 5, bots: 0, visitors: Buffer.alloc(HLL_REGISTERS).toString('base64'), cockpitVisitors: Buffer.alloc(HLL_REGISTERS).toString('base64'), countries: { ZA: 5 }, devices: {}, browsers: {}, pages: {}, screens: {}, languages: {}, playerLoads: {} });
  const load = slow.load.bind(slow);
  slow.load = day => new Promise(resolve => setTimeout(() => resolve(load(day)), 40));
  const racing = createAudience({ instance: 'race', secret: 's', store: slow, now: () => Date.UTC(2026, 11, 5, 12, 0, 0) });
  racing.recordPageOpen({ address: '3.3.3.3', country: 'ZA', agent: CHROME });
  await wait(80);
  const raced = await racing.snapshot(1);
  check('a page open during a slow read is counted once', raced.days[0].opens === 6 && slow.days.get('20261205').opens === 6, JSON.stringify({ memory: raced.days[0].opens, stored: slow.days.get('20261205').opens }));
}

async function serverChecks() {
  const port = 39500 + Math.floor(Math.random() * 400);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'freef1-audience-'));
  const counter = await startMockCounter();
  let server = startServer({ port, dataDir, counterUrl: counter.url });
  try {
    await server.waitForServer();
    const client = { 'CF-Connecting-IP': '203.0.113.7', 'CF-IPCountry': 'ZA', 'User-Agent': CHROME };
    await openStream(server.base, `?a=${summary({ v: 1, p: 'cockpit', s: 'desktop', l: 'en' })}`, client);
    await openStream(server.base, '', client);
    await openStream(server.base, `?a=${summary({ v: 1, p: 'home', s: 'mobile', l: 'af' })}`, { ...client, 'CF-Connecting-IP': '203.0.113.8', 'CF-IPCountry': 'GB', 'User-Agent': IPHONE });
    await openStream(server.base, '?a=not-a-summary', { ...client, 'CF-Connecting-IP': '203.0.113.9', 'User-Agent': 'Googlebot/2.1' });
    await fetch(`${server.base}/api/stream/auto`, { headers: { Origin: origin, ...client } }).catch(() => {});
    await wait(200);

    const login = await fetch(`${server.base}/admin/api/login`, {
      method: 'POST', headers: { Origin: server.base, 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'audience-admin', password: 'audience-password-1234' })
    });
    const cookie = (login.headers.get('set-cookie') || '').split(/,(?=\s*f1admin\.sid(?:\.sig)?=)/).map(part => part.split(';')[0].trim()).filter(Boolean).join('; ');
    check('the dashboard can sign in', login.status === 200 && cookie.length > 0, String(login.status));
    const read = async () => {
      const response = await fetch(`${server.base}/admin/api/audience?days=2`, { headers: { Origin: server.base, cookie } });
      const body = await response.json();
      if (!response.ok) throw new Error(`audience ${response.status}: ${JSON.stringify(body)}`);
      return body;
    };
    let data = await read();
    const today = data.backend.days[0];
    check('page opens arrive on the stream the page already opens', today.opens === 2 && today.bots === 1 && today.visitors === 2, JSON.stringify(today));
    check('the page summary is counted', today.pages.some(([page, n]) => page === 'cockpit' && n === 1) && today.pages.some(([page, n]) => page === 'home' && n === 1) && today.screens.some(([s, n]) => s === 'mobile' && n === 1) && today.languages.some(([l, n]) => l === 'af' && n === 1), JSON.stringify(today));
    check('country and device come from the request', today.countries.some(([c, n]) => c === 'ZA' && n === 1) && today.countries.some(([c, n]) => c === 'GB' && n === 1) && today.devices.some(([d, n]) => d === 'desktop' && n === 1) && today.devices.some(([d, n]) => d === 'mobile' && n === 1), JSON.stringify(today));
    check('the cockpit poll marks a cockpit visitor', today.cockpitVisitors === 1, JSON.stringify(today.cockpitVisitors));
    check('the counter totals are merged in', data.counter && data.counter.days[0].views === 3 && data.counter.days[0].events[0][0] === 'chip:BinTV|Sky Sports F1', JSON.stringify(data.counter));
    const unauthenticated = await fetch(`${server.base}/admin/api/audience`, { headers: { Origin: server.base } });
    check('the totals are not public', unauthenticated.status === 401, String(unauthenticated.status));

    await server.stop();
    server = startServer({ port, dataDir, counterUrl: counter.url });
    await server.waitForServer();
    const relogin = await fetch(`${server.base}/admin/api/login`, {
      method: 'POST', headers: { Origin: server.base, 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'audience-admin', password: 'audience-password-1234' })
    });
    const cookie2 = (relogin.headers.get('set-cookie') || '').split(/,(?=\s*f1admin\.sid(?:\.sig)?=)/).map(part => part.split(';')[0].trim()).filter(Boolean).join('; ');
    data = await (await fetch(`${server.base}/admin/api/audience?days=1`, { headers: { Origin: server.base, cookie: cookie2 } })).json();
    check('the totals survive a restart', data.backend.days[0].opens === 2 && data.backend.days[0].visitors === 2 && data.backend.days[0].bots === 1, JSON.stringify(data.backend.days[0]));
    const stored = fs.readdirSync(dataDir).filter(name => name.startsWith('audience-')).map(name => fs.readFileSync(path.join(dataDir, name), 'utf8')).join('');
    check('the stored day holds no address', stored.length > 0 && !stored.includes('203.0.113.7') && !stored.includes('203.0.113.8'), stored.slice(0, 120));
  } catch (error) {
    check('server scenario ran to completion', false, String(error?.stack || error).slice(0, 400));
    if (server) console.error(server.output().slice(-2000));
  } finally {
    if (server) await server.stop().catch(() => {});
    await counter.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

(async () => {
  try { await unitChecks(); } catch (error) { check('module checks ran to completion', false, String(error?.stack || error).slice(0, 400)); }
  await serverChecks();
  let failed = 0;
  for (const item of checks) {
    if (!item.pass) failed++;
    console.log(` ${item.pass ? ' ok ' : 'FAIL'}   ${item.label}${item.pass || !item.detail ? '' : `  →  ${item.detail}`}`);
  }
  console.log(`\n${checks.length - failed}/${checks.length} checks passed`);
  process.exit(failed ? 1 : 0);
})();
