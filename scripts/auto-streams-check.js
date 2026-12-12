'use strict';
const assert = require('node:assert/strict');
const { withAutoControlKeys, filterDisabledAutoStreams, createAutoResolver, parseWeelo, parseRacingLap, parsePpv, parseStrmfree, parseStrmfreeSky, parseCdnLive, parseEmb, parseBinTV, parseTimChannels, parseZliveMotorsport, parseMatchoraF1, parseBinTimEvents, parseBinTVEventPages } = require('../auto-streams');
(async () => {
  const now=100000;
  const weelo=parseWeelo({events:[{series_key:'f2',start:now,end:now+30,channels:[{name:'F2',stream:'abcdef'}]}, {series_key:'f1',start:now,end:now+100,live:true,channels:[{name:'International Feed',stream:'abcdef',lang:'EN'}, {name:'Charles Leclerc',stream:'xyzdef',lang:'FR'}]}]},now);
  assert.equal(weelo.length,2); assert.equal(weelo[1].tab,'other'); assert.equal(weelo[1].special,'onboard');
  assert.equal(parseWeelo({events:[{series_key:'f1',end:now-4000}]},now).length,0);
  assert.equal(parseWeelo({events:[{series_key:'f1',start:now,end:now+100,live:true,channels:[{name:'Driver Tracker',stream:'tracker'}]}]},now)[0].special,'feed');
  const rlUrl='https://weellz.live/beta?stream=abc123'; const rlBackup='https://weellz.live/at?id=xyz123';
  const racing={api:'racinglap',version:1,events:[{series:{key:'f1'},type:'fp1',session:'Practice 1',state:'live',start:new Date(now*1000).toISOString(),end:new Date((now+100)*1000).toISOString(),channels:[
    {name:'International Feed',language:'en',onboard:false,embed:rlUrl,backups:[rlBackup,'https://evil.test/at?id=abc']},
    {name:'Driver Tracker',language:'en',onboard:false,embed:'https://weellz.live/beta?stream=tracker'},
    {name:'Data Channel',language:'en',onboard:false,embed:'https://weellz.live/beta?stream=datastream'},
    {name:'Kimi Antonelli',language:'en',onboard:true,embed:'https://weellz.live/beta?stream=onboard'},
    {name:'F2',embed:'https://evil.test/beta?stream=abcd'}]}]};
  const parsedRacing=parseRacingLap(racing,now);assert.equal(parsedRacing.length,4);
  assert.equal(parsedRacing[0].url,rlUrl);assert.deepEqual(parsedRacing[0].backups,[rlBackup]);assert.equal(parsedRacing[0].eventStart,now*1000);assert.equal(parsedRacing[0].eventSession,'Practice 1');
  assert.equal(parsedRacing[1].special,'feed');assert.equal(parsedRacing[2].special,'data');assert.equal(parsedRacing[3].special,'onboard');
  assert.deepEqual(parseRacingLap({api:'racinglap',version:1,events:[]},now),[]);
  const multiRacing={api:'racinglap',version:1,events:[
    {series:{key:'f1'},type:'',session:'FIA Awards 2026',state:'live',start:new Date(now*1000).toISOString(),end:new Date((now+100)*1000).toISOString(),channels:[{name:'International Feed',language:'en',embed:rlUrl}]},
    {series:{key:'f1'},type:'fp2',session:'Practice 2',state:'upcoming',start:new Date((now+50)*1000).toISOString(),end:new Date((now+150)*1000).toISOString(),channels:[{name:'International Feed',language:'en',embed:rlUrl}]}
  ]};
  const multiParsed=parseRacingLap(multiRacing,now);
  assert.equal(multiParsed.length,2,'every valid RacingLap event is retained');
  assert.deepEqual(multiParsed.map(x=>x.eventSession),['FIA Awards 2026','Practice 2']);
  assert.equal(multiParsed[0].url,multiParsed[1].url);
  assert.notEqual(multiParsed[0].id,multiParsed[1].id,'a reused player keeps distinct session identities');
  const legacyMulti=parseWeelo({events:[
    {series_key:'f1',type:'fp1',start:now,end:now+100,live:true,channels:[{name:'International Feed',stream:'abcdef'}]},
    {series_key:'f1',type:'fp2',start:now+50,end:now+150,live:true,channels:[{name:'International Feed',stream:'abcdef'}]}
  ]},now);
  assert.equal(legacyMulti.length,2,'the legacy fallback also retains every event');
  assert.notEqual(legacyMulti[0].id,legacyMulti[1].id);
  assert.throws(()=>parseRacingLap({events:[]},now));
  let used=[];const raceResolver=createAutoResolver({clock:()=>now*1000,fetcher:async url=>{used.push(url);return {ok:true,text:async()=>JSON.stringify(url.includes('racinglap.net')?racing:{events:[],streams:[],channels:[]})}}});
  let listed=await raceResolver.list();assert.equal(used.length,12);assert(!used.some(x=>x.includes('weelo.live/players/events')));assert(listed.streams.some(x=>x.url===rlUrl));
  used=[];const legacyResolver=createAutoResolver({clock:()=>now*1000,fetcher:async url=>{used.push(url);return {ok:true,text:async()=>JSON.stringify(url.includes('racinglap.net')?{}:url.includes('weelo.live/players/events')?{events:[{series_key:'f1',start:now,end:now+100,live:true,channels:[{name:'F1 TV',stream:'abcdef',lang:'en'}]}]}:{})}}});
  listed=await legacyResolver.list();assert(used.some(x=>x.includes('weelo.live/players/events')));assert.equal(listed.providers.find(x=>x.provider==='weelo').fallback,true);assert(listed.streams.some(x=>x.provider==='weelo'&&x.label==='F1 TV'));
  used=[];const emptyResolver=createAutoResolver({clock:()=>now*1000,fetcher:async url=>{used.push(url);return {ok:true,text:async()=>JSON.stringify(url.includes('racinglap.net')?{api:'racinglap',version:1,events:[]}:{})}}});
  await emptyResolver.list();assert(!used.some(x=>x.includes('weelo.live/players/events')),'valid empty catalogue must not fall back');
  const ppv=parsePpv({streams:[{category:'Formula 1',streams:[{name:'F1 Race',ends_at:now+100,locale:'en',iframe:'https://taifood-blog.asia/embed/f1/race',substreams:[{name:'Spanish',locale:'es',iframe:'https://taifood-blog.asia/embed/f1/es'},{name:'SD 540p',iframe:'https://taifood-blog.asia/embed/f1/540p'},{name:'bad',iframe:'https://evil.test/embed'}]}]},{category:'Football',streams:[{name:'Soccer',iframe:'https://taifood-blog.asia/embed/x'}]}]},now);
  assert.equal(ppv.length,3);assert.equal(ppv[1].tab,'other'); assert.equal(ppv[2].quality,'SD');
  const languages=parsePpv({streams:[{category:'Formula 1',streams:[{name:'Las Vegas Grand Prix - Practice 1',tag:'Formula 1',locale:'en',iframe:'https://taifood-blog.asia/embed/las-vegas-practice-1-en',source_tag:'HD | Sky Sport F1',substreams:[
    {name:'Las Vegas Grand Prix - Practice 1',locale:'it',iframe:'https://taifood-blog.asia/embed/las-vegas-practice-1-32430',source_tag:'HD | Sky Sport F1'},
    {name:'Las Vegas Grand Prix - Practice 1',locale:'de',iframe:'https://taifood-blog.asia/embed/las-vegas-practice-1-32429',source_tag:'HD | Sky Sport F1'},
    {name:'Las Vegas Grand Prix - Practice 1',iframe:'https://taifood-blog.asia/embed/las-vegas-practice-1-unknown',source_tag:'HD | Sky Sport F1'},
    {name:'Las Vegas Grand Prix - Practice 1',locale:'it',iframe:'https://taifood-blog.asia/embed/las-vegas-practice-1-other',source_tag:'HD | Other'}]}]}]},now);
  assert.deepEqual(languages.map(x=>x.tag), ['HD | Sky Sport F1','HD | Sky Sport F1 · IT','HD | Sky Sport F1 · DE','HD | Sky Sport F1','HD | Other']);
  assert.deepEqual(languages.map(x=>x.tab), ['en','other','other','en','other']);
  assert.ok(languages.every(x=>x.label==='Las Vegas Grand Prix - Practice 1'));
  const sf=parseStrmfree({streams:[{name:'Sky Sports F1',sources:[{quality:'FHD',broadcast:'Sky',url:'https://strmfree.st/embed/racing/skyf1'}]},{name:'Football',sources:[{url:'https://strmfree.st/embed/football/x'}]}]});assert.equal(sf.length,1);
  const sky = parseStrmfreeSky({stream_key:'skyf1',sources:[{quality:'FHD',live:true,url:'https://strmfree.st/embed/racing/skyf11080p'},{live:false,url:'https://strmfree.st/embed/racing/offline'}]});
  assert.equal(sky.length,1); assert.equal(sky[0].label,'Sky Sports F1');
  assert.equal(parseStrmfree({streams:[{name:'F1 Grand Prix',iframe:'https://strmfree.st/embed/racing/f1',additional_sources:[{iframe:'https://streamfree.top/embed/racing/f1-alt'}]}]}).length,2);
  const ppvFilter = parsePpv({streams:[{category:'F1',streams:[{name:'F1',starts_at:now-1,ends_at:now+60,iframe:'https://taifood-blog.asia/embed/f1/main',substreams:[{source_tag:'SD | F1',uri_name:'f1/race_540p',iframe:'https://taifood-blog.asia/embed/f1/race_540p'}]},{name:'Future F1',starts_at:now+1,iframe:'https://taifood-blog.asia/embed/f1/future'}]}]},now);
  assert.equal(ppvFilter.length,3);assert.equal(ppvFilter[0].url,'https://taifood-blog.asia/embed/f1/main');assert.equal(ppvFilter[1].quality,'SD');assert.equal(ppvFilter[2].url,'https://taifood-blog.asia/embed/f1/future');
  const childSession=parsePpv({streams:[{category:'Motorsport',streams:[{name:'Abu Dhabi Grand Prix - Practice 1',uri_name:'f1/2026/abu-dhabi/fp1',iframe:'https://taifood-blog.asia/embed/f1/fp1',substreams:[{name:'Sky Italia',locale:'it',iframe:'https://taifood-blog.asia/embed/alternate-sky'}]}]}]},now);
  assert.equal(childSession.length,2);assert.equal(childSession[1].eventSession,'Abu Dhabi Grand Prix - Practice 1');
  const permanentPpv=parsePpv({streams:[{category:'Sports',streams:[{name:'Sky Sports',source_tag:'HD | Sky Sports F1',uri_name:'sky-f1',iframe:'https://taifood-blog.asia/embed/sky-f1',always_live:1}]}]},now);
  assert.equal(permanentPpv.length,1);assert.equal(permanentPpv[0].alwaysLive,true);
  const ppvPair=parsePpv({streams:[{category:'F1',streams:[{name:'Race',iframe:'https://taifood-blog.asia/embed/f1/race',locale:'en',source_tag:'HD | Sky',substreams:[{iframe:'https://taifood-blog.asia/embed/f1/race_540p',locale:'en',source_tag:'SD | Sky'}]}]}]},now); assert.equal(ppvPair.length,1); assert.equal(ppvPair[0].sdUrl,'https://taifood-blog.asia/embed/f1/race_540p');
  const cdn=parseCdnLive({channels:[{name:'Sky Sports F1 FHD UK',status:'online',url:'https://evil.example'},{name:'DAZN F1 FHD',status:'offline'},{name:'F1 Fake',status:'online'}]});
  assert.equal(cdn.length,1);assert.ok(cdn[0].url.startsWith('https://cdnlivetv.tv/'));assert.equal(cdn[0].sourceId,'sky-f1-uk');
  const tim = parseTimChannels({channels:[
    {url:'sky-sports-f1',streams:[{url:'https://shoewiki.click/sky-1',vip:false},{url:'https://shoewiki.click/vip',vip:true}]},
    {url:'sky-sport-f1-italia',streams:[{url:'https://shoewiki.click/it-1'}]},
    {url:'sky-sports-main-event',streams:[{url:'https://shoewiki.click/main-1'}]},
    {url:'other',streams:[{url:'https://shoewiki.click/other'}]}]});
  assert.deepEqual(tim.map(x=>x.label), ['Sky Sports F1','Sky Sport F1 Italia','Sky Sports Main Event']);
  assert.deepEqual(tim.map(x=>x.tab), ['en','other','en']);
  const variants = parseTimChannels({channels:[{url:'sky-sports-f1',streams:[{name:'English',url:'https://shoewiki.click/en'},{name:'Italian',url:'https://shoewiki.click/it'},{name:'German',url:'https://shoewiki.click/de'},{name:'4K HEVC',url:'https://shoewiki.click/vip',vip:true}]},{url:'dazn-f1',streams:[{name:'TimStreams',url:'https://shoewiki.click/dazn'}]}]});
  assert.deepEqual(variants.map(x=>x.label), ['Sky Sports F1 · English','Sky Sports F1 · Italian','Sky Sports F1 · German','DAZN F1']);
  assert.deepEqual(variants.map(x=>x.tab), ['en','other','other','other']);
  assert.equal(parseTimChannels({channels:[{url:'sky-sports-f1',streams:[{url:'https://shoewiki.click.evil.test/foo'}]}]}).length,0);
  assert.equal(parseTimChannels({channels:[{url:'sky-sports-f1',streams:[{url:'https://shoewiki.click/vip',vip:true}]}]}).length,0);
  const timResolver = createAutoResolver({clock:()=>now*1000,fetcher:async url=>({ok:true,text:async()=>JSON.stringify(url.includes('tim-streams.com')?{channels:[{url:'sky-sports-f1',streams:[{url:'https://shoewiki.click/sky-1'}]}]}:url.includes('cdnlivetv.tv')?{channels:[{name:'Sky Sports F1 FHD UK',status:'online'}]}:url.includes('racinglap.net')?{api:'racinglap',version:1,events:[]}:{} )})});
  const timList=(await timResolver.list()).streams;
  assert(timList.findIndex(x=>x.provider==='timstreams') < timList.findIndex(x=>x.provider==='cdnlive'));
  const encode=x=>Buffer.from(x).toString('base64url');
  const good=`https://bintv-sources.pages.dev/?id=${encode('https://ehgembxe.cfd/bintv/test-123')}`;
  const bad=`https://bintv-sources.pages.dev/?id=${encode('https://evil.test/bintv/test')}`;
  const rotated=`https://bintv-sources.pages.dev/?id=${encode('https://shoewiki.click/bintv/test-123')}`;
  const spoof=`https://bintv-sources.pages.dev/?id=${encode('https://shoewiki.click.evil.test/bintv/test')}`;
  const extraBin = parseBinTV({'24/7 Channels':[
    {Name:'DAZN F1',Status:'Live',Streams:[{Name:'DAZN F1',Iframe:good}]},
    {Name:'Sky Sport F1 Italia',Status:'Live',Streams:[{Name:'Stream 1',Iframe:rotated}]}],
    'Upcoming Events':[{Name:'Qatar Airways Qatar Grand Prix - Free Practice 1',Category:'Motorsport',Status:'Upcoming',Streams:[{Name:'Fox Sports 506',Iframe:good}]}]});
  assert.deepEqual(extraBin.map(x=>x.label),['DAZN F1','Sky Sport F1 Italia','Fox Sports 506']);
  assert.deepEqual(extraBin.map(x=>x.tab),['other','other','en']);
  assert.equal(extraBin[2].tag,'BinTV · Upcoming'); assert.match(extraBin[2].eventSession,/Practice 1/);
  const reused=parseBinTV({'Upcoming Events':['1','2'].map(n=>({Name:`Qatar Grand Prix - Practice ${n}`,Category:'Motorsport',Status:'Upcoming',Streams:[{Name:'Fox Sports 506',Iframe:good}]}))});
  assert.equal(reused.length,2); assert.notEqual(reused[0].id,reused[1].id);
  assert.equal(parseBinTV({'Upcoming Events':[{Name:'USAC Turkey Night Grand Prix - Race',Category:'Motorsport',Status:'Upcoming',Streams:[{Name:'Fox Sports 506',Iframe:good}]}]}).length,0);
  const foxNz = parseBinTV({'24/7 Channels':[
    {Name:'Fox Sports 506',Status:'Live',Streams:[{Name:'Fox',Iframe:good}]},
    {Name:'Sky Sport 1 NZ',Status:'Live',Streams:[{Name:'Sky',Iframe:rotated}]},
    {Name:'Fox Sports 506',Status:'Offline',Streams:[{Name:'Fox',Iframe:good}]}
  ]});
  assert.deepEqual(foxNz.map(x=>x.label),['Fox Sports 506','Sky Sport 1 · NZ']);
  assert(foxNz.every(x=>x.provider==='bintv' && x.tab==='en' && x.tag==='BinTV · 24/7'));
  const superBin = parseBinTV({'24/7 Channels':[{Name:'SuperSport MotorSport',Status:'Live',Streams:[{Name:'SuperSport MotorSport',Iframe:rotated},{Name:'bad',Iframe:spoof}]}]});
  assert.equal(superBin.length,1); assert.equal(superBin[0].label,'SuperSport Motorsport'); assert.equal(superBin[0].url,rotated);
  assert.equal(parseBinTV({'24/7 Channels':[{Name:'SuperSport MotorSport',Status:'offline',Streams:[{Iframe:rotated}]}]}).length,0);
  const superZ = parseZliveMotorsport({channels:[{id:'auto-supersport-motorsport',name:'SuperSport MotorSport',live:true,quality:'FHD'}]});
  assert.equal(superZ.length,1); assert.equal(superZ[0].url,'https://zlive.st/embed/auto-supersport-motorsport');
  assert.equal(parseZliveMotorsport({channels:[{id:'../evil',name:'SuperSport MotorSport',live:true}]}).length,0);
  assert.equal(parseZliveMotorsport({channels:[{id:'channel',name:'SuperSport MotorSport',live:false}]}).length,0);
  const rotatedList=parseBinTV({'24/7 Channels':[{ID:'ch_2e8bd51a1742',Name:'Sky Sports F1',Status:'Live',Streams:[{Name:'English',Iframe:rotated},{Name:'German',Iframe:spoof}]}]});
  assert.equal(rotatedList.length,1); assert.equal(rotatedList[0].url,rotated);

  const bintv=parseBinTV({'24/7 Channels':[{ID:'ch_2e8bd51a1742',Name:'Sky Sports F1',Status:'Live',Streams:[{Name:'English',Iframe:good},{Name:'Italian',Iframe:good},{Name:'German',Iframe:bad},{Name:'4K HEVC',Iframe:good+'&extra=1'}]},{ID:'different',Name:'Sky Sports F1',Status:'Live',Streams:[{Name:'English',Iframe:good}]}]});
  assert.equal(bintv.length,3);assert.equal(bintv[0].tab,'en');assert.equal(bintv[1].tab,'other');assert.equal(bintv[0].provider,'bintv');
  const hevc=parseBinTV({'24/7 Channels':[{ID:'ch_2e8bd51a1742',Name:'Sky Sports F1',Status:'Live',Streams:[{Name:'4K HEVC',Iframe:good},{Name:'German',Iframe:good}]}]});
  assert.equal(hevc[0].tab,'en');assert.equal(hevc[0].label,'Sky Sports F1 · 4K HEVC');assert.equal(hevc[0].url,good);assert.equal(hevc[1].tab,'other');
  assert.equal(parseBinTV({'24/7 Channels':[{ID:'ch_2e8bd51a1742',Name:'Sky Sports F1',Status:'offline',Streams:[{Name:'English',Iframe:good}]}]}).length,0);
  const eventList=parseBinTV({'Live Events':[
    {Name:'Heineken Las Vegas Grand Prix - Race',Category:'Motorsport',Status:'Live',Streams:[{Name:'Apple TV 4K HEVC',Iframe:rotated},{Name:'Sky Sports F1',Iframe:good},{Name:'DAZN F1',Iframe:good},{Name:'Apple TV 4K HEVC',Iframe:spoof}]},
    {Name:'MotoGP Grand Prix - Race',Category:'Motorsport',Status:'Live',Streams:[{Name:'Sky Sports F1',Iframe:good}]},
    {Name:'Las Vegas Grand Prix - Race',Category:'Motorsport',Status:'Upcoming',Streams:[{Name:'Sky Sports F1',Iframe:good}]},
    {Name:'Football Grand Prix - Race',Category:'Football',Status:'Live',Streams:[{Name:'Sky Sports F1',Iframe:good}]},
    {Name:'Unknown Grand Prix - Race',Category:'Motorsport',Status:'Live',Streams:[{Name:'Apple TV',Iframe:good}]}
  ]});
  assert.deepEqual(eventList.map(x=>x.label),['Apple TV','Sky Sports F1','DAZN F1']);
  assert.equal(eventList[0].tag,'4K'); assert.equal(eventList[0].tab,'en'); assert.equal(eventList[2].tab,'other');
  assert.equal(eventList[0].eventSession,'Heineken Las Vegas Grand Prix - Race');
  const allBin = parseBinTV({'24/7 Channels':[{Name:'Sky Sports F1',Status:'Live',Streams:[{Name:'French',Iframe:good},{Name:'SD | English',Iframe:good}]}], 'Live Events':[{Name:'Formula 1 Abu Dhabi Grand Prix - Race',Category:'Motorsport',Status:'Live',Streams:[{Name:'CANAL+ Sport',Iframe:rotated},{Name:'SD | Bad',Iframe:good}]}]});
  assert.deepEqual(allBin.map(x=>x.label),['Sky Sports F1 · French','CANAL+ Sport']);
  assert.equal(allBin[0].tab,'other');
  const eventTime = new Date(now*1000).toISOString().slice(0,16);
  const eventDay = new Date(Date.parse(`${eventTime}-05:00`)).toISOString().slice(0,10).replace(/-/g,'');
  const wrap=url=>'https://bintv-sources.pages.dev/?id='+Buffer.from(url,'utf8').toString('base64url');
  const binEventFeeds=parseBinTimEvents({events:[{name:'Etihad Airways Abu Dhabi Grand Prix - Free Practice 1',url:'abu-dhabi-f1-123',time:eventTime,streams:[{name:'Sky Sports F1',url:'https://prodigyliquise.ddns.net/f596f98r-6469'},{name:'Sky Sports F1 UHD',url:'https://prodigyliquise.ddns.net/c89vxrvc-3616'},{name:'VIP',url:'https://shoewiki.click/x',vip:true},{name:'Fake',url:'https://evil.test/anything'}]}]},now*1000);
  assert.deepEqual(binEventFeeds.map(x=>x.label),['Sky Sports F1 · FP1','Sky Sports F1 UHD · FP1']);
  assert.deepEqual(binEventFeeds.map(x=>x.url),[wrap('https://prodigyliquise.ddns.net/bintv/f596f98r-6469'),wrap('https://prodigyliquise.ddns.net/bintv/c89vxrvc-3616')]);
  assert(binEventFeeds.every(x=>x.provider==='bintv' && x.bintvEvent===true && x.eventSession.includes('Practice 1')));
  // Feed cards keep their .mpd sources; each plays through BinTV's own player page.
  const feedStart=new Date(now*1000+30*60000);
  const bd=p=>String(p).padStart(2,'0');
  const feedTime=`${bd(feedStart.getUTCDate())}/${bd(feedStart.getUTCMonth()+1)}/${feedStart.getUTCFullYear()} ${bd(((feedStart.getUTCHours()+6)%24)%12||12)}:${bd(feedStart.getUTCMinutes())}:00 ${(feedStart.getUTCHours()+6)%24>=12?'PM':'AM'}`;
  const feedCards=parseBinTVEventPages({matches:[{event_name:'Formula 1 Vs Formula 1',Category:'Motorsports',status:'LIVE',eventInfo:{teamA:'Formula 1',teamB:'Formula 1',eventName:'Formula 1',startTime:feedTime},streams:[{channel_name:'SKY SPORT F1 FHD',stream_url:'https://a.test/x.mpd',kid:'kid1',key:'key1'},{channel_name:'IOS only',stream_url:'https://a.test/y.m3u8'},{channel_name:'SKY SPORT F1 FHD',stream_url:'https://a.test/x.mpd',kid:'kid1',key:'key1'},{channel_name:'CANAL5 FHD',stream_url:'https://a.test/z.mpd?token=1'}]}]},now*1000);
  const player=params=>'https://bintvccs.pages.dev/player/?d='+Buffer.from(JSON.stringify(params),'utf8').toString('base64url');
  assert.deepEqual(feedCards.map(x=>x.label),['SKY SPORT F1 FHD','CANAL5 FHD']);
  assert.deepEqual(feedCards.map(x=>x.url),[wrap(player({u:'https://a.test/x.mpd',k:'kid1',s:'key1',t:'Formula 1'})),wrap(player({u:'https://a.test/z.mpd?token=1',t:'Formula 1'}))]);
  assert(feedCards.every(x=>x.eventLive===true && (x.tab==='other')===/CANAL/.test(x.label)));
  const emb=parseEmb({channels:[{channelname:'f1frisky',id:'abc'},{channelname:'f1friesp',id:'def'}, {channelname:'f1fri540p',id:'x'}, {channelname:'football',id:'xyz'}]});assert.equal(emb.length,2);assert.equal(emb[1].tab,'other');
  const currentEmb = parseEmb({channels: ['skyf1_en','f1_appletv','daznf1_hd','skyf1de','skyf1it','skyf1uhd','ssmotorsport_sd','Sky Sport Event 1','skyf1_540p'].map((channelname,i)=>({channelname,id:`id-${i}`}))});
  assert.equal(currentEmb.length,6);
  assert.deepEqual(currentEmb.map(x=>x.label),['Sky Sports F1','Apple TV','DAZN F1','Sky F1 · DE','Sky F1 · IT','Sky F1 UHD']);
  assert.deepEqual(currentEmb.map(x=>x.tab),['en','en','other','other','other','en']);
  const newEmb = parseEmb({channels: ['skyf1','f1atvp','daznf1','skyf1de','skyf1it','skyf1uhd','SkyMainEvent'].map((channelname,i)=>({channelname,id:`new-${i}`}))});
  assert.deepEqual(newEmb.map(x=>x.label), ['Sky Sports F1','Apple TV','DAZN F1','Sky F1 · DE','Sky F1 · IT','Sky F1 UHD']);
  assert.deepEqual(newEmb.map(x=>x.tab), ['en','en','other','other','other','en']);
  const uk = parseEmb({channels:[{channelname:'skyf1uk',id:'current-uk'}]});
  assert.equal(uk.length,1); assert.equal(uk[0].label,'Sky Sports F1'); assert.equal(uk[0].tab,'en'); assert.equal(uk[0].url,'https://realembeds.xyz/embed/current-uk');
  // Captured current provider naming: keep each ID separate and never invent a broadcaster.
  const liveNames = ['SkyF1','skyf1de','daznf1','f1uhd','f1atv','f1506'];
  const currentLive = parseEmb({channels:liveNames.map((channelname,i)=>({channelname,id:`live-${i}`}))});
  assert.deepEqual(currentLive.map(e=>e.label), ['Sky Sports F1','Sky F1 · DE','DAZN F1','F1 UHD','Apple TV','Fox Sports 506']);
  assert.deepEqual(currentLive.map(e=>e.url), liveNames.map((_,i)=>`https://realembeds.xyz/embed/live-${i}`));
  const renamed = parseEmb({channels:['506F1','UHDF1','ATVF1','F1DE','SkyF1SD'].map((channelname,i)=>({channelname,id:`renamed-${i}`}))});
  // With no HD channel listed, the SD one is the Sky chip and leads the group.
  assert.deepEqual(renamed.map(x=>x.label), ['Sky Sports F1','Fox Sports 506','F1 UHD','Apple TV','Sky F1 · DE']);
  assert.deepEqual(renamed.map(x=>x.tab), ['en','en','en','en','other']);
  assert.deepEqual(renamed.map(x=>x.url), ['https://realembeds.xyz/embed/renamed-4','https://realembeds.xyz/embed/renamed-0','https://realembeds.xyz/embed/renamed-1','https://realembeds.xyz/embed/renamed-2','https://realembeds.xyz/embed/renamed-3']);
  assert.equal(renamed[0].quality, 'SD');
  const freshNames=['SkyF1','506F1','ATVF1','DZNf1','UHDF1','DEUF1','ESPF1','ITAF1'];
  const freshEmb=parseEmb({channels:freshNames.map((channelname,i)=>({channelname,id:`current-${i}`}))});
  assert.deepEqual(freshEmb.map(x=>x.label),['Sky Sports F1','Fox Sports 506','Apple TV','DAZN F1','F1 UHD','F1 · German','F1 · Spanish','F1 · Italian']);
  assert.deepEqual(freshEmb.map(x=>x.tab),['en','en','en','other','en','other','other','other']);
  assert.deepEqual(freshEmb.map(x=>x.url),freshNames.map((_,i)=>`https://realembeds.xyz/embed/current-${i}`));
  // Provider's current December catalogue: distinguish the Fox 506 and 4K feeds.
  const decemberNames=['F1SkyNZ','F1-FOX506','F1-FOX4K','F1-DEU','F1-ITA','F1-ATVP','F1-ESP'];
  const decemberEmb=parseEmb({channels:decemberNames.map((channelname,i)=>({channelname,id:`december-${i}`}))});
  assert.deepEqual(decemberEmb.map(x=>x.label),['F1 · Sky NZ','F1 · Fox Sports 506','F1 · Fox Sports 4K','F1 · German','F1 · Italian','Apple TV','F1 · Spanish']);
  assert.deepEqual(decemberEmb.map(x=>x.tab),['en','en','en','other','other','en','other']);
  assert.deepEqual(decemberEmb.map(x=>x.url),decemberNames.map((_,i)=>`https://realembeds.xyz/embed/december-${i}`));
  // The live catalogue lists Sky's HD and SD as two channels: one chip, HD first, with the SD
  // channel as its second quality, then the rest as the provider lists them.
  const skyNames=['F1SkyNZ','F1-FOX506','F1-FOX4K','F1-DEU','F1-ITA','F1-ATVP','F1-ESP','F1-SkyGBSD','F1SkyF1HD'];
  const skyEmb=parseEmb({channels:skyNames.map((channelname,i)=>({channelname,id:`sky-${i}`}))});
  assert.equal(skyEmb.length,8);
  assert.deepEqual(skyEmb.map(x=>x.label),['Sky Sports F1','F1 · Sky NZ','F1 · Fox Sports 506','F1 · Fox Sports 4K','F1 · German','F1 · Italian','Apple TV','F1 · Spanish']);
  assert.deepEqual(skyEmb.map(x=>x.tab),['en','en','en','en','other','other','en','other']);
  assert.deepEqual(skyEmb.map(x=>x.url),['sky-8','sky-0','sky-1','sky-2','sky-3','sky-4','sky-5','sky-6'].map(id=>`https://realembeds.xyz/embed/${id}`));
  assert.equal(skyEmb[0].sdUrl,'https://realembeds.xyz/embed/sky-7'); assert.equal(skyEmb[0].quality,undefined);
  assert.equal(filterDisabledAutoStreams([{id:'legacy',label:'Test',provider:'matchora',url:'https://matchora.st/embed/channel/1',tab:'en'}],{}).length,0);
  assert.equal(filterDisabledAutoStreams([{id:'old',label:'Test',provider:'zlive',url:'https://zlive.st/embed/test',tab:'en'}],{}).length,0);
  const matchoraAll=parseMatchoraF1({events:[{sport:'Formula 1',league:'F1',home:'Grand Prix',live:true,kickoff:now-100,channels:[{id:'100',name:'Sky Sports F1',playing:true,lang:'en'},{id:'101',name:'CANAL+ Sport',country:'🇫🇷',playing:true},{id:'102',name:'Offline',playing:false},{id:'103',name:'SD | Alternative',playing:true}]},{sport:'Football',home:'Example',live:true,kickoff:now-100,channels:[{id:'104',name:'Other',playing:true}]}]},now);
  assert.deepEqual(matchoraAll.map(x=>x.label),['Sky Sports F1','CANAL+ Sport · France']);
  assert.deepEqual(matchoraAll.map(x=>x.url),['https://matchora.st/embed/channel/100','https://matchora.st/embed/channel/101']);
  const sdOnly = parseEmb({channels:[{channelname:'SkyF1SD',id:'sd'}]}); assert.equal(sdOnly.length,1); assert.equal(sdOnly[0].quality,'SD');
  const pairEmb = parseEmb({channels:[{channelname:'SkyF1',id:'hd'},{channelname:'SkyF1SD',id:'sd'}]}); assert.equal(pairEmb.length,1); assert.equal(pairEmb[0].label,'Sky Sports F1'); assert.equal(pairEmb[0].url,'https://realembeds.xyz/embed/hd'); assert.equal(pairEmb[0].sdUrl,'https://realembeds.xyz/embed/sd');
  const skyEvents = parseEmb({channels:[{channelname:'skyeventit',id:'event-a'},{channelname:'skyeventit2',id:'event-b'}]});
  assert.deepEqual(skyEvents.map(x=>x.label), ['Sky Event IT','Sky Event IT 2']);
  assert.deepEqual(skyEvents.map(x=>x.tab), ['other','other']);
  assert.deepEqual(skyEvents.map(x=>x.url), ['https://realembeds.xyz/embed/event-a','https://realembeds.xyz/embed/event-b']);
  const specialEmb = parseEmb({channels:['f1drivertracker','f1pitlane','f1lewis','f1kimi','f1mixedonboard','f1timingchannel','f1stroll'].map((channelname,i)=>({channelname,id:`special-${i}`}))});
  assert.deepEqual(specialEmb.map(e=>e.label), ['Driver Tracker','Pit Lane','Lewis Hamilton','Kimi Antonelli','Mixed Onboard','Data Channel','Lance Stroll']);
  assert.ok(specialEmb.every(e=>e.tab==='en'));
  assert.equal(parseEmb({channels:[{channelname:'skyf1_en',id:'../bad'}]}).length,0);

  let calls=0; const resolver=createAutoResolver({clock:()=>now*1000,fetcher:async url=>{calls++;return {ok:true,text:async()=>String(url).includes('racinglap.net')?'{"api":"racinglap","version":1,"events":[]}':'{"events":[],"streams":[],"channels":[]}'}}});
  await Promise.all([resolver.list(),resolver.list()]);await resolver.list();assert.equal(calls,12);
  // A backup provider that never settles must not wedge single-flight discovery.
  const stuckResolver=createAutoResolver({clock:()=>now*1000,fetcher:async()=>({ok:true,text:async()=>'{}'}),resolveDynamic:()=>new Promise(()=>{})});
  const stuckStarted=Date.now();const stuckResult=await stuckResolver.list();
  assert(Date.now()-stuckStarted<12000);assert(stuckResult.providers.some(p=>p.provider==='wikisport' && !p.ok));
  assert.strictEqual(await stuckResolver.list(),stuckResult);
  const wikiResolver=createAutoResolver({clock:()=>now*1000,fetcher:async()=>({ok:true,text:async()=>'{}'}),resolveDynamic:async path=>({url:path==='wikisport/1'?'https://siempreon.shop/fslivepro.php?stream=F81':''})});
  const wiki=await wikiResolver.list();assert.equal(wiki.streams.filter(x=>x.provider==='wikisport').length,1);assert.equal(wiki.streams.find(x=>x.provider==='wikisport').sourceId,'wikisport');
  assert.equal(filterDisabledAutoStreams(wiki.streams,{disabled:['wikisport']}).filter(x=>x.provider==='wikisport').length,1);
  const wikiKey=wiki.streams.find(x=>x.provider==='wikisport').controlKey; assert.equal(filterDisabledAutoStreams(wiki.streams,{autoDisabled:[wikiKey]}).filter(x=>x.provider==='wikisport').length,0);
  const rotatedWiki=withAutoControlKeys([{...wiki.streams.find(x=>x.provider==='wikisport'),id:'changed',url:'https://siempreon.shop/fslivepro.php?stream=changed'}]);assert.equal(rotatedWiki[0].controlKey,wikiKey);
  assert.equal(filterDisabledAutoStreams(cdn,{removed:['sky-f1-uk']}).length,1);
  assert.equal(filterDisabledAutoStreams([{id:'old',label:'Sky Sports',provider:'hakunamatata',url:'https://hakunamatata5.org/sky-main-event/clean.html',tab:'en'}],{}).length,0);
  assert(!require('../stream-resolver').STREAM_SOURCES.some(s=>s.provider==='hakunamatata' || s.id==='sky-sports'));
  assert(!timList.some(s=>s.provider==='hakunamatata')); 
  const permanentSky = await createAutoResolver({clock:()=>now*1000,fetcher:async url=>({ok:true,text:async()=>String(url).includes('/api/v1/streams') && String(url).includes('strmfree') ? JSON.stringify({streams:[{name:'F1 Other',iframe:'https://strmfree.st/embed/racing/other'}]}) : '{}'})}).list();
  assert.equal(permanentSky.streams.filter(x=>x.provider==='strmfree').length,2);
  assert(permanentSky.streams.some(x=>x.url==='https://strmfree.st/embed/racing/other'));
  assert.equal(permanentSky.streams[0].sourceId,'sky-strmfree');
  assert.equal(permanentSky.streams[0].url,'https://strmfree.st/embed/racing/skyf11080p');
  assert.equal(permanentSky.streams[0].tag,'StreamFree · Status unknown');
  assert.equal(filterDisabledAutoStreams(permanentSky.streams,{disabled:['sky-strmfree']}).some(x=>x.sourceId==='sky-strmfree'),true);
  assert.equal(filterDisabledAutoStreams(permanentSky.streams,{autoDisabled:[permanentSky.streams[0].controlKey]}).some(x=>x.sourceId==='sky-strmfree'),false);
  assert.equal(sky[0].sourceId,'sky-strmfree');
  const fallback = await createAutoResolver({clock:()=>now*1000,fetcher:async url=>{if(String(url).includes('sources/skyf1')) throw Error('offline');return {ok:true,text:async()=>'{}'}}}).list();
  assert.ok(fallback.streams.some(x=>x.provider==='strmfree' && x.tag.includes('Status unknown')));
  let t = 1000000, embState = 'success', requestCount = 0;
  const retained = createAutoResolver({ttl:600000,clock:()=>t,fetcher:async url=>{
    requestCount++;
    if ((/api\.(?:embdlol\.st|realembeds\.xyz)/.test(String(url)))) {
      if (embState === 'failure') throw Error('upstream unavailable');
      return {ok:true,text:async()=>JSON.stringify({channels:embState === 'success' ? [{channelname:'skyf1uk',id:'uk-123'}] : []})};
    }
    return {ok:true,text:async()=>'{}'};
  }});
  let response = await retained.list();
  assert.equal(response.streams.filter(x=>x.provider==='embdlol').length,1);
  embState='failure'; t+=600001; response=await retained.list();
  assert.equal(response.streams.filter(x=>x.provider==='embdlol').length,1);
  assert.deepEqual(response.providers.find(x=>x.provider==='embdlol'),{provider:'embdlol',ok:false,count:1,stale:true,staleUntil:1000000+1200000});
  const beforeCached = requestCount; await retained.list(); assert.equal(requestCount,beforeCached);
  t=1000000+1200000; response=await retained.list();
  assert.equal(response.streams.filter(x=>x.provider==='embdlol').length,0);
  embState='success'; t+=600001; response=await retained.list(); assert.equal(response.streams.filter(x=>x.provider==='embdlol').length,1);
  embState='empty'; t+=600001; response=await retained.list(); assert.equal(response.streams.filter(x=>x.provider==='embdlol').length,0);
  embState='failure'; t+=600001; response=await retained.list(); assert.equal(response.streams.filter(x=>x.provider==='embdlol').length,0);
  // Slow BinTV gets its own 18s deadline; transient failures reuse only a
  // recent successful catalogue and retry after a minute, never extending age.
  let binTime=2000000, binFail=false, binSignal, binCalls=0;
  const binResolver=createAutoResolver({clock:()=>binTime,fetcher:async (url, opts)=>{
    if (String(url).includes('source=bintv')) {
      binSignal=opts.signal; binCalls++;
      if (binFail) throw Error('slow or unavailable');
      return {ok:true,text:async()=>JSON.stringify({'24/7 Channels':[{Name:'Sky Sports F1',Status:'Live',Streams:[{Name:'English',Iframe:good}]}], 'Live Events':[]})};
    }
    return {ok:true,text:async()=>String(url).includes('racinglap.net')?'{"api":"racinglap","version":1,"events":[]}':'{}'};
  }});
  let binResult=await binResolver.list(); assert.equal(binResult.streams.filter(x=>x.provider==='bintv').length,1); assert.ok(binSignal);
  binFail=true; binTime+=600001; binResult=await binResolver.list();
  assert.equal(binResult.providers.find(x=>x.provider==='bintv').stale,true); assert.equal(binResult.streams.filter(x=>x.provider==='bintv').length,1);
  await binResolver.list(); assert.equal(binCalls,2); binTime+=60001; await binResolver.list(); assert.equal(binCalls,3);
  binTime=3200000; binResult=await binResolver.list(); assert.equal(binResult.streams.filter(x=>x.provider==='bintv').length,0);
  binFail=false; binTime+=60001; binResult=await binResolver.list(); assert.equal(binResult.streams.filter(x=>x.provider==='bintv').length,1);
  const binReplica=createAutoResolver({clock:()=>binTime,fetcher:async()=>{throw Error('offline')}});
  assert.equal(binReplica.adopt(binResult),true); binTime+=600001;
  const replicaStale=await binReplica.list(); assert.equal(replicaStale.providers.find(x=>x.provider==='bintv').stale,true);
  assert.equal(binReplica.adopt({...replicaStale,providers:replicaStale.providers.map(x=>x.provider==='bintv'?{...x,staleUntil:binTime+1200001}:x)}),false);
  // Explicit owner refresh bypasses cache; trusted replicas can adopt its result.
  let forceCalls=0, forceNow=5000000;
  const forced=createAutoResolver({clock:()=>forceNow,fetcher:async url=>{forceCalls++;return {ok:true,text:async()=>String(url).includes('racinglap.net')?'{"api":"racinglap","version":1,"events":[]}':'{}'}}});
  const first=await forced.list(); await forced.list(); assert.equal(forceCalls,12);
  forceNow++; const fresh=await forced.list({force:true}); assert.equal(forceCalls,24); assert.ok(fresh.updatedAt>first.updatedAt);
  const replica=createAutoResolver({clock:()=>forceNow,fetcher:async()=>{throw Error('should not fetch')}});
  assert.equal(replica.adopt(fresh),true); assert.deepEqual(await replica.list(),fresh);
  assert.equal(replica.adopt({...fresh,updatedAt:forceNow-60001}),false);
  assert.equal(replica.adopt({...fresh,streams:[{id:'x',provider:'x',url:'javascript:alert(1)'}]}),false);
  const attempted=[];
  const migrated=createAutoResolver({clock:()=>now*1000,fetcher:async url=>{attempted.push(String(url));if(String(url).includes('api.realembeds.xyz')) throw Error('unavailable'); return {ok:true,text:async()=>String(url).includes('api.embdlol.st')?JSON.stringify({channels:[{channelname:'SkyF1',id:'old-id'}]}):String(url).includes('racinglap.net')?JSON.stringify({api:'racinglap',version:1,events:[]}):'{}'};}});
  const migratedResult=await migrated.list();assert(attempted.some(u=>u.includes('api.realembeds.xyz')) && attempted.some(u=>u.includes('api.embdlol.st')));assert.equal(migratedResult.streams.find(x=>x.provider==='embdlol').url,'https://realembeds.xyz/embed/old-id');
  // Cancel oversized catalogues while streaming, before buffering the rest.
  const {readBoundedCatalogue}=require('../auto-streams');
  let cancelled=false, pulls=0;
  const oversized=new Response(new ReadableStream({pull(controller){ pulls++; controller.enqueue(new Uint8Array(600000)); if(pulls>=10) controller.close(); },cancel(){cancelled=true;}}));
  await assert.rejects(readBoundedCatalogue(oversized),/Catalogue too large/);
  assert.equal(cancelled,true); assert(pulls<10);
  assert.equal(await readBoundedCatalogue(new Response('{"ok":true}')), '{"ok":true}');
  await assert.rejects(readBoundedCatalogue(new Response('x',{headers:{'content-length':'2000001'}})),/Catalogue too large/);
  // Detected Streams must show only the current session; future sessions stay hidden.
  const {focusAutoStreams}=require('../auto-streams');
  const fp1=Date.parse('2026-12-04T09:30:00Z'), fp2=Date.parse('2026-12-04T13:00:00Z');
  const focusRows=[
    {id:'a',provider:'ppv',label:'Abu Dhabi Grand Prix - Practice 1',eventSession:'Abu Dhabi Grand Prix - Practice 1',eventStart:fp1},
    {id:'b',provider:'ppv',label:'Abu Dhabi Grand Prix - Practice 2',eventSession:'Abu Dhabi Grand Prix - Practice 2',eventStart:fp2},
    {id:'c',provider:'ppv',label:'Abu Dhabi Grand Prix - Race',eventSession:'Abu Dhabi Grand Prix - Race',eventStart:Date.parse('2026-12-06T13:00:00Z')},
    {id:'d',provider:'bintv',label:'Sky Sports F1',eventSession:''},
    {id:'e',provider:'bintv',label:'Etihad Airways Abu Dhabi Grand Prix - Free Practice 2',eventSession:'Etihad Airways Abu Dhabi Grand Prix - Free Practice 2',eventStart:fp2},
    {id:'f',provider:'ppv',label:'24/7 F1',alwaysLive:true},
    {id:'g',provider:'weelo',label:'Mystery feed',eventSession:'Unknown session',eventStart:Date.parse('2026-12-05T14:00:00Z')},
    {id:'h',provider:'bintv',label:'SKY SPORT F1 FHD',eventSession:'Formula 1',eventStart:fp1-40*60000,eventLive:true},
    {id:'k',provider:'bintv',label:'Late F1 card',eventSession:'Formula 1',eventStart:fp1-40*60000},
  ];
  const nowFp1=focusAutoStreams(focusRows,{slug:'fp1',name:'Practice 1',start:fp1,end:fp1+90*60000},fp1+10*60000);
  assert.deepEqual(nowFp1.map(x=>x.id),['a','d','f','h','k']);
  const nowFp2=focusAutoStreams(focusRows,{slug:'fp2',name:'Practice 2',start:fp2,end:fp2+90*60000},fp2-5*3600000);
  assert.deepEqual(nowFp2.map(x=>x.id),['b','d','e','f']);
  assert.deepEqual(focusAutoStreams(focusRows,null),focusRows);
  console.log('Auto-Streams discovery, filtering, and cache checks passed');
})().catch(e=>{console.error(e);process.exit(1)});
