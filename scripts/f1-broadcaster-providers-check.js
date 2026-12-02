'use strict';
const assert=require('node:assert/strict');
const {parseBinTV,normalizeBinTVChannels,parseTimChannels}=require('../auto-streams');
const catalog={channels:[
 {url:'bein-sports-mena-8',name:'beIN Sports MENA 8',streams:[{name:'TimStreams',url:'https://shoewiki.click/bein-8'}]},
 {url:'canal-sport-360-france',name:'CANAL+ Sport 360 FRANCE',streams:[{name:'TimStreams',url:'https://shoewiki.click/canal-360'}]},
 {url:'bein-sports-mena-7',name:'beIN Sports MENA 7',streams:[{name:'TimStreams',url:'https://shoewiki.click/bein-7'}]},
 {url:'canal-sport-pl',name:'CANAL+ Sport PL',streams:[{name:'TimStreams',url:'https://shoewiki.click/canal-pl'}]},
 {url:'bein-sports-english-2',name:'beIN Sports English 2',streams:[{name:'TimStreams',url:'https://evil.test/wrong'}]},
]};
for (const rows of [parseTimChannels(catalog),parseBinTV(normalizeBinTVChannels(catalog))]) {
 assert.deepEqual(rows.map(x=>x.label),['beIN Sports 8 · Arabic','CANAL+ Sport 360 · France']);
 assert(rows.every(x=>x.tab==='other')); assert(rows.every(x=>x.url.startsWith('https://')));
}
assert.equal(parseTimChannels({channels:[{...catalog.channels[0],vip:true}]}).length,0);
console.log('BinTV and TimStreams F1 broadcaster channels passed');
