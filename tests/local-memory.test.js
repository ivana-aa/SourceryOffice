import test from 'node:test';
import assert from 'node:assert/strict';
import {createLocalMemory} from '../src/local-memory.js';

test('a delayed memory load from an old document cannot replace the active document context',async()=>{
 let context={projectId:'P',sessionId:'S',documentId:'A'},resolveA;
 const model=createLocalMemory({getContext:()=>context,host:{listMemory:ctx=>ctx.documentId==='A'?new Promise(resolve=>resolveA=resolve):Promise.resolve([{id:'B',enabled:true,kind:'standard',content:'B norm'}])}});
 const old=model.refresh();context={...context,documentId:'B'};await model.refresh();resolveA([{id:'A',enabled:true,kind:'standard',content:'A norm'}]);await old;
 assert.equal(model.context()[0].id,'B');
});

test('recorded format observations retain captured document ownership and exclude field values',async()=>{
 const calls=[];let context={projectId:'P',sessionId:'S',documentId:'A'};
 const model=createLocalMemory({getContext:()=>context,host:{listMemory:async()=>[],saveMemory:async value=>{calls.push(value);return {...value.entry,id:'saved'};}}});
 await model.refresh();const promise=model.remember({source:'accepted',styleId:'Normal',format:{fontSize:12}});context={...context,documentId:'B'};await promise;
 assert.equal(calls[0].context.documentId,'A');assert.equal(calls[0].entry.scope,'user');assert.deepEqual(calls[0].entry.format,{fontSize:12});
 await model.remember({source:'accepted',format:{kind:'fields',intent:{rows:[{fields:[{label:'姓名',value:'secret-value',startTwips:20,endTwips:300,labelAlignment:'left'}]}]}}});
 assert.ok(!JSON.stringify(calls).includes('secret-value'));
});

test('disabled preferences do not reach model context and CRUD refresh is observable',async()=>{
 let entries=[{id:'off',enabled:false,kind:'preference',content:'disabled'},{id:'on',enabled:true,kind:'preference',content:'use Consolas'}],changes=0;
 const model=createLocalMemory({getContext:()=>({projectId:'P',sessionId:'S',documentId:'A'}),onChange:()=>changes++,host:{listMemory:async()=>entries,saveMemory:async({entry})=>{entries=[{...entry,id:'new'}];return entries[0];},removeMemory:async()=>{entries=[];}}});
 await model.refresh();assert.equal(model.context().length,1);await model.save({scope:'project',kind:'preference',title:'code',content:'Consolas',enabled:true});assert.equal(model.entries()[0].id,'new');await model.remove('new');assert.equal(model.entries().length,0);assert.ok(changes>=3);
});
test('first save and save-as carry document standards while retaining the source and excluding folder-wide preferences',async()=>{
 const before={projectId:'old',sessionId:'S',documentId:'scratch'},next={projectId:'new',sessionId:'S',documentId:'saved.docx'},calls=[];
 const model=createLocalMemory({getContext:()=>next,host:{listMemory:async ctx=>ctx.documentId==='scratch'?[{id:'a',scope:'project',kind:'preference',title:'old folder',content:'keep old folder'},{id:'b',scope:'user',kind:'standard',title:'norm',content:'headings centered',enabled:true,createdAt:1}]:[],saveMemory:async value=>{calls.push(value);return value.entry;}}});
 await model.carryStandards(before,next);assert.equal(calls.length,1);assert.deepEqual(calls[0].context,next);assert.equal(calls[0].entry.kind,'standard');assert.equal(calls[0].entry.title,'norm');assert.ok(!Object.hasOwn(calls[0].entry,'id'));
});
test('legacy observations migrate once and unowned old standards remain visible but disabled',async()=>{
 const data=new Map([['sourceryoffice.format-habits.v1',JSON.stringify({version:1,entries:[{source:'accepted',styleId:'Normal',format:{fontSize:12}}]})],['officelab.format-standards.v1',JSON.stringify({version:1,standards:[{id:'old',name:'旧论文',instructions:'正文宋体'}],selectedId:'old'})]]),saved=[];
 const storage={getItem:key=>data.get(key)??null,setItem:(key,value)=>data.set(key,value)};
 const model=createLocalMemory({getContext:()=>({projectId:'P',sessionId:'S',documentId:'D'}),host:{listMemory:async()=>saved,saveMemory:async({entry})=>{const item={...entry,id:String(saved.length)};saved.push(item);return item;}}});
 await model.migrateLegacy(storage);await model.migrateLegacy(storage);assert.equal(saved.length,2);assert.deepEqual(saved[0].format,{fontSize:12});assert.equal(saved[1].enabled,false);assert.equal(saved[1].content,'正文宋体');assert.ok(storage.getItem('officelab.format-standards.v1'));
});
