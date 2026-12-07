// Use the installed font's own outlines for CJK punctuation. SimSun's 12/13px
// embedded bitmap bearings raise U+3002 relative to its unchanged vector glyph.
// Font bytes stay in this process/its trusted renderer; none are shipped/saved.
const fs=require('node:fs/promises'),path=require('node:path');
const droppedTables=new Set(['EBDT','EBLC','EBSC','DSIG']);
const align4=value=>(value+3)&~3;
function checksum(bytes){let sum=0;for(let i=0;i<bytes.length;i+=4){let word=0;for(let j=0;j<4;j++)word=(word*256+(bytes[i+j]??0))>>>0;sum=(sum+word)>>>0;}return sum;}
function extractOutlineFace(input){
 const data=Buffer.from(input);if(data.length<12||data.length>64*1024*1024)throw Error('Invalid font size');
 let start=0;
 if(data.toString('ascii',0,4)==='ttcf'){
  if(data.length<16||![0x10000,0x20000].includes(data.readUInt32BE(4))||data.readUInt32BE(8)<1)throw Error('Invalid font collection');
  start=data.readUInt32BE(12);
 }
 if(start>data.length-12||data.readUInt32BE(start)!==0x10000)throw Error('Unsupported outline font');
 const count=data.readUInt16BE(start+4);if(count<1||count>256||start+12+16*count>data.length)throw Error('Invalid font directory bounds');
 const seen=new Set(),tables=[];
 for(let i=0;i<count;i++){
  const at=start+12+16*i,tag=data.toString('ascii',at,at+4),offset=data.readUInt32BE(at+8),length=data.readUInt32BE(at+12);
  if(seen.has(tag))throw Error('Duplicate font table');seen.add(tag);
  if(offset>data.length||length>data.length-offset)throw Error('Font table out of bounds');
  if(!droppedTables.has(tag))tables.push({tag,bytes:Buffer.from(data.subarray(offset,offset+length))});
 }
 if(!['head','glyf','cmap','hmtx'].every(tag=>seen.has(tag)))throw Error('Missing outline font tables');
 const head=tables.find(t=>t.tag==='head');if(head.bytes.length<54)throw Error('Invalid font head');head.bytes.fill(0,8,12);
 tables.sort((a,b)=>a.tag<b.tag?-1:a.tag>b.tag?1:0);const size=12+16*tables.length+tables.reduce((n,t)=>n+align4(t.bytes.length),0),output=Buffer.alloc(size),power=2**Math.floor(Math.log2(tables.length));
 output.writeUInt32BE(0x10000);output.writeUInt16BE(tables.length,4);output.writeUInt16BE(power*16,6);output.writeUInt16BE(Math.log2(power),8);output.writeUInt16BE(tables.length*16-power*16,10);
 let offset=12+16*tables.length,headOffset;
 tables.forEach((table,i)=>{const at=12+16*i;output.write(table.tag,at,4,'ascii');output.writeUInt32BE(checksum(table.bytes),at+4);output.writeUInt32BE(offset,at+8);output.writeUInt32BE(table.bytes.length,at+12);table.bytes.copy(output,offset);if(table.tag==='head')headOffset=offset;offset+=align4(table.bytes.length);});
 output.writeUInt32BE((0xB1B0AFBA-checksum(output))>>>0,headOffset+8);return output;
}
function createFontOutlinesService({platform=process.platform,systemRoot=process.env.SystemRoot??'C:\\Windows',readFile=fs.readFile}={}){
 let cached;
 return{async load(...args){
  if(args.length)throw Error('Font outlines does not accept arguments');
  if(!cached)cached=(async()=>{
   if(platform!=='win32')return{version:1,faces:[]};
   try{const installed=await readFile(path.win32.join(systemRoot,'Fonts','simsun.ttc')),data=extractOutlineFace(installed);return{version:1,faces:[{families:['SimSun','宋体'],unicodeRange:'U+3000-303F',data:new Uint8Array(data)}]};}
   catch{return{version:1,faces:[]};}
  })();
  return cached;
 }};
}
module.exports={extractOutlineFace,createFontOutlinesService};
