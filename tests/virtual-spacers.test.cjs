const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
let source=fs.readFileSync(path.join(__dirname,'../node_modules/superdoc/dist/chunks/src-CQEXB2cH.es.js'),'utf8');
const {patches}=require('../scripts/superdoc-virtual-spacers.cjs');
if(process.env.VIRTUAL_SPACER_BASELINE!=='1')for(const p of patches){if(!source.includes(p.marker)){assert.equal(source.split(p.before).length-1,1);source=source.replace(p.before,p.after);}}
const a=source.indexOf('\tcomputeVirtualMetrics() {'),b=source.indexOf('\tclearGapSpacers() {',a);
const methods=source.slice(a,b), Native=new Function(`return class {${methods}}`)();
function fixture(){const p=new Native();p.currentLayout={pages:Array.from({length:7},()=>({height:1122.5333333333333}))};p.virtualHeights=[];p.virtualGap=24;p.topSpacerEl={style:{}};p.bottomSpacerEl={style:{}};p.computeVirtualMetrics();return p;}
test('selection pins do not discard fractional height when replacing an omitted page',()=>{
 const p=fixture();p.updateSpacersForMountedPages([1,2,3,4,5,6]);assert.ok(Math.abs(parseFloat(p.topSpacerEl.style.height)-1146.5333333333333)<1e-8);
 p.updateSpacersForMountedPages([0,1,2,3,4,5,6]);assert.equal(parseFloat(p.topSpacerEl.style.height),0);
});
test('window and pinned spacers retain all prefix and suffix fractions',()=>{
 const p=fixture();for(let first=0;first<7;first++){const mounted=Array.from({length:7-first},(_,i)=>i+first);p.updateSpacersForMountedPages(mounted);assert.ok(Math.abs(parseFloat(p.topSpacerEl.style.height)-p.topOfIndex(first))<1e-8);}
 p.updateSpacersForMountedPages([0,1,2,3]);assert.ok(Math.abs(parseFloat(p.bottomSpacerEl.style.height)-(p.topOfIndex(7)-p.topOfIndex(4)-24))<1e-8);
 p.updateSpacers(2,4);assert.ok(Math.abs(parseFloat(p.topSpacerEl.style.height)-p.topOfIndex(2))<1e-8);
});
test('gaps between nonconsecutive pinned pages keep their fractional CSS extent',()=>{
 const p=patches[0],snippet=process.env.VIRTUAL_SPACER_BASELINE==='1'?p.before:p.after;
 const set=new Function('gap','gapHeight',snippet);let gap={style:{}};set(gap,1146.5333333333333);assert.ok(Math.abs(parseFloat(gap.style.height)-1146.5333333333333)<1e-8);set(gap,-1);assert.equal(gap.style.height,'0px');
});
