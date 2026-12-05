'use strict';
/* Anonymous audience totals.
 *
 * This module makes no request of its own. The backend is already asked for
 * something whenever a page opens, whenever the cockpit refreshes its stream
 * list and whenever a relayed player loads; those requests are turned into
 * counts here. A page may add one short `a=` summary to its page-open request
 * (page, screen class, language). That is a query parameter on a request which
 * was already going out, so it adds no request and nothing to any response.
 *
 * Only counts are kept. No address, cookie or per-visitor record is stored: a
 * visitor is a few bits in a daily HyperLogLog sketch and the salt changes
 * every day, so the same person cannot be recognised tomorrow.
 */
const crypto = require('crypto');

const HLL_P = 14;
const HLL_REGISTERS = 1 << HLL_P; // 16,384 registers: about 0.8% error at any size
const HLL_MAX_RHO = 64 - HLL_P + 1;
const RETENTION_DAYS = 30;
const MAX_SUMMARY_CHARS = 300;
const MAX_MAP_KEYS = 200;
const OPEN_DEDUPE_MS = 10 * 60 * 1000;
const ADDRESS_DAILY_OPENS = 200;
const FLUSH_INTERVAL_MS = 5 * 60 * 1000;

const SCREENS = new Set(['mobile', 'tablet', 'desktop']);
const MAPS = ['countries', 'devices', 'browsers', 'pages', 'screens', 'languages', 'playerLoads'];
const BOT = /bot\b|crawler|spider|slurp|bingpreview|facebookexternalhit|headless|lighthouse|pingdom|uptimerobot|curl\/|wget\/|python-requests|go-http-client|axios\//i;

/** Coarse device and browser family from the user agent; the full string is never stored. */
function classifyAgent(userAgent) {
  const ua = String(userAgent || '');
  const device = /ipad|tablet|playbook|silk|android(?!.*mobile)/i.test(ua) ? 'tablet'
    : /mobi|iphone|ipod|android.*mobile|windows phone|blackberry|opera mini|iemobile/i.test(ua) ? 'mobile'
      : 'desktop';
  let browser = 'Other';
  if (/edg\//i.test(ua)) browser = 'Edge';
  else if (/opr\/|opera/i.test(ua)) browser = 'Opera';
  else if (/samsungbrowser/i.test(ua)) browser = 'Samsung';
  else if (/firefox|fxios/i.test(ua)) browser = 'Firefox';
  else if (/chrome|crios|chromium/i.test(ua)) browser = 'Chrome';
  else if (/safari/i.test(ua)) browser = 'Safari';
  return { bot: BOT.test(ua), device, browser };
}

/** The page's own summary: `a=<base64url of {"v":1,"p":page,"s":screen,"l":language}>`. */
function parseSummary(raw) {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_SUMMARY_CHARS) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(raw)) return null;
  let value;
  try { value = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')); } catch (_) { return null; }
  if (!value || typeof value !== 'object' || value.v !== 1) return null;
  const summary = {};
  if (typeof value.p === 'string' && /^[a-z0-9-]{1,32}$/.test(value.p)) summary.page = value.p;
  if (SCREENS.has(value.s)) summary.screen = value.s;
  if (typeof value.l === 'string' && /^[a-z]{2}$/.test(value.l)) summary.language = value.l;
  return summary;
}

function dayKey(ms) {
  return new Date(ms).toISOString().slice(0, 10).replace(/-/g, '');
}

function emptyDay(day) {
  return {
    day,
    opens: 0,
    bots: 0,
    // Internal bookkeeping, never written out: `loaded` is false until the
    // stored day has been read back, `dirty` until it has been written.
    loaded: false,
    dirty: false,
    visitors: Buffer.alloc(HLL_REGISTERS),
    cockpitVisitors: Buffer.alloc(HLL_REGISTERS),
    countries: {}, devices: {}, browsers: {}, pages: {}, screens: {}, languages: {}, playerLoads: {}
  };
}

function bump(map, key, by = 1) {
  if (Object.hasOwn(map, key)) { map[key] += by; return; }
  if (Object.keys(map).length < MAX_MAP_KEYS) map[key] = by;
  else if (Object.hasOwn(map, 'other')) map.other += by;
  else map.other = by;
}

/** Add a 64-bit hash to a HyperLogLog sketch; true when the sketch learned something. */
function hllAdd(registers, digest) {
  const a = digest.readUInt32BE(0);
  const b = digest.readUInt32BE(4);
  const index = a >>> (32 - HLL_P);
  const low = a & ((1 << (32 - HLL_P)) - 1);
  let rho = low !== 0 ? Math.clz32(low) - HLL_P + 1 : (32 - HLL_P) + Math.clz32(b) + 1;
  if (rho > HLL_MAX_RHO) rho = HLL_MAX_RHO;
  if (registers[index] >= rho) return false;
  registers[index] = rho;
  return true;
}

