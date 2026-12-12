'use strict';
/* Metadata-only discovery. Fixed catalogue endpoints, bounded responses, no video proxy. */
const crypto = require('node:crypto');
const PROVIDERS = {
  weelo: 'https://racinglap.net/api/v1/streams.json',
  ppv: 'https://api.ppv.st/api/streams',
  strmfree: 'https://strmfree.st/api/v1/streams',
  strmfreeSky: 'https://strmfree.st/api/v1/sources/skyf1',
  bintv: 'https://tim-streams.com/api/channels?source=bintv',
  timstreams: 'https://tim-streams.com/api/channels',
  cdnlive: 'https://api.cdnlivetv.tv/api/v1/channels/?user=cdnlivetv&plan=free',
  embdlol: 'https://api.realembeds.xyz/struct',
};
const isF1 = value => /(?:\bf\s*1\b|\bformula\s*1\b|\bskyf1\b)/i.test(String(value || ''));
function autoSessionSlug(value) {
  const text = String(value || '').toLowerCase().replace(/[_/]+/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
  if (!text) return '';
  if (/\b(?:sprint\s*(?:qualifying|shootout)|sprint\s*q|shootout)\b/.test(text)) return 'sprint-qualifying';
  if (/\b(?:free\s*)?practice\s*1\b|\bfp\s*1\b/.test(text)) return 'fp1';
  if (/\b(?:free\s*)?practice\s*2\b|\bfp\s*2\b/.test(text)) return 'fp2';
  if (/\b(?:free\s*)?practice\s*3\b|\bfp\s*3\b/.test(text)) return 'fp3';
  if (/\b(?:qualifying|quali)\b/.test(text)) return 'qualifying';
  if (/\bsprint\b/.test(text)) return 'sprint';
  if (/\brace\b/.test(text)) return 'race';
  return '';
}
function focusAutoStreams(streams, focus, now = Date.now()) {
  const focusSlug = autoSessionSlug(focus?.slug || focus?.name || '');
  const focusStart = Number(focus?.start);
  const focusEnd = Number(focus?.end);
  if (!focusSlug) return streams;
  const timed = Number.isFinite(focusStart) && Number.isFinite(focusEnd);
  const running = timed && now >= focusStart - 60 * 60_000 && now < focusEnd;
  return streams.filter((item) => {
    if (!item || item.alwaysLive === true) return true;
    // 24/7 channels and other feeds without session metadata are never session-specific.
    if (!item.eventSession) return true;
    const eventStart = Number(item.eventStart);
    const hasStart = timed && Number.isFinite(eventStart);
    const timeMatch = hasStart && eventStart >= focusStart - 30 * 60_000 && eventStart < focusEnd + 30 * 60_000;
    const slug = autoSessionSlug(item.eventSession);
    if (slug) return slug === focusSlug || timeMatch;
    // A live event card with no session in its name (BinTV's "Formula 1") carries the
    // whole broadcast, so it belongs to the session that is on or about to start.
    if (hasStart && eventStart >= focusStart - 2 * 3600_000 && eventStart < focusEnd + 30 * 60_000) return true;
    if (item.eventLive === true && running) return true;
    return false;
  });
}
const isLowQuality = value => /(?:^|[^a-z0-9])(?:360|480|540)p(?:$|[^a-z0-9])|(?:^|[^a-z0-9])sd(?:$|[^a-z0-9])/i.test(String(value || '').replace(/_/g, ' '));
const otherLang = value => { const s = String(value || '').trim().toLowerCase(); return Boolean(s && !/^(en|eng|english|en[-_][a-z]+)$/.test(s)); };
function safeUrl(value, hosts) {
  try { const u = new URL(String(value || '')); return u.protocol === 'https:' && !u.username && !u.password && hosts.includes(u.hostname.toLowerCase()) ? u.href : ''; } catch { return ''; }
}
function makeEntry(provider, name, url, lang, tag, extra = {}) {
  if (!name || !url) return null;
  const hash = crypto.createHash('sha256').update(`${provider}:${url}`).digest('hex').slice(0, 16);
  return { id: `auto-${provider}-${hash}`, label: String(name).trim().slice(0, 80), provider, url, tab: otherLang(lang) ? 'other' : 'en', tag: String(tag || provider).slice(0, 40), ...extra };
}
// A player can be reused for two sessions. Keep each session's control identity
// distinct instead of collapsing all of them onto the first event or the URL.
function withSessionIdentity(entry, provider, url, session, start) {
  if (!entry || !Number.isFinite(start)) return entry;
  entry.id = `auto-${provider}-${crypto.createHash('sha256').update(`${provider}:${url}:${session}:${start}`).digest('hex').slice(0,16)}`;
  return entry;
}
function parseWeelo(data, now) {
  const events = (Array.isArray(data?.events) ? data.events : []).filter(e => (e.series_key === 'f1' || /^formula\s*1$/i.test(e.series || '')) && Number(e.end) >= now - 3600);
  events.sort((a,b) => Number(Boolean(b.live)) - Number(Boolean(a.live)) || Number(a.start) - Number(b.start));
  const result=[];
  for (const event of events) {
    const session=String(event.session || event.type || 'Live event').trim().slice(0,120) || 'Live event';
    const start=Number(event.start);
    for (const c of Array.isArray(event.channels) ? event.channels : []) {
      if (!/^[A-Za-z0-9_-]{3,180}$/.test(String(c.stream || ''))) continue;
      const name = String(c.name || '').trim();
      const special = /data/i.test(name) ? 'data' : /tracker/i.test(name) ? 'feed' : /onboard|camera/i.test(name) || !/f1 tv|international|sky|world/i.test(name) ? 'onboard' : undefined;
      const url=`https://weellz.live/beta?stream=${encodeURIComponent(c.stream)}`;
      const entry = makeEntry('weelo', name, url, c.lang, event.live ? 'Weelo · Live' : 'Weelo · Upcoming', {eventSession:session,eventStart:start,...(special ? { special } : {})});
      if (entry) result.push(withSessionIdentity(entry,'weelo',url,session,start));
    }
  }
  return result;
}
// RacingLap publishes direct players; keep them intact and constrain to known player routes.
function racingLapPlayer(raw) {
  try {
    if (typeof raw !== 'string' || raw.length > 512) return '';
    const u=new URL(raw);
    if (u.protocol !== 'https:' || u.hostname !== 'weellz.live' || u.username || u.password || u.port || u.hash) return '';
    const key=u.pathname==='/beta'?'stream':u.pathname==='/at'?'id':'';
    if (!key || [...u.searchParams.keys()].some(k=>k!==key) || u.searchParams.getAll(key).length!==1 || !/^[A-Za-z0-9_-]{3,180}$/.test(u.searchParams.get(key)||'')) return '';
    return raw;
  } catch { return ''; }
}
function parseRacingLap(data, now) {
  if (!data || data.api !== 'racinglap' || data.version !== 1 || !Array.isArray(data.events)) throw Error('Invalid RacingLap catalogue');
  const types={fp1:'Practice 1',fp2:'Practice 2',fp3:'Practice 3',qualifying:'Qualifying',race:'Race',sprint:'Sprint',shootout:'Sprint Qualifying','sprint-qualifying':'Sprint Qualifying'};
  const events=data.events.filter(e=>e?.series?.key==='f1' && ['live','upcoming'].includes(e.state) && Number.isFinite(Date.parse(e.start)) && (!e.end || (Number.isFinite(Date.parse(e.end)) && Date.parse(e.end)>=now*1000-3600000)) && Array.isArray(e.channels));
  events.sort((a,b)=>Number(b.state==='live')-Number(a.state==='live') || Date.parse(a.start)-Date.parse(b.start));
  const result=[];
  for (const event of events) {
    // Special events such as FIA Awards can have no `type`; use their session name
    // rather than dropping the entire event. Unknown session labels remain bounded.
    const session=types[event.type] || String(event.session || event.type || 'Live event').trim().slice(0,120) || 'Live event';
    const start=Date.parse(event.start), end=Date.parse(event.end);
    for (const c of event.channels) {
      const name=String(c?.name || '').trim(); const url=racingLapPlayer(c?.embed);
      if (!name || !url || isLowQuality(name)) continue;
      const backups=(Array.isArray(c.backups)?c.backups:[]).map(racingLapPlayer).filter((v,i,a)=>v && v!==url && a.indexOf(v)===i).slice(0,5);
      const special=/\bdata\b/i.test(name)?'data':/driver\s*tracker/i.test(name)?'feed':c.onboard===true?'onboard':undefined;
      const entry=makeEntry('weelo',name,url,c.language,'RacingLap',{eventSession:session,eventStart:start,eventLive:event.state==='live',...(Number.isFinite(end)?{eventEnd:end}:{}),...(special?{special}:{}),...(backups.length?{backups}:{})});
      if (entry) result.push(withSessionIdentity(entry,'weelo',url,session,start));
    }
  }
  if (events.some(event=>event.channels.length) && !result.length) throw Error('No valid RacingLap players');
  return result;
}
function parsePpv(data, now) {
  const result = [];
  for (const group of Array.isArray(data?.streams) ? data.streams : []) for (const item of Array.isArray(group.streams) ? group.streams : []) {
    const description = `${group.category || ''} ${item.name || ''} ${item.tag || ''} ${item.source_tag || ''} ${item.category_name || ''} ${item.uri_name || ''} ${item.iframe || ''}`;
    if (/\b(?:moto\s*gp|formula\s*[23e]\b|f[23]\s+championship|indycar|nascar|wrc|wec)\b/i.test(description)) continue;
    if (!(isF1(description) || /\/embed\/f1\//i.test(description) || /\bgrand\s*prix\b/i.test(description)) || (item.ends_at && Number(item.ends_at) < now)) continue;
    const rows = [item, ...(Array.isArray(item.substreams) ? item.substreams : [])];
    const isSd = row => isLowQuality(`${row.uri_name || ''} ${row.iframe || ''} ${row.source_tag || ''} ${row.name || ''}`) || /_540p(?:[?#]|$)/i.test(row.iframe || '');
    const rowUrl = row => safeUrl(row.iframe, ['taifood-blog.asia']);
    const hdUrls = new Set(rows.filter(row => !isSd(row)).map(row => `${rowUrl(row)}|${String(row.locale || item.locale || '').toLowerCase()}`));
    for (const row of rows) {
      const sd = isSd(row);
      const rawUrl = rowUrl(row);
      // Only match an explicitly published 540p sibling of the same player and language.
      const hdUrl = sd ? rawUrl.replace(/_540p(?=([?#]|$))/i, '') : rawUrl;
      if (sd && hdUrl !== rawUrl && hdUrls.has(`${hdUrl}|${String(row.locale || item.locale || '').toLowerCase()}`)) continue;
      const sibling = !sd && rows.find(candidate => isSd(candidate) && rowUrl(candidate) === `${rawUrl}_540p` && String(candidate.locale || item.locale || '').toLowerCase() === String(row.locale || item.locale || '').toLowerCase());
      const sdUrl = sibling ? rowUrl(sibling) : '';
      const url = safeUrl(row.iframe, ['taifood-blog.asia']);
      // PPV uses the same Sky caption for different audio feeds. Only label the
      // language when this individual row explicitly supplies it; do not infer
      // a substream's language from its parent event.
      const tag = String(row.source_tag || 'PPV').trim();
      const locale = String(row.locale || '').trim().toLowerCase().split(/[-_]/)[0];
      const language = ({ it: 'IT', de: 'DE' })[locale];
      const displayTag = language && /\bsky\s+sports?\b/i.test(tag) && !new RegExp(`(?:^|[^a-z])${language}(?:$|[^a-z])`, 'i').test(tag)
        ? `${tag.slice(0, 35).trimEnd()} · ${language}` : tag;
      const entry = makeEntry('ppv', row.name || item.name, url, row.locale || item.locale, displayTag, {eventSession:String(item.name || '').trim().slice(0,120), ...(Number.isFinite(Number(item.starts_at)) ? {eventStart:Number(item.starts_at) * 1000} : {}), ...(Number.isFinite(Number(item.ends_at)) ? {eventEnd:Number(item.ends_at) * 1000} : {}), ...(item.always_live === 1 || item.always_live === true || group.always_live === true ? {alwaysLive:true} : {}), ...(sdUrl ? {sdUrl} : {}), ...(sd ? {quality:'SD'} : {})});
      if (entry) result.push(entry);
    }
  }
  return result;
}
function parseStrmfree(data) {
  const result=[];
  for (const row of Array.isArray(data?.streams) ? data.streams : []) {
    if (!isF1(`${row.name || ''} ${row.league || ''} ${row.stream_key || ''}`)) continue;
    const entries = [row, ...(Array.isArray(row.sources) ? row.sources : []), ...(Array.isArray(row.additional_sources) ? row.additional_sources : [])];
    for (const source of entries) {
      if (!source || typeof source !== 'object' || source.live === false) continue;
      const url = safeUrl(source.url || source.iframe || source.embed_url, ['strmfree.st','streamfree.top']);
      if (!url || isLowQuality(`${source.quality || ''} ${url}`)) continue;
      const parsed = new URL(url);
      if (parsed.port || parsed.search || parsed.hash || !/^\/embed\/[a-z0-9-]{1,40}\/[a-z0-9_%.-]{1,180}$/i.test(parsed.pathname) || parsed.pathname.includes('..')) continue;
      const entry = makeEntry('strmfree', source.broadcast || source.name || row.name, url, source.lang || source.language, source.quality || 'StreamFree', url === 'https://strmfree.st/embed/racing/skyf11080p' ? {sourceId:'sky-strmfree'} : {});
      if (entry) result.push(entry);
    }
  }
  return result;
}
function parseStrmfreeSky(data) {
  if (String(data?.stream_key || '').toLowerCase() !== 'skyf1') return [];
  return parseStrmfree({streams:[{name:'Sky Sports F1', sources:(Array.isArray(data.sources) ? data.sources : []).filter(s => s?.live === true)}]}).map(entry => ({...entry, sourceId:'sky-strmfree'}));
}
// BinTV rotates player IDs. Only its known wrappers and narrowly allowed player hosts are eligible.
function binTVPlayer(value) {
  try {
    const wrapper = new URL(String(value || ''));
    if (wrapper.hostname === 'bintv-app.pages.dev') {
      if (wrapper.protocol === 'https:' && !wrapper.username && !wrapper.password && !wrapper.port && !wrapper.search && !wrapper.hash && /^\/watch\/[a-z0-9-]+\/admin\/[a-z0-9-]+$/i.test(wrapper.pathname)) return wrapper.href;
      return '';
    }
    if (wrapper.protocol !== 'https:' || wrapper.hostname !== 'bintv-sources.pages.dev' || wrapper.username || wrapper.password || wrapper.port || wrapper.pathname !== '/' || wrapper.hash || [...wrapper.searchParams.keys()].some(k => k !== 'id') || wrapper.searchParams.getAll('id').length !== 1) return '';
    const id = wrapper.searchParams.get('id') || '';
    if (!/^[A-Za-z0-9_-]{1,240}$/.test(id)) return '';
    const decoded = Buffer.from(id, 'base64url').toString('utf8');
    if (Buffer.from(decoded, 'utf8').toString('base64url') !== id) return '';
    const player = new URL(decoded);
    if (player.protocol !== 'https:' || !['ehgembxe.cfd', 'shoewiki.click', 'prodigyliquise.ddns.net', 'bintv-app.pages.dev'].includes(player.hostname) || player.port || player.username || player.password || player.search || player.hash || !(/^(?:\/bintv\/[a-z0-9-]{1,160}|\/watch\/[a-z0-9-]+\/admin\/[a-z0-9-]+)$/i.test(player.pathname))) return '';
    return `https://bintv-sources.pages.dev/?id=${id}`;
  } catch { return ''; }
}
// BinTV's current site builds its 24/7 directory from TimStreams, then wraps
// validated /bintv/ players. Never trust arbitrary catalogue URLs.
function normalizeBinTVChannels(data) {
  if (!Array.isArray(data?.channels)) throw Error('Invalid BinTV channel catalogue');
  return {'24/7 Channels': data.channels.slice(0,2000).map(c => ({
    Name: c?.name, Status:'live', Streams:(Array.isArray(c?.streams) ? c.streams : []).slice(0,30).flatMap(stream => {
      try {
        const u=new URL(String(stream?.url || ''));
        if (u.protocol !== 'https:' || u.hostname !== 'prodigyliquise.ddns.net' || u.username || u.password || u.port || u.search || u.hash || !/^\/[a-z0-9-]{1,160}$/i.test(u.pathname)) return [];
        const encoded=Buffer.from(`https://prodigyliquise.ddns.net/bintv${u.pathname}`).toString('base64url');
        return [{Name:stream.name, Iframe:`https://bintv-sources.pages.dev/?id=${encoded}`}];
      } catch { return []; }
    })
  }))};
}
const BINTV_EVENT_FEED = 'https://raw.githubusercontent.com/sm-monirulislam/Upcoming-and-Live-Sports-Data/main/Sports_data.json';
const BINTV_TIM_EVENTS = 'https://tim-streams.com/api/live-upcoming';
// BinTV's own player wrapper. The watch page embeds this address for a single
// source; the full watch page is never embedded.
const BINTV_WRAPPER = 'https://bintv-sources.pages.dev/?id=';
const BINTV_PLAYER = 'https://bintvccs.pages.dev/player/';
const bintvDay = start => new Date(start).toISOString().slice(0, 10).replace(/-/g, '');
const bintvSlug = value => String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const bintvWrap = url => BINTV_WRAPPER + Buffer.from(url, 'utf8').toString('base64url');
const sessionShort = title => {
  const text = String(title || '').toLowerCase();
  if (/\bsprint[\s-]*(?:qualifying|shootout)\b/.test(text)) return 'Sprint Qualifying';
  if (/\bsprint\b/.test(text)) return 'Sprint';
  if (/\b(?:free\s*)?practice\s*1\b|\bfp\s*1\b/.test(text)) return 'FP1';
  if (/\b(?:free\s*)?practice\s*2\b|\bfp\s*2\b/.test(text)) return 'FP2';
  if (/\b(?:free\s*)?practice\s*3\b|\bfp\s*3\b/.test(text)) return 'FP3';
  if (/\bqualifying\b/.test(text)) return 'Qualifying';
  if (/\brace\b/.test(text)) return 'Race';
  return '';
};
// Feed sources play through BinTV's player page, which carries the ClearKey data.
function bintvFeedPlayer(stream, title) {
  const u = String(stream?.stream_url || '').trim();
  if (!/^https:\/\/[^\s"'<>]{1,1800}$/i.test(u)) return '';
  const params = { u };
  if (stream.kid && stream.key) { params.k = String(stream.kid); params.s = String(stream.key); }
  if (stream.referer) params.r = String(stream.referer);
  if (stream.user_agent) params.a = String(stream.user_agent);
  if (title) params.t = title;
  return bintvWrap(`${BINTV_PLAYER}?d=${Buffer.from(JSON.stringify(params), 'utf8').toString('base64url')}`);
}
// TimStreams sources are player pages under a fixed /bintv/ path.
function bintvTimPlayer(url) {
  try {
    const u = new URL(String(url || ''));
    if (u.protocol !== 'https:' || u.hostname !== 'prodigyliquise.ddns.net' || u.username || u.password || u.port || u.search || u.hash || !/^\/[a-z0-9-]{1,160}$/i.test(u.pathname)) return '';
    return bintvWrap(`https://prodigyliquise.ddns.net/bintv${u.pathname}`);
  } catch { return ''; }
}
// Streaming-app sources such as FanCode are not TV channels and never carry the session.
const BINTV_EVENT_SOURCE_BLOCKLIST = /fancode|sony\s*liv|netflix|paramount|hotstar|jio\s*cinema|voot|zee\s*(?:5|zest)|prime\s*video|peacock|disney/i;
function bintvSourceEntry(playerUrl, sourceName, title, start, live) {
  const session = sessionShort(title);
  const name = String(sourceName || '').trim();
  if (!playerUrl || !name || name.length > 100 || isLowQuality(name) || BINTV_EVENT_SOURCE_BLOCKLIST.test(name)) return null;
  const lang = /italy|italia|italian/i.test(name) ? 'it' : /\bbr\b|sportv|portuguese/i.test(name) ? 'pt' : /canal\s*\+|canal plus|auvio|rtbf|french/i.test(name) ? 'fr' : /canal|spanish|espanol/i.test(name) ? 'es' : /german|deutsch/i.test(name) ? 'de' : /arabic|bein/i.test(name) ? 'ar' : 'en';
  return makeEntry('bintv', session ? `${name} · ${session}` : name, playerUrl, lang, 'BinTV · Event', {eventSession:String(title || '').slice(0, 120), eventStart:start, bintvEvent:true, ...(live ? {eventLive:true} : {})});
}
// Every .mpd source of an F1 feed card becomes its own player entry.
function parseBinTVEventPages(data, now) {
  if (!Array.isArray(data?.matches)) throw Error('Invalid BinTV event catalogue');
  const out=[];
  for (const event of data.matches.slice(0,2000)) {
    const info=event?.eventInfo || {}, raw=String(event?.event_name || '').trim(), league=String(info.eventName || '').trim();
    const a=String(info.teamA || '').trim(), b=String(info.teamB || '').trim();
    // The page titles a card with identical sides by its league name.
    const name=(a && a===b) ? (league || a) : raw;
    const text=`${name} ${league} ${raw}`;
    if (!name || !isF1(text) || /\b(?:formula\s*[23e]|f[23]\b|f1\s*academy|motogp)\b/i.test(text) || String(event.status || '').toUpperCase() === 'FINISHED') continue;
    const m=String(info.startTime || '').match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AP]M)$/i);
    if (!m) continue;
    const h=Number(m[4])%12+(m[7].toUpperCase()==='PM'?12:0);
    const start=Date.UTC(+m[3],+m[2]-1,+m[1],h,+m[5],+(m[6] || 0))-6*3600000;
    if (!Number.isFinite(start) || start > now+3600000 || start < now-8*3600000) continue;
    const seen=new Set(), sources=[], counts={};
    for (const stream of Array.isArray(event.streams) ? event.streams : []) {
      const url=String(stream?.stream_url || '').trim();
      if (!/\.mpd(?:[?#]|$)/i.test(url)) continue;
      const key=url+'|'+(stream.key || ''); if (seen.has(key)) continue; seen.add(key);
      const label=String(stream.channel_name || '').trim() || `Stream ${sources.length+1}`;
      const count=(counts[label.toLowerCase()]=(counts[label.toLowerCase()] || 0)+1);
      sources.push({ stream, label: count > 1 ? label.replace(/( \(IOS\))?$/, ' '+count+'$1') : label });
    }
    if (!sources.length) continue;
    const live=String(event.status || '').toUpperCase() === 'LIVE' || start <= now+3600000;
    for (const { stream, label } of sources) { const entry=bintvSourceEntry(bintvFeedPlayer(stream, name), label, name, start, live); if (entry) out.push(entry); }
  }
  return out;
}
// TimStreams lists its own F1 event cards; each source is a player entry too.
function parseBinTimEvents(data, now) {
  if (!Array.isArray(data?.events)) throw Error('Invalid TimStreams events');
  const result=[];
  for (const event of data.events.slice(0,1000)) {
    const title=String(event?.name || '').trim(), slug=String(event?.url || '');
    // TimStreams times carry no zone; the page reads them as UTC-05:00.
    const start=Date.parse(String(event?.time || '').replace(/^(\d{4}-\d\d-\d\dT\d\d:\d\d)$/, '$1-05:00'));
    if (event?.vip === true || !title || !isF1(`${title} ${slug}`) || !/\b(?:grand\s*prix|formula\s*1|f1)\b/i.test(title) || /\b(?:formula\s*[23e]|f[23]\b|f1\s*academy|motogp)\b/i.test(title) || !/\b(?:practice|fp[123]|qualifying|race|sprint|shootout)\b/i.test(title) || !Number.isFinite(start) || Math.abs(now-start)>36*3600000) continue;
    const seen=new Set();
    for (const stream of Array.isArray(event.streams) ? event.streams : []) {
      const url=String(stream?.url || '').trim();
      if (stream?.vip === true || seen.has(url)) continue;
      seen.add(url);
      const entry=bintvSourceEntry(bintvTimPlayer(url), String(stream?.name || '').trim(), title, start, start <= now+3600000);
      if (entry) result.push(entry);
    }
  }
  return result;
}
// Region-specific channels with documented F1 coverage; these are mixed-sport
// 24/7 feeds, so they can show other programmes between F1 sessions.
const F1_BROADCAST_CHANNELS = [
  ['bein-sports-mena-8', 'beIN Sports MENA 8', 'beIN Sports 8 · Arabic', 'ar'],
  ['bein-sports-mena-english-1', 'beIN Sports MENA English 1', 'beIN Sports English 1 · MENA', 'en'],
  ['bein-sports-mena-english-2', 'beIN Sports MENA English 2', 'beIN Sports English 2 · MENA', 'en'],
  ['bein-sports-english-1', 'beIN Sports English 1', 'beIN Sports English 1 · MENA', 'en'],
  ['bein-sports-english-2', 'beIN Sports English 2', 'beIN Sports English 2 · MENA', 'en'],
  ['bein-4k', 'beIN 4K', 'beIN 4K · MENA', 'ar'],
  ['bein-sports-turkey-4', 'beIN Sports Turkey 4', 'beIN Sports 4 · Türkiye', 'tr'],
  ['bein-sports-1-indonesia', 'beIN Sports 1 Indonesia', 'beIN Sports 1 · Indonesia', 'id'],
  ['canal-plus-france', 'CANAL+ FRANCE', 'CANAL+ · France', 'fr'],
  ['canal-sport-france', 'CANAL+ Sport FRANCE', 'CANAL+ Sport · France', 'fr'],
  ['canal-sport-360-france', 'CANAL+ Sport 360 FRANCE', 'CANAL+ Sport 360 · France', 'fr'],
  ['canal-formula-1-france', 'CANAL+ Formula 1 FRANCE', 'CANAL+ Formula 1 · France', 'fr'],
];
function parseBinTV(data) {
  const channels = Array.isArray(data?.['24/7 Channels']) ? data['24/7 Channels'] : [];
  const result = [];
  for (const channel of channels) {
    if (String(channel?.Name || '').trim().toLowerCase() !== 'sky sports f1' || String(channel.Status || '').toLowerCase() !== 'live') continue;
    for (const stream of Array.isArray(channel.Streams) ? channel.Streams : []) {
      const name = String(stream?.Name || '').trim();
      if (!name || name.length > 100 || isLowQuality(name)) continue;
      const entry = makeEntry('bintv', `Sky Sports F1 · ${name}`, binTVPlayer(stream.Iframe), /\b(?:Italian|German|Spanish|French|Portuguese|Arabic)\b/i.test(name) ? 'other' : 'en', 'BinTV');
      if (entry) result.push(entry);
    }
  }
  for (const channel of channels) {
    const label = String(channel?.Name || '').trim();
    if (!/^(DAZN F1|Sky Sport F1 Italia)$/i.test(label) || String(channel?.Status || '').toLowerCase() !== 'live') continue;
    for (const stream of Array.isArray(channel.Streams) ? channel.Streams : []) {
      if (isLowQuality(String(stream?.Name || ''))) continue;
      const entry = makeEntry('bintv', label, binTVPlayer(stream?.Iframe), /^DAZN/i.test(label) ? 'es' : 'it', 'BinTV');
      if (entry) result.push(entry);
    }
  }
  // Sky Main Event sometimes shows F1, but is a general sports channel.
  for (const channel of channels) {
    if (String(channel?.Name || '').trim().toLowerCase() !== 'sky sports main event' || String(channel?.Status || '').toLowerCase() !== 'live') continue;
    for (const stream of Array.isArray(channel.Streams) ? channel.Streams : []) {
      if (isLowQuality(String(stream?.Name || ''))) continue;
      const name=String(stream?.Name || '').trim();
      const label=/^(?:4k(?: hevc)?|uhd)$/i.test(name) ? `Sky Sports Main Event · ${name}` : 'Sky Sports Main Event';
      const entry=makeEntry('bintv',label,binTVPlayer(stream?.Iframe),'en','BinTV · 24/7');
      if (entry) result.push(entry);
    }
  }
  // The named 24/7 motorsport channel is general programming, not an F1-only feed.
  for (const channel of channels) {
    if (String(channel?.Name || '').trim().toLowerCase() !== 'supersport motorsport' || String(channel?.Status || '').toLowerCase() !== 'live') continue;
    for (const stream of Array.isArray(channel.Streams) ? channel.Streams : []) {
      if (isLowQuality(String(stream?.Name || ''))) continue;
      const entry = makeEntry('bintv', 'SuperSport Motorsport', binTVPlayer(stream?.Iframe), 'en', 'BinTV');
      if (entry) result.push(entry);
    }
  }
  // BinTV's 24/7 listings also include the Australian and NZ F1 broadcasters.
  for (const [, name, label, lang] of [...F1_BROADCAST_CHANNELS,
    ['fox-sports-506', 'Fox Sports 506', 'Fox Sports 506', 'en'],
    ['sky-sport-1-nz', 'Sky Sport 1 NZ', 'Sky Sport 1 · NZ', 'en'],
  ]) {
    for (const channel of channels) {
      if (String(channel?.Name || '').trim().toLowerCase() !== name.toLowerCase() || String(channel?.Status || '').toLowerCase() !== 'live') continue;
      for (const stream of Array.isArray(channel.Streams) ? channel.Streams : []) {
        if (isLowQuality(String(stream?.Name || ''))) continue;
        const entry=makeEntry('bintv',label,binTVPlayer(stream?.Iframe),lang,'BinTV · 24/7');
        if (entry) result.push(entry);
      }
    }
  }
  // Live F1 weekend events only. A generic Grand Prix is not enough: require a
  // clearly F1-specific broadcast and reject other series. Unknown names fail closed.
  const events = [...(Array.isArray(data?.['Live Events']) ? data['Live Events'].map(event=>({event,expected:'live'})) : []), ...(Array.isArray(data?.['Upcoming Events']) ? data['Upcoming Events'].map(event=>({event,expected:'upcoming'})) : [])];
  for (const {event, expected} of events) {
    const title=String(event?.Name || '').trim();
    const streams=Array.isArray(event?.Streams) ? event.Streams : [];
    const status=String(event?.Status || '').toLowerCase();
    if (status !== expected || !/motorsport/i.test(String(event?.Category || '')) || /\b(?:moto\s*gp|formula\s*[23e]|f[23]\b|f1\s*academy|indycar|nascar)\b/i.test(title)) continue;
    const raceName = /\b(?:australian|chinese|japanese|miami|canadian|monaco|barcelona(?:-catalunya)?|austrian|british|belgian|hungarian|dutch|italian|spanish|azerbaijan|bahrain|singapore|united states|mexico city|brazilian|sao paulo|são paulo|las vegas|qatar|abu dhabi)\s+grand\s+prix\b/i.test(title);
    const isSession = /\b(?:practice|fp[123]|qualifying|race|sprint|shootout)\b/i.test(title);
    if (!(isF1(title) || (/\bgrand\s*prix\b/i.test(title) && streams.some(s=>/^sky sports f1(?:\s|$)/i.test(String(s?.Name || '')))) || (raceName && isSession))) continue;
    for (const stream of streams) {
      const raw=String(stream?.Name || '').trim();
      const match=raw.match(/^(Apple TV|Sky Sports F1|SuperSport MotorSport|Fox Sports 506|DAZN F1|Eleven Sports 1)(?:\s+(4K(?:\s+HEVC)?|UHD))?$/i);
      if (!raw || raw.length > 100 || isLowQuality(raw)) continue;
      const labels={'apple tv':'Apple TV','sky sports f1':'Sky Sports F1','supersport motorsport':'SuperSport MotorSport','fox sports 506':'Fox Sports 506','dazn f1':'DAZN F1','eleven sports 1':'Eleven Sports 1'};
      const label=match ? labels[match[1].toLowerCase()] : raw;
      const lang=label==='DAZN F1'?'es':label==='Eleven Sports 1'?'pl':/\b(?:spanish|italian|german|french|arabic|portuguese)\b/i.test(raw)?'other':'en';
      const entry=makeEntry('bintv',label,binTVPlayer(stream.Iframe),lang,(match?.[2] || /\b(?:4k|uhd)\b/i.test(raw))?'4K':status === 'upcoming'?'BinTV · Upcoming':'BinTV',{eventSession:title.slice(0,120)});
      // A single player may serve different sessions: retain each session separately.
      if (entry) { entry.id=`auto-bintv-${crypto.createHash('sha256').update(`bintv:${entry.url}:${title.toLowerCase()}`).digest('hex').slice(0,16)}`; result.push(entry); }
    }
  }
  return result;
}
const CDN_NAMES = new Set(['Sky Sports F1 FHD UK', 'DAZN F1 FHD']);
function parseCdnLive(data) {
  return (Array.isArray(data?.channels) ? data.channels : []).flatMap(row => {
    if (!CDN_NAMES.has(row?.name) || String(row.status).toLowerCase() !== 'online') return [];
    const name = row.name;
    const url = `https://cdnlivetv.tv/api/v1/channels/player/?name=${encodeURIComponent(name)}&code=&user=cdnlivetv&plan=free`;
    const entry = makeEntry('cdnlive', name, url, /DAZN/.test(name) ? 'es' : 'en', 'CDNLive · Backup', {sourceId:'sky-f1-uk'});
    return entry ? [entry] : [];
  });
}
function parseEmb(data) {
  const result=[];
  // Explicit current channel aliases plus historical race-prefixed F1 names.
  // Do not infer that a generic Sky Sports or motorsport channel is F1.
  const aliases = {
    f1skynz: ['F1 · Sky NZ', 'en'], f1fox506: ['F1 · Fox Sports 506', 'en'], f1fox4k: ['F1 · Fox Sports 4K', 'en'],
    f1deu: ['F1 · German', 'de'], f1ita: ['F1 · Italian', 'it'], f1esp: ['F1 · Spanish', 'es'],
    skyf1: ['Sky Sports F1', 'en'], skyf1en: ['Sky Sports F1', 'en'], skyf1uk: ['Sky Sports F1', 'en'], f1atvp: ['Apple TV', 'en'], f1atv: ['Apple TV', 'en'], f1appletv: ['Apple TV', 'en'],
    daznf1: ['DAZN F1', 'es'], dznf1: ['DAZN F1', 'es'], deuf1: ['F1 · German', 'de'], espf1: ['F1 · Spanish', 'es'], itaf1: ['F1 · Italian', 'it'], daznf1hd: ['DAZN F1', 'es'], skyf1de: ['Sky F1 · DE', 'de'],
    skyf1it: ['Sky F1 · IT', 'it'], skyeventit: ['Sky Event IT', 'it'], skyeventit2: ['Sky Event IT 2', 'it'], skyf1uhd: ['Sky F1 UHD', 'en'],
    f1uhd: ['F1 UHD', 'en'], uhdf1: ['F1 UHD', 'en'], f1506: ['Fox Sports 506', 'en'], '506f1': ['Fox Sports 506', 'en'], atvf1: ['Apple TV', 'en'], f1de: ['Sky F1 · DE', 'de'],
    f1drivertracker: ['Driver Tracker', 'en'], f1pitlane: ['Pit Lane', 'en'],
    f1lewis: ['Lewis Hamilton', 'en'], f1kimi: ['Kimi Antonelli', 'en'],
    f1mixedonboard: ['Mixed Onboard', 'en'], f1timingchannel: ['Data Channel', 'en'], f1stroll: ['Lance Stroll', 'en'],
  };
  const channels = Array.isArray(data?.channels) ? data.channels : [];
  const flatOf = c => String(c?.channelname || c?.name || '').trim().toLowerCase().replace(/[\s_-]+/g, '');
  const validId = c => /^[a-zA-Z0-9_-]{1,100}$/.test(String(c?.id || ''));
  const embed = c => `https://realembeds.xyz/embed/${encodeURIComponent(c.id)}`;
  /* Sky's HD and SD feeds are two channels now (F1SkyF1HD and F1-SkyGBSD; earlier skyf1 and
     skyf1sd). They are one chip: HD leads the EMB group and carries the SD channel as its second
     quality, which the player draws as an HD / SD switch. With no HD channel listed, the SD one
     is the Sky chip on its own. */
  const isSkyHd = flat => /^(?:skyf1|skyf1en|skyf1uk|f1skyf1hd)$/.test(flat);
  const isSkySd = flat => /^(?:skyf1sd|f1skygbsd)$/.test(flat);
  const skyHd = channels.find(c => isSkyHd(flatOf(c)) && validId(c));
  const skySd = channels.find(c => isSkySd(flatOf(c)) && validId(c));
  if (skyHd) { const entry=makeEntry('embdlol','Sky Sports F1',embed(skyHd),'en','EMB',skySd?{sdUrl:embed(skySd)}:{}); if (entry) result.push(entry); }
  else if (skySd) { const entry=makeEntry('embdlol','Sky Sports F1',embed(skySd),'en','SD',{quality:'SD'}); if (entry) result.push(entry); }
  for (const c of channels) {
    const name=String(c?.channelname || c?.name || '').trim();
    const flat=flatOf(c);
    if (isSkyHd(flat) || isSkySd(flat)) continue;
    const alias=aliases[flat];
    if ((!alias && !/^f1(?:[\s_-]|[a-z0-9])/i.test(name)) || isLowQuality(name) || /(?:360|480|540)p|\b(?:replay|recording)\b/i.test(name) || !validId(c)) continue;
    const other = /spanish|italian|german|(?:esp|ita|deu|skyit|skyde)$/i.test(name);
    const entry=makeEntry('embdlol', alias?.[0] || name, embed(c), alias?.[1] || (other ? 'other' : 'en'), 'EMB');
    if(entry)result.push(entry);
  }
  return result;
}
// These 24/7 channels carry other programmes too: their presence is not proof
// that F1 is currently on air, nor that the provider's player is healthy.
function parseZliveMotorsport(data) {
  const rows = Array.isArray(data?.channels) ? data.channels : [];
  const names = {
    'supersport motorsport': ['SuperSport Motorsport', 'en'],
    'bein sports mena 8': ['beIN Sports 8 · Arabic', 'ar'],
    'canal+ sport 360 france': ['CANAL+ Sport 360 · France', 'fr'],
  };
  return rows.flatMap(row => {
    const id=String(row?.id || '').trim();
    const info=names[String(row?.name || '').trim().toLowerCase()];
    if (!info || row.live !== true || !/^[a-z0-9_-]{1,150}$/i.test(id) || isLowQuality(`${row.name} ${row.quality || ''}`)) return [];
    const entry=makeEntry('zlive', info[0], `https://zlive.st/embed/${encodeURIComponent(id)}`, info[1], 'ZLive · 24/7');
    return entry ? [entry] : [];
  });
}
// Include all named channels the provider lists on a live F1 event.
// Construct URLs ourselves; the upstream player may still report unavailable.
function parseMatchoraF1(data, now) {
  if (!Array.isArray(data?.events)) throw Error('Invalid Matchora catalogue');
  const out=[], seen=new Set();
  for (const event of data.events.slice(0,1000)) {
    const description = `${event?.sport || ''} ${event?.league || ''} ${event?.home || ''} ${event?.away || ''}`;
    const kickoff=Number(event?.kickoff);
    if (event?.live !== true || event?.finished === true || !isF1(description) || /\b(?:formula\s*[23e]|f[23]\b|f1\s*academy|motogp)\b/i.test(description) || !Number.isFinite(kickoff) || kickoff <= 0 || kickoff > now) continue;
    for (const channel of Array.isArray(event.channels) ? event.channels : []) {
      const id=String(channel?.id || ''), name=String(channel?.name || '').trim(), country=String(channel?.country || '');
      if (!/^[0-9]{1,16}$/.test(id) || channel.playing !== true || channel.dead === true || isLowQuality(`${name} ${channel.quality || ''}`)) continue;
      // Any named, live channel on an explicitly F1 event is a candidate.
      if (!name || name.length > 120) continue;
      const language=String(channel.lang || '').trim();
      const countryLabels={'🇫🇷':'France','🇵🇱':'Poland','🇹🇷':'Türkiye','🇦🇺':'Australia'};
      const region=countryLabels[country] || '';
      let label=name, lang=language || 'other';
      if (/^CANAL\+\s*SPORT$/i.test(name) && region === 'France') { label='CANAL+ Sport · France'; lang=language || 'fr'; }
      else if (/^CANAL\+$/i.test(name) && region === 'France') { label='CANAL+ · France'; lang=language || 'fr'; }
      else if (/^BEIN\s+SPORTS?\s+ENGLISH\s+2$/i.test(name)) { label='beIN Sports English 2'; lang='en'; }
      else if (/^BEIN\s+SPORTS?\s+(?:MENA\s+)?8$/i.test(name) && /^(?:ar|arabic)$/i.test(language)) { label='beIN Sports 8 · Arabic'; lang='ar'; }
      else if (region) label=`${name} · ${region}`;
      if (!label || seen.has(id)) continue;
      const entry=makeEntry('matchora',label,`https://matchora.st/embed/channel/${id}`,lang,'Matchora · Live');
      if (entry) { seen.add(id); out.push(entry); }
    }
  }
  return out;
}
// Discover every free published player for the selected F1 and Main Event channels.
function parseTimChannels(data) {
  const channels = [
    ['sky-sports-f1', 'Sky Sports F1', 'en'],
    ['sky-sport-f1-italia', 'Sky Sport F1 Italia', 'it'],
    ['dazn-f1', 'DAZN F1', 'es'],
    ['sky-sports-main-event', 'Sky Sports Main Event', 'en'],
    ...F1_BROADCAST_CHANNELS.map(([slug, , label, lang]) => [slug, label, lang]),
  ];
  const rows = Array.isArray(data?.channels) ? data.channels : [];
  return channels.flatMap(([slug, label, defaultLang]) => {
    const channel = rows.find(row => row?.url === slug && row.vip !== true);
    const streams = Array.isArray(channel?.streams) ? channel.streams : [];
    return streams.flatMap(stream => {
      if (!stream || stream.vip === true || !stream.url) return [];
      let url;
      try {
        const u = new URL(stream.url);
        if (u.protocol !== 'https:' || u.hostname !== 'shoewiki.click' || u.username || u.password || u.port || u.search || u.hash || !/^\/[a-z0-9-]{1,160}$/i.test(u.pathname)) return [];
        url = u.href;
      } catch { return []; }
      const name = String(stream.name || '').trim();
      const lang = /italian/i.test(name) ? 'it' : /german/i.test(name) ? 'de' : /spanish/i.test(name) ? 'es' : defaultLang;
      const display = /^(english|italian|german|spanish|4k(?: hevc)?|uhd)$/i.test(name) ? `${label} · ${name}` : label;
      const entry = makeEntry('timstreams', display, url, lang, 'TimStreams');
      return entry ? [entry] : [];
    });
  });
}

// A feed's control identity is independent of rotating player URLs. Truly
// indistinguishable catalogue rows fall back to their per-URL identity.
function withAutoControlKeys(streams) {
  const keys=streams.map(item=>{
    const label=String(item.label||'').trim().toLowerCase();
    const tag=item.provider==='ppv' ? String(item.tag||'').trim().toLowerCase() : '';
    return crypto.createHash('sha256').update(JSON.stringify([item.provider,label,tag,item.tab||'en',item.special||''])).digest('hex').slice(0,32);
  });
  const counts=new Map(); for(const key of keys) counts.set(key,(counts.get(key)||0)+1);
  return streams.map((item,i)=>({...item,controlKey:`auto-${counts.get(keys[i])>1 ? crypto.createHash('sha256').update(keys[i]+':'+item.id).digest('hex').slice(0,32) : keys[i]}`}));
}

// Bound decoded provider data while reading, not after buffering an arbitrary body.
async function readBoundedCatalogue(response, maxBytes = 2_000_000) {
  const length = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(length) && length > maxBytes) { try { await response.body?.cancel(); } catch {} throw Error('Catalogue too large'); }
  if (!response.body?.getReader) {
    // Test doubles and older implementations without a readable stream.
    const text = await response.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) throw Error('Catalogue too large');
    return text;
  }
  const reader = response.body.getReader(), chunks = []; let total = 0;
  try {
    while (true) {
      const {done, value} = await reader.read(); if (done) break;
      total += value.byteLength;
      if (total > maxBytes) { try { await reader.cancel(); } catch {} throw Error('Catalogue too large'); }
      chunks.push(value);
    }
    return Buffer.concat(chunks, total).toString('utf8');
  } finally { reader.releaseLock?.(); }
}

// A stalled upstream body or resolver must not keep discovery pending forever.
function withDeadline(promise, ms) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer=setTimeout(() => reject(Error('Discovery deadline exceeded')), ms); })]).finally(() => clearTimeout(timer));
}
function createAutoResolver({ fetcher = fetch, ttl = 600000, clock = Date.now, resolveDynamic = null } = {}) {
  let cached=null, expires=0, pending=null, revision=0;
  // Retain only a recent, successfully fetched EMB catalogue; never refresh its age on failures.
  let lastEmb = null, lastBinTV = null;
  const EMB_STALE_MAX_MS = 20 * 60_000;
  const BINTV_STALE_MAX_MS = 20 * 60_000;
  async function list({force = false} = {}) {
    if(!force && cached && clock()<expires)return cached;
    if(pending)return pending;
    const startedRevision = revision;
    pending=(async()=>{
      // Resolve optional backups concurrently with provider catalogues.
      const extraFeeds=(async()=>{
        const extras=[];
        const ehgPending=resolveDynamic ? Promise.all(['7758','4089','5690'].map(async id=>{
          const path=`ehgembxe/f596f98r-${id}`;
          try { const resolved=await withDeadline(resolveDynamic(path),9000); return resolved?.url ? makeEntry('ehgembxe','Sky Sports F1 HD (EHG)',`https://ehgembxe.cfd/f596f98r-${id}`,'en','Backup · dynamic',{resolvePath:path}) : null; } catch { return null; }
        })) : Promise.resolve([]);

      // WikiSport is discovery only; resolve fixed, allowlisted pages to player URLs.
      if (resolveDynamic) {
        const wiki = await Promise.all([1,2,3,4,5].map(async n => {
          try {
            const resolved = await withDeadline(resolveDynamic(`wikisport/${n}`), 9000);
            const url = resolved?.url || '';
            const entry = url ? makeEntry('wikisport', `WikiSport · Stream ${n}`, url, 'en', 'WikiSport · Backup', {sourceId:n === 1 ? 'wikisport' : `wikisport-${n}`}) : null;
            return entry;
          } catch { return null; }
        }));
        extras.push({provider:'wikisport',ok:wiki.some(Boolean),entries:wiki.filter(Boolean)});
      }
      // Carry forward the existing direct backup players, but include them only
      // if the player page responds. A page response does not prove playback.
      const directBackups = [
        ['westream','WeStream F1','https://westreamf1.com/westreamf1.php']
      ];
      const backupRows=await Promise.all(directBackups.map(async ([provider,label,url])=>{
        try { const response=await withDeadline(fetcher(url,{signal:AbortSignal.timeout(6000)}),6000); if (!response.ok) throw Error('unavailable'); try { await response.body?.cancel(); } catch (_) {} return {provider,ok:true,entries:[makeEntry(provider,label,url,'en','Backup · page reachable')]}; }
        catch { return {provider,ok:false,entries:[]}; }
      }));
      extras.push(...backupRows);
      // EHG tokens expire in seconds. Discover availability here, but keep the
      // fixed resolver path in metadata so the browser mints a fresh token on use.
      if (resolveDynamic) {
        const ehgCandidates=await ehgPending;
        const ehg=ehgCandidates.find(Boolean) || null;
        extras.push({provider:'ehgembxe',ok:Boolean(ehg),entries:ehg?[ehg]:[]});
      }
        return extras;
      })();
      const rows=await Promise.all(Object.entries(PROVIDERS).map(async ([provider,url])=>{
        try {
          const get=(address, timeout=6500)=>withDeadline((async()=>{
            const response=await fetcher(address,{headers:{accept:'application/json'},signal:AbortSignal.timeout(timeout)});
            if(!response.ok)throw Error(`HTTP ${response.status}`);
            return JSON.parse(await readBoundedCatalogue(response));
          })(),timeout);
          const now=Math.floor(clock()/1000);
          if (provider === 'weelo') {
            try { return {provider,ok:true,entries:parseRacingLap(await get(url,4000),now)}; }
            catch { const legacy=await get('https://weelo.live/players/events.json',4000); if (!Array.isArray(legacy?.events)) throw Error('Invalid legacy catalogue'); return {provider,ok:true,entries:parseWeelo(legacy,now),fallback:true}; }
          }
          let data;
          if (provider === 'embdlol') {
            try { data=await get(url); if (!Array.isArray(data?.channels)) throw Error('Invalid EMB catalogue'); }
            catch { data=await get('https://api.embdlol.st/struct'); if (!Array.isArray(data?.channels)) throw Error('Invalid EMB fallback catalogue'); }
            if (!data.channels.length) { try { const fallback=await get('https://api.embdlol.st/struct'); if (Array.isArray(fallback?.channels) && fallback.channels.length) data=fallback; } catch (_) {} }
          } else data=await get(url, provider === 'bintv' ? 18_000 : 6500);
          if (provider === 'bintv' && Array.isArray(data?.channels)) data=normalizeBinTVChannels(data);
          if (provider === 'bintv' && !Array.isArray(data?.['24/7 Channels']) && !Array.isArray(data?.['Live Events'])) throw Error('Invalid BinTV catalogue');
          const entries=({ppv:parsePpv,strmfree:parseStrmfree,strmfreeSky:parseStrmfreeSky,embdlol:parseEmb,cdnlive:parseCdnLive,bintv:parseBinTV,timstreams:parseTimChannels})[provider](data,now);
          return {provider, ok:true, entries};
        } catch {
          const binAge = lastBinTV ? clock() - lastBinTV.at : Infinity;
          if (provider === 'bintv' && lastBinTV && binAge >= 0 && binAge < BINTV_STALE_MAX_MS) {
            return {provider, ok:false, entries:lastBinTV.entries, stale:true, staleUntil:lastBinTV.at + BINTV_STALE_MAX_MS};
          }
          const age = lastEmb ? clock() - lastEmb.at : Infinity;
          if (provider === 'embdlol' && lastEmb && age >= 0 && age < EMB_STALE_MAX_MS) {
            return {provider, ok:false, entries:lastEmb.entries, stale:true, staleUntil:lastEmb.at + EMB_STALE_MAX_MS};
          }
          return {provider,ok:false,entries:[]};
        }
      }));
      // BinTV's event cards are resolved on their own: a failing 24/7 catalogue
      // must not hide the watch-page sources of the session.
      rows.push(await (async () => {
        const get=(address)=>withDeadline((async()=>{
          const response=await fetcher(address,{headers:{accept:'application/json'},signal:AbortSignal.timeout(8000)});
          if(!response.ok)throw Error(`HTTP ${response.status}`);
          return JSON.parse(await readBoundedCatalogue(response));
        })(),8000);
        const [feed, tim]=await Promise.allSettled([get(BINTV_EVENT_FEED),get(BINTV_TIM_EVENTS)]);
        const entries=[];
        try { if (feed.status === 'fulfilled') entries.push(...parseBinTVEventPages(feed.value,clock())); } catch (_) {}
        try { if (tim.status === 'fulfilled') entries.push(...parseBinTimEvents(tim.value,clock())); } catch (_) {}
        return {provider:'bintvEvents',ok:feed.status === 'fulfilled' || tim.status === 'fulfilled',entries};
      })());
      // A trusted snapshot that arrived during the fetch wins over the older in-flight result.
      if (startedRevision !== revision && cached) return cached;
      const embRow = rows.find(row => row.provider === 'embdlol');
      if (embRow?.ok) lastEmb = {entries:embRow.entries, at:clock()};
      const binRow = rows.find(row => row.provider === 'bintv');
      if (binRow?.ok) lastBinTV = {entries:binRow.entries, at:clock()};
      // Keep the permanent direct Sky F1 player even if the dedicated catalogue
      // fails or has no live entry; this is a fallback, not a playback guarantee.
      const hasSky = rows.some(row => row.entries.some(entry => entry.provider === 'strmfree' && entry.url === 'https://strmfree.st/embed/racing/skyf11080p'));
      if (!hasSky) {
        rows.push({provider:'strmfreeFallback',ok:false,entries:[makeEntry('strmfree', 'Sky Sports F1', 'https://strmfree.st/embed/racing/skyf11080p', 'en', 'StreamFree · Status unknown', {sourceId:'sky-strmfree'})]});
      }
      rows.push(...await extraFeeds);
      if (startedRevision !== revision && cached) return cached;
      const order = {strmfree:0,weelo:1,ppv:2,embdlol:3,bintv:4,bintvEvents:4,timstreams:5,zlive:6,matchora:7,cdnlive:7,wikisport:8,westream:9,ehgembxe:11};
      const unique=new Map(); for(const row of rows)for(const item of row.entries) {
        if (!['matchora','zlive'].includes(item.provider)) unique.set(item.id,item);
      }
      const streams=[...unique.values()].sort((a,b)=>(order[a.provider] ?? 9)-(order[b.provider] ?? 9) || Number(b.sourceId === 'sky-strmfree') - Number(a.sourceId === 'sky-strmfree'));
      const result={streams:withAutoControlKeys(streams.slice(0,200)), providers:rows.map(({provider,ok,entries,stale,staleUntil,fallback})=>({provider,ok,count:entries.length,...(fallback ? {fallback:true} : {}),...(stale ? {stale:true,staleUntil} : {})})), updatedAt:clock()};
      const staleEmb = rows.find(row => row.provider === 'embdlol' && row.stale);
      const binStatus = rows.find(row => row.provider === 'bintv');
      // Retry failures promptly rather than caching a missing provider for 10 minutes.
      const binEvents = rows.find(row => row.provider === 'bintvEvents');
      cached=result; expires=Math.min(clock()+ttl, staleEmb?.staleUntil ?? Infinity, binStatus?.staleUntil ?? Infinity, binStatus && !binStatus.ok ? clock()+60_000 : Infinity, binEvents && !binEvents.ok ? clock()+60_000 : Infinity); return result;
    })().finally(()=>{pending=null}); return pending;
  }
  // Accept only the trusted Headquarters snapshot, not arbitrary public input.
  function adopt(result) {
    if (!result || !Array.isArray(result.streams) || result.streams.length > 200 || !Array.isArray(result.providers) || result.providers.length > 16 || !Number.isFinite(result.updatedAt) || Math.abs(clock()-result.updatedAt) > 60000) return false;
    if (result.streams.some(x => !x || typeof x.id !== 'string' || typeof x.url !== 'string' || !/^https:\/\//.test(x.url) || typeof x.provider !== 'string')) return false;
    if (result.providers.some(x => !x || typeof x.provider !== 'string' || typeof x.ok !== 'boolean')) return false;
    const emb = result.providers.find(x=>x.provider==='embdlol');
    if (emb?.stale && (!Number.isFinite(emb.staleUntil) || emb.staleUntil <= clock() || emb.staleUntil > clock()+EMB_STALE_MAX_MS)) return false;
    if (emb?.ok) lastEmb = {entries:result.streams.filter(x=>x.provider==='embdlol'),at:result.updatedAt};
    const bin = result.providers.find(x=>x.provider==='bintv');
    if (bin?.stale && (!Number.isFinite(bin.staleUntil) || bin.staleUntil <= clock() || bin.staleUntil > clock()+BINTV_STALE_MAX_MS)) return false;
    if (bin?.ok) lastBinTV = {entries:result.streams.filter(x=>x.provider==='bintv' && x.bintvEvent !== true),at:result.updatedAt};
    result={...result, streams:withAutoControlKeys(result.streams.filter(item => !['matchora','zlive'].includes(item.provider)))};
    cached=result; revision++; expires=Math.min(clock()+ttl,result.updatedAt+ttl,emb?.stale ? emb.staleUntil : Infinity,bin?.stale ? bin.staleUntil : Infinity,bin && !bin.ok ? result.updatedAt+60_000 : Infinity); return true;
  }
  return {list,adopt};
}
function filterDisabledAutoStreams(streams, sources) {
  const disabled = new Set(sources?.autoDisabled || []);
  return withAutoControlKeys(streams).filter(item => item.provider !== 'hakunamatata' && item.provider !== 'matchora' && item.provider !== 'zlive' && !disabled.has(item.controlKey));
}
module.exports={readBoundedCatalogue,withAutoControlKeys,filterDisabledAutoStreams,focusAutoStreams,createAutoResolver,parseWeelo,parseRacingLap,parsePpv,parseStrmfree,parseStrmfreeSky,parseCdnLive,parseEmb,parseBinTV,normalizeBinTVChannels,parseBinTVEventPages,parseTimChannels,parseZliveMotorsport,parseMatchoraF1,parseBinTimEvents};
