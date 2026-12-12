'use strict';
const assert=require('node:assert/strict');
const {normalizeBinTVChannels,parseBinTV,parseBinTVEventPages}=require('../auto-streams');
const payload={channels:[{name:'Sky Sports F1',streams:[{name:'English',url:'https://prodigyliquise.ddns.net/example-123'},{name:'Italian',url:'https://shoewiki.click.evil.test/example'},{name:'German',url:'https://prodigyliquise.ddns.net/abc?x=1'}]},{name:'SuperSport MotorSport',streams:[{name:'TimStreams',url:'https://prodigyliquise.ddns.net/xyz-22'}]}]};
const parsed=parseBinTV(normalizeBinTVChannels(payload));
assert.deepEqual(parsed.map(x=>x.label),['Sky Sports F1 · English','SuperSport Motorsport']);
assert.equal(parsed[0].url,`https://bintv-sources.pages.dev/?id=${Buffer.from('https://prodigyliquise.ddns.net/bintv/example-123').toString('base64url')}`);
assert.throws(()=>normalizeBinTVChannels({}));
const direct=parseBinTV({'24/7 Channels':[{Name:'Sky Sports F1',Status:'Live',Streams:[{Name:'English',Iframe:'https://bintv-app.pages.dev/watch/sky-sports-f1/admin/english'}]}]});
assert.equal(direct[0].url,'https://bintv-app.pages.dev/watch/sky-sports-f1/admin/english');
console.log('BinTV new 24/7 feed and safe wrapping passed');

const event={event_name:'Formula 1 Abu Dhabi Grand Prix',Category:'Motorsports',status:'LIVE',eventInfo:{teamA:'Abu Dhabi',teamB:'Grand Prix',eventName:'Formula 1',startTime:'02/12/2026 03:30:00 PM'},streams:[{stream_url:'https://cdn.example/video.mpd'}]};
const events=parseBinTVEventPages({matches:[event,{...event,status:'FINISHED'},{...event,event_name:'Formula 2 Grand Prix',eventInfo:{...event.eventInfo,eventName:'Formula 2'}}]},Date.parse('2026-12-02T09:00:00Z'));
assert.equal(events.length,1);assert.match(events[0].url,/^https:\/\/bintv-sources\.pages\.dev\/\?id=/);
assert.match(Buffer.from(events[0].url.split('id=')[1],'base64url').toString(),/^https:\/\/bintvccs\.pages\.dev\/player\/\?d=/);
assert.equal(parseBinTVEventPages({matches:[event]},Date.parse('2026-12-03T12:00:00Z')).length,0);
