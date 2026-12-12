#!/usr/bin/env node
'use strict';

/* Dashboard DOM/runtime check with a mocked authenticated API. Ensures IDs,
   auth boot, source editor and admin actions stay aligned, while verifying the
   dashboard performs no analytics, visitor, SSE, or timer-driven requests. */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const root = path.resolve(__dirname, '..');
const adminDir = path.join(root, 'admin');
const html = fs.readFileSync(path.join(adminDir, 'index.html'), 'utf8');
const source = fs.readFileSync(path.join(adminDir, 'admin.js'), 'utf8');
const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'https://admin.freef1.online/admin/', pretendToBeVisual: true });
const { window } = dom;
if (!window.document.getElementById('loadViewerPeaks') || !source.includes("api('/viewer-peaks')")) {
  throw new Error('Audience snapshot must be available on demand');
}

const favicon = window.document.querySelector('link[rel="icon"]');
if (!favicon || favicon.getAttribute('href') !== '/admin/favicon.svg?v=freef1' || favicon.getAttribute('type') !== 'image/svg+xml') {
  throw new Error('Admin favicon must use the bundled FreeF1 SVG');
}
const icon = fs.readFileSync(path.join(adminDir, 'favicon.svg'), 'utf8');
if (!icon.includes('viewBox="0 0 64 64"') || !icon.includes('M10 45 24 17h13')) {
  throw new Error('Admin favicon does not match the FreeF1 icon');
}
const runtimeErrors = [];
window.console = console;
window.Headers = global.Headers;
window.confirm = () => true;
window.scrollTo = () => {};
window.addEventListener('error', event => runtimeErrors.push(String(event.error || event.message)));

/* The live list, straight from the resolver - the dashboard renders exactly the controls the
   backend serves, so this check cannot go stale. */
