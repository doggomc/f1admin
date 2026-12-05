'use strict';
/* One shared, cached F1 calendar; fail closed when we cannot establish a weekend. */
const CALENDAR_URL = 'https://api.jolpi.ca/ergast/f1/current.json?limit=100';
const HOUR = 3600_000;
// Deployment snapshot mirrors the site's schedule; used only when Jolpica cannot be reached.
const BUNDLED_CALENDAR = require('./data/weekend-calendar-2026.json');
const CALENDAR_TTL = 12 * HOUR;
const REFRESH_MS = 10 * 60_000;
const RETRY_MS = 15 * 60_000;
const BEFORE_PRACTICE = 3 * HOUR;
// Jolpica supplies a scheduled start, not an actual finish. The window must outlast the
// race session itself (6 h, see sessionDuration) plus an hour, so a delayed or restarted
// race never loses its automatic streams while it is still running.
const AFTER_RACE_START = 7 * HOUR;

// Mirrors the site's session windows (scheduled length plus the same grace) so the
// cockpit title and the streams it is given always name the same session.
function sessionDuration(slug) {
  const value = String(slug || '').toLowerCase();
  if (value === 'race') return 6 * HOUR;
  if (value === 'sprint') return 75 * 60_000;
  return 90 * 60_000;
}
function canonicalSessionSlug(value) {
  const slug = String(value || '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (['fp1','practice-1','free-practice-1','p1'].includes(slug)) return 'fp1';
  if (['fp2','practice-2','free-practice-2','p2'].includes(slug)) return 'fp2';
  if (['fp3','practice-3','free-practice-3','p3'].includes(slug)) return 'fp3';
  if (['sq','sprint-qualifying','sprint-shootout'].includes(slug)) return 'sprint-qualifying';
  if (['quali','qualifying'].includes(slug)) return 'qualifying';
  return slug;
}
function makeSession(key, name, date, time, raceName) {
  const slug = canonicalSessionSlug(key);
  if (!slug) return null;
  const start = Date.parse(`${date}T${time}`);
  if (!Number.isFinite(start)) return null;
  return { slug, name: String(name || slug).slice(0, 80), start, end: start + sessionDuration(slug), race: String(raceName || 'Grand Prix').slice(0, 100) };
}
function eventSessions(race) {
  const raceName = String(race?.raceName || 'Grand Prix');
  const candidates = [
    ['fp1', 'Practice 1', race?.FirstPractice],
    ['fp2', 'Practice 2', race?.SecondPractice],
    ['fp3', 'Practice 3', race?.ThirdPractice],
    ['sprint-qualifying', 'Sprint Qualifying', race?.SprintQualifying],
    ['qualifying', 'Qualifying', race?.Qualifying],
    ['sprint', 'Sprint', race?.Sprint],
    ['race', 'Race', race],
  ];
  return candidates.map(([slug, name, source]) => makeSession(slug, name, source?.date, source?.time, raceName)).filter(Boolean).sort((a,b) => a.start-b.start);
}
function bundledEventSessions(event) {
  const raceName = String(event?.name || 'Grand Prix');
  if (Array.isArray(event?.sessions) && event.sessions.length) {
    const sessions = event.sessions.map((session) => {
      const slug = canonicalSessionSlug(session?.slug || session?.name);
      const start = Date.parse(session?.start);
      if (!slug || !Number.isFinite(start)) return null;
      return { slug, name: String(session?.name || slug).slice(0, 80), start, end: start + sessionDuration(slug), race: raceName };
    }).filter(Boolean).sort((a,b) => a.start-b.start);
    if (sessions.length) return sessions;
  }
  return eventSessions({ raceName, FirstPractice: { date: String(event?.practice || '').slice(0,10), time: String(event?.practice || '').slice(11) }, date: String(event?.race || '').slice(0,10), time: String(event?.race || '').slice(11) });
}
function chooseFocusSession(sessions, now) {
  if (!Array.isArray(sessions) || !sessions.length) return null;
  const sorted = [...sessions].sort((a,b) => a.start-b.start);
  return sorted.find(session => now >= session.start && now < session.end)
    || sorted.find(session => session.end > now)
    || sorted.at(-1)
    || null;
}
function withFocus(windows, now) {
  const sessions = windows.flatMap(window => Array.isArray(window.sessions) ? window.sessions : []).sort((a,b) => a.start-b.start);
  const focusSession = chooseFocusSession(sessions, now);
  return { sessions, focusSession };
}
function parseWeekendWindows(json) {
  const races = json?.MRData?.RaceTable?.Races;
  if (!Array.isArray(races) || !races.length) throw Error('Empty F1 calendar');
  const windows = [];
  for (const race of races) {
    const fp = race?.FirstPractice;
    if (!fp?.date || !fp?.time || !race?.date || !race?.time) continue;
    const practice = Date.parse(`${fp.date}T${fp.time}`);
    const startRace = Date.parse(`${race.date}T${race.time}`);
    if (!Number.isFinite(practice) || !Number.isFinite(startRace) || startRace <= practice || startRace - practice > 5 * 24 * HOUR) continue;
    const sessions = eventSessions(race);
    windows.push({ start: practice - BEFORE_PRACTICE, end: startRace + AFTER_RACE_START, race: String(race.raceName || 'Grand Prix').slice(0, 100), sessions });
  }
  if (!windows.length) throw Error('No complete F1 weekend times');
  return windows.sort((a,b) => a.start - b.start);
}
function windowAt(windows, now, allWindows = windows) {
  const current = windows.find(window => now >= window.start && now < window.end);
  const next = windows.find(window => window.start > now);
  const { focusSession } = withFocus(allWindows, now);
  if (current) return { active:true, start:current.start, end:current.end, race:current.race, nextCheckAt:Math.min(now + REFRESH_MS, current.end), serverTime:now, focusSession };
  return { active:false, start:next?.start || null, end:next?.end || null, race:next?.race || null, nextCheckAt:Math.min(next?.start || Infinity, now + CALENDAR_TTL), serverTime:now, focusSession };
}
function bundledWindows(calendar, now) {
  if (!calendar || new Date(now).getUTCFullYear() !== calendar.season || !Array.isArray(calendar.events)) return null;
  const races = calendar.events.map(event => {
    const practice = Date.parse(event.practice), race = Date.parse(event.race);
    const sessions = bundledEventSessions(event);
    return { start: practice - BEFORE_PRACTICE, end: race + AFTER_RACE_START, race: String(event.name || 'Grand Prix').slice(0, 100), sessions };
  });
  if (!races.length || races.some(w => !Number.isFinite(w.start) || !Number.isFinite(w.end) || w.end <= w.start || w.end - w.start > 6 * 24 * HOUR || !w.sessions.length)) return null;
  return races.sort((a,b) => a.start-b.start);
}
function createRaceWeekend({ fetcher=fetch, clock=Date.now, fallbackCalendar=BUNDLED_CALENDAR } = {}) {
  let windows = null, expires = 0, inFlight = null, usingFallback = false;
  async function getWindow() {
    const now=clock();
    if (now >= expires) {
      if (!inFlight) inFlight=(async()=>{
        try {
          const r=await fetcher(CALENDAR_URL,{headers:{accept:'application/json'},signal:AbortSignal.timeout(6500)});
          if (!r.ok) throw Error(`Calendar HTTP ${r.status}`);
          const text=await r.text(); if (text.length>1_000_000) throw Error('Calendar too large');
          windows=parseWeekendWindows(JSON.parse(text)); usingFallback=false; expires=clock()+CALENDAR_TTL;
        } catch {
          // Retain a previously successful live calendar. If none is available, use the
          // bundled current-season schedule and retry the live source soon.
          if (!windows) { windows=bundledWindows(fallbackCalendar, clock()); usingFallback=Boolean(windows); }
          expires=clock()+RETRY_MS;
        }
      })().finally(()=>{inFlight=null});
      await inFlight;
    }
    const checked=clock();
    if (!windows) return { active:false, reason:'schedule-unavailable', start:null, end:null, race:null, nextCheckAt:checked+RETRY_MS, serverTime:checked, focusSession:null };
    if (usingFallback && new Date(checked).getUTCFullYear() !== fallbackCalendar?.season) { windows=null; usingFallback=false; return { active:false, reason:'schedule-unavailable', start:null, end:null, race:null, nextCheckAt:checked+RETRY_MS, serverTime:checked, focusSession:null }; }
    const window = windowAt(windows,checked,windows);
    return usingFallback ? {...window, scheduleSource:'bundled', nextCheckAt:Math.min(window.nextCheckAt, expires)} : window;
  }
  return { getWindow };
}
async function resolveAutoStreams({ enabled, weekend, resolver, clock=Date.now, isForced=()=>false }) {
  const forced = isForced() === true;
  if (!enabled && !forced) return { streams:[], providers:[], updatedAt:null, window:{ active:false, reason:'mode-disabled', serverTime:clock(), nextCheckAt:clock()+CALENDAR_TTL, focusSession:null } };
  const forceTime = clock();
  const calendarWindow = await weekend.getWindow();
  let window = forced ? { ...calendarWindow, active:true, reason:'force-live', start:forceTime, end:forceTime+CALENDAR_TTL, nextCheckAt:forceTime+REFRESH_MS, serverTime:forceTime } : calendarWindow;
  if (!window.active) return { streams:[], providers:[], window, updatedAt:null };
  const result = await resolver.list();
  // A toggle while discovery is in flight must not leak the old window.
  if ((isForced() === true) !== forced) {
    const now=clock();
    return {streams:[], providers:[], updatedAt:null, window:{active:false, reason:'force-live-changed', serverTime:now, nextCheckAt:now+10000, focusSession:null}};
  }
  if (clock() >= window.end) {
    window = await weekend.getWindow();
    return { streams:[], providers:[], window:{...window, focusSession:window.focusSession || null}, updatedAt:null };
  }
  const now = clock();
  const binFailed = result.providers?.some(provider => provider.provider === 'bintv' && !provider.ok);
  window = { ...window, serverTime:now, nextCheckAt:Math.min(window.end, window.nextCheckAt, Number(result.updatedAt) + (binFailed ? 60_000 : REFRESH_MS)) };
  return { ...result, window };
}
module.exports={createRaceWeekend,parseWeekendWindows,windowAt,resolveAutoStreams,REFRESH_MS,CALENDAR_TTL,AFTER_RACE_START,chooseFocusSession,canonicalSessionSlug};
