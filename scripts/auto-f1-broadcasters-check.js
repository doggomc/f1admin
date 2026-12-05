'use strict';
const assert=require('node:assert/strict');
const {parseZliveMotorsport,parseMatchoraF1}=require('../auto-streams');
const z=parseZliveMotorsport({channels:[{id:'auto-bein-sports-mena-8',name:'beIN Sports MENA 8',live:true,quality:'FHD'},{id:'auto-canal-sport-360-france',name:'CANAL+ Sport 360 FRANCE',live:true},{id:'wrong',name:'CANAL+ Sport PL',live:true},{id:'x',name:'beIN Sports MENA 7',live:true},{id:'../bad',name:'beIN Sports MENA 8',live:true}]});
assert.deepEqual(z.map(x=>x.tab),['other','other']);assert.equal(z[0].url,'https://zlive.st/embed/auto-bein-sports-mena-8');
const channels=[{id:'1917477',name:'CANAL+ SPORT',country:'🇫🇷',playing:true},{id:'8',name:'BEIN SPORTS 8',lang:'Arabic',playing:true},{id:'2',name:'BEIN SPORTS ENGLISH 2',playing:true},{id:'10',name:'CANAL+ SPORT',country:'🇵🇱',playing:true},{id:'11',name:'CANAL+',country:'🇫🇷',playing:false},{id:'12',name:'CANAL+',country:'🇫🇷',playing:true,dead:true},{id:'../evil',name:'CANAL+',country:'🇫🇷',playing:true}];
const event={league:'Formula 1',home:'Grand Prix',sport:'Motorsport',kickoff:100,live:true,finished:false,channels};
const m=parseMatchoraF1({events:[event,event,{...event,live:false},{...event,kickoff:300},{...event,league:'Formula 2'}]},200);
assert.deepEqual(m.map(x=>x.label),['CANAL+ Sport · France','beIN Sports 8 · Arabic','beIN Sports English 2','CANAL+ SPORT · Poland']);assert.deepEqual(m.map(x=>x.tab),['other','other','en','other']);assert.equal(m[0].url,'https://matchora.st/embed/channel/1917477');assert.throws(()=>parseMatchoraF1({},200));
const extras=parseMatchoraF1({events:[{...event,channels:[{id:'20',name:'BEIN SPORTS ENGLISH 1',lang:'English',playing:true},{id:'21',name:'BEIN 4K',lang:'Arabic',playing:true},{id:'22',name:'CANAL+ LIVE 2',country:'🇫🇷',lang:'French',playing:true},{id:'23',name:'BEIN SPORTS 4',country:'🇹🇷',lang:'Turkish',playing:true},{id:'24',name:'Sky Sports F1',lang:'English',playing:true},{id:'25',name:'CANAL+ Sport',playing:false},{id:'26',name:'CANAL+ Sport',dead:true}]}]},200);
// Since 3098383 every named, live channel on an F1 event is listed; a channel that is not playing or is dead is not.
assert.deepEqual(extras.map(x=>x.label),['BEIN SPORTS ENGLISH 1','BEIN 4K','CANAL+ LIVE 2 · France','BEIN SPORTS 4 · Türkiye','Sky Sports F1']);assert.deepEqual(extras.map(x=>x.tab),['en','other','other','other','en']);
console.log('F1 broadcaster discovery checks passed');
