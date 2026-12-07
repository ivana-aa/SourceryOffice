const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { mkdtemp, rm, writeFile, mkdir } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
let api;
try { api = require('../desktop/codex-agent.cjs'); } catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; }

function childFixture(handler) {
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
  child.kill = () => { child.killed = true; queueMicrotask(() => child.emit('exit', null, 'SIGTERM')); };
  const messages = [];
  let buffer = '';
  child.send = (message) => child.stdout.write(JSON.stringify(message) + '\n');
  child.stdin.on('data', chunk => {
    buffer += chunk.toString('utf8');
    while (buffer.includes('\n')) {
      const at = buffer.indexOf('\n'); const message = JSON.parse(buffer.slice(0, at)); buffer = buffer.slice(at + 1);
      messages.push(message); handler?.(message, child);
    }
  });
  return { child, messages };
}

test('exports the application agent and bounded JSON-RPC transport', () => {
  assert.equal(typeof api?.createCodexAgent, 'function');
  assert.equal(typeof api?.createRpcTransport, 'function');
});

test('RPC correlates out-of-order responses and preserves split UTF-8', async () => {
  assert.ok(api, 'Codex transport is implemented');
  const { child, messages } = childFixture();
  const rpc = api.createRpcTransport(child, { requestTimeoutMs: 1000 });
  const first = rpc.request('one', {}); const second = rpc.request('two', {});
  child.send({ id: messages[1].id, result: { value: 2 } });
  const bytes = Buffer.from(JSON.stringify({ id: messages[0].id, result: { value: '中文' } }) + '\n');
  const cut = bytes.indexOf(Buffer.from('中')) + 1;
  child.stdout.write(bytes.subarray(0, cut)); child.stdout.write(bytes.subarray(cut));
  assert.deepEqual(await first, { value: '中文' }); assert.deepEqual(await second, { value: 2 });
  rpc.close();
});

test('RPC kills a child whose complete or incomplete line exceeds the byte budget', async () => {
  assert.ok(api, 'Codex transport is implemented');
  for (const ending of ['', '\n']) {
    const { child } = childFixture(); const rpc = api.createRpcTransport(child, { maxLineBytes: 40 });
    const pending = rpc.request('waiting', {});
    child.stdout.write('x'.repeat(41) + ending);
    await assert.rejects(pending, /line.*limit|line.*exceed/i); assert.equal(child.killed, true);
  }
});

test('RPC rejects pending work on malformed JSON, process exit and timeout', async () => {
  assert.ok(api, 'Codex transport is implemented');
  for (const action of ['json', 'exit', 'timeout']) {
    const { child } = childFixture(); const rpc = api.createRpcTransport(child, { requestTimeoutMs: 20 });
    const pending = rpc.request('waiting', {});
    if (action === 'json') child.stdout.write('{bad}\n');
    if (action === 'exit') child.emit('exit', 3, null);
    await assert.rejects(pending, action === 'timeout' ? /timed out/i : action === 'json' ? /JSON/i : /exited/i);
    rpc.close();
  }
});

test('RPC identifies a rejected required startup option without exposing arbitrary stderr',async()=>{
 for(const option of ['--strict-config','--listen']){
  const {child}=childFixture(),rpc=api.createRpcTransport(child,{requestTimeoutMs:1000});
  const pending=rpc.request('initialize',{});
  child.stderr.write('private provider data: Bearer SECRET_TOKEN\nerror: unexpected argu');
  child.stderr.write(`ment '${option}' found\nUsage: codex app-server [OPTIONS]\n`);
  child.emit('exit',2,null);
  await assert.rejects(pending,error=>error.code==='CODEX_STARTUP_UNSUPPORTED'&&error.message.includes(option)&&!error.message.includes('SECRET_TOKEN')&&!error.message.includes('private provider'));
 }
 const {child}=childFixture(),rpc=api.createRpcTransport(child,{requestTimeoutMs:1000});
 const pending=rpc.request('initialize',{});child.stderr.write('private provider error: SECRET_TOKEN');child.emit('exit',2,null);
 await assert.rejects(pending,error=>error.code==='CODEX_EXIT'&&error.message==='Codex process exited (2).');
});

