import test from 'node:test';import assert from 'node:assert/strict';
let fonts;try{fonts=await import('../src/font-outlines.js');}catch{}
test('same-family outline faces load before activation and concurrent calls share one installation',async()=>{
 assert.equal(typeof fonts?.installFontOutlines,'function');const events=[],added=[],bytes=new Uint8Array([1,2,3]);let release;const ready=new Promise(resolve=>release=resolve);
 class FontFace{constructor(family,data,descriptors){this.family=family;this.data=data;this.descriptors=descriptors;events.push('create:'+family);}async load(){await ready;events.push('load:'+this.family);return this;}}
 const document={defaultView:{FontFace},fonts:{add:face=>added.push(face),delete:face=>added.splice(added.indexOf(face),1)}};
 let reads=0;const load=async()=>{reads++;return{version:1,faces:[{families:['SimSun','宋体'],unicodeRange:'U+0-10FFFF',data:bytes}]};};
 const a=fonts.installFontOutlines({document,load}),b=fonts.installFontOutlines({document,load});await Promise.resolve();assert.equal(added.length,0,'faces must not affect layout until loading completed');release();
 assert.equal(await a,true);assert.equal(await b,true);assert.equal(reads,1);assert.deepEqual(added.map(f=>f.family),['SimSun','宋体']);
 assert.ok(added.every(f=>f.data===bytes&&f.descriptors.unicodeRange==='U+0-10FFFF'));
});
test('unsupported browser, absent local font and failed face registration preserve system font behavior',async()=>{
 assert.equal(typeof fonts?.installFontOutlines,'function');assert.equal(await fonts.installFontOutlines({document:{},load:()=>{throw Error('must not load');}}),false);
 const document={defaultView:{FontFace:class{async load(){throw Error('font unavailable');}}},fonts:{add(){throw Error('must not register failed face');},delete(){}}};
 assert.equal(await fonts.installFontOutlines({document,load:async()=>({version:1,faces:[{families:['SimSun','宋体'],data:new Uint8Array([1]),unicodeRange:'U+0-10FFFF'}]})}),false);
 assert.equal(await fonts.installFontOutlines({document:{...document},load:async()=>({version:1,faces:[]})}),false);
});
