const test=require('node:test'),assert=require('node:assert/strict');
const modulePath='../desktop/font-outlines.cjs';
let fonts;try{fonts=require(modulePath);}catch{}
function fixture({ttc=false}={}){
 const entries=[['head',Buffer.alloc(54)],['glyf',Buffer.from([1,3,5,7,9])],['hmtx',Buffer.from([0,16,0,2])],['cmap',Buffer.from([9,7,5,3])],['OS/2',Buffer.from([0,0,0,0])],['EBLC',Buffer.from([1,2,3])],['EBDT',Buffer.from([4,5,6])],['EBSC',Buffer.from([7,8,9])],['DSIG',Buffer.from([3,2,1])]];
 const prefix=ttc?16:0,start=prefix+12+16*entries.length,buffer=Buffer.alloc(start+entries.reduce((n,[,b])=>n+((b.length+3)&~3),0));
 if(ttc){buffer.write('ttcf');buffer.writeUInt32BE(0x10000,4);buffer.writeUInt32BE(1,8);buffer.writeUInt32BE(16,12);}
 buffer.writeUInt32BE(0x10000,prefix);buffer.writeUInt16BE(entries.length,prefix+4);let offset=start;
 entries.forEach(([tag,bytes],i)=>{const at=prefix+12+16*i;buffer.write(tag,at,4,'ascii');buffer.writeUInt32BE(offset,at+8);buffer.writeUInt32BE(bytes.length,at+12);bytes.copy(buffer,offset);offset+=(bytes.length+3)&~3;});
 return{buffer,entries};
}
const tables=buffer=>Array.from({length:buffer.readUInt16BE(4)},(_,i)=>{const at=12+16*i;return{tag:buffer.toString('ascii',at,at+4),checksum:buffer.readUInt32BE(at+4),offset:buffer.readUInt32BE(at+8),length:buffer.readUInt32BE(at+12)};});
const checksum=buffer=>{let sum=0;for(let i=0;i<buffer.length;i+=4){let word=0;for(let j=0;j<4;j++)word=(word*256+(buffer[i+j]??0))>>>0;sum=(sum+word)>>>0;}return sum;};
for(const ttc of [false,true])test(`local outline face preserves original glyph/advance tables and has valid standalone SFNT checksums (${ttc?'TTC':'TTF'})`,()=>{
 assert.equal(typeof fonts?.extractOutlineFace,'function');const f=fixture({ttc}),before=Buffer.from(f.buffer),result=fonts.extractOutlineFace(f.buffer),output=tables(result);
 assert.deepEqual(output.map(t=>t.tag),['OS/2','cmap','glyf','head','hmtx']);
 for(const entry of output){assert.equal(entry.offset%4,0);const bytes=result.subarray(entry.offset,entry.offset+entry.length);if(entry.tag==='head'){const head=Buffer.from(bytes);head.fill(0,8,12);assert.equal(checksum(head),entry.checksum);}else{assert.deepEqual(bytes,f.entries.find(([tag])=>tag===entry.tag)[1]);assert.equal(checksum(bytes),entry.checksum);}}
 assert.equal(checksum(result),0xB1B0AFBA);assert.deepEqual(f.buffer,before);
});
test('corrupt tables, duplicated records and non-outline/unknown inputs fail closed',()=>{
 assert.equal(typeof fonts?.extractOutlineFace,'function');assert.throws(()=>fonts.extractOutlineFace(Buffer.from('badfont')),/font/i);
 const f=fixture().buffer,overflow=Buffer.from(f);overflow.writeUInt32BE(0xffffffff,20);assert.throws(()=>fonts.extractOutlineFace(overflow),/bounds/i);
 const duplicate=Buffer.from(f);duplicate.write('head',28,4,'ascii');assert.throws(()=>fonts.extractOutlineFace(duplicate),/duplicate/i);
 const missing=Buffer.from(f);missing.write('xxxx',28,4,'ascii');assert.throws(()=>fonts.extractOutlineFace(missing),/outline/i);
});
test('service reads only the installed SimSun path, caches bytes and exposes punctuation faces without accepting a document path',async()=>{
 assert.equal(typeof fonts?.createFontOutlinesService,'function');let reads=0;const f=fixture({ttc:true}),service=fonts.createFontOutlinesService({platform:'win32',systemRoot:'C:\\Windows',readFile:async path=>{reads++;assert.equal(path,'C:\\Windows\\Fonts\\simsun.ttc');return f.buffer;}});
 const first=await service.load(),second=await service.load();assert.equal(reads,1);assert.strictEqual(first,second);assert.deepEqual(first.faces[0].families,['SimSun','宋体']);assert.equal(first.faces[0].unicodeRange,'U+3000-303F');assert.ok(first.faces[0].data instanceof Uint8Array);
 await assert.rejects(()=>service.load('D:/arbitrary.docx'),/argument/i);
});
test('missing Windows font or a different platform leaves the system font available',async()=>{
 assert.equal(typeof fonts?.createFontOutlinesService,'function');assert.deepEqual(await fonts.createFontOutlinesService({platform:'linux',readFile:()=>{throw Error('must not read');}}).load(),{version:1,faces:[]});
 assert.deepEqual(await fonts.createFontOutlinesService({platform:'win32',readFile:async()=>{throw Object.assign(Error('missing'),{code:'ENOENT'});}}).load(),{version:1,faces:[]});
});
