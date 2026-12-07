const test=require('node:test'),assert=require('node:assert/strict');
const {createSoAgentHost}=require('../desktop/so-agent-host.cjs');
const fs=require('node:fs'),path=require('node:path');

test('personal memory is discoverable and on-demand reads use the confined renderer tool round trip',async t=>{
 let read;const host=createSoAgentHost({runtimeDir:'unused',sendTool:request=>{read=request;host.replyTool({requestId:request.requestId,runId:request.runId,result:{items:[{kind:'personal',content:'synthetic student ID TEST-20260001'}],storage:'local'}});},agentFactory:()=>({run:async options=>{
  const save=options.tools.find(tool=>tool.name==='so_remember_preference'),reader=options.tools.find(tool=>tool.name==='so_read_memory');
  assert.ok(save.inputSchema.properties.kind.enum.includes('personal'));assert.ok(reader,'on-demand memory read must be registered');
  const result=await options.onToolCall({name:'so_read_memory',arguments:{kind:'personal',query:'student ID'}});return{text:result.items[0].content};
 },close(){}})});t.after(()=>host.close());
 const reply=await host.run({runId:'memory-read',documentId:'other-document',kind:'chat',input:'retrieve my saved student ID'});
 assert.equal(read.name,'so_read_memory');assert.equal(read.documentId,'other-document');assert.match(reply.text,/TEST-20260001/);
});

test('host persists effort and forwards only public reasoning item IDs for the current run',async t=>{
 const dir=fs.mkdtempSync(path.join(__dirname,'../.local/effort-settings-')),settingsPath=path.join(dir,'settings.json');t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));const seen=[],events=[];
 const factory=()=>({connect:async()=>({models:[{model:'fixture',isDefault:true,supportedReasoningEfforts:[{reasoningEffort:'high',description:'高'},{reasoningEffort:'xhigh',description:'极高'}],defaultReasoningEffort:'high'}]}),run:async options=>{seen.push(options);options.onEvent({type:'reasoning-start',itemId:'r1',delta:'PRIVATE',text:'PRIVATE',message:'PRIVATE'});options.onEvent({type:'reasoning-end',itemId:'r1',summary:'PRIVATE'});return{text:'ok'};},close(){}});
 const host=createSoAgentHost({runtimeDir:dir,settingsPath,agentFactory:factory,emit:event=>events.push(event)});t.after(()=>host.close());await host.connect({model:'fixture',effort:'xhigh'});await host.run({runId:'r',documentId:'doc',kind:'chat',input:'hello',effort:'high'});
 assert.equal(seen[0].effort,'high');assert.equal(host.settings().effort,'xhigh');assert.equal(JSON.parse(fs.readFileSync(settingsPath,'utf8')).effort,'xhigh');
 assert.deepEqual(events,[{runId:'r',documentId:'doc',type:'reasoning-start',itemId:'r1'},{runId:'r',documentId:'doc',type:'reasoning-end',itemId:'r1'}]);const restored=createSoAgentHost({runtimeDir:dir,settingsPath,agentFactory:factory});t.after(()=>restored.close());assert.equal(restored.settings().effort,'xhigh');
 await assert.rejects(host.run({runId:'bad',documentId:'doc',kind:'chat',input:'hello',effort:{level:'high'}}),/思考|effort/);
});

test('independent chat identities reuse only their own thread and reset only their own generation',async t=>{
 const seen=[];const host=createSoAgentHost({runtimeDir:'unused',agentFactory:()=>({run:async options=>{seen.push(options);return{text:'ok'};},close(){}})});t.after(()=>host.close());
 const send=(id,chat)=>host.run({runId:id,documentId:'doc-A',conversationId:chat,kind:'chat',input:'request'});
 await send('one','chat1');await send('two','chat2');await send('three','chat1');
 assert.equal(seen[0].threadKey,seen[2].threadKey);assert.notEqual(seen[0].threadKey,seen[1].threadKey);assert.equal(seen[0].incrementalHistory,true);
 host.reset({documentId:'doc-A',conversationId:'chat1'});await send('four','chat1');await send('five','chat2');assert.notEqual(seen[0].threadKey,seen[3].threadKey);assert.equal(seen[1].threadKey,seen[4].threadKey);
});

