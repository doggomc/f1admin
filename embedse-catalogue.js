'use strict';
// Metadata only: a bounded, single-flight cache keeps provider requests independent of viewer count.
function createEmbedseCatalogue({fetcher=fetch, clock=Date.now, ttl=60000}={}) {
  let cached=null, expires=0, pending=null;
  async function get(url) {
    const r=await fetcher(url,{headers:{Accept:'application/json'},signal:AbortSignal.timeout(8000)});
    if(!r.ok)throw Error(`EmbedSE HTTP ${r.status}`);
    const {readBoundedCatalogue}=require('./auto-streams');
    return JSON.parse(await readBoundedCatalogue(r,1_000_000));
  }
  async function list() {
    if(cached && clock()<expires) return cached;
    if(pending) return pending;
    pending=(async()=>{
      const feed=await get('https://api.embedse.com/v1/matches?status=live&embeddable=1');
      if(feed?.ok!==true||!Array.isArray(feed.matches)) throw Error('Invalid EmbedSE catalogue');
      const candidates=feed.matches.filter(m=>m && m.status==='live' && /^[a-zA-Z0-9]{1,24}$/.test(String(m.id||'')) && Number(m.online_streams)>0).slice(0,20);
      const results=[];let cursor=0, failed=false;
      await Promise.all(Array.from({length:Math.min(4,candidates.length)},async()=>{
        for (;;) {const i=cursor++; if(i>=candidates.length)return;const row=candidates[i];
          try {const detail=await get(`https://api.embedse.com/v1/matches/${row.id}/streams`);if(detail?.ok!==true||!Array.isArray(detail.streams))throw Error('Invalid streams');
            const streams=detail.streams.filter(s=>s && s.status==='online' && Number.isInteger(s.server) && s.server>0 && s.server<=999 && /^[a-zA-Z0-9_-]{1,32}$/.test(String(s.id||''))).slice(0,20).map(s=>({id:s.id,server:s.server,name:String(s.name||'Stream').slice(0,80),language:String(s.language||'').slice(0,20)}));
            if(streams.length) results[i]={id:row.id,title:String(row.title||'').slice(0,140),sport:String(row.sport||'').slice(0,80),league:String(row.league||'').slice(0,80),home_logo:typeof row.home_logo==='string'?row.home_logo.slice(0,2048):'',away_logo:typeof row.away_logo==='string'?row.away_logo.slice(0,2048):'',start:Number(row.start),end:Number(row.end),streams};
          }catch{failed=true;}
        }
      }));
      const result={ok:true,matches:results.filter(Boolean),partial:failed,updatedAt:clock()};cached=result;expires=clock()+(failed?30000:ttl);return result;
    })().finally(()=>{pending=null});
    return pending;
  }
  return {list};
}
module.exports={createEmbedseCatalogue};