function hllMerge(target, source) {
  for (let i = 0; i < HLL_REGISTERS; i += 1) if (source[i] > target[i]) target[i] = source[i];
}

/** How many distinct visitors a sketch stands for. */
function hllCount(registers) {
  const m = HLL_REGISTERS;
  let sum = 0;
  let zeros = 0;
  for (let i = 0; i < m; i += 1) {
    sum += 2 ** -registers[i];
    if (registers[i] === 0) zeros += 1;
  }
  let estimate = (0.7213 / (1 + 1.079 / m)) * m * m / sum;
  if (estimate <= 2.5 * m && zeros > 0) estimate = m * Math.log(m / zeros);
  return Math.round(estimate);
}

function serialize(totals) {
  return {
    day: totals.day,
    opens: totals.opens,
    bots: totals.bots,
    visitors: totals.visitors.toString('base64'),
    cockpitVisitors: totals.cockpitVisitors.toString('base64'),
    countries: totals.countries,
    devices: totals.devices,
    browsers: totals.browsers,
    pages: totals.pages,
    screens: totals.screens,
    languages: totals.languages,
    playerLoads: totals.playerLoads
  };
}

function deserialize(stored) {
  if (!stored || typeof stored !== 'object' || typeof stored.day !== 'string') return null;
  const totals = emptyDay(stored.day);
  for (const field of ['opens', 'bots']) {
    const value = Number(stored[field]);
    if (Number.isSafeInteger(value) && value >= 0) totals[field] = value;
  }
  for (const field of ['visitors', 'cockpitVisitors']) {
    const raw = typeof stored[field] === 'string' ? Buffer.from(stored[field], 'base64') : null;
    if (raw && raw.length === HLL_REGISTERS) totals[field] = raw;
  }
  for (const map of MAPS) {
    const source = stored[map];
    if (!source || typeof source !== 'object') continue;
    for (const [key, value] of Object.entries(source)) {
      if (typeof key === 'string' && key.length <= 80 && Number.isSafeInteger(value) && value > 0) bump(totals[map], key, value);
    }
  }
  return totals;
}

function merge(totals, stored) {
  totals.opens += stored.opens;
  totals.bots += stored.bots;
  hllMerge(totals.visitors, stored.visitors);
  hllMerge(totals.cockpitVisitors, stored.cockpitVisitors);
  for (const map of MAPS) for (const [key, value] of Object.entries(stored[map])) bump(totals[map], key, value);
}

function sorted(map, limit = 12) {
  return Object.entries(map).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, limit);
}

function summarize(totals) {
  return {
    day: totals.day,
    opens: totals.opens,
    bots: totals.bots,
    visitors: hllCount(totals.visitors),
    cockpitVisitors: hllCount(totals.cockpitVisitors),
    countries: sorted(totals.countries),
    devices: sorted(totals.devices),
    browsers: sorted(totals.browsers),
    pages: sorted(totals.pages, 20),
    screens: sorted(totals.screens),
    languages: sorted(totals.languages),
    playerLoads: sorted(totals.playerLoads)
  };
}

/**
 * @param {{ instance: string, secret: string, store: { name: string, load(day: string): Promise<object|null>, save(day: string, value: object): Promise<void> }, now?: () => number, openDedupeMs?: number, addressDailyOpens?: number }} options
 */
