#!/usr/bin/env node
'use strict';

/* Temporary notice counter checks: one vote per browser token, the per-address
   daily cap, the flood limiter, and that the total survives a restart in both
   durable stores (Upstash, then DATA_DIR). Upstash is a local mock, so no
   credentials are needed. */
const { spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const root = path.resolve(__dirname, '..');
const origin = 'https://freef1.netlify.app';
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const checks = [];
const check = (label, pass, detail = '') => checks.push({ label, pass: Boolean(pass), detail });
const token = n => `notice-token-${String(n).padStart(4, '0')}-abcdefghij`;

function startMockUpstash() {
  const store = new Map();
  const live = key => {
    const entry = store.get(key);
    if (!entry) return null;
    if (entry.expiresAt && entry.expiresAt <= Date.now()) { store.delete(key); return null; }
    return entry.value;
  };
  const run = command => {
    const [op, key, ...args] = command;
    const flags = args.map(String);
    switch (String(op).toUpperCase()) {
      case 'GET': return live(key);
      case 'SET': {
        if (flags.includes('NX') && live(key) !== null) return null;
        const ex = flags.indexOf('EX');
        store.set(key, { value: args[0], expiresAt: ex >= 0 ? Date.now() + Number(args[ex + 1]) * 1000 : 0 });
        return 'OK';
      }
      case 'INCR': { const value = Number(live(key) || 0) + 1; store.set(key, { value, expiresAt: 0 }); return value; }
      case 'EXPIRE': { const entry = store.get(key); if (!entry) return 0; entry.expiresAt = Date.now() + Number(args[0]) * 1000; return 1; }
      case 'DEL': return store.delete(key) ? 1 : 0;
      case 'PING': return 'PONG';
      default: throw new Error(`mock store does not implement ${op}`);
    }
  };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      const send = (status, payload) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(payload)); };
      if (req.headers.authorization !== 'Bearer mock-token') return send(401, { error: 'unauthorized' });
      let commands;
      try { commands = JSON.parse(body); } catch (_) { return send(400, { error: 'bad json' }); }
      try {
        if (Array.isArray(commands[0])) return send(200, commands.map(command => ({ result: run(command) })));
        return send(200, { result: run(commands) });
      } catch (error) { return send(400, { error: String(error.message) }); }
    });
  });
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => resolve({
      url: `http://127.0.0.1:${server.address().port}`,
      keys: () => [...store.keys()],
      value: key => live(key),
      ttlMs: key => { const entry = store.get(key); return entry?.expiresAt ? entry.expiresAt - Date.now() : null; },
      close: () => new Promise(done => server.close(done))
    }));
  });
}

