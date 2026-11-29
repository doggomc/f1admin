'use strict';
const { createHash } = require('node:crypto');
const path = require('node:path');
const { Resvg } = require('@resvg/resvg-js');
const API = 'https://racinglap.net/api/v1/replays.json';
const POLL_MS = 5 * 60_000;
const RETRY_MS = 60_000;
const TYPES = {fp1:'fp1',fp2:'fp2',fp3:'fp3',race:'race',qualifying:'qualifying',sprint:'sprint',shootout:'sprint-qualifying','sprint-qualifying':'sprint-qualifying'};
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));
function parseReplays(data, season, now) {
  if (!data || data.api !== 'racinglap' || data.version !== 1 || !Array.isArray(data.replays) || data.replays.length > 1000) throw Error('Invalid RacingLap replay catalogue');
  const seen = new Set(), items = [];
  for (const row of data.replays) {
    const slug = TYPES[row?.type], event = season.find(e => e.round === row?.round), session = event?.sessions.find(s => s.slug === slug);
    if (row?.series?.key !== 'f1' || row.year !== 2026 || !event || !session || session.ts > now || Math.abs(Date.parse(row.date) - session.ts) > 8 * 3600_000 || !Number.isFinite(Date.parse(row.date)) || typeof row.id !== 'string' || !/^[\w-]{1,120}$/.test(row.id) || !Array.isArray(row.feeds)) continue;
    const valid = row.feeds.some(f => { try { const u=new URL(f?.embed); return u.protocol==='https:' && u.hostname==='weellz.live' && !u.port && !u.username && !u.password && !u.hash && u.pathname==='/replay' && [...u.searchParams.keys()].length===1 && /^[\w-]{1,120}$/.test(u.searchParams.get('id') || ''); } catch {return false;} });
    if (!valid) continue;
    const key = `replay:2026:${event.round}:${slug}`;
    if (seen.has(key)) continue;
    seen.add(key); items.push({key,event,session});
  }
  return items.sort((a,b)=>a.session.ts-b.session.ts);
}
function replayImage(event, session) {
  const title = String(event.name || 'Grand Prix').slice(0,70), sessionName = String(session.name || 'Session').slice(0,48);
  const fontSize = title.length > 27 ? 48 : 60;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="500" viewBox="0 0 1200 500"><defs><linearGradient id="bg" x2="1" y2="1"><stop stop-color="#171b24"/><stop offset="1" stop-color="#080b10"/></linearGradient><linearGradient id="red"><stop stop-color="#f31319"/><stop offset="1" stop-color="#95000c"/></linearGradient></defs><rect width="1200" height="500" fill="url(#bg)"/><path d="M840 0h360v500H620z" fill="#ffffff" opacity=".025"/><path d="M1040 0h160v500H810z" fill="#e10600" opacity=".08"/><rect width="14" height="500" fill="#e10600"/><rect x="65" y="49" width="168" height="36" rx="18" fill="#e10600"/><text x="149" y="73" text-anchor="middle" fill="white" font-family="DejaVu Sans" font-weight="bold" font-size="15" letter-spacing="2">FREEF1</text><text x="66" y="151" fill="#e8eaed" font-family="DejaVu Sans" font-weight="bold" font-size="18" letter-spacing="3">REPLAY NOW AVAILABLE</text><text x="66" y="230" fill="#fff" font-family="DejaVu Sans" font-weight="bold" font-size="${fontSize}">${esc(title)}</text><text x="67" y="291" fill="#c7ccd6" font-family="DejaVu Sans" font-weight="bold" font-size="30">${esc(sessionName)} · 2026</text><rect x="66" y="345" width="330" height="57" rx="9" fill="url(#red)"/><text x="92" y="382" fill="white" font-family="DejaVu Sans" font-weight="bold" font-size="19">▶  WATCH ON FREEF1</text><text x="67" y="459" fill="#7e8795" font-family="DejaVu Sans" font-size="16">FULL SESSION REPLAY · RACINGLAP</text></svg>`;
  return new Resvg(svg,{font:{fontFiles:[path.join(__dirname,'../assets/fonts/DejaVuSans-Bold.ttf')],loadSystemFonts:false}}).render().asPng();
}
function replayPayload(item, guildId, siteUrl) {
  const base = new URL(siteUrl); if (base.protocol !== 'https:' && base.hostname !== 'localhost') throw Error('Invalid site URL');
  const url = new URL('/replay-cockpit', base); url.searchParams.set('e',`fullraces-2026-${item.event.round}`); url.searchParams.set('s',item.session.slug);
  const nonce = createHash('sha256').update(`${guildId}:${item.key}`).digest('hex').slice(0,24);
  return {content:`**${item.event.name} · ${item.session.name} replay is now available**\n${url.href}`,files:[{attachment:replayImage(item.event,item.session),name:'freef1-replay.png',description:`${item.event.name} ${item.session.name} replay is now available on FreeF1.`}],components:[{type:1,components:[{type:2,style:5,label:'Watch replay',url:url.href}]}],allowedMentions:{parse:[]},nonce,enforceNonce:true};
}
function createReplayService({fetchImpl=fetch,clock=Date.now}={}) {
  let cache=null,expires=0,pending=null;
  return {async list(season) {
    if(cache && clock()<expires) return cache;
    if(pending) return pending;
    pending=(async()=>{const response=await fetchImpl(API,{headers:{Accept:'application/json'},signal:AbortSignal.timeout(10_000)}); if(!response.ok) throw Error(`RacingLap HTTP ${response.status}`); const text=await response.text(); if(text.length>3_000_000) throw Error('RacingLap catalogue too large'); const items=parseReplays(JSON.parse(text),season,clock()); if (!items.length) throw Error('No valid F1 replay sessions in catalogue'); cache=items;expires=clock()+POLL_MS;return items;})().finally(()=>{pending=null});
    return pending;
  }};
}
function replayChannel(guild) {
  const found=[...guild.channels.cache.values()].filter(c=>c.name==='replays' && c.type===0 && typeof c.send==='function');
  return found.length===1 ? found[0] : null;
}
function createReplayPublisher({store,client,season,service,siteUrl,log=()=>{},payloadBuilder=replayPayload}) {
  const next=new Map(), running=new Set();
  return async function check(guildId,state,now) {
    if(running.has(guildId) || now<(next.get(guildId)||0)) return;
    running.add(guildId); next.set(guildId,now+RETRY_MS);
    try {
      const guild=client.guilds.cache.get(guildId); if(!guild) return;
      const channel=replayChannel(guild); if(!channel) {log('replay channel missing or ambiguous');return;}
      const items=await service.list(season);
      state=(await store.load({refresh:true})).guilds[guildId]; if(!state) return;
      state.sent ||= {};
      if(!state.sent['replay:init']) {
        // Avoid flooding the channel on first run, but announce the latest race.
        const latestRace=items.filter(i=>i.session.slug==='race').at(-1);
        for(const item of items) if(item.key!==latestRace?.key && !state.sent[item.key]) state.sent[item.key]={at:now,baseline:true};
        state.sent['replay:init']={at:now};
        try {await store.save({strict:true});} catch(error) {delete state.sent['replay:init'];throw error;}
      }
      for(const item of items) {
        state=(await store.load({refresh:true})).guilds[guildId]; if(state.sent[item.key]) continue;
        const claim=await store.claimAlert(guildId,item.key); if(!claim.acquired) continue;
        let sent=false;
        try {
          state=(await store.load({refresh:true})).guilds[guildId]; if(state.sent[item.key]) {await claim.release();continue;}
          const message=await channel.send(payloadBuilder(item,guildId,siteUrl)); sent=true;
          state.sent[item.key]={messageId:message.id,at:now}; await store.save({strict:true}); log(`replay posted: ${item.key}`);
        } catch(error) {if(!sent) await claim.release(); throw error;}
      }
      next.set(guildId,now+POLL_MS);
    } finally {running.delete(guildId);}
  };
}
module.exports={parseReplays,replayImage,replayPayload,replayChannel,createReplayService,createReplayPublisher,POLL_MS,RETRY_MS};