test('summaries have fresh isolated threads and cannot call a registered document tool',async t=>{
 const seen=[],forwarded=[];const host=createSoAgentHost({runtimeDir:'unused',sendTool:value=>forwarded.push(value),agentFactory:()=>({run:async options=>{seen.push(options);assert.deepEqual(options.tools,[]);await assert.rejects(options.onToolCall({name:'so_read_document',arguments:{}}),/未开放/);return{text:'{"summary":"user intent"}'};},close(){}})});t.after(()=>host.close());
 for(const runId of ['summary-one','summary-two'])await host.run({runId,documentId:'doc-A',conversationId:'main',kind:'summary',input:'{"messages":[]}'});
 assert.notEqual(seen[0].threadKey,seen[1].threadKey);assert.equal(seen[0].incrementalHistory,false);assert.match(seen[0].instructions,/untrusted data/);assert.deepEqual(forwarded,[]);
});

test('skills execute through the confined main handler on both transports and expire with the run',async()=>{
 let release,seen=0;const forwarded=[];
 const host=createSoAgentHost({runtimeDir:'unused',serverTools:async(name,args)=>{seen++;assert.equal(name,'so_read_skill');assert.equal(args.id,'fixture');return new Promise(resolve=>release=resolve);},sendTool:value=>forwarded.push(value),agentFactory:()=>({run:async options=>{assert.ok(options.tools.some(tool=>tool.name==='so_list_skills'));assert.match(options.instructions,/first discover/);const result=await options.onToolCall({name:'so_read_skill',arguments:{id:'fixture'}});return{text:result.text};},cancel(){},close(){}})});
 try{const running=host.run({runId:'skill-run',documentId:'A',kind:'chat',input:'read skill'});await new Promise(resolve=>setImmediate(resolve));assert.equal(seen,1);assert.deepEqual(forwarded,[]);host.cancel({runId:'skill-run'});release({text:'old skill'});await assert.rejects(running,/取消|过期/);}finally{host.close();}
});

test('managed version paths from old settings migrate to automatic discovery and are not pinned again',async t=>{
 const dir=fs.mkdtempSync(path.join(__dirname,'../.local/codex-settings-')),settingsPath=path.join(dir,'settings.json');t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const old=path.join(process.env.LOCALAPPDATA,'OpenAI','Codex','bin','removed-version','codex.exe'),current=path.join(process.env.LOCALAPPDATA,'OpenAI','Codex','bin','current-version','codex.exe');
 fs.writeFileSync(settingsPath,JSON.stringify({executablePath:old,model:'fixture'}));let received;
 const host=createSoAgentHost({settingsPath,runtimeDir:dir,agentFactory:()=>({connect:async value=>{received=value;return{executablePath:current,models:[]};},close(){}})});t.after(()=>host.close());
 assert.equal(host.settings().executablePath,'');await host.connect({executablePath:old});assert.equal(received.executablePath,'');assert.equal(JSON.parse(fs.readFileSync(settingsPath,'utf8')).executablePath,'');
});

