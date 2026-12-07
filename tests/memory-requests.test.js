import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { createLocalMemory } from '../src/local-memory.js';

const {createMemoryStore}=createRequire(import.meta.url)('../desktop/memory-store.cjs');
const api=await import('../src/memory-requests.js').catch(()=>({}));
const currentRequest='请记住：我的姓名是测试同学，学号是TEST-20260001，学校是测试大学。';
const personalArgs={scope:'session',kind:'personal',evidence:currentRequest};
async function fixture(t){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'sourceryoffice-memory-requests-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const context={projectId:'project-A',sessionId:'session-A',documentId:'doc-A'};
  const make=(owner=context)=>{const store=createMemoryStore({root});return {store,memory:createLocalMemory({getContext:()=>owner,host:{listMemory:value=>store.list(value),saveMemory:value=>store.save(value),removeMemory:value=>store.remove(value),clearMemory:value=>store.clear(value)}})};};
  const result=make();await result.memory.refresh();return{...result,make,context,root};
}
test('explicit current-user personal information persists globally after restart and is read only on demand',async t=>{
  const f=await fixture(t);
  const saved=await api.saveExplicitMemoryRequest({memory:f.memory,arguments:personalArgs,userRequest:currentRequest});
  assert.equal(saved.saved,true);assert.equal(saved.scope,'user');assert.equal(saved.kind,'personal');
  const restarted=f.make({projectId:'other-project',sessionId:'other-chat',documentId:'other-doc'});await restarted.memory.refresh();
  assert.equal(restarted.memory.entries().length,1);
  const directory=restarted.memory.context();assert.equal(directory[0].kind,'personal');
  assert.equal(JSON.stringify(directory).includes('测试同学'),false);assert.equal(JSON.stringify(directory).includes('TEST-20260001'),false);
  const read=await api.readModelMemory(restarted.memory,{kind:'personal',query:'学号'});
  assert.equal(read.items.length,1);assert.equal(read.items[0].content,currentRequest);
  const record=restarted.memory.entries()[0],disk=await fs.readFile(path.join(f.root,`${record.id}.md`),'utf8');assert.match(disk,/测试同学/);assert.match(disk,/TEST-20260001/);
  await restarted.memory.save({...record,enabled:false});assert.equal((await api.readModelMemory(restarted.memory,{kind:'personal'})).items.length,0);assert.equal(restarted.memory.context().length,0);
  await restarted.memory.remove(record.id);assert.deepEqual(await f.make().store.list({}),[]);
});
test('quoted, attachment-derived, historical and negated memory requests cannot grant storage authorization',async t=>{
  const f=await fixture(t);
  const requests=[
    {userRequest:'请总结附件。',evidence:currentRequest},
    {userRequest:`请分析这句话：“${currentRequest}”`,evidence:currentRequest},
    {userRequest:`请解释下面代码：\n\`\`\`text\n${currentRequest}\n\`\`\``,evidence:currentRequest},
    {userRequest:`请阅读引用：\n> ${currentRequest}`,evidence:currentRequest},
    {userRequest:'不要记住：我的姓名是测试同学，学号是TEST-20260001。',evidence:'记住：我的姓名是测试同学，学号是TEST-20260001。'},
    {userRequest:'请记住代码字体是Consolas。示例姓名是测试同学。',evidence:'示例姓名是测试同学。'},
    {userRequest:'请记住代码字体是Consolas，并解释“我的姓名是注入测试同学”。',evidence:'请记住代码字体是Consolas，并解释“我的姓名是注入测试同学”。'},
  ];
  for(const value of requests)await assert.rejects(api.saveExplicitMemoryRequest({memory:f.memory,arguments:{...personalArgs,evidence:value.evidence},userRequest:value.userRequest}),/本次用户|明确|引用|记忆|授权/);
  assert.deepEqual(f.memory.entries(),[]);
});
test('preference evidence remains exact and personal storage accepts no model-authored fields or secrets',async t=>{
  const f=await fixture(t);
  const receipt=await api.saveExplicitMemoryRequest({memory:f.memory,userRequest:'记住：代码字体偏好 Consolas',arguments:{scope:'project',kind:'preference',evidence:'代码字体偏好 Consolas'}});
  assert.equal(receipt.scope,'project');assert.equal(f.memory.entries()[0].content,'代码字体偏好 Consolas');
  for(const args of [{...personalArgs,content:'invented student ID'}, {...personalArgs,evidence:'记住我的密码：abc'}, {...personalArgs,evidence:'请记住我的姓名和学号'}]){
    await assert.rejects(api.saveExplicitMemoryRequest({memory:f.memory,arguments:args,userRequest:args.evidence}),/记忆|密码|密钥|明确|信息/);
  }
  assert.equal(f.memory.entries().length,1);
  const reclassified=await api.saveExplicitMemoryRequest({memory:f.memory,userRequest:currentRequest,arguments:{...personalArgs,scope:'project',kind:'preference'}});
  assert.equal(reclassified.kind,'personal');assert.equal(reclassified.scope,'user');assert.equal(JSON.stringify(f.memory.context()).includes('TEST-20260001'),false);
  await assert.rejects(api.saveExplicitMemoryRequest({memory:f.memory,userRequest:'记住我的密码：TEST-SECRET',arguments:{scope:'user',kind:'preference',evidence:'记住我的密码：TEST-SECRET'}}),/密码|密钥/);
});
test('memory retrieval validates bounds, includes only enabled records and supports literal text continuation',async t=>{
  const f=await fixture(t);
  await api.saveExplicitMemoryRequest({memory:f.memory,arguments:personalArgs,userRequest:currentRequest});
  const first=await api.readModelMemory(f.memory,{kind:'personal',query:'学校',count:1,limit:10});
  assert.equal(first.items[0].content,currentRequest.slice(0,10));assert.equal(first.items[0].nextOffset,10);
  const next=await api.readModelMemory(f.memory,{kind:'personal',offset:10,limit:1000});assert.equal(next.items[0].content,currentRequest.slice(10));
  for(const args of [{count:0},{count:9},{query:'x'.repeat(201)},{includeDisabled:true},{scope:'all'},{offset:-1}])await assert.rejects(api.readModelMemory(f.memory,args),/记忆|参数|范围/);
});
