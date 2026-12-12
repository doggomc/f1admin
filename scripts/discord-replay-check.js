'use strict';
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {PNG}=require('pngjs');
const {parseReplays,replayImage,replayPayload,replayChannel,createReplayService,createReplayPublisher}=require('../bot/replay-service');
const season=require('../bot/schedule-2026.json');
const t=Date.parse('2026-11-29T19:00:00Z');
const make=(round,type,id)=>{const event=season.find(e=>e.round===round), session=event.sessions.find(s=>s.slug===type);return {id,series:{key:'f1'},year:2026,round,type,date:session.start,feeds:[{name:'International Feed',embed:`https://weellz.live/replay?id=${id}`} ]};};
(async()=>{
 const json={api:'racinglap',version:1,replays:[make(21,'race','oldrace'),make(22,'fp1','fp1'),make(22,'qualifying','quali'),make(22,'race','newrace'),{...make(22,'race','bad'),series:{key:'f2'}}]};
 const parsed=parseReplays(json,season,t);assert.equal(parsed.length,4);
 assert.equal(parseReplays({...json,replays:[{...make(22,'race','bad'),feeds:[{embed:'https://weellz.live/replay?id=ok&bad=x'}]}]},season,t).length,0);
 assert.equal(parseReplays({...json,replays:[make(22,'race','future')]},season,Date.parse('2026-11-29T15:00:00Z')).length,0);
 assert.throws(()=>parseReplays({api:'racinglap',version:2,replays:[]},season,t));
 const race=parsed.at(-1), payload=await replayPayload(race,'guild','https://www.freef1.online');
 assert.match(payload.content,/Qatar Grand Prix · Race/);assert.match(payload.content,/https:\/\/www.freef1.online\/replay-cockpit\?e=fullraces-2026-22&s=race/);
 assert.equal(payload.components[0].components[0].url,'https://www.freef1.online/replay-cockpit?e=fullraces-2026-22&s=race');
 assert.equal(PNG.sync.read(payload.files[0].attachment).width,1200);assert.deepEqual(payload.allowedMentions,{parse:[]});assert(payload.enforceNonce);
 let calls=0, now=t; const service=createReplayService({clock:()=>now,fetchImpl:async()=>{calls++;return{ok:true,text:async()=>JSON.stringify(json)}}});
 await Promise.all([service.list(season),service.list(season)]);await service.list(season);assert.equal(calls,1);now+=300001;await service.list(season);assert.equal(calls,2);
 let sent=[],holds=new Set(),state={guilds:{guild:{sent:{}}}};
 const store={async load(){return state},async save(){},async claimAlert(g,k){if(holds.has(k))return {acquired:false};holds.add(k);return{acquired:true,release:async()=>holds.delete(k)}}};
 const channel={name:'replays',type:0,send:async p=>{sent.push(p);return{id:`m${sent.length}`}}};
 const guild={channels:{cache:new Map([['c',channel]])}},client={guilds:{cache:new Map([['guild',guild]])}};
 assert.equal(replayChannel(guild),channel); assert.equal(replayChannel({channels:{cache:new Map([['a',channel],['b',channel]])}}),null);
 let catalogue=parsed.slice(0,3);const list={async list(){return catalogue}};
 const publisher=()=>createReplayPublisher({store,client,season,service:list,siteUrl:'https://www.freef1.online'});
 let check=publisher();await check('guild',state.guilds.guild,t);assert.equal(sent.length,1);assert.match(sent[0].content,/Las Vegas Grand Prix/);
 catalogue=parsed;await check('guild',state.guilds.guild,t+300000);assert.equal(sent.length,2);assert.match(sent[1].content,/Qatar Grand Prix/);
 check=publisher();await check('guild',state.guilds.guild,t+600000);assert.equal(sent.length,2,'restart does not repost');
 // A deployment with an already-announced latest race posts the new artwork once.
 state={guilds:{guild:{sent:{'replay:init':{at:t},[race.key]:{messageId:'old',at:t},...Object.fromEntries(parsed.slice(0,-1).map(x=>[x.key,{at:t,baseline:true}]))}}}};
 holds=new Set();sent=[]; check=publisher();
 await check('guild',state.guilds.guild,t); assert.equal(sent.length,1,'existing latest race is reposted once');
 assert.notEqual(sent[0].nonce,(await replayPayload(race,'guild','https://www.freef1.online')).nonce);
 check=publisher();await check('guild',state.guilds.guild,t+300000); assert.equal(sent.length,1,'one-time repost survives restart');
 let failed=true;state={guilds:{guild:{sent:{'replay:init':{at:t}}}}};holds=new Set();sent=[];
 channel.send=async p=>{if(failed){failed=false;throw Error('offline')}sent.push(p);return{id:'ok'}};
 check=publisher();const one={async list(){return [race]}};check=createReplayPublisher({store,client,season,service:one,siteUrl:'https://www.freef1.online'});
 await assert.rejects(()=>check('guild',state.guilds.guild,t));assert.equal(holds.size,0);
 await check('guild',state.guilds.guild,t+60000);assert.equal(sent.length,1,'retry after Discord failure');
  state={guilds:{guild:{sent:{}}}};
  holds=new Set();sent=[];
  const refreshNonce=createHash('sha256').update(`guild:replay:artwork-refresh:2026-v1:${race.key}`).digest('hex').slice(0,24);
  channel.messages={fetch:async()=>new Map([
    ['existing',{id:'existing',content:payload.content,nonce:payload.nonce}],
    ['refresh-existing',{id:'refresh-existing',content:payload.content,nonce:refreshNonce}]
  ])};
  check=publisher();
  await check('guild',state.guilds.guild,t);
  assert.equal(sent.length,0,'lost state is recovered from Discord history');
  assert.equal(state.guilds.guild.sent[race.key].messageId,'existing');
  assert.equal(state.guilds.guild.sent['replay:artwork-refresh:2026-v1'].messageId,'refresh-existing');
  require('node:fs').writeFileSync('/home/user/replay-announcement-preview.png',await replayImage(race.event,race.session));
 console.log('Replay announcements: catalogue validation, image, direct link, bootstrap, deduplication, retry, cache passed');
})().catch(e=>{console.error(e);process.exitCode=1});