const FEED_SOURCES = require('../stream-resolver').STREAM_SOURCES.map(({ id, label, provider, tab, special, stripped, sandboxDirect }) => ({ id, label, provider, tab: tab || 'en', special, stripped, sandboxDirect }));
const PAGE_LIST = [
  { id: 'cockpit', label: 'Cockpit', path: '/cockpit.html', description: 'Live stream player, sources & multiviewer' },
  { id: 'schedule', label: 'Schedule', path: '/schedule.html', description: 'Season calendar & weekend session times' },
  { id: 'standings', label: 'Standings', path: '/standings.html', description: 'Drivers & Constructors championships' },
  { id: 'live-timing', label: 'Live timing', path: '/live-timing.html', description: 'Timing tower, sectors, race control & radio' },
  { id: 'drivers', label: 'Drivers', path: '/drivers.html', description: 'Driver grid & individual driver profiles' },
  { id: 'teams', label: 'Teams', path: '/teams.html', description: 'Constructor grid & team profiles' },
  { id: 'other', label: 'Other', path: '/other.html', description: 'Other section hub' },
  { id: 'replays', label: 'Replays', path: '/replays.html', description: 'Replay directory & replay player' },
  { id: 'other-streams', label: 'Other streams', path: '/other-streams.html', description: 'Other streams directory & private player' },
  { id: 'help', label: 'Help', path: '/help.html', description: 'Support desk & help tickets' }
];
let snapshot = {
  maintenance: { active: false, message: "We'll be back before the race.", eta: 'Before lights out', startedAt: null },
  pages: { disabled: [], updatedAt: null },
  pageList: PAGE_LIST,
  sources: { disabled: [], updatedAt: null },
  streamOverride: { active: false, input: null, url: null, type: null, startedAt: null },
  streamWindow: { active: false, reason: '', startedAt: null, updatedAt: null },
  experimental: { enabled: true }, sourceList: FEED_SOURCES,
  linkReport: { siteUrl: 'https://www.freef1.online', streams: [
    { id: FEED_SOURCES[0].id, online: true, current: '/api/stream/weellz-embed?stream=test', shipped: [
      { url: 'https://primary.example/', from: 'shipped' },
      { url: '/api/stream/fallback?x=1&y=2', from: 'provider <safe>' },
      { url: 'https://second.example/path', from: 'ppv-live' },
      { url: 'javascript:alert(1)', from: 'ppv-id' }
    ] },
    { id: FEED_SOURCES[1].id, shipped: [{ url: 'https://single.example/' }] }
  ] },
  storage: { store: 'upstash', durable: true, redisConfigured: true, localWritable: true }
};
const calls = [];
const writePayloads = [];
window.fetch = async (url, options = {}) => {
  const pathname = String(url);
  const method = String(options.method || 'GET').toUpperCase();
  calls.push({ pathname, method, body: options.body ? JSON.parse(options.body) : null });
  const reply = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
  if (pathname.endsWith('/admin/api/status')) return reply({ authenticated: true, loginAt: Date.now() });
  if (pathname.endsWith('/admin/api/config')) return reply(structuredClone(snapshot));
  if (pathname.endsWith('/admin/api/stream/auto-test')) return reply({simulated:true,checkedAt:Date.now(),providers:[{provider:'strmfree',ok:true,count:1}],streams:[{id:'auto-strmfree-1',controlKey:'auto-0123456789abcdef0123456789abcdef',label:'Sky Sports F1',provider:'strmfree',tag:'FHD',url:'https://strmfree.st/embed/racing/skyf11080p',disabledBySettings:false},{id:'auto-wiki-1',controlKey:'auto-11111111111111111111111111111111',label:'Disabled backup',provider:'wikisport',tag:'Backup',url:'https://siempreon.shop/fslivepro.php?stream=F81',disabledBySettings:true},{id:'auto-bintv-1',label:'BinTV F1',provider:'bintv',url:'https://bintv-sources.pages.dev/?id=' + Buffer.from('https://ehgembxe.cfd/bintv/test-123').toString('base64url')},{id:'auto-bintv-bad',label:'Bad BinTV',provider:'bintv',url:'https://bintv-sources.pages.dev/?id=' + Buffer.from('https://evil.example/bintv/test').toString('base64url')},{id:'auto-bad',label:'Hostile',provider:'strmfree',url:'javascript:alert(1)'}]});
  if (pathname.endsWith('/admin/api/stream/auto-controls')) { snapshot.sources.autoDisabled = calls.at(-1).body.disabled; writePayloads.push({endpoint:'auto-controls',body:calls.at(-1).body}); return reply({success:true,sources:snapshot.sources,durable:true,store:'upstash'}); }
  if (pathname.includes('/admin/api/audience')) return reply({backend:{store:'upstash',days:[{day:'2026-12-05',opens:12,bots:1,visitors:9,cockpitVisitors:6,countries:[['ZA',8],['GB',4]],devices:[['desktop',9],['mobile',3]],browsers:[['Chrome',10]],pages:[['cockpit',9],['home',3]],screens:[['desktop',9]],languages:[['en',11]],playerLoads:[['ppv',2]]}]},counter:{days:[{day:'2026-12-05',views:5,seconds:600,events:[['chip:BinTV|Sky Sports F1',3]]}]}});
  if (pathname.endsWith('/admin/api/viewer-peaks')) return reply({sites:[{site:'main',current:{total:3,unclassified:1,pages:{home:2}},peaks:[{kind:'site',key:'overall',peak:7},{kind:'page',key:'home',peak:5},{kind:'replay',key:'race',label:'Race',peak:2,at:'2026-01-01T00:00:00.000Z'}]},{site:'backup',current:{total:0,unclassified:0,pages:{}},peaks:[]}]});
  if (pathname.endsWith('/admin/api/pages')) {
    const body = calls.at(-1).body || {};
    snapshot.pages = { disabled: Array.isArray(body.disabled) ? body.disabled : [], updatedAt: Date.now() };
    writePayloads.push({ endpoint: 'pages', body });
    return reply({ success: true, pages: snapshot.pages, pageList: PAGE_LIST, durable: true, store: 'upstash' });
  }
  if (pathname.endsWith('/admin/api/maintenance')) {
    const body = calls.at(-1).body || {};
    snapshot.maintenance = { ...snapshot.maintenance, ...body, startedAt: body.active ? Date.now() : null };
    writePayloads.push({ endpoint: 'maintenance', body });
    return reply({ success: true, maintenance: snapshot.maintenance, durable: true, store: 'upstash' });
  }
  if (pathname.endsWith('/admin/api/stream/window')) {
    const body = calls.at(-1).body || {};
    snapshot.streamWindow = {
      active: body.active === true,
      reason: body.active === true ? String(body.reason || '') : '',
      startedAt: body.active === true ? (snapshot.streamWindow.active ? snapshot.streamWindow.startedAt : Date.now()) : null,
      updatedAt: Date.now()
    };
    writePayloads.push({ endpoint: 'stream-window', body });
    return reply({ success: true, streamWindow: snapshot.streamWindow, durable: true, store: 'upstash' });
  }
  if (pathname.endsWith('/admin/api/stream/sources')) {
    const body = calls.at(-1).body || {};
    snapshot.sources = { disabled: body.disabled || [], updatedAt: Date.now() };
    writePayloads.push({ endpoint: 'sources', body });
    return reply({ success: true, sources: FEED_SOURCES, ...snapshot.sources, durable: true, store: 'upstash' });
  }
  if (pathname.endsWith('/admin/api/stream/override')) {
    const body = calls.at(-1).body || {};
    snapshot.streamOverride = { active: true, input: body.url, url: 'https://www.youtube-nocookie.com/embed/abc123XYZ_0', type: 'youtube', startedAt: Date.now() };
    writePayloads.push({ endpoint: 'override', body });
    return reply({ success: true, override: snapshot.streamOverride, durable: true, store: 'upstash' });
  }
  if (pathname.endsWith('/admin/api/stream/stop')) {
    snapshot.streamOverride = { ...snapshot.streamOverride, active: false, startedAt: null };
    return reply({ success: true, override: snapshot.streamOverride, durable: true });
  }
  if (pathname.endsWith('/admin/api/stream/normal')) {
    snapshot.streamOverride = { active: false, input: null, url: null, type: null, startedAt: null };
    return reply({ success: true, override: snapshot.streamOverride, durable: true });
  }
  if (pathname.endsWith('/admin/api/stream/catalogue')) {
    const body = calls.at(-1).body || {};
    snapshot.sources = body;
    snapshot.sourceList = [...FEED_SOURCES.filter(x => !body.removed.includes(x.id)), ...body.custom.map(x => ({ ...x, isCustom:true, customLabel:x.label, customUrl:x.url }))].sort((a,b) => body.order.indexOf(a.id)-body.order.indexOf(b.id));
    writePayloads.push({ endpoint:'sources', body });
    return reply({ success:true, sources:snapshot.sources, sourceList:snapshot.sourceList, durable:true, store:'upstash' });
  }
  return reply({ error: `unexpected ${method} ${pathname}` }, 404);
};