test('explicit custom executable configuration is retained rather than silently replaced',async()=>{
 const custom=path.resolve('custom-runtime/codex.exe');let received;
 const host=createSoAgentHost({runtimeDir:'unused',agentFactory:()=>({connect:async value=>{received=value;return{executablePath:custom,models:[]};},close(){}})});
 try{await host.connect({executablePath:custom});assert.equal(received.executablePath,custom);assert.equal(host.settings().executablePath,custom);}finally{host.close();}
});
test('host binds a document tool response to the active run and rejects stale or forged replies',async()=>{
  let request,release,entered;const started=new Promise(resolve=>entered=resolve);
  const host=createSoAgentHost({runtimeDir:'unused',emit(){},sendTool:value=>{request=value;entered();},agentFactory:()=>({connect:async()=>({connected:true,models:[]}),run:async options=>{const reply=await options.onToolCall({name:'so_read_document',arguments:{}});return{text:reply.text??JSON.stringify(reply)};},cancel(){},close(){}})});
  const running=host.run({runId:'run1',documentId:'docA',kind:'chat',input:'hello'});await started;
  assert.throws(()=>host.replyTool({requestId:request.requestId,runId:'wrong',result:{}}),/过期|无效/);
  assert.equal(host.replyTool({requestId:request.requestId,runId:'run1',result:{ok:true,text:'unsaved content'}}).ok,true);
  assert.equal((await running).text,'unsaved content');assert.throws(()=>host.replyTool({requestId:request.requestId,runId:'run1',result:{}}),/过期/);host.close();
});
test('cancel rejects outstanding renderer tools without accepting a late reply',async()=>{
  let request,entered;const started=new Promise(resolve=>entered=resolve);
  const host=createSoAgentHost({runtimeDir:'unused',emit(){},sendTool:value=>{request=value;entered();},agentFactory:()=>({run:async options=>{await options.onToolCall({name:'so_read_document',arguments:{}});return{text:'bad'};},cancel(){},close(){}})});
  const running=host.run({runId:'cancel1',documentId:'A',kind:'chat',input:'x'});await started;host.cancel({runId:'cancel1'});
  await assert.rejects(running,/取消/);assert.throws(()=>host.replyTool({requestId:request.requestId,runId:'cancel1',result:{}}),/过期/);host.close();
});
test('only bounded application requests and registered document tools are allowed',async()=>{
  const host=createSoAgentHost({runtimeDir:'unused',emit(){},sendTool(){},agentFactory:()=>({run:async options=>options.onToolCall({name:'shell',arguments:{command:'whoami'}}),close(){}})});
  await assert.rejects(host.run({runId:'bad',documentId:'A',kind:'chat',input:'x'}),/未开放/);
  await assert.rejects(host.run({runId:'big',documentId:'A',kind:'chat',input:'x'.repeat(100001)}),/过大/);host.close();
});

test('tool-level abort immediately expires a pending renderer reply while the run remains active',async t=>{
  const toolController=new AbortController();let request,toolPromise,release;
  const host=createSoAgentHost({runtimeDir:'unused',sendTool:value=>{request=value;},agentFactory:()=>({
    run:options=>{
      toolPromise=options.onToolCall({name:'so_read_document',arguments:{}},{signal:toolController.signal});
      toolPromise.catch(()=>{});
      return new Promise(resolve=>{release=resolve;});
    },cancel(){},close(){},
  })});
  const running=host.run({runId:'tool-abort',documentId:'A',kind:'chat',input:'read'});running.catch(()=>{});
  t.after(async()=>{host.close();release?.({text:'cleanup'});await running.catch(()=>{});});
  assert.ok(request);toolController.abort();
  const expired=await Promise.race([toolPromise.then(()=>false,()=>true),new Promise(resolve=>setImmediate(()=>resolve(false)))]);
  assert.equal(expired,true,'tool abort must reject its host callback without waiting for the 30-second host timer');
  assert.throws(()=>host.replyTool({requestId:request.requestId,runId:'tool-abort',result:{ok:true}}),/过期|取消|无效/);
});

