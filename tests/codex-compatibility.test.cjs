const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const {EventEmitter}=require('node:events');const {PassThrough}=require('node:stream');const fs=require('node:fs/promises');const {tmpdir}=require('node:os');
const api=require('../desktop/codex-agent.cjs');
async function fixture(t,{allBad=false,explicit=false}={}){
 const dir=await fs.mkdtemp(path.join(tmpdir(),'so-compatibility-')),spawned=[],discovery=[];
 const bad=path.join(dir,'bad.exe'),good=path.join(dir,'good.exe');await fs.writeFile(bad,'fixture');await fs.writeFile(good,'fixture');
 function spawnProcess(exe){const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();child.stdin=new PassThrough();child.kill=()=>{child.killed=true;queueMicrotask(()=>child.emit('exit',null,'SIGTERM'));};const send=message=>child.stdout.write(JSON.stringify(message)+'\n');let pending='',thread;
  child.stdin.on('data',chunk=>{pending+=chunk.toString();while(pending.includes('\n')){const at=pending.indexOf('\n'),message=JSON.parse(pending.slice(0,at));pending=pending.slice(at+1);const reply=result=>send({id:message.id,result});
   if(message.method==='initialize')reply({userAgent:'compatibility-fixture'});
   else if(message.method==='model/list')reply({data:[{id:'fixture',model:'fixture',displayName:'Fixture',isDefault:true}],nextCursor:null});
   else if(message.method==='account/read')reply({account:{type:'chatgpt'},requiresOpenaiAuth:true});
   else if(message.method==='config/read')reply({config:{mcp_servers:{}}});
   else if(message.method==='mcpServerStatus/list')reply({data:[],nextCursor:null});
   else if(message.method==='thread/start'){thread=message.params;reply({thread:{id:'thread-'+spawned.length},activePermissionProfile:{id:'sourceryoffice'},approvalPolicy:'never',sandbox:{type:'readOnly',networkAccess:false}});}
   else if(message.method==='turn/start'){reply({turn:{id:'turn'}});if(thread.modelProvider==='so_capability_audit'){const tools=[{type:'function',name:'so_capability_probe',parameters:{type:'object'}}];if(allBad||exe===bad)tools.push({type:'custom',name:'apply_patch'});fetch(thread.config.model_providers.so_capability_audit.base_url+'/responses',{method:'POST',body:JSON.stringify({tools})}).catch(()=>{});}else send({method:'turn/completed',params:{threadId:'thread-'+spawned.length,turn:{id:'turn',status:'completed',items:[{type:'agentMessage',id:'reply',text:'document agent connected'}]}}});}
   else if(message.method==='thread/unsubscribe'||message.method==='turn/interrupt')reply({});
  }});spawned.push({exe,child});return child;
 }
 const agent=api.createCodexAgent({runtimeDir:dir,...(explicit?{executablePath:bad}:{}),discoverExecutables:async value=>{discovery.push(value);return[bad,good];},spawnProcess,requestTimeoutMs:1000,turnTimeoutMs:1500});
 t.after(async()=>{agent.close();await fs.rm(dir,{recursive:true,force:true});});return{agent,dir,bad,good,spawned,discovery};
}
test('automatic discovery exposes ordered unique native candidates without pinning one replaceable version',async t=>{
 assert.equal(typeof api.listCodexExecutables,'function');const dir=await fs.mkdtemp(path.join(tmpdir(),'so-candidates-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const older=path.join(dir,'OpenAI/Codex/bin/older/codex.exe'),newer=path.join(dir,'OpenAI/Codex/bin/newer/codex.exe');for(const file of[older,newer]){await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,'fixture');}await fs.utimes(older,1,1);await fs.utimes(newer,2,2);
 assert.deepEqual(await api.listCodexExecutables({env:{PATH:'',LOCALAPPDATA:dir},platform:'win32'}),[newer,older]);
 assert.deepEqual(await api.listCodexExecutables({env:{PATH:path.dirname(older),LOCALAPPDATA:dir},platform:'win32'}),[older,newer]);
 assert.deepEqual(await api.listCodexExecutables({executablePath:newer,env:{PATH:'',LOCALAPPDATA:dir},platform:'win32'}),[newer]);
});

test('automatic discovery excludes archived executables from both PATH and managed candidates, while honoring an explicit path',async t=>{
 const dir=await fs.mkdtemp(path.join(tmpdir(),'so-archive-candidates-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const active=path.join(dir,'OpenAI/Codex/bin/0ab0e7a8f3779036/codex.exe');
 const archived=['backup-stale-exes-20260626-174049','BACKUP','archive-20261001','.disabled-old'].map(name=>path.join(dir,'OpenAI/Codex/bin',name,'codex.exe'));
 for(const file of[active,...archived]){await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,'fixture');}
 const env={PATH:[...archived.map(file=>path.dirname(file)),path.dirname(active)].join(path.delimiter),LOCALAPPDATA:dir};
 assert.deepEqual(await api.listCodexExecutables({env,platform:'win32'}),[active]);
 assert.deepEqual(await api.listCodexExecutables({executablePath:archived[0],env,platform:'win32'}),[archived[0]]);
});

test('the SO-bundled runtime precedes replaceable desktop versions and never overrides a custom executable',async t=>{
 const dir=await fs.mkdtemp(path.join(tmpdir(),'so-bundled-candidates-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const bundled=path.join(dir,'so-runtime/codex.exe'),external=path.join(dir,'OpenAI/Codex/bin/current/codex.exe');
 for(const file of[bundled,external]){await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,'fixture');}
 const env={PATH:path.dirname(external),LOCALAPPDATA:dir};
 assert.deepEqual(await api.listCodexExecutables({env,platform:'win32',bundledExecutablePath:bundled}),[bundled,external]);
 assert.deepEqual(await api.listCodexExecutables({executablePath:external,env,platform:'win32',bundledExecutablePath:bundled}),[external]);
 assert.deepEqual(await api.listCodexExecutables({env,platform:'win32',bundledExecutablePath:path.join(dir,'removed.exe')}),[external]);
});
test('automatic connection rejects an incompatible inventory and uses only an independently verified candidate',async t=>{
 const f=await fixture(t);const status=await f.agent.connect({model:'fixture'});assert.equal(status.executablePath,f.good);assert.equal(status.permissions.verified,true);assert.equal(status.compatibility.automaticFallback,true);assert.equal(status.compatibility.skipped.length,1);assert.equal(f.spawned[0].child.killed,true);assert.equal(f.spawned[1].child.killed,undefined);assert.equal(f.discovery.length,1);await f.agent.connect({model:'fixture'});assert.equal(f.spawned.length,2);
});
test('an initial chat awaiting automatic connection survives cleanup of the rejected candidate',async t=>{
 const f=await fixture(t);const reply=await f.agent.run({threadKey:'doc',input:'read'});assert.equal(reply.text,'document agent connected');assert.deepEqual(f.spawned.map(item=>item.exe),[f.bad,f.good]);
});
test('an explicit custom executable never silently switches to another binary',async t=>{
 const f=await fixture(t,{explicit:true});await assert.rejects(f.agent.connect({model:'fixture'}),{code:'CODEX_PERMISSION_BOUNDARY'});assert.equal(f.discovery.length,0);assert.deepEqual(f.spawned.map(item=>item.exe),[f.bad]);
});
test('if all automatic candidates fail the inventory audit the connection still fails closed',async t=>{
 const f=await fixture(t,{allBad:true});await assert.rejects(f.agent.connect({model:'fixture'}),{code:'CODEX_PERMISSION_BOUNDARY'});assert.equal(f.spawned.length,2);assert.ok(f.spawned.every(item=>item.child.killed));
});
