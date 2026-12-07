const test=require('node:test'),assert=require('node:assert/strict');
const {createImageClipboardWriter}=require('../desktop/image-clipboard.cjs');
const tiny='data:image/png;base64,iVBORw0KGgo=';
function fixture(){const calls=[];const image={isEmpty:()=>false,getSize:()=>({width:2,height:3})};return {calls,image,write:createImageClipboardWriter({nativeImage:{createFromBuffer:bytes=>{calls.push(['decode',bytes]);return image;}},clipboard:{write:payload=>calls.push(['write',payload])}})};}
test('explicit image copy validates dimensions and writes native image with escaped portable HTML',async()=>{
  const f=fixture();assert.deepEqual(await f.write({dataUrl:tiny,width:120,height:80,alt:'<x & "y">'}),{ok:true});
  assert.equal(f.calls[1][1].image,f.image);assert.match(f.calls[1][1].html,/width="120"/);assert.match(f.calls[1][1].html,/&lt;x &amp; &quot;y&quot;&gt;/);assert.doesNotMatch(f.calls[1][1].html,/<x/);
});
test('invalid, oversized or empty decoded image never writes clipboard',async()=>{
  const f=fixture();for(const bad of [{dataUrl:'file:///secret.png',width:10,height:10},{dataUrl:tiny,width:0,height:10},{dataUrl:'data:image/svg+xml;base64,PHN2Zy8+',width:10,height:10},{dataUrl:'data:image/png;base64,%%%=',width:10,height:10}])await assert.rejects(f.write(bad));
  f.image.isEmpty=()=>true;await assert.rejects(f.write({dataUrl:tiny,width:10,height:10}));assert.equal(f.calls.some(([type])=>type==='write'),false);
});