function startServer({ port, dataDir, upstashUrl = '' }) {
  const child = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      NODE_ENV: 'test',
      SITE_URL: origin,
      ADMIN_USER: 'notice-admin',
      ADMIN_PASS: 'notice-password-1234',
      ADMIN_SECRET: 'notice-test-secret',
      ADMIN_IP_ALLOWLIST: '',
      DATA_DIR: dataDir,
      UPSTASH_REDIS_REST_URL: upstashUrl,
      UPSTASH_REDIS_REST_TOKEN: upstashUrl ? 'mock-token' : '',
      KV_REST_API_URL: '',
      KV_REST_API_TOKEN: '',
      ALLOWED_ORIGIN: origin,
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

async function request(base, pathname, { method = 'GET', headers = {} } = {}) {
  const response = await fetch(`${base}${pathname}`, { method, headers: { Origin: origin, ...headers } });
  const text = await response.text();
  let body = text;
  try { body = JSON.parse(text); } catch (_) {}
  return { response, body };
}

(async () => {
  const port = 39000 + Math.floor(Math.random() * 500);
  const upstash = await startMockUpstash();
  const upstashDir = fs.mkdtempSync(path.join(os.tmpdir(), 'freef1-notice-upstash-'));
  const fileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'freef1-notice-file-'));
  const blocker = path.join(os.tmpdir(), `freef1-notice-block-${process.pid}`);
  fs.writeFileSync(blocker, 'not a directory');
  const dirs = [upstashDir, fileDir, blocker];
  let server = null;
  try {
    // ── Upstash-backed counter ──
    server = startServer({ port, dataDir: upstashDir, upstashUrl: upstash.url });
    await server.waitForServer();
    let r = await request(server.base, '/api/notice/support');
    check('counter is public, uncached and empty on a fresh store',
      r.response.status === 200 && r.body.count === 0 && r.body.store === 'upstash' &&
      r.response.headers.get('cache-control') === 'no-store' && r.response.headers.get('access-control-allow-origin') === origin,
      JSON.stringify(r.body));
    r = await request(server.base, '/api/notice/support?t=short', { method: 'POST' });
    check('a malformed browser token is rejected', r.response.status === 400 && r.body.code === 'bad-request', JSON.stringify(r.body));
    r = await request(server.base, '/api/notice/support', { method: 'POST', headers: { Origin: 'https://evil.example' } });
    check('an untrusted browser origin is refused', r.response.status === 403, String(r.response.status));

    const first = await request(server.base, `/api/notice/support?t=${token(1)}`, { method: 'POST' });
    const again = await request(server.base, `/api/notice/support?t=${token(1)}`, { method: 'POST' });
    const second = await request(server.base, `/api/notice/support?t=${token(2)}`, { method: 'POST' });
    check('each browser token counts once',
      first.body.counted === true && first.body.count === 1 && again.body.counted === false && again.body.count === 1 &&
      second.body.counted === true && second.body.count === 2,
      JSON.stringify([first.body, again.body, second.body]));
    const noticeKeys = upstash.keys().filter(key => key.startsWith('freef1:notice:support:v1'));
    const tokenKeys = noticeKeys.filter(key => key.includes(':token:'));
    const addressKeys = noticeKeys.filter(key => key.includes(':address:'));
    const tokenTtl = tokenKeys.length ? upstash.ttlMs(tokenKeys[0]) : 0;
    const addressTtl = addressKeys.length ? upstash.ttlMs(addressKeys[0]) : 0;
    check('the store holds only the total, the voted tokens and today\'s address counters, all with an expiry',
      upstash.value('freef1:notice:support:v1') === 2 && tokenKeys.length === 2 && addressKeys.length === 1 &&
      tokenTtl > 29 * 24 * 60 * 60 * 1000 && addressTtl > 23 * 60 * 60 * 1000,
      JSON.stringify({ keys: noticeKeys, tokenTtl, addressTtl }));

    let counted = 0;
    let last = null;
    for (let n = 100; n < 121; n++) {
      last = await request(server.base, `/api/notice/support?t=${token(n)}`, { method: 'POST', headers: { 'cf-connecting-ip': '198.51.100.7' } });
      if (last.body?.counted) counted += 1;
    }
    check('one address counts at most 20 votes a day',
      counted === 20 && last.body.counted === false && last.body.count === 22,
      JSON.stringify({ counted, last: last.body }));

    let accepted = 0;
    let limited = null;
    for (let n = 200; n < 231; n++) {
      const attempt = await request(server.base, `/api/notice/support?t=${token(n)}`, { method: 'POST', headers: { 'cf-connecting-ip': '198.51.100.8' } });
      if (attempt.response.status === 200) accepted += 1; else limited = attempt;
    }
    check('a flood from one address is limited to 30 posts a minute',
      accepted === 30 && limited?.response.status === 429 && Number(limited.response.headers.get('retry-after')) > 0,
      JSON.stringify({ accepted, status: limited?.response.status }));

    await server.stop();
    server = startServer({ port: port + 1, dataDir: upstashDir, upstashUrl: upstash.url });
    await server.waitForServer();
    r = await request(server.base, '/api/notice/support');
    const repeat = await request(server.base, `/api/notice/support?t=${token(1)}`, { method: 'POST' });
    // 2 + 20 from the cap run + the flood run's first 20 votes (its address cap).
    const total = 42;
    check('the Upstash total and the one-vote rule survive a restart',
      r.body.count === total && r.body.store === 'upstash' && repeat.body.counted === false && repeat.body.count === total,
      JSON.stringify([r.body, repeat.body]));
    await server.stop();

    // ── DATA_DIR-backed counter (no Upstash) ──
    server = startServer({ port: port + 2, dataDir: fileDir });
    await server.waitForServer();
    r = await request(server.base, '/api/notice/support');
    const fileFirst = await request(server.base, `/api/notice/support?t=${token(1)}`, { method: 'POST' });
    const fileSecond = await request(server.base, `/api/notice/support?t=${token(2)}`, { method: 'POST' });
    check('without Upstash the counter uses DATA_DIR',
      r.body.count === 0 && r.body.store === 'file' && fileFirst.body.count === 1 && fileSecond.body.count === 2,
      JSON.stringify([r.body, fileFirst.body, fileSecond.body]));
    await server.stop();
    server = startServer({ port: port + 3, dataDir: fileDir });
    await server.waitForServer();
    r = await request(server.base, '/api/notice/support');
    const fileRepeat = await request(server.base, `/api/notice/support?t=${token(1)}`, { method: 'POST' });
    const fileThird = await request(server.base, `/api/notice/support?t=${token(3)}`, { method: 'POST' });
    const saved = fs.existsSync(path.join(fileDir, 'notice-support.json'));
    check('the DATA_DIR total and the one-vote rule survive a restart',
      r.body.count === 2 && r.body.store === 'file' && fileRepeat.body.counted === false && fileRepeat.body.count === 2 &&
      fileThird.body.counted === true && fileThird.body.count === 3 && saved,
      JSON.stringify([r.body, fileRepeat.body, fileThird.body, saved]));
    await server.stop();

    // ── No durable store at all ──
    server = startServer({ port: port + 4, dataDir: path.join(blocker, 'data') });
    await server.waitForServer();
    r = await request(server.base, '/api/notice/support');
    const memoryVote = await request(server.base, `/api/notice/support?t=${token(1)}`, { method: 'POST' });
    const memoryAgain = await request(server.base, `/api/notice/support?t=${token(1)}`, { method: 'POST' });
    check('with no durable store the counter still works for this process',
      r.body.count === 0 && r.body.store === 'memory' && memoryVote.body.count === 1 && memoryAgain.body.count === 1,
      JSON.stringify([r.body, memoryVote.body, memoryAgain.body]));
    await server.stop();
    server = null;
  } catch (error) {
    check('notice counter check ran to completion', false, String(error?.stack || error).slice(0, 400));
    if (server) console.error(server.output().slice(-2000));
  } finally {
    if (server) await server.stop().catch(() => {});
    await upstash.close();
    for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  }

  let failed = 0;
  for (const item of checks) {
    if (!item.pass) failed++;
    console.log(` ${item.pass ? ' ok ' : 'FAIL'}   ${item.label}${item.pass || !item.detail ? '' : `  →  ${item.detail}`}`);
  }
  console.log(`\n${checks.length - failed}/${checks.length} checks passed`);
  process.exit(failed ? 1 : 0);
})();
