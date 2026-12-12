'use strict';
const { createHash } = require('node:crypto');
const { renderReplayImage } = require('./alert-image');
const API = 'https://racinglap.net/api/v1/replays.json';
const POLL_MS = 5 * 60_000;
const RETRY_MS = 60_000;
const TYPES = {fp1:'fp1',fp2:'fp2',fp3:'fp3',race:'race',qualifying:'qualifying',sprint:'sprint',shootout:'sprint-qualifying','sprint-qualifying':'sprint-qualifying'};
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
const replayImage = renderReplayImage;
function replayText(item, guildId, siteUrl) {
  const base = new URL(siteUrl); if (base.protocol !== 'https:' && base.hostname !== 'localhost') throw Error('Invalid site URL');
  const url = new URL('/replay-cockpit', base); url.searchParams.set('e',`fullraces-2026-${item.event.round}`); url.searchParams.set('s',item.session.slug);
  const nonce = createHash('sha256').update(`${guildId}:${item.key}`).digest('hex').slice(0,24);
  return {content:`**${item.event.name} · ${item.session.name} replay is now available**\n${url.href}`,nonce,url:url.href};
}
async function replayPayload(item, guildId, siteUrl) {
  const {content,nonce,url} = replayText(item,guildId,siteUrl);
  return {content,files:[{attachment:await replayImage(item.event,item.session),name:'freef1-replay.png',description:`${item.event.name} ${item.session.name} replay is now available on FreeF1.`}],components:[{type:1,components:[{type:2,style:5,label:'Watch replay',url}]}],allowedMentions:{parse:[]},nonce,enforceNonce:true};
}
async function findReplayMessage(channel, item, guildId, siteUrl, refreshKey = '') {
  if (typeof channel?.messages?.fetch !== 'function') return null;
  const {content,nonce: baseNonce} = replayText(item,guildId,siteUrl);
  const nonce = refreshKey ? createHash('sha256').update(`${guildId}:${refreshKey}:${item.key}`).digest('hex').slice(0,24) : baseNonce;
  try {
    const messages = await channel.messages.fetch({limit:25});
    const list = Array.isArray(messages) ? messages : [...messages.values()];
    return list.find(message => String(message.nonce || '') === nonce || (!refreshKey && message.content === content)) || null;
  } catch { return undefined; }
}
function createReplayService({fetchImpl=fetch,clock=Date.now}={}) {
  let cache=null,expires=0,pending=null;
  return {async list(season) {
    if(cache && clock()<expires) return cache;
    if(pending) return pending;
    pending=(async()=>{const response=await fetchImpl(API,{headers:{Accept:'application/json','User-Agent':'FreeF1/1.0 (+https://www.freef1.online)'},signal:AbortSignal.timeout(10_000)}); if(!response.ok) throw Error(`RacingLap HTTP ${response.status}`); const text=await response.text(); if(text.length>3_000_000) throw Error('RacingLap catalogue too large'); const items=parseReplays(JSON.parse(text),season,clock()); if (!items.length) throw Error('No valid F1 replay sessions in catalogue'); cache=items;expires=clock()+POLL_MS;return items;})().finally(()=>{pending=null});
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
      const sentThisPass = new Set();
      for(const item of items) {
        state=(await store.load({refresh:true})).guilds[guildId]; if(state.sent[item.key]) continue;
        const claim=await store.claimAlert(guildId,item.key); if(!claim.acquired) continue;
        let sent=false;
        try {
          state=(await store.load({refresh:true})).guilds[guildId]; if(state.sent[item.key]) {await claim.release();continue;}
          const existing=await findReplayMessage(channel,item,guildId,siteUrl);
          if (existing === undefined) { await claim.release(); continue; }
          if (existing) {
            state.sent[item.key]={messageId:existing.id,at:now};
            await store.save({strict:true});
            continue;
          }
          const message=await channel.send(await payloadBuilder(item,guildId,siteUrl)); sent=true; sentThisPass.add(item.key);
          state.sent[item.key]={messageId:message.id,at:now}; await store.save({strict:true}); log(`replay posted: ${item.key}`);
        } catch(error) {if(!sent) await claim.release(); throw error;}
      }
      // One-time repost of the latest race after the artwork redesign. Existing
      // announcements stay untouched; a freshly posted one is not duplicated.
      const latestRace=items.filter(item=>item.session.slug==='race').at(-1);
      const refreshKey='replay:artwork-refresh:2026-v1';
      state=(await store.load({refresh:true})).guilds[guildId];
      if (latestRace && state?.sent?.[latestRace.key] && !state.sent[refreshKey]) {
        const claim=await store.claimAlert(guildId,refreshKey);
        if (claim.acquired) {
          let sent=false;
          try {
            state=(await store.load({refresh:true})).guilds[guildId];
            if (state.sent[refreshKey]) { await claim.release(); }
            else {
              const existingRefresh=await findReplayMessage(channel,latestRace,guildId,siteUrl,refreshKey);
              if (existingRefresh === undefined) { await claim.release(); }
              else if (existingRefresh) {
                state.sent[refreshKey]={messageId:existingRefresh.id,at:now};
                await store.save({strict:true});
              } else {
                let messageId=state.sent[latestRace.key]?.messageId;
                if (!sentThisPass.has(latestRace.key)) {
                  const payload=await payloadBuilder(latestRace,guildId,siteUrl);
                  // Distinct nonce: this is deliberately a new Discord message.
                  payload.nonce=createHash('sha256').update(`${guildId}:${refreshKey}:${latestRace.key}`).digest('hex').slice(0,24);
                  const message=await channel.send(payload); sent=true; messageId=message.id;
                }
                state.sent[refreshKey]={messageId,at:now};
                await store.save({strict:true});
              }
              if (sent) log(`replay artwork refresh posted: ${latestRace.key}`);
            }
          } catch(error) { if (!sent) await claim.release(); throw error; }
        }
      }
      next.set(guildId,now+POLL_MS);
    } finally {running.delete(guildId);}
  };
}
module.exports={parseReplays,replayImage,replayPayload,replayChannel,createReplayService,createReplayPublisher,POLL_MS,RETRY_MS};
