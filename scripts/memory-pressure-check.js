#!/usr/bin/env node
'use strict';
const assert = require('node:assert/strict');
const { createStreamResolver } = require('../stream-resolver');
(async () => {
  let release; const gate = new Promise(r => { release = r; }); let calls = 0;
  const resolver = createStreamResolver({ log: {warn() {}}, ppvResolveImpl: async () => { calls++; await gate; return {ok:true, masterUrl:'https://cdn.example.com/test/master.m3u8'}; }, fetchImpl: async () => ({ok:true,status:200,text:async()=> '#EXTM3U\n#EXT-X-VERSION:3\n'}) });
  const pending = Array.from({length:32}, (_,i) => resolver.ppvMasterPlaylist(`race-${i}`, 'taifood-blog.asia'));
  const rejected = await resolver.ppvMasterPlaylist('race-overflow', 'taifood-blog.asia');
  assert.equal(rejected.status, 503); assert.equal(calls,32);
  release(); const done = await Promise.all(pending); assert(done.every(r => r.ok));
  assert((await resolver.ppvMasterPlaylist('race-after', 'taifood-blog.asia')).ok);
  console.log('PPV memory guard: 32 distinct concurrent resolutions, safe overload and recovery passed');
})().catch(e=>{console.error(e);process.exitCode=1});