test('CLI discovery honors an explicit native path and finds managed installs without PATH', async () => {
  assert.ok(api, 'Codex transport is implemented');
  const dir = await mkdtemp(path.join(tmpdir(), 'so-codex-discovery-'));
  try {
    const bin = path.join(dir, 'OpenAI', 'Codex', 'bin', 'version'); await mkdir(bin, { recursive: true });
    const executable = path.join(bin, 'codex.exe'); await writeFile(executable, 'fixture');
    assert.equal(await api.findCodexExecutable({ env: { LOCALAPPDATA: dir, PATH: '' }, platform: 'win32' }), executable);
    assert.equal(await api.findCodexExecutable({ executablePath: `"${executable}"` }), executable);
    await assert.rejects(api.findCodexExecutable({ executablePath: path.join(dir, 'missing.exe') }), /not found|不存在/i);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('native tool audit captures the real wire inventory using only a loopback provider', async () => {
  assert.equal(typeof api.auditBuiltinTools, 'function');
  const dir = await mkdtemp(path.join(tmpdir(), 'so-codex-audit-'));
  try {
    for (const extraTool of [null, { type: 'custom', name: 'apply_patch' }]) {
      let suppliedConfig;
      const spawnProcess = (_exe, _cwd, config) => {
        suppliedConfig = config;
        return childFixture((message, child) => {
          if (message.method === 'initialize') child.send({ id: message.id, result: { userAgent: 'fixture' } });
          if (message.method === 'config/read') child.send({ id: message.id, result: { config: { mcp_servers: { inherited: { enabled: true } } } } });
          if (message.method === 'mcpServerStatus/list') child.send({ id: message.id, result: { data: [], nextCursor: null } });
          if (message.method === 'thread/start') child.send({ id: message.id, result: { thread: { id: 'audit' }, activePermissionProfile: { id: 'sourceryoffice' }, approvalPolicy: 'never', sandbox: { type: 'readOnly', networkAccess: false } } });
          if (message.method === 'turn/start') {
            child.send({ id: message.id, result: { turn: { id: 'audit-turn' } } });
            const tools = [{ type: 'function', name: 'so_capability_probe', parameters: { type: 'object' } }];
            if (extraTool) tools.push(extraTool);
            fetch(config.model_providers.so_capability_audit.base_url + '/responses', { method: 'POST', body: JSON.stringify({ tools }) }).catch(() => {});
          }
        }).child;
      };
      const pending = api.auditBuiltinTools({ executablePath: process.execPath, runtimeDir: dir, spawnProcess, model: 'fixture-model', timeoutMs: 1000 });
      if (extraTool) await assert.rejects(pending, /non-SO tool|apply_patch/);
      else { const result = await pending; assert.equal(result.verified, true); assert.deepEqual(result.toolNames, ['so_capability_probe']); }
      assert.equal(suppliedConfig.model_providers.so_capability_audit.requires_openai_auth, false);
      assert.match(suppliedConfig.model_providers.so_capability_audit.base_url, /^http:\/\/127\.0\.0\.1:/);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

async function agentFixture(t, options = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'so-codex-agent-')); const spawned = []; const messages = [];
  let nextThread = 0; let nextTurn = 0; const threads = new Map();
  const spawnProcess = (_exe, _cwd, config) => {
    const fixture = childFixture((message, child) => {
      messages.push(message);
      const respond = result => child.send({ id: message.id, result });
      if (message.method === 'initialize') return respond({ userAgent: 'fixture/0.1' });
      if (message.method === 'config/read') return respond({ config: { mcp_servers: { inherited: { enabled: true } } } });
      if (message.method === 'model/list') return respond({ data: options.models || [{ id: 'fixture', model: 'fixture', displayName: 'Fixture', isDefault: true }], nextCursor: null });
      if (message.method === 'account/read') return respond({ account: options.loggedOut ? null : { type: 'chatgpt', planType: 'plus', email: 'private@example.invalid' }, requiresOpenaiAuth: true });
      if (message.method === 'mcpServerStatus/list') return respond({ data: [], nextCursor: null });
      if (message.method === 'thread/start') {
        if (options.onThreadStart && message.params.modelProvider !== 'so_capability_audit') return options.onThreadStart({ message, child, respond });
        const id = `thread-${++nextThread}`; threads.set(id, message.params);
        return respond({ thread: { id }, activePermissionProfile: { id: options.badProfile ? ':workspace' : 'sourceryoffice' }, approvalPolicy: 'never', sandbox: { type: 'readOnly', networkAccess: false } });
      }
      if (message.method === 'turn/start') {
        const params = threads.get(message.params.threadId); const turnId = `turn-${++nextTurn}`;
        respond({ turn: { id: turnId, status: 'inProgress' } });
        if (params.modelProvider === 'so_capability_audit') {
          fetch(params.config.model_providers.so_capability_audit.base_url + '/responses', { method: 'POST', body: JSON.stringify({ tools: [{ type: 'function', name: 'so_capability_probe', parameters: { type: 'object' } }] }) }).catch(() => {});
        } else if (options.onTurn) options.onTurn({ message, child, turnId, params });
        else {
          child.send({ method: 'item/agentMessage/delta', params: { threadId: message.params.threadId, turnId, itemId: 'answer', delta: '中文' } });
          child.send({ method: 'item/completed', params: { threadId: message.params.threadId, turnId, item: { type: 'agentMessage', id: 'answer', text: '中文完成' } } });
          child.send({ method: 'thread/tokenUsage/updated', params: { threadId: message.params.threadId, turnId, tokenUsage: { last: { totalTokens: 5 } } } });
          child.send({ method: 'turn/completed', params: { threadId: message.params.threadId, turn: { id: turnId, status: 'completed', items: [] } } });
        }
        return;
      }
      if (message.method === 'turn/interrupt' || message.method === 'thread/unsubscribe') return respond({});
      options.onMessage?.({ message, child });
    });
    spawned.push(fixture.child); return fixture.child;
  };
  const agent = api.createCodexAgent({ runtimeDir: dir, executablePath: process.execPath, spawnProcess, requestTimeoutMs: 1000, turnTimeoutMs: options.turnTimeoutMs || 1000, ...(options.maxTurnTimeoutMs ? { maxTurnTimeoutMs: options.maxTurnTimeoutMs } : {}), toolTimeoutMs: 50, compactionTimeoutMs: options.compactionTimeoutMs || 1000 });
  t.after(async () => { agent.close(); await rm(dir, { recursive: true, force: true }); });
  return { agent, messages, spawned, dir };
}

test('steering uses the active native turn and aborts an outstanding old tool without starting a new turn',async t=>{
 let turn,ready,toolSignal;const entered=new Promise(resolve=>ready=resolve);
 const {agent,messages}=await agentFixture(t,{onTurn:value=>{turn=value;value.child.send({id:700,method:'item/tool/call',params:{threadId:value.message.params.threadId,turnId:value.turnId,callId:'slow-old',tool:'so_read_document',arguments:{}}});},onMessage:({message,child})=>{if(message.method==='turn/steer'){assert.equal(message.params.expectedTurnId,turn.turnId);assert.equal(message.params.input[0].text,'改为检查第二段');child.send({id:message.id,result:{turnId:turn.turnId}});setImmediate(()=>{child.send({method:'item/completed',params:{threadId:turn.message.params.threadId,turnId:turn.turnId,item:{id:'new-answer',type:'agentMessage',phase:'final_answer',text:'已按新指令完成'}}});child.send({method:'turn/completed',params:{threadId:turn.message.params.threadId,turn:{id:turn.turnId,status:'completed'}}});});}}});
 const running=agent.run({threadKey:'steer-native',input:'检查第一段',tools:[{name:'so_read_document',description:'Read',inputSchema:{type:'object',properties:{}}}],onToolCall:(_request,{signal})=>{toolSignal=signal;ready();return new Promise(()=>{});}});running.catch(()=>{});await entered;
 assert.equal(typeof agent.steer,'function','active native turns need a steering API');const accepted=await agent.steer('steer-native',{input:'改为检查第二段'});assert.equal(accepted.mode,'native');assert.equal(accepted.accepted,true);assert.equal(toolSignal.aborted,true);assert.equal((await running).text,'已按新指令完成');
 assert.equal(messages.filter(value=>value.method==='turn/start'&&value.params.input[0].text!=='Capability probe.').length,1);await assert.rejects(agent.steer('steer-native',{input:'too late'}),/active|expired|完成|过期/i);
});

test('connect uses CLI account/model RPC and audits within the same process without inference', async t => {
  const { agent, messages, spawned } = await agentFixture(t);
  const status = await agent.connect();
  assert.equal(status.status, 'connected'); assert.equal(status.authenticated, true); assert.equal(status.models[0].model, 'fixture');
  assert.equal(status.permissions.verified, true); assert.equal(status.permissions.sameProcess, true);
  assert.equal(JSON.stringify(status).includes('private@example'), false); assert.equal(spawned.length, 1);
  assert.equal(messages.find(m => m.method === 'initialize').params.capabilities.experimentalApi, true);
  assert.equal(messages.filter(m => m.method === 'turn/start').length, 1, 'only the synthetic local audit turn ran');
  assert.ok(messages.some(m => m.method === 'thread/unsubscribe' && m.params.threadId === 'thread-1'), 'the synthetic audit thread is unloaded');
});

test('model catalog preserves actual reasoning choices and each turn sends a validated effort snapshot',async t=>{
 const models=[{id:'fixture',model:'fixture',displayName:'Fixture',isDefault:true,supportedReasoningEfforts:[{reasoningEffort:'high',description:'High'},{reasoningEffort:'xhigh',description:'Extra high'}],defaultReasoningEffort:'high'}];
 const {agent,messages}=await agentFixture(t,{models});const status=await agent.connect();
 assert.deepEqual(status.models[0].supportedReasoningEfforts,models[0].supportedReasoningEfforts);assert.equal(status.models[0].defaultReasoningEffort,'high');
 await agent.run({threadKey:'reason-choice',input:'first',effort:'xhigh'});await agent.run({threadKey:'reason-choice',input:'second'});
 const turns=messages.filter(message=>message.method==='turn/start'&&message.params.input[0].text!=='Capability probe.');
 assert.deepEqual(turns.map(message=>message.params.effort),['xhigh','high']);
 await assert.rejects(agent.run({threadKey:'reason-choice',input:'bad',effort:'ultra'}),failure=>failure.code==='CODEX_EFFORT_UNKNOWN');assert.equal(messages.filter(message=>message.method==='turn/start'&&message.params.input[0].text!=='Capability probe.').length,2);
});

test('models lacking reasoning capability data never accept a requested effort',async t=>{
 const {agent,messages}=await agentFixture(t);await assert.rejects(agent.run({threadKey:'no-reason',input:'request',effort:'high'}),failure=>failure.code==='CODEX_EFFORT_UNKNOWN');assert.equal(messages.some(message=>message.method==='turn/start'&&message.params.effort==='high'),false);
});

test('run streams deltas, takes complete item text, retains usage and reuses a document thread', async t => {
  const { agent, messages } = await agentFixture(t); const events = [];
  const first = await agent.run({ threadKey: 'document-a', input: '整理格式', onEvent: event => events.push(event) });
  const second = await agent.run({ threadKey: 'document-a', input: '再次检查' });
  assert.equal(first.text, '中文完成'); assert.equal(first.threadId, second.threadId); assert.deepEqual(first.usage, { last: { totalTokens: 5 } });
  assert.equal(events.find(event => event.type === 'delta').delta, '中文');
  const starts = messages.filter(m => m.method === 'thread/start' && m.params.modelProvider !== 'so_capability_audit');
  assert.equal(starts.length, 1); assert.equal(starts[0].params.permissions, 'sourceryoffice'); assert.equal(starts[0].params.config.mcp_servers.inherited.enabled, false);
});

test('dynamic calls use the active run closure and reply in the native protocol', async t => {
  let call; let awaiting;
  const { agent, messages } = await agentFixture(t, {
    onTurn({ message, child, turnId }) {
      awaiting = { child, turnId, threadId: message.params.threadId };
      child.send({ id: 'server-tool', method: 'item/tool/call', params: { threadId: message.params.threadId, turnId, callId: 'call-1', namespace: null, tool: 'so_read_document', arguments: { range: 'selection' } } });
    },
    onMessage({ message, child }) {
      if (message.id === 'server-tool' && message.result) child.send({ method: 'turn/completed', params: { threadId: awaiting.threadId, turn: { id: awaiting.turnId, status: 'completed', items: [{ type: 'agentMessage', id: 'final', text: '已读取' }] } } });
    },
  });
  const tools = [{ name: 'so_read_document', description: 'Read selection', inputSchema: { type: 'object', properties: {} } }];
  const result = await agent.run({ threadKey: 'doc', input: '查看选区', tools, onToolCall: async (request, context) => { call = request; assert.equal(context.signal.aborted, false); return { paragraphs: ['文档'] }; } });
  assert.equal(call.name, 'so_read_document'); assert.deepEqual(call.arguments, { range: 'selection' }); assert.equal(call.threadKey, 'doc');
  assert.equal(result.text, '已读取');
  assert.deepEqual(messages.find(m => m.id === 'server-tool').result, { success: true, contentItems: [{ type: 'inputText', text: '{"paragraphs":["文档"]}' }] });
});

test('failed dynamic tools emit a terminal activity step while the model can continue', async t => {
 const events=[];let current;
 const {agent,messages}=await agentFixture(t,{
  onTurn({message,child,turnId}){current={threadId:message.params.threadId,turnId};child.send({id:'failed-tool',method:'item/tool/call',params:{...current,callId:'bad-resource',namespace:null,tool:'so_read_skill',arguments:{id:'missing'}}});},
  onMessage({message,child}){if(message.id==='failed-tool'&&message.result)child.send({method:'turn/completed',params:{threadId:current.threadId,turn:{id:current.turnId,status:'completed',items:[{type:'agentMessage',id:'final',text:'读取失败，继续回应'}]}}});},
 });
 const reply=await agent.run({threadKey:'failed-skill',input:'read',tools:[{name:'so_read_skill',description:'Read skill',inputSchema:{type:'object',properties:{}}}],onEvent:event=>events.push(event),onToolCall:async()=>{throw new Error('Resource unavailable');}});
 assert.match(reply.text,/读取失败/);assert.equal(messages.find(message=>message.id==='failed-tool').result.success,false);assert.deepEqual(events.filter(event=>event.type==='tool-complete').map(event=>({id:event.callId,status:event.status})),[{id:'bad-resource',status:'failed'}]);
});

test('rendered pages use native inputImage content rather than base64 text in a tool reply',async t=>{
 const imageUrl='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6D1sAAAAASUVORK5CYII=';let current;
 const {agent,messages}=await agentFixture(t,{onTurn({message,child,turnId}){current={threadId:message.params.threadId,turnId};child.send({id:'page-tool',method:'item/tool/call',params:{...current,callId:'page-1',tool:'so_render_pages',arguments:{start:1,count:1}}});},onMessage({message,child}){if(message.id==='page-tool'&&message.result)child.send({method:'turn/completed',params:{threadId:current.threadId,turn:{id:current.turnId,status:'completed',items:[{type:'agentMessage',id:'answer',text:'已检查页面图像'}]}}});}});
 const reply=await agent.run({threadKey:'page-review',input:'检查页面',tools:[{name:'so_render_pages',inputSchema:{type:'object',properties:{}}}],onToolCall:()=>({kind:'so-page-images',totalPages:1,documentId:'A',revision:0,pages:[{page:1,width:1,height:1,dataUrl:imageUrl}]})});assert.equal(reply.text,'已检查页面图像');const result=messages.find(m=>m.id==='page-tool').result;assert.equal(result.success,true);assert.equal(result.contentItems[1].type,'inputImage');assert.equal(result.contentItems[1].imageUrl,imageUrl);assert.equal(result.contentItems[0].text.includes('base64'),false);
});

test('unknown server requests and undeclared dynamic tools are denied', async t => {
  let current; let toolCalls = 0;
  const { agent, messages } = await agentFixture(t, {
    onTurn({ message, child, turnId }) {
      current = { threadId: message.params.threadId, turnId };
      child.send({ id: 'approval', method: 'item/commandExecution/requestApproval', params: current });
      child.send({ id: 'bad-tool', method: 'item/tool/call', params: { ...current, namespace: null, tool: 'exec_command', arguments: {} } });
    },
    onMessage({ message, child }) { if (message.id === 'bad-tool' && message.error) child.send({ method: 'turn/completed', params: { threadId: current.threadId, turn: { id: current.turnId, status: 'completed', items: [] } } }); },
  });
  await agent.run({ threadKey: 'doc', input: 'test', onToolCall: () => { toolCalls++; } });
  assert.equal(toolCalls, 0); assert.ok(messages.find(m => m.id === 'approval').error); assert.ok(messages.find(m => m.id === 'bad-tool').error);
});

test('cancel rejects promptly and sends a turn interrupt', async t => {
  let started; const hasStarted = new Promise(resolve => { started = resolve; });
  const { agent, messages } = await agentFixture(t, { onTurn: started });
  const pending = agent.run({ threadKey: 'doc', input: 'test' }); await hasStarted;
  assert.equal(agent.cancel('doc'), true); await assert.rejects(pending, { name: 'AbortError' });
  await new Promise(resolve => setImmediate(resolve)); assert.ok(messages.some(m => m.method === 'turn/interrupt'));
});

test('failed, interrupted and timed-out turns cannot become successful answers', async t => {
  for (const status of ['failed', 'interrupted', 'timeout']) {
    const { agent } = await agentFixture(t, { turnTimeoutMs: 30, onTurn({ child, message, turnId }) {
      if (status !== 'timeout') child.send({ method: 'turn/completed', params: { threadId: message.params.threadId, turn: { id: turnId, status, items: [], error: { message: 'model unavailable' } } } });
    } });
    await assert.rejects(agent.run({ threadKey: 'doc', input: 'test' }), status === 'interrupted' ? { name: 'AbortError' } : status === 'timeout' ? /timed out/i : /model unavailable/);
  }
});

test('same-turn model progress renews the idle timeout beyond the original deadline', async t => {
  let current, started; const ready = new Promise(resolve => { started = resolve; });
  const { agent } = await agentFixture(t, { turnTimeoutMs: 100, maxTurnTimeoutMs: 1000, onTurn(value) { current = value; started(); } });
  await agent.connect(); t.mock.timers.enable({ apis: ['setTimeout'] });
  const events = [], pending = agent.run({ threadKey: 'progress', input: 'apply skill', onEvent: event => events.push(event) });
  pending.catch(() => {}); await ready; await new Promise(resolve => setImmediate(resolve));
  const { child, turnId, message } = current, threadId = message.params.threadId;
  for (const progress of [
    { method: 'item/reasoning/summaryTextDelta', delta: 'reasoning' },
    { method: 'item/reasoning/textDelta', delta: 'private reasoning' },
    { method: 'turn/plan/updated', plan: [{ step: 'format', status: 'inProgress' }] },
    { method: 'item/started', item: { id: 'read', type: 'dynamicToolCall', tool: 'so_read_skill', status: 'inProgress' } },
    { method: 'item/agentMessage/delta', itemId: 'answer', delta: 'preview ready' },
  ]) {
    t.mock.timers.tick(75);
    const { method, ...params } = progress; child.send({ method, params: { threadId, turnId, ...params } });
    await new Promise(resolve => setImmediate(resolve));
  }
  child.send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed', items: [{ type: 'agentMessage', id: 'final', phase: 'final_answer', text: 'skill completed' }] } } });
  assert.equal((await pending).text, 'skill completed');
  assert.equal(events.some(event => event.type === 'error'), false);
  assert.equal(events.some(event => String(event.delta).includes('reasoning')), false, 'private reasoning is not forwarded to the UI');
  t.mock.timers.tick(1000); assert.equal(events.filter(event => event.type === 'completed').length, 1);
});
test('public reasoning item boundaries expose only IDs for the live chat turn and exclude automatic compaction',async t=>{
 const events=[];let current;
 const {agent}=await agentFixture(t,{onTurn(value){current=value;const {child,message,turnId}=value,threadId=message.params.threadId;
  const reasoning=(method,id,scope={threadId,turnId})=>child.send({method,params:{...scope,item:{type:'reasoning',id,text:'PRIVATE_REASONING_MARKER',summary:['PRIVATE_REASONING_MARKER'],content:['PRIVATE_REASONING_MARKER']}}});
  for(const scope of [{threadId:'foreign-thread',turnId},{threadId,turnId:'retired-turn'},{threadId}]){reasoning('item/started','ignored',scope);reasoning('item/completed','ignored',scope);}
  reasoning('item/started','reason-1');child.send({method:'item/reasoning/textDelta',params:{threadId,turnId,itemId:'reason-1',delta:'PRIVATE_REASONING_MARKER'}});reasoning('item/completed','reason-1');
  child.send({method:'item/started',params:{threadId,turnId,item:{type:'contextCompaction',id:'auto'}}});reasoning('item/started','compaction-reasoning');reasoning('item/completed','compaction-reasoning');child.send({method:'item/completed',params:{threadId,turnId,item:{type:'contextCompaction',id:'auto'}}});
  reasoning('item/started','reason-2');reasoning('item/completed','reason-2');completeFixtureTurn(value);
 }});
 const result=await agent.run({threadKey:'reasoning',input:'inspect document',onEvent:event=>events.push(event)});
 current.child.send({method:'item/completed',params:{threadId:result.threadId,turnId:current.turnId,item:{type:'reasoning',id:'late',text:'PRIVATE_REASONING_MARKER'}}});
 const scope={threadKey:'reasoning',threadId:result.threadId,turnId:current.turnId};
 assert.deepEqual(events.filter(event=>event.type.startsWith('reasoning-')),[{...scope,type:'reasoning-start',itemId:'reason-1'},{...scope,type:'reasoning-end',itemId:'reason-1'},{...scope,type:'reasoning-start',itemId:'reason-2'},{...scope,type:'reasoning-end',itemId:'reason-2'}]);
 assert.equal(JSON.stringify(events).includes('PRIVATE_REASONING_MARKER'),false);assert.equal(result.text,'actual answer');
});

test('dynamic tool start and completion renew only their live turn idle deadline', async t => {
  let current, started, release; const ready = new Promise(resolve => { started = resolve; });
  const { agent } = await agentFixture(t, { turnTimeoutMs: 100, maxTurnTimeoutMs: 1000, onTurn(value) { current = value; started(); } });
  await agent.connect(); t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = agent.run({ threadKey: 'tools', input: 'read skill', tools: [{ name: 'so_read_skill', inputSchema: { type: 'object' } }], onToolCall: () => new Promise(resolve => { release = resolve; }) });
  pending.catch(() => {}); await ready; await new Promise(resolve => setImmediate(resolve));
  const { child, turnId, message } = current, threadId = message.params.threadId;
  t.mock.timers.tick(75);
  child.send({ id: 'live-tool', method: 'item/tool/call', params: { threadId, turnId, callId: 'skill', tool: 'so_read_skill', arguments: {} } });
  await new Promise(resolve => setImmediate(resolve)); t.mock.timers.tick(25); release({ skill: 'instructions' });
  await new Promise(resolve => setImmediate(resolve)); t.mock.timers.tick(75);
  child.send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed', items: [] } } });
  await pending;
});

test('continued progress still stops at the separate absolute turn lifetime', async t => {
  let current, started; const ready = new Promise(resolve => { started = resolve; });
  const { agent, messages } = await agentFixture(t, { turnTimeoutMs: 100, maxTurnTimeoutMs: 250, onTurn(value) { current = value; started(); } });
  await agent.connect(); t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = agent.run({ threadKey: 'bounded', input: 'apply skill' }); pending.catch(() => {});
  await ready; await new Promise(resolve => setImmediate(resolve));
  const { child, turnId, message } = current, threadId = message.params.threadId;
  for (let index = 0; index < 3; index++) { t.mock.timers.tick(75); child.send({ method: 'item/reasoning/summaryTextDelta', params: { threadId, turnId, itemId: 'reasoning', delta: 'progress' } }); }
  t.mock.timers.tick(25);
  await assert.rejects(pending, { code: 'CODEX_TURN_MAX_TIMEOUT' });
  assert.ok(messages.some(value => value.method === 'turn/interrupt' && value.params.turnId === turnId));
});

test('retired-turn, unscoped, unrelated and bookkeeping traffic cannot keep a silent run alive', async t => {
  let current, resolveReady;
  const { agent, messages } = await agentFixture(t, { turnTimeoutMs: 100, maxTurnTimeoutMs: 1000, onTurn(value) { current = value; resolveReady?.(); } });
  await agent.connect();
  const first = agent.run({ threadKey: 'same-thread', input: 'first' });
  while (!current) await new Promise(resolve => setImmediate(resolve));
  const retired = current; await new Promise(resolve => setImmediate(resolve)); completeFixtureTurn(retired); await first;
  const ready = new Promise(resolve => { resolveReady = resolve; }); t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = agent.run({ threadKey: 'same-thread', input: 'silent second' }); pending.catch(() => {});
  await ready; await new Promise(resolve => setImmediate(resolve));
  const { child, turnId, message } = current, threadId = message.params.threadId;
  assert.equal(threadId, retired.message.params.threadId);
  t.mock.timers.tick(75);
  for (const params of [{ threadId, turnId: retired.turnId }, { threadId }, { threadId: 'other', turnId }]) child.send({ method: 'item/reasoning/summaryTextDelta', params: { ...params, delta: 'stale' } });
  child.send({ method: 'thread/tokenUsage/updated', params: { threadId, turnId, tokenUsage: { last: { totalTokens: 1 } } } });
  child.send({ method: 'thread/status/changed', params: { threadId, turnId, status: { type: 'active' } } });
  t.mock.timers.tick(25);
  await assert.rejects(pending, { code: 'CODEX_TURN_TIMEOUT' });
  assert.ok(messages.some(value => value.method === 'turn/interrupt' && value.params.turnId === turnId));
});

test('finished turn timers are cleared before a separate bounded compaction and cancellation clears new timers', async t => {
  let current, compact, resolveCompact, resolveTurn;
  const { agent, messages } = await agentFixture(t, { turnTimeoutMs: 100, maxTurnTimeoutMs: 150, compactionTimeoutMs: 500,
    onTurn(value) { current = value; resolveTurn?.(); },
    onMessage({ message, child }) {
      if (message.method !== 'thread/compact/start') return;
      compact = { child, threadId: message.params.threadId, turnId: 'separate-compact' };
      child.send({ id: message.id, result: {} });
      child.send({ method: 'item/started', params: { threadId: compact.threadId, turnId: compact.turnId, item: { id: 'compact', type: 'contextCompaction' } } });
      resolveCompact();
    },
  });
  await agent.connect(); t.mock.timers.enable({ apis: ['setTimeout'] });
  let ready = new Promise(resolve => { resolveTurn = resolve; });
  const first = agent.run({ threadKey: 'timer-cleanup', input: 'first' }); await ready; await new Promise(resolve => setImmediate(resolve));
  completeFixtureTurn(current, { last: { totalTokens: 90 }, modelContextWindow: 100 }); await first;
  const compactReady = new Promise(resolve => { resolveCompact = resolve; }); ready = new Promise(resolve => { resolveTurn = resolve; });
  const next = agent.run({ threadKey: 'timer-cleanup', input: 'next' }); next.catch(() => {}); await compactReady;
  t.mock.timers.tick(200);
  assert.equal(messages.some(value => value.method === 'turn/interrupt'), false, 'completed chat timers cannot interrupt its thread during compaction');
  compact.child.send({ method: 'item/completed', params: { threadId: compact.threadId, turnId: compact.turnId, item: { id: 'compact', type: 'contextCompaction' } } });
  compact.child.send({ method: 'turn/completed', params: { threadId: compact.threadId, turn: { id: compact.turnId, status: 'completed', items: [] } } });
  await ready; await new Promise(resolve => setImmediate(resolve));
  agent.cancel('timer-cleanup'); await assert.rejects(next, { name: 'AbortError' });
  t.mock.timers.tick(1000);
  assert.equal(messages.filter(value => value.method === 'turn/interrupt' && value.params.turnId === current.turnId).length, 1, 'cancelled turn timers cannot send another interrupt');
});

test('a missing CLI login is reported without requesting new authentication', async t => {
  const { agent, messages } = await agentFixture(t, { loggedOut: true });
  assert.equal((await agent.connect()).status, 'login_required');
  await assert.rejects(agent.run({ threadKey: 'doc', input: 'test' }), /login|登录/i);
  assert.equal(messages.some(m => m.method === 'account/login/start'), false);
});

test('profile mismatch rejects connection without any permissive fallback', async t => {
  const { agent, messages } = await agentFixture(t, { badProfile: true });
  await assert.rejects(agent.connect(), /permission/i);
  assert.equal(messages.filter(m => m.method === 'thread/start').length, 1);
  assert.equal(messages.some(m => m.params?.sandbox === 'read-only'), false);
});

test('tool timeouts abort the tool context and release its abort listener', async t => {
  let current; let toolSignal;
  const { agent } = await agentFixture(t, {
    onTurn({ message, child, turnId }) {
      current = { threadId: message.params.threadId, turnId };
      child.send({ id: 'slow-tool', method: 'item/tool/call', params: { ...current, callId: 'slow-call', namespace: null, tool: 'so_read_document', arguments: {} } });
    },
    onMessage({ message, child }) { if (message.id === 'slow-tool' && message.result) { assert.equal(message.result.success, false); child.send({ method: 'turn/completed', params: { threadId: current.threadId, turn: { id: current.turnId, status: 'completed', items: [] } } }); } },
  });
  await agent.run({ threadKey: 'doc', input: 'test', tools: [{ name: 'so_read_document', inputSchema: { type: 'object' } }], onToolCall(_request, context) { toolSignal = context.signal; return new Promise(() => {}); } });
  assert.equal(toolSignal.aborted, true);
  assert.equal(require('node:events').getEventListeners(toolSignal, 'abort').length, 0);
});

test('cancellation during thread creation cannot resurrect a stale document session', async t => {
  let notifyStart; let release;
  const creating = new Promise(resolve => { notifyStart = resolve; });
  let starts = 0;
  const { agent, messages } = await agentFixture(t, { onThreadStart({ child, message, respond }) {
    starts++;
    release = () => respond({ thread: { id: `late-${starts}` }, activePermissionProfile: { id: 'sourceryoffice' }, approvalPolicy: 'never', sandbox: { type: 'readOnly', networkAccess: false } });
    notifyStart();
  } });
  const pending = agent.run({ threadKey: 'doc', input: 'test' }); await creating;
  agent.cancel('doc'); await assert.rejects(pending, { name: 'AbortError' }); release();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(messages.some(m => m.method === 'turn/start' && m.params.threadId.startsWith('late-')), false);
  assert.ok(messages.some(m => m.method === 'thread/unsubscribe' && m.params.threadId === 'late-1'));
});

const envelope = request => ({ request, history: [{ role: 'user', content: 'old history' }], conversationSummary: 'old summary', document: { id: 'doc', paragraphs: ['正文'] }, standard: { instructions: 'retain exactly' } });
function completeFixtureTurn({ message, child, turnId }, usage) {
  if (usage) child.send({ method: 'thread/tokenUsage/updated', params: { threadId: message.params.threadId, turnId, tokenUsage: usage } });
  child.send({ method: 'turn/completed', params: { threadId: message.params.threadId, turn: { id: turnId, status: 'completed', items: [{ type: 'agentMessage', id: 'actual', text: 'actual answer' }] } } });
}

test('incremental SO envelopes bootstrap a new thread but omit repeated history only on a resumed matching session', async t => {
  const {agent,messages}=await agentFixture(t,{models:[{id:'fixture',model:'fixture',isDefault:true},{id:'second',model:'second'}]});
  const first=envelope('first'), second=envelope('second');
  await agent.run({threadKey:'chat:a',input:JSON.stringify(first),incrementalHistory:true});
  await agent.run({threadKey:'chat:a',input:JSON.stringify(second),incrementalHistory:true});
  await agent.run({threadKey:'chat:a',input:'plain input',incrementalHistory:true});
  await agent.run({threadKey:'chat:a',input:JSON.stringify(second),model:'second',incrementalHistory:true});
  await agent.run({threadKey:'chat:a',input:JSON.stringify(second),model:'second',incrementalHistory:false});
  const inputs=messages.filter(m=>m.method==='turn/start'&&m.params.input?.[0]?.text!=='Capability probe.').map(m=>m.params.input[0].text);
  assert.deepEqual(JSON.parse(inputs[0]),first);
  const expected={...second};delete expected.history;delete expected.conversationSummary;
  assert.deepEqual(JSON.parse(inputs[1]),expected);assert.equal(inputs[2],'plain input');
  assert.deepEqual(JSON.parse(inputs[3]),second,'model signature change bootstraps history');
  assert.deepEqual(JSON.parse(inputs[4]),second,'nonincremental callers stay unchanged');
});

test('80 percent of latest native context compacts before a chat turn and isolates compaction messages/tools/completion', async t => {
  const events=[];let actualTurns=0,toolCalls=0;
  const {agent,messages}=await agentFixture(t,{
    onTurn(value){actualTurns++;completeFixtureTurn(value,{last:{inputTokens:75,outputTokens:5,totalTokens:80},total:{totalTokens:100000},modelContextWindow:100});},
    onMessage({message,child}){if(message.method!=='thread/compact/start')return;
      const threadId=message.params.threadId,turnId='compact-turn';
      child.send({id:message.id,result:{}});
      child.send({method:'turn/started',params:{threadId,turn:{id:turnId,status:'inProgress',items:[]}}});
      child.send({method:'item/started',params:{threadId,turnId,item:{type:'contextCompaction',id:'compact-item'}}});
      child.send({method:'item/started',params:{threadId,turnId,item:{type:'reasoning',id:'compact-private',text:'PRIVATE_REASONING_MARKER'}}});
      child.send({method:'item/completed',params:{threadId,turnId,item:{type:'reasoning',id:'compact-private',text:'PRIVATE_REASONING_MARKER'}}});
      child.send({method:'item/agentMessage/delta',params:{threadId,turnId,itemId:'bad',delta:'COMPACTION MUST NOT BE ANSWER'}});
      child.send({id:'compaction-tool',method:'item/tool/call',params:{threadId,turnId,callId:'bad',namespace:null,tool:'so_read_document',arguments:{}}});
      child.send({method:'item/completed',params:{threadId,turnId,item:{type:'contextCompaction',id:'compact-item'}}});
      setImmediate(()=>{assert.equal(actualTurns,1,'item completion alone cannot start next turn');child.send({method:'turn/completed',params:{threadId,turn:{id:turnId,status:'completed',items:[{type:'agentMessage',id:'bad',text:'COMPACTION ANSWER'}]}}});});
    },
  });
  const options={threadKey:'chat:compact',input:JSON.stringify(envelope('request')),incrementalHistory:true,tools:[{name:'so_read_document',inputSchema:{type:'object'}}],onToolCall:()=>{toolCalls++;},onEvent:event=>events.push(event)};
  await agent.run(options);const result=await agent.run(options);
  assert.equal(actualTurns,2);assert.equal(result.text,'actual answer');assert.equal(toolCalls,0);
  assert.equal(messages.filter(m=>m.method==='thread/compact/start').length,1);
  assert.ok(events.some(e=>e.type==='status'&&e.status==='compacting'));assert.equal(events.some(e=>e.delta?.includes('COMPACTION')),false);
  assert.equal(events.some(event=>event.type.startsWith('reasoning-')),false,'manual compaction reasoning is excluded from chat reasoning duration');assert.equal(JSON.stringify(events).includes('PRIVATE_REASONING_MARKER'),false);
  assert.ok(messages.find(m=>m.id==='compaction-tool')?.error,'compaction cannot call document tools');
});

test('cumulative billing usage or unknown context windows do not trigger native compaction', async t => {
  for(const usage of [{last:{inputTokens:2,outputTokens:1,totalTokens:3},total:{totalTokens:999999},modelContextWindow:100},{last:{totalTokens:999999},total:{totalTokens:999999},modelContextWindow:null}]){
    const {agent,messages}=await agentFixture(t,{onTurn:value=>completeFixtureTurn(value,usage)});
    await agent.run({threadKey:'chat:usage',input:'first'});await agent.run({threadKey:'chat:usage',input:'second'});
    assert.equal(messages.some(m=>m.method==='thread/compact/start'),false);
  }
});

test('failed or timed-out native compaction cannot start a new chat turn', async t => {
  for(const failure of ['failed','timeout']){
    let actualTurns=0;
    const {agent,messages}=await agentFixture(t,{compactionTimeoutMs:25,onTurn:value=>{actualTurns++;completeFixtureTurn(value,{last:{totalTokens:85},modelContextWindow:100});},onMessage({message,child}){if(message.method!=='thread/compact/start')return;const threadId=message.params.threadId,turnId='compact-fail';child.send({id:message.id,result:{}});child.send({method:'item/started',params:{threadId,turnId,item:{type:'contextCompaction',id:'c'}}});if(failure==='failed')child.send({method:'turn/completed',params:{threadId,turn:{id:turnId,status:'failed',error:{message:'compact unavailable'},items:[]}}});}});
    await agent.run({threadKey:'chat:failed',input:'first'});
    await assert.rejects(agent.run({threadKey:'chat:failed',input:'second'}),failure==='failed'?/compact unavailable/:/compaction.*timed out/i);
    assert.equal(actualTurns,1);assert.equal(messages.filter(m=>m.method==='thread/compact/start').length,1);
  }
});

test('abort during compaction interrupts its own turn and late completion cannot create a chat turn', {timeout:1500}, async t => {
  let signalStarted,compact;const started=new Promise(resolve=>signalStarted=resolve);let actualTurns=0;
  const {agent,messages}=await agentFixture(t,{onTurn:value=>{actualTurns++;completeFixtureTurn(value,{last:{inputTokens:90,outputTokens:0},modelContextWindow:100});},onMessage({message,child}){if(message.method!=='thread/compact/start')return;compact={child,threadId:message.params.threadId,turnId:'compact-cancel'};child.send({id:message.id,result:{}});child.send({method:'item/started',params:{threadId:compact.threadId,turnId:compact.turnId,item:{type:'contextCompaction',id:'c'}}});signalStarted();}});
  await agent.run({threadKey:'chat:abort',input:'first'});const controller=new AbortController();const pending=agent.run({threadKey:'chat:abort',input:'second',signal:controller.signal});await started;
  controller.abort();await assert.rejects(pending,{name:'AbortError'});
  compact.child.send({method:'turn/completed',params:{threadId:compact.threadId,turn:{id:compact.turnId,status:'completed',items:[]}}});await new Promise(resolve=>setImmediate(resolve));
  assert.equal(actualTurns,1);assert.ok(messages.some(m=>m.method==='turn/interrupt'&&m.params.turnId===compact.turnId));
});

test('server automatic context compaction reports activity without resolving or contaminating the chat answer', async t => {
  const events=[];
  const {agent}=await agentFixture(t,{onTurn(value){const {message,child,turnId}=value,threadId=message.params.threadId;child.send({method:'item/started',params:{threadId,turnId,item:{type:'contextCompaction',id:'auto'}}});child.send({method:'item/agentMessage/delta',params:{threadId,turnId,itemId:'compaction-internal',delta:'internal compaction text'}});child.send({method:'item/completed',params:{threadId,turnId,item:{type:'contextCompaction',id:'auto'}}});completeFixtureTurn(value,{last:{inputTokens:20,outputTokens:3,totalTokens:23},modelContextWindow:100});}});
  const result=await agent.run({threadKey:'chat:auto',input:'first',onEvent:event=>events.push(event)});
  assert.equal(result.text,'actual answer');assert.ok(events.some(e=>e.type==='status'&&e.status==='compacting'));assert.equal(events.some(e=>e.delta?.includes('internal compaction')),false);assert.deepEqual(result.usage.last,{inputTokens:20,outputTokens:3,totalTokens:23});
});

test('a retired chat completion cannot satisfy compaction and successful compaction clears the old usage threshold', async t => {
  let actualTurns=0,lastTurn;const {agent,messages}=await agentFixture(t,{
    onTurn(value){actualTurns++;lastTurn=value.turnId;completeFixtureTurn(value,actualTurns===1?{last:{totalTokens:90},modelContextWindow:100}:undefined);},
    onMessage({message,child}){if(message.method!=='thread/compact/start')return;
      const threadId=message.params.threadId,turnId='fresh-compact';child.send({id:message.id,result:{}});
      // A previous automatic compaction can be included in a delayed old chat
      // completion. It is not the manual compaction currently being awaited.
      child.send({method:'turn/completed',params:{threadId,turn:{id:lastTurn,status:'completed',items:[{type:'contextCompaction',id:'retired'}]}}});
      setImmediate(()=>{assert.equal(actualTurns,1);child.send({method:'item/started',params:{threadId,turnId,item:{type:'contextCompaction',id:'fresh'}}});child.send({method:'item/completed',params:{threadId,turnId,item:{type:'contextCompaction',id:'fresh'}}});child.send({method:'turn/completed',params:{threadId,turn:{id:turnId,status:'completed',items:[]}}});});
    },
  });
  await agent.run({threadKey:'chat:reset',input:'first'});await agent.run({threadKey:'chat:reset',input:'second'});await agent.run({threadKey:'chat:reset',input:'third'});
  assert.equal(actualTurns,3);assert.equal(messages.filter(m=>m.method==='thread/compact/start').length,1);
});

test('deprecated native compact terminal is supported and its late turn completion is not the new chat answer',async t=>{
  let turns=0;const {agent}=await agentFixture(t,{onTurn:value=>{turns++;completeFixtureTurn(value,turns===1?{last:{totalTokens:90},modelContextWindow:100}:undefined);},onMessage({message,child}){if(message.method!=='thread/compact/start')return;const threadId=message.params.threadId,turnId='legacy-compact';child.send({id:message.id,result:{}});child.send({method:'thread/compacted',params:{threadId,turnId}});setImmediate(()=>child.send({method:'turn/completed',params:{threadId,turn:{id:turnId,status:'completed',items:[{type:'agentMessage',id:'bad',text:'wrong legacy answer'}]}}}));}});
  await agent.run({threadKey:'chat:legacy',input:'first'});assert.equal((await agent.run({threadKey:'chat:legacy',input:'second'})).text,'actual answer');assert.equal(turns,2);
});
