'use strict';

/* Synchronous image rendering. This module is loaded inside the render worker thread
   (bot/image-render-worker.js). Nothing here may run on the request thread: rasterising and
   re-encoding one 1200x630 PNG blocks it for the whole render, and the bot shares its process
   with the public API. */
const zlib = require('zlib');
const { Resvg } = require('@resvg/resvg-js');
const { PNG } = require('pngjs');
const Crc = require('pngjs/lib/crc');

function rasterize(svg, fonts) {
  return new Resvg(svg, { font: { fontFiles: fonts, loadSystemFonts: false, defaultFontFamily: 'DejaVu Sans' } }).render().asPng();
}

// PNG re-encoding is lossless: only filtering/DEFLATE settings change.
function optimize(png) {
  return PNG.sync.write(PNG.sync.read(png), { filterType: -1, deflateLevel: 9, deflateStrategy: zlib.constants.Z_DEFAULT_STRATEGY });
}

function chunk(type, data) { const tag=Buffer.from(type); const out=Buffer.alloc(12+data.length); out.writeUInt32BE(data.length,0); tag.copy(out,4); data.copy(out,8); out.writeInt32BE(Crc.crc32(Buffer.concat([tag,data])),8+data.length); return out; }
function indexedPng(png) {
  const { width, height, data } = PNG.sync.read(png);
  // Quantize RGB into a compact 5-bit histogram; unlike point-per-pixel
  // quantizers this keeps peak memory bounded on small Render instances.
  const counts = new Uint32Array(32768);
  const sumsR = new Float64Array(32768), sumsG = new Float64Array(32768), sumsB = new Float64Array(32768);
  const keyFor = (r,g,b) => ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
  for (let p=0;p<data.length;p+=4) { const k=keyFor(data[p],data[p+1],data[p+2]); counts[k]++; sumsR[k]+=data[p]; sumsG[k]+=data[p+1]; sumsB[k]+=data[p+2]; }
  const keys=[]; for(let i=0;i<counts.length;i++) if(counts[i]) keys.push(i);
  const component=(k,axis)=>axis===0 ? (k>>10)&31 : axis===1 ? (k>>5)&31 : k&31;
  const describe=items=>{ let lo=[31,31,31],hi=[0,0,0],weight=0;for(const k of items){weight+=counts[k];for(let a=0;a<3;a++){let c=component(k,a);lo[a]=Math.min(lo[a],c);hi[a]=Math.max(hi[a],c)}} const range=hi.map((v,a)=>v-lo[a]);let axis=range.indexOf(Math.max(...range));return {items,weight,axis,score:range[axis]*Math.sqrt(weight)}; };
  const boxes=[describe(keys)];
  while(boxes.length<256) {
    let best=-1; for(let i=0;i<boxes.length;i++) if(boxes[i].items.length>1 && (best<0 || boxes[i].score>boxes[best].score)) best=i;
    if(best<0) break;
    const box=boxes.splice(best,1)[0], items=box.items.sort((a,b)=>component(a,box.axis)-component(b,box.axis));
    let total=0, split=1; for(let i=0;i<items.length-1;i++){total+=counts[items[i]];if(total>=box.weight/2){split=i+1;break;}}
    boxes.push(describe(items.slice(0,split)),describe(items.slice(split)));
  }
  const table=Buffer.alloc(boxes.length*3), mapping=new Uint8Array(32768);
  boxes.forEach((box,i)=>{let r=0,g=0,b=0,n=0;for(const k of box.items){r+=sumsR[k];g+=sumsG[k];b+=sumsB[k];n+=counts[k];mapping[k]=i;}table[i*3]=Math.round(r/n);table[i*3+1]=Math.round(g/n);table[i*3+2]=Math.round(b/n);});
  const raw=Buffer.alloc((width+1)*height);
  for(let y=0;y<height;y++){const line=y*(width+1);for(let x=0;x<width;x++){const p=(y*width+x)*4;raw[line+1+x]=mapping[keyFor(data[p],data[p+1],data[p+2])];}}
  const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(width,0);ihdr.writeUInt32BE(height,4);ihdr[8]=8;ihdr[9]=3;
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',ihdr),chunk('PLTE',table),chunk('IDAT',zlib.deflateSync(raw,{level:9})),chunk('IEND',Buffer.alloc(0))]);
}

function render(svg, fonts, mode) {
  const raw = rasterize(svg, fonts);
  if (mode === 'results') {
    const compact = indexedPng(raw);
    return compact.length < raw.length ? compact : raw;
  }
  return optimize(raw);
}

module.exports = { render, rasterize, optimize, indexedPng };