(async () => {
  const checks = [];
  const check = (label, condition, detail = '') => checks.push({ label, pass: Boolean(condition), detail });
  try { window.eval(source); } catch (error) { runtimeErrors.push(`${error.message}\n${error.stack}`); }
  await new Promise(resolve => setTimeout(resolve, 80));

  const $ = id => window.document.getElementById(id);
  const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]));
  const references = [...source.matchAll(/\$\('([A-Za-z0-9_-]+)'\)/g)].map(match => match[1]);
  const missing = [...new Set(references)].filter(id => !ids.has(id));
  check('every admin.js ID reference exists in index.html', missing.length === 0, missing.join(', '));
  check('authenticated dashboard opens and hides the login panel', $('dashboard').hidden === false && $('authScreen').hidden === true);
  check('initialization loads config and the detected stream list once', calls.length === 3 && calls[0].pathname.endsWith('/status') && calls[1].pathname.endsWith('/config') && calls[2].pathname.endsWith('/auto-test'), JSON.stringify(calls.map(call => call.pathname)));
  check('removed feeds are absent from source controls', !html.includes('sky-uk-2') && !html.includes('sky-sports-f1') &&
    ![...$('sourceList').querySelectorAll('.source-id')].some(el => /sky-uk-2|sky-sports-f1/.test(el.textContent)));
  const skyRow = $('sourceList').querySelector('[data-source-id="sky-strmfree"]');
  check('StreamFree is shown once without a stripped badge', Boolean(skyRow && !skyRow.textContent.includes('stripped')) && !$('sourceList').querySelector('[data-source-id="sky-uk"]'));
  const strippedRow = $('sourceList').querySelector('[data-source-id="sky-strmfree-stripped"]');
  check('StreamFree stripped is a separate direct mobile-compatible source', Boolean(strippedRow && strippedRow.textContent.includes('stripped') && strippedRow.textContent.includes('not desktop Chrome')));
  const fallbackRow = $('sourceList').querySelector(`[data-source-id="${FEED_SOURCES[0].id}"]`);
  const disclosure = fallbackRow.querySelector('details.addr-fallbacks');
  const fallbackItems = [...disclosure.querySelectorAll('li')];
  check('relative relay primary links point to the backend', fallbackRow.querySelector('.addr-url').href === 'https://admin.freef1.online/api/stream/weellz-embed?stream=test');
  check('source overview reports draft visibility', Number($('sourceVisibleCount').textContent) === FEED_SOURCES.length && $('sourceHiddenCount').textContent === '0');
  check('fallback disclosure shows the correct count and begins closed', disclosure.querySelector('summary').textContent === '+3 fallbacks' && !disclosure.open);
  check('fallback addresses are complete, ordered and safely rendered', fallbackItems.map(item => item.querySelector('.addr-fallback-url').textContent).join('|') === 'https://admin.freef1.online/api/stream/fallback?x=1&y=2|https://second.example/path|javascript:alert(1)' && fallbackItems[0].querySelector('em').textContent === 'provider <safe>' && !fallbackItems[0].querySelector('safe'));
  check('only HTTP fallback addresses are links and open safely', fallbackItems.slice(0, 2).every(item => item.querySelector('a[target="_blank"][rel="noopener noreferrer"]')) && !fallbackItems[2].querySelector('a'));
  disclosure.querySelector('summary').click();
  check('fallback disclosure opens without a write', disclosure.open && writePayloads.length === 0);
  disclosure.querySelector('summary').click();
  check('fallback disclosure closes without a write', !disclosure.open && writePayloads.length === 0);
  check('single or missing addresses have no fallback disclosure', !$('sourceList').querySelector(`[data-source-id="${FEED_SOURCES[1].id}"] details.addr-fallbacks`) && !$('sourceList').querySelector(`[data-source-id="${FEED_SOURCES[2].id}"] details.addr-fallbacks`));
  check('admin public links use the current site', [...window.document.querySelectorAll('a[href*="www.freef1.online"]')].length >= 3 && ![...window.document.querySelectorAll('a')].some(a => a.href.includes('netlify.app') || a.href.includes('vercel.app')));
  const editor = fallbackRow.querySelector('details.source-editor');
  editor.querySelector('summary').click();
  const draftInput = editor.querySelector('input');
  draftInput.value = 'Draft name'; draftInput.dispatchEvent(new window.Event('input', { bubbles: true }));
  $('sourceSearch').value = FEED_SOURCES[0].id;
  $('sourceSearch').dispatchEvent(new window.Event('input', { bubbles: true }));
  check('editing and filtering preserve draft values without writes', $('sourceList').querySelector('.source-custom input').value === 'Draft name' && writePayloads.length === 0 && $('sourceResults').textContent.startsWith('2 of '));
  $('sourceSearch').value = '';
  $('sourceSearch').dispatchEvent(new window.Event('input', { bubbles: true }));
  check('source instructions say to save draft switch changes', /Changes remain a draft until you save[\s\S]*Save stream settings/i.test(html));
  check('no visitor, analytics, SSE, or recurring API request is made', calls.every(call => !/visitor|analytics|events|status\?/.test(call.pathname)));

  await new Promise(resolve => setTimeout(resolve, 120));
  check('idle dashboard does not poll or heartbeat', calls.length === 3, `${calls.length} request(s)`);
  check('Auto-Streams manager displays detected names and URLs while manual controls are hidden', $('detectedStreams').textContent.includes('Sky Sports F1') && $('detectedStreams').textContent.includes('https://strmfree.st/embed/racing/skyf11080p') && Boolean($('sourceList').closest('[hidden]')));
  $('detectedSearch').value='wikisport'; $('detectedSearch').dispatchEvent(new window.Event('input',{bubbles:true}));
  check('detected source search filters by provider', $('detectedResults').textContent === '1 of 2 streams' && $('detectedStreams').textContent.includes('Disabled backup'));
  $('detectedSearch').value=''; $('detectedSearch').dispatchEvent(new window.Event('input',{bubbles:true}));
  const backupChip=[...$('detectedFilters').querySelectorAll('button')].find(button=>button.textContent.startsWith('Backups')); backupChip.click();
  check('detected backup filter matches old source styling', $('detectedResults').textContent === '1 of 2 streams' && $('detectedStreams').querySelector('.source-tag')?.textContent === 'backup');
  [...$('detectedFilters').querySelectorAll('button')].find(button=>button.textContent.startsWith('All')).click();
  const autoSwitch=$('detectedStreams').querySelector('.source-switch');
  check('detected sources use the original card and switch styling', Boolean(autoSwitch?.classList.contains('on') && autoSwitch.closest('.source-row')?.querySelector('.source-address')));
  autoSwitch.click();
  check('detected switch updates appearance and draft counters', autoSwitch.getAttribute('aria-pressed') === 'true' && $('detectedHiddenCount').textContent === '1' && $('detectedStreams').querySelector('.source-row.is-off .source-switch')?.getAttribute('aria-pressed') === 'false');
  $('saveDetectedStreams').click(); await new Promise(resolve => setTimeout(resolve,30));
  check('individual detected stream switch saves its control key', snapshot.sources.autoDisabled?.includes('auto-0123456789abcdef0123456789abcdef'));
  writePayloads.length = 0;
  $('loadViewerPeaks').click();
  await new Promise(resolve => setTimeout(resolve, 30));
  const audienceText = $('viewerPeaksResults').textContent;
  const totalsText = $('audienceTotals').textContent;
  const requested = calls.slice(-2).map(call => call.pathname);
  check('audience loads only on request and displays page counts, peaks and unclassified connections', requested[0].endsWith('/viewer-peaks') && requested[1].includes('/admin/api/audience?days=7') && /Main site/.test(audienceText) && /3 open/.test(audienceText) && /Home/.test(audienceText) && /Unclassified/.test(audienceText) && /Site peak · 7/.test(audienceText) && /Race/.test(audienceText));
  check('anonymous totals are shown with the snapshot', /Last days · anonymous totals/.test(totalsText) && /kept in upstash/.test(totalsText) && /2026-12-05/.test(totalsText) && /≈ 9/.test(totalsText) && /Countries · 2026-12-05 · 2/.test(totalsText) && /Chips clicked · 3 · 2026-12-05/.test(totalsText) && /Sky Sports F1/.test(totalsText) && /about 10 minutes across 5 page views, 2 minutes on average/.test(totalsText), totalsText.slice(0, 300));

  const group = id => $('sourceBulk').querySelector(`[data-group="${id}"]`);
  const groupButton = (id, action) => group(id).querySelector(`button[aria-label^="${action}"]`);
  const weeloIds = FEED_SOURCES.filter(s => s.provider === 'weelo').map(s => s.id);
  const embIds = FEED_SOURCES.filter(s => s.provider === 'embdlol').map(s => s.id);
  check('provider controls are visible and have independent state', $('sourceBulk').closest('details').open && weeloIds.length > 0 && embIds.length > 0 && Boolean(group('special')));
  groupButton('weelo', 'Disable').click();
  check('disabling Weelo changes only Weelo in the draft', weeloIds.every(id => $('sourceList').querySelector(`[data-source-id="${id}"] .source-switch`).getAttribute('aria-pressed') === 'false') && embIds.every(id => $('sourceList').querySelector(`[data-source-id="${id}"] .source-switch`).getAttribute('aria-pressed') === 'true') && groupButton('weelo', 'Disable').getAttribute('aria-pressed') === 'true' && writePayloads.length === 0);
  groupButton('emb', 'Disable').click();
  groupButton('weelo', 'Enable').click();
  check('enabling Weelo leaves EMB disabled', weeloIds.every(id => $('sourceList').querySelector(`[data-source-id="${id}"] .source-switch`).getAttribute('aria-pressed') === 'true') && embIds.every(id => $('sourceList').querySelector(`[data-source-id="${id}"] .source-switch`).getAttribute('aria-pressed') === 'false'));
  $('saveSources').click();
  await new Promise(resolve => setTimeout(resolve, 30));
  check('saving group changes publishes only the selected provider', embIds.every(id => snapshot.sources.disabled.includes(id)) && weeloIds.every(id => !snapshot.sources.disabled.includes(id)));
  groupButton('emb', 'Enable').click();
  $('saveSources').click();
  await new Promise(resolve => setTimeout(resolve, 30));
  check('provider groups can be restored independently', embIds.every(id => !snapshot.sources.disabled.includes(id)) && weeloIds.every(id => !snapshot.sources.disabled.includes(id)));

  const standingsSwitch = $('pageControlList').querySelector('[data-page-id="standings"] .page-switch');
  standingsSwitch.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await new Promise(resolve => setTimeout(resolve, 30));
  check('Page Control switch flips Standings to Partial Outage', snapshot.pages.disabled.includes('standings') && writePayloads.some(item => item.endpoint === 'pages'));
  $('enableAllPages').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await new Promise(resolve => setTimeout(resolve, 30));
  check('Restore all pages clears Partial Outage state', snapshot.pages.disabled.length === 0);

  check('Page Control includes Other, Replays and Other streams', ['other','replays','other-streams'].every(id => $('pageControlList').querySelector(`[data-page-id="${id}"]`)));
  const toggle = $('sourceList').querySelector('.source-switch');
  toggle.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  $('saveSources').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await new Promise(resolve => setTimeout(resolve, 30));
  check('source controls submit only the intentional admin change', writePayloads.some(item => item.endpoint === 'sources') && calls.at(-1).method === 'POST');

  const filterChip = label => [...$('sourceFilters').querySelectorAll('button')].find(button => button.textContent.trim().startsWith(label));
  filterChip('Visible').click();
  const beforeVisible = $('sourceList').querySelectorAll('.source-row').length;
  $('sourceList').querySelector('.source-switch').click();
  check('hiding a source immediately removes it from the Visible filter', $('sourceList').querySelectorAll('.source-row').length === beforeVisible - 1);
  filterChip('Hidden').click();
  const beforeHidden = $('sourceList').querySelectorAll('.source-row').length;
  $('sourceList').querySelector('.source-switch').click();
  check('enabling a source immediately removes it from the Hidden filter', $('sourceList').querySelectorAll('.source-row').length === beforeHidden - 1);
  filterChip('All').click();

  const settingsBeforeTest = JSON.stringify(snapshot.sources);
  $('testAutoStreams').click();
  await new Promise(resolve => setTimeout(resolve, 30));
  check('Auto-Streams test is on demand and does not change settings', calls.some(call => call.pathname.endsWith('/stream/auto-test') && call.method === 'POST') && JSON.stringify(snapshot.sources) === settingsBeforeTest);
  check('Auto-Streams test shows feeds, disabled labels and safe player links', !$('autoTestResults').hidden && $('autoTestResults').textContent.includes('Sky Sports F1') && $('autoTestResults').textContent.includes('Disabled in settings') && $('autoTestResults').querySelectorAll('a').length === 3 && [...$('autoTestResults').querySelectorAll('a')].some(link => link.href.includes('bintv-sources.pages.dev')) && ![...$('autoTestResults').querySelectorAll('a')].some(link => link.parentNode.textContent.includes('Bad BinTV')));

  $('forceLiveReason').value = 'Red flag delay';
  $('enableForceLive').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await new Promise(resolve => setTimeout(resolve, 30));
  check('Force Live can be enabled with an optional reason', snapshot.streamWindow.active === true && snapshot.streamWindow.reason === 'Red flag delay');
  $('disableForceLive').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await new Promise(resolve => setTimeout(resolve, 30));
  check('Force Live restores the schedule window when disabled', snapshot.streamWindow.active === false);

  $('toggleMaintenance').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await new Promise(resolve => setTimeout(resolve, 30));
  check('maintenance button updates local dashboard state after save', snapshot.maintenance.active === true && $('maintenanceStatus').classList.contains('is-active'));

  $('overrideInput').value = 'https://youtu.be/abc123XYZ_0';
  $('overrideForm').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  await new Promise(resolve => setTimeout(resolve, 30));
  check('stream override is an explicit admin POST', snapshot.streamOverride.active === true && calls.at(-1).pathname.endsWith('/stream/override'));

  $('newSourceName').value = 'Test feed'; $('newSourceUrl').value = 'https://example.com/player';
  $('addSourceForm').dispatchEvent(new window.Event('submit', { bubbles:true, cancelable:true }));
  check('custom source is added to the draft', [...$('sourceList').querySelectorAll('.source-name')].some(el => el.textContent.includes('Test feed')));
  $('saveSources').dispatchEvent(new window.MouseEvent('click', { bubbles:true }));
  await new Promise(resolve => setTimeout(resolve, 30));
  check('custom source is published in an atomic catalogue update', snapshot.sources.custom?.some(source => source.label === 'Test feed'));
  check('news controls are absent', !$('newsSection') && !$('newsForm'));
  check('no runtime errors', runtimeErrors.length === 0, runtimeErrors.join(' | '));

  let failed = 0;
  for (const item of checks) {
    if (!item.pass) failed++;
    console.log(` ${item.pass ? ' ok ' : 'FAIL'}   ${item.label}${item.pass || !item.detail ? '' : `  →  ${item.detail}`}`);
  }
  console.log(`\n${checks.length - failed}/${checks.length} checks passed`);
  process.exit(failed ? 1 : 0);
})();