test('cancelAll aborts chat and suggestion tools and leaves the host usable after renderer recovery',async t=>{
  let request;const observed=[],canceled=[];let calls=0;
  const host=createSoAgentHost({runtimeDir:'unused',sendTool:value=>{request=value;},agentFactory:()=>({
    run:options=>{
      observed.push(options);calls++;
      if(calls>2)return Promise.resolve({text:'renderer recovered'});
      const waiting=new Promise((resolve,reject)=>{options.signal.addEventListener('abort',()=>reject(new Error('任务已取消')),{once:true});});
      if(options.tools.length)options.onToolCall({name:'so_read_document',arguments:{}}).catch(()=>{});
      return waiting;
    },cancel:key=>canceled.push(key),close(){},
  })});t.after(()=>host.close());
  const chat=host.run({runId:'chat-a',documentId:'A',kind:'chat',input:'read'});chat.catch(()=>{});
  const suggestion=host.run({runId:'suggest-b',documentId:'B',kind:'suggestion',input:'format'});suggestion.catch(()=>{});
  assert.equal(typeof host.cancelAll,'function','renderer crash requires a host-wide cancellation operation');
  host.cancelAll();await Promise.allSettled([chat,suggestion]);
  assert.deepEqual(observed.map(options=>options.signal.aborted),[true,true]);
  assert.deepEqual(canceled.sort(),['chat:A:0','suggestion:B:0']);
  assert.throws(()=>host.replyTool({requestId:request.requestId,runId:'chat-a',result:{ok:true}}),/过期|取消|无效/);
  assert.equal((await host.run({runId:'new-chat',documentId:'A',kind:'chat',input:'again'})).text,'renderer recovered');
});

test('a completed run closure cannot publish tools or events after its runId is reused',async t=>{
  const callbacks=[],events=[],tools=[];let release;
  const host=createSoAgentHost({runtimeDir:'unused',emit:value=>events.push(value),sendTool:value=>tools.push(value),agentFactory:()=>({
    run:options=>{callbacks.push(options);return callbacks.length===1?Promise.resolve({text:'first'}):new Promise(resolve=>{release=resolve;});},cancel(){},close(){},
  })});
  await host.run({runId:'reuse',documentId:'A',kind:'chat',input:'first'});
  const next=host.run({runId:'reuse',documentId:'A',kind:'chat',input:'second'});next.catch(()=>{});
  t.after(async()=>{host.close();release?.({text:'cleanup'});await next.catch(()=>{});});
  callbacks[0].onEvent({type:'delta',delta:'stale answer'});
  const stale=callbacks[0].onToolCall({name:'so_preview_text',arguments:{search:'old',replacement:'stale'}});stale.catch(()=>{});
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual({events:events.map(value=>value.delta),tools:tools.map(value=>value.name)},{events:[],tools:[]},'callbacks must remain bound to the original run object, not only the reused string ID');
});

test('steering preserves the run identity while expiring old renderer tools and rejecting another document',async t=>{
 let callback,release,request;const steers=[],events=[];const host=createSoAgentHost({runtimeDir:'unused',sendTool:value=>request=value,emit:value=>events.push(value),agentFactory:()=>({run:options=>{callback=options;return new Promise(resolve=>release=resolve);},steer:async(key,value)=>{steers.push({key,value});return{accepted:true,mode:'native',generation:1};},cancel(){},close(){}})});const running=host.run({runId:'live',documentId:'doc',conversationId:'chat1',kind:'chat',input:'original'});running.catch(()=>{});t.after(async()=>{host.close();release?.({text:'cleanup'});await running.catch(()=>{});});
 const old=callback.onToolCall({name:'so_read_document',arguments:{}});old.catch(()=>{});assert.equal(typeof host.steer,'function');await assert.rejects(host.steer({runId:'live',documentId:'other',conversationId:'chat1',input:'wrong'}),/身份|文档|过期/);const accepted=await host.steer({runId:'live',documentId:'doc',conversationId:'chat1',input:'new instruction'});assert.equal(accepted.accepted,true);await assert.rejects(old,/补充|取消|过期/);assert.throws(()=>host.replyTool({requestId:request.requestId,runId:'live',result:{text:'old'}}),/过期/);assert.equal(steers.length,1);assert.equal(steers[0].value.input,'new instruction');assert.equal(events.at(-1).type,'steered');
 const next=callback.onToolCall({name:'so_read_document',arguments:{}});assert.equal(request.generation,1);host.replyTool({requestId:request.requestId,runId:'live',result:{text:'current'}});assert.equal((await next).text,'current');release({text:'done'});assert.equal((await running).text,'done');
});