function createAudience({ instance, secret, store, now = Date.now, openDedupeMs = OPEN_DEDUPE_MS, addressDailyOpens = ADDRESS_DAILY_OPENS }) {
  const days = new Map();
  const loading = new Map();
  const budgets = new Map();
  const lastOpen = new Map();
  let budgetDay = '';
  let lastFlushAt = 0;
  let flushInFlight = null;

  const getDay = (day) => {
    let totals = days.get(day);
    if (totals) return totals;
    totals = emptyDay(day);
    days.set(day, totals);
    loading.set(day, Promise.resolve()
      .then(() => store.load(day))
      .then((stored) => {
        const parsed = deserialize(stored);
        if (!parsed || parsed.day !== day) return;
        merge(totals, parsed);
        totals.dirty = true; // what arrived while the load was in flight must reach storage too
      })
      .then(() => { totals.loaded = true; })
      .catch(() => { /* an unreadable day simply starts empty */ }));
    return totals;
  };

  const addressHash = (address, day) => crypto.createHash('sha256').update(`${secret}|${day}|${address}`).digest();

  const rollDay = (day) => {
    if (budgetDay === day) return;
    budgets.clear();
    lastOpen.clear();
    budgetDay = day;
    const oldest = dayKey(now() - RETENTION_DAYS * 86400_000);
    for (const key of [...days.keys()]) if (key < oldest) { days.delete(key); loading.delete(key); }
  };

  /* A day is never written before its stored copy has been read back: writing
     first and merging the read afterwards would count everything twice. */
  const runFlush = async () => {
    for (let pass = 0; pass < 3; pass += 1) {
      const dirty = [...days.entries()].filter(([, totals]) => totals.dirty && totals.loaded);
      if (!dirty.length) return;
      for (const [day, totals] of dirty) {
        totals.dirty = false;
        try {
          await store.save(day, serialize(totals));
          lastFlushAt = now();
        } catch (error) {
          totals.dirty = true;
          console.warn(`[audience] could not save ${day}: ${error?.message || error}`);
        }
      }
    }
  };
  const flush = () => {
    if (!flushInFlight) flushInFlight = runFlush().finally(() => { flushInFlight = null; });
    return flushInFlight;
  };

  const maybeFlush = (ms) => {
    if (ms - lastFlushAt < FLUSH_INTERVAL_MS) return;
    void flush();
  };

  return {
    instance,

    /** A page opened: the live-update stream is the one request every page makes. */
    recordPageOpen({ address, country, agent, summary }) {
      const ms = now();
      const day = dayKey(ms);
      rollDay(day);
      const totals = getDay(day);
      const classified = classifyAgent(agent);
      if (classified.bot) { totals.bots += 1; totals.dirty = true; return; }
      const digest = addressHash(String(address || 'unknown'), day);
      const key = digest.subarray(8, 16).toString('hex');
      // A reconnect, a second tab seconds later or a flood from one address is not a new visitor.
      if (ms - (lastOpen.get(key) || 0) < openDedupeMs) return;
      if ((budgets.get(key) || 0) >= addressDailyOpens) return;
      budgets.set(key, (budgets.get(key) || 0) + 1);
      lastOpen.set(key, ms);
      totals.opens += 1;
      hllAdd(totals.visitors, digest);
      const code = String(country || '').toUpperCase();
      bump(totals.countries, /^[A-Z]{2}$/.test(code) ? code : 'XX');
      bump(totals.devices, classified.device);
      bump(totals.browsers, classified.browser);
      const parsed = parseSummary(summary);
      bump(totals.pages, parsed?.page || 'unknown');
      if (parsed?.screen) bump(totals.screens, parsed.screen);
      if (parsed?.language) bump(totals.languages, parsed.language);
      totals.dirty = true;
      maybeFlush(ms);
    },

    /** The cockpit asked for its stream list: one sketch entry per address, no count of polls. */
    recordCockpitPoll({ address }) {
      const ms = now();
      const day = dayKey(ms);
      const totals = getDay(day);
      if (hllAdd(totals.cockpitVisitors, addressHash(String(address || 'unknown'), day))) { totals.dirty = true; maybeFlush(ms); }
    },

    /** A relayed player asked the backend for its page or token. */
    recordPlayerLoad({ address, route }) {
      if (typeof route !== 'string' || route.length === 0 || route.length > 40) return;
      const ms = now();
      const day = dayKey(ms);
      const totals = getDay(day);
      bump(totals.playerLoads, route);
      hllAdd(totals.cockpitVisitors, addressHash(String(address || 'unknown'), day));
      totals.dirty = true;
      maybeFlush(ms);
    },

    async flush() { await flush(); },

    async snapshot(dayCount = 7) {
      const count = Math.min(RETENTION_DAYS, Math.max(1, Math.floor(Number(dayCount) || 7)));
      const today = dayKey(now());
      const wanted = [];
      const base = Date.UTC(+today.slice(0, 4), +today.slice(4, 6) - 1, +today.slice(6, 8));
      for (let offset = 0; offset < count; offset += 1) wanted.push(dayKey(base - offset * 86400_000));
      for (const day of wanted) getDay(day);
      await Promise.allSettled([...loading.values()]);
      await flush();
      await flush(); // a write that was already in flight is followed by the current state
      return { store: store.name, instance, days: wanted.map((day) => summarize(days.get(day))) };
    }
  };
}

module.exports = { createAudience, classifyAgent, parseSummary, hllCount, dayKey, HLL_REGISTERS };
