'use strict';
const assert=require('node:assert/strict');
const {resolveAutoStreams,REFRESH_MS}=require('../race-weekend');
(async()=>{
 let now=1000000,forced=false,calls=0,weekendCalls=0;
 const weekend={getWindow:async()=>{weekendCalls++;return {active:false,reason:'schedule-unavailable',serverTime:now,nextCheckAt:now+10000}}};
 const resolver={list:async()=>{calls++;return {streams:[{id:'feed'}],providers:[],updatedAt:now}}};
 const run=(enabled=true)=>resolveAutoStreams({enabled,weekend,resolver,clock:()=>now,isForced:()=>forced});
 assert.equal((await run()).window.active,false);assert.equal(calls,0);
 forced=true;let r=await run(false);assert.equal(r.window.active,true);assert.equal(r.window.reason,'force-live');assert.equal(r.streams.length,1);assert.equal(r.window.nextCheckAt,now+REFRESH_MS);assert.equal(weekendCalls,1);
 forced=false;r=await run();assert.equal(r.window.active,false);assert.equal(r.streams.length,0);
 forced=true;const changing={list:async()=>{forced=false;return {streams:[{id:'feed'}],providers:[],updatedAt:now}}};
 r=await resolveAutoStreams({enabled:true,weekend,resolver:changing,clock:()=>now,isForced:()=>forced});assert.equal(r.window.active,false);assert.equal(r.streams.length,0);
 console.log('Force Live overrides and restores Auto-Streams scheduling');
})().catch(e=>{console.error(e);process.exit(1)});
