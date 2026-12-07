const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID, createCipheriv, createDecipheriv } = require('node:crypto');
const http = require('node:http');

const root = path.resolve(__dirname, '..');
const secret = Buffer.alloc(32, 7);
const encrypt = value => {
  const nonce = Buffer.alloc(12, 3);
  const cipher = createCipheriv('aes-256-gcm', secret, nonce);
  return Buffer.concat([nonce, cipher.update(value, 'utf8'), cipher.final(), cipher.getAuthTag()]);
};
const decrypt = bytes => {
  const cipher = createDecipheriv('aes-256-gcm', secret, bytes.subarray(0, 12));
  cipher.setAuthTag(bytes.subarray(-16));
  return Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]).toString('utf8');
};

async function fixture(t, extra = {}) {
  let createFormatModel;
  assert.doesNotThrow(() => { ({ createFormatModel } = require('../desktop/format-model.cjs')); });
  const dir = path.join(root, '.local/test-format-model', randomUUID());
  await fs.mkdir(dir, { recursive: true });
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const settingsPath = path.join(dir, 'settings.json');
  const service = createFormatModel({ settingsPath, encrypt, decrypt, ...extra });
  t.after(() => service.cancel?.());
  return { service, dir, settingsPath, recreate: () => createFormatModel({ settingsPath, encrypt, decrypt, ...extra }) };
}

const context = () => ({
  paragraph: { text: '当前段落 only.', format: { fontFamily: '宋体', fontSize: 10.5 }, runs: [{ text: '当前段落 only.', format: { bold: false } }] },
  standard: { name: '正文规范', instructions: '正文宋体小四，段落两端对齐。只调整格式。' },
});

test('missing model configuration cannot issue a suggestion or reveal a credential', async t => {
  const { service } = await fixture(t);
  assert.deepEqual(await service.getSettings(), { endpoint: 'https://api.openai.com/v1', model: '', hasKey: false, contextWindowTokens:32768 });
  await assert.rejects(service.suggest(context()), { code: 'MODEL_NOT_CONFIGURED' });
});

test('configuration encrypts the key, reloads it, retains blanks, and explicitly clears it', async t => {
  const f = await fixture(t);
  const wanted = { endpoint: 'https://provider.example/v1', model: 'format-model', hasKey: true, contextWindowTokens:32768 };
  assert.deepEqual(await f.service.configure({ endpoint: 'https://provider.example/v1/', model: 'format-model', apiKey: 'private-test-key' }), wanted);
  const saved = await fs.readFile(f.settingsPath, 'utf8');
  assert.equal(saved.includes('private-test-key'), false);
  assert.deepEqual(await f.recreate().getSettings(), wanted);
  assert.deepEqual(await f.service.configure({ endpoint: wanted.endpoint, model: 'next-model', apiKey: '   ' }), { ...wanted, model: 'next-model' });
  assert.deepEqual(await f.service.configure({ endpoint: wanted.endpoint, model: 'next-model', clearKey: true }), { ...wanted, model: 'next-model', hasKey: false });
  assert.deepEqual(await fs.readdir(f.dir), ['settings.json']);
});

test('changing the endpoint cannot forward a credential from the previous provider', async t => {
  const { service } = await fixture(t);
  await service.configure({ endpoint: 'https://first.example/v1', model: 'a', apiKey: 'first-secret' });
  await assert.rejects(service.configure({ endpoint: 'https://second.example/v1', model: 'b' }), { code: 'KEY_REQUIRED_FOR_ENDPOINT_CHANGE' });
  assert.equal((await service.getSettings()).endpoint, 'https://first.example/v1');
  assert.deepEqual(await service.configure({ endpoint: 'https://second.example/v1', model: 'b', clearKey: true }), { endpoint: 'https://second.example/v1', model: 'b', hasKey: false, contextWindowTokens:32768 });
  assert.equal((await service.configure({ endpoint: 'https://third.example/v1', model: 'c', apiKey: 'third-secret' })).hasKey, true);
});

test('API context budget survives reload and model changes while invalid budgets leave settings unchanged', async t => {
  const f=await fixture(t);
  await f.service.configure({endpoint:'http://127.0.0.1:1234/v1',model:'local',contextWindowTokens:8192});
  assert.equal((await f.recreate().getSettings()).contextWindowTokens,8192);
  await f.service.configure({endpoint:'http://127.0.0.1:1234/v1',model:'next'});
  assert.equal((await f.service.getSettings()).contextWindowTokens,8192);
  for(const contextWindowTokens of [0,4095,2000001,8192.5,'8192',null])await assert.rejects(f.service.configure({endpoint:'http://127.0.0.1:1234/v1',model:'next',contextWindowTokens}),{code:'INVALID_SETTINGS'});
  assert.equal((await f.recreate().getSettings()).contextWindowTokens,8192);
});

test('only bounded internal output reserves reach the actual API request', async t => {
  const bodies=[];const f=await fixture(t,{fetchImpl:async(_url,options)=>{bodies.push(JSON.parse(options.body));return new Response(JSON.stringify({choices:[{message:{role:'assistant',content:'ok'},finish_reason:'stop'}]}));}});
  await f.service.configure({endpoint:'http://127.0.0.1:1234/v1',model:'local'});
  for(const limit of [256,1200,4000])await f.service.requestChat({messages:[{role:'user',content:'request'}],max_completion_tokens:limit});
  assert.deepEqual(bodies.map(body=>body.max_completion_tokens),[256,1200,4000]);
  for(const limit of [255,4001,500.5,'1000',null])await assert.rejects(f.service.requestChat({messages:[{role:'user',content:'request'}],max_completion_tokens:limit}),{code:'INVALID_CHAT_REQUEST'});
  assert.equal(bodies.length,3);
});

test('bounded reasoning effort reaches chat transport and malformed values never send',async t=>{
 const bodies=[];const f=await fixture(t,{fetchImpl:async(_url,options)=>{bodies.push(JSON.parse(options.body));return new Response(JSON.stringify({choices:[{message:{role:'assistant',content:'ok'},finish_reason:'stop'}]}));}});
 await f.service.configure({endpoint:'http://127.0.0.1:1234/v1',model:'local'});
 await f.service.requestChat({messages:[{role:'user',content:'x'}],reasoning_effort:'high'});assert.equal(bodies[0].reasoning_effort,'high');
 for(const reasoning_effort of [null,4,'','a'.repeat(65),'high\nunsafe'])await assert.rejects(f.service.requestChat({messages:[{role:'user',content:'x'}],reasoning_effort}),{code:'INVALID_CHAT_REQUEST'});assert.equal(bodies.length,1);
});

test('unsafe endpoints, header controls, oversized settings and unknown configuration fields are rejected', async t => {
  const { service } = await fixture(t);
  for (const endpoint of ['http://remote.example/v1', 'https://user:pass@example.test/v1', 'https://@example.test/v1', 'https://example.test/v1?key=hidden', 'https://example.test/v1#fragment', 'file:///etc/passwd', 'http://localhost.evil.test/v1']) {
    await assert.rejects(service.configure({ endpoint, model: 'a' }), { code: 'INVALID_SETTINGS' });
  }
  for (const input of [
    { model: 'x'.repeat(201) }, { model: 'header\r\ninjection' }, { apiKey: 'a'.repeat(4097) },
    { apiKey: 'key\r\nX-Evil: yes' }, { ignored: true }, { clearKey: 'yes' },
    { clearKey: true, apiKey: 'simultaneous-key' },
  ]) {
    await assert.rejects(service.configure({ endpoint: 'https://example.test/v1', model: 'a', ...input }), { code: 'INVALID_SETTINGS' });
  }
  for (const endpoint of ['http://127.0.0.1:1234/v1', 'http://[::1]:1234/v1', 'http://localhost:1234/v1']) {
    assert.equal((await service.configure({ endpoint, model: 'local' })).endpoint, endpoint);
  }
});

test('storage failures never expose raw injected errors or persist plaintext', async t => {
  const f = await fixture(t, { encrypt: () => { throw new Error('secret provider diagnostic private-test-key'); } });
  await assert.rejects(f.service.configure({ endpoint: 'https://example.test/v1', model: 'a', apiKey: 'private-test-key' }), error => {
    assert.equal(error.code, 'SETTINGS_UNAVAILABLE');
    assert.equal(error.message.includes('private-test-key'), false);
    assert.equal(error.message.includes('diagnostic'), false);
    return true;
  });
  assert.deepEqual(await fs.readdir(f.dir), []);
});

test('malformed or oversized persisted settings are bounded and return a safe error', async t => {
  const f = await fixture(t);
  await fs.writeFile(f.settingsPath, 'x'.repeat(25000));
  await assert.rejects(f.recreate().getSettings(), { code: 'SETTINGS_UNAVAILABLE' });
  await fs.writeFile(f.settingsPath, JSON.stringify({ endpoint: 'http://remote.example', model: 'a', key: 'plain-secret' }));
  await assert.rejects(f.recreate().getSettings(), error => error.code === 'SETTINGS_UNAVAILABLE' && !error.message.includes('plain-secret'));
});

async function provider(t, reply) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const request = { method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString('utf8') };
    requests.push(request);
    await reply(req, res, request, requests.length);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  return { requests, endpoint: `http://127.0.0.1:${server.address().port}/v1` };
}

const envelope = (content, usage) => ({ id: 'chatcmpl-test', object: 'chat.completion', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: typeof content === 'string' ? content : JSON.stringify(content) } }], ...(usage ? { usage } : {}) });
const jsonReply = value => (_req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(value)); };

test('actual HTTP request sends only the current context and returns validated formatting and token usage', async t => {
  const p = await provider(t, jsonReply(envelope({ summary: '正文采用小四号并两端对齐', format: { fontFamily: '宋体', fontSize: 12, alignment: 'justify' } }, { prompt_tokens: 90, completion_tokens: 20, total_tokens: 110, secret: 'never-return-this' })));
  const f = await fixture(t);
  await f.service.configure({ endpoint: p.endpoint, model: 'local-format', apiKey: 'private-test-key' });
  const result = await f.recreate().suggest(context());
  assert.deepEqual(result, { suggestion: { summary: '正文采用小四号并两端对齐', format: { fontFamily: '宋体', fontSize: 12, alignment: 'justify' } }, usage: { prompt_tokens: 90, completion_tokens: 20, total_tokens: 110 } });
  assert.equal(p.requests.length, 1);
  const request = p.requests[0];
  assert.equal(request.url, '/v1/chat/completions');
  assert.equal(request.method, 'POST');
  assert.equal(request.headers.authorization, 'Bearer private-test-key');
  assert.equal(request.headers['content-type'], 'application/json');
  const body = JSON.parse(request.body);
  assert.equal(body.model, 'local-format');
  assert.deepEqual(body.response_format, { type: 'json_object' });
  assert.ok(body.max_completion_tokens > 0 && body.max_completion_tokens <= 1024);
  assert.equal(body.messages.length, 2);
  assert.equal(body.messages[0].role, 'system');
  assert.equal(body.messages[1].role, 'user');
  assert.deepEqual(JSON.parse(body.messages[1].content), context());
  assert.equal(request.body.includes('private-test-key'), false);
});

test('loopback providers support an explicit no-suggestion response without a credential', async t => {
  const p = await provider(t, jsonReply(envelope({ suggestion: null })));
  const { service } = await fixture(t);
  await service.configure({ endpoint: p.endpoint, model: 'local-format' });
  assert.deepEqual(await service.suggest(context()), { suggestion: null, usage: null });
  assert.equal(p.requests[0].headers.authorization, undefined);
});

test('optional passive context reaches the provider with bounded document, chat and habit data',async t=>{
 const p=await provider(t,jsonReply(envelope({suggestion:null}))),{service}=await fixture(t);await service.configure({endpoint:p.endpoint,model:'local'});
 const value=context();Object.assign(value.paragraph,{nearby:[{text:'附近段落',format:{fontSize:12}}],chat:[{role:'user',text:'保持正文格式'}],habits:[{source:'accepted',format:{fontSize:12}}]});
 await service.suggest(value);assert.deepEqual(JSON.parse(JSON.parse(p.requests[0].body).messages[1].content),value);
 value.paragraph.nearby=Array(8).fill({text:'超出范围'});await assert.rejects(service.suggest(value),{code:'INVALID_CONTEXT'});assert.equal(p.requests.length,1);
});

test('all allowed field boundaries are accepted as inert format data', async t => {
  const format = { fontFamily: '宋体', fontSize: 6, bold: true, italic: false, underline: true, alignment: 'left', lineSpacing: 0.5, spaceBefore: 0, spaceAfter: 144 };
  const p = await provider(t, jsonReply(envelope({ summary: '格式建议', format })));
  const { service } = await fixture(t);
  await service.configure({ endpoint: p.endpoint, model: 'local' });
  assert.deepEqual((await service.suggest(context())).suggestion.format, format);
});

test('invalid model JSON, rewritten text, unknown fields and out-of-range formats never escape validation', async t => {
  const invalid = [
    '```json\n{"format":{"bold":true}}\n```', '{bad-json', [],
    { summary: '改写', format: { bold: true }, text: 'rewritten paragraph' },
    { summary: 'x'.repeat(241), format: { bold: true } }, { summary: 'empty', format: {} },
    { summary: 'bad', format: { fontSize: 5.9 } }, { summary: 'bad', format: { fontSize: 96.1 } },
    { summary: 'bad', format: { lineSpacing: 0.49 } }, { summary: 'bad', format: { lineSpacing: 4.01 } },
    { summary: 'bad', format: { spaceBefore: -1 } }, { summary: 'bad', format: { spaceAfter: 145 } },
    { summary: 'bad', format: { fontFamily: 'x'.repeat(101) } }, { summary: 'bad', format: { fontFamily: 'name\nrule' } },
    { summary: 'bad', format: { bold: 'true' } }, { summary: 'bad', format: { alignment: 'middle' } },
    { summary: 'bad', format: { execute: 'process.exit()' } }, { suggestion: null, text: 'rewrite' },
    { suggestion: { summary: 'nested', format: { bold: true } } },
  ];
  let index = 0;
  const p = await provider(t, (req, res) => jsonReply(envelope(invalid[index++]))(req, res));
  const { service } = await fixture(t);
  await service.configure({ endpoint: p.endpoint, model: 'local' });
  for (let i = 0; i < invalid.length; i++) await assert.rejects(service.suggest(context()), { code: 'INVALID_MODEL_RESPONSE' }, `invalid fixture ${i}`);
});

test('context and standards are bounded before contacting the provider', async t => {
  const p = await provider(t, jsonReply(envelope({ suggestion: null })));
  const { service } = await fixture(t);
  await service.configure({ endpoint: p.endpoint, model: 'local' });
  const invalid = [
    { paragraph: { ...context().paragraph, text: 'x'.repeat(4001) } },
    { standard: { name: 'standard', instructions: 'x'.repeat(6001) } },
    { standard: { name: 'x'.repeat(121), instructions: 'instructions' } },
    { paragraph: { text: 'a', format: {}, runs: Array.from({ length: 129 }, () => ({ text: '', format: {} })) } },
    { paragraph: { text: 'a', format: {}, runs: [{ text: 'outside paragraph', format: {} }] } },
    { paragraph: { ...context().paragraph, format: { color: 'red' } } },
    { paragraph: { ...context().paragraph, extraDocument: 'private' } },
    { standard: { ...context().standard, privateDocument: 'private' } },
  ];
  for (const patch of invalid) await assert.rejects(service.suggest({ ...context(), ...patch }), { code: 'INVALID_CONTEXT' });
  assert.equal(p.requests.length, 0);
});

test('provider errors and responses larger than 64 KiB are reported without body or key', async t => {
  let attempt = 0;
  const p = await provider(t, (_req, res) => {
    if (attempt++ === 0) { res.statusCode = 401; res.end('secret diagnostic private-test-key'); }
    else res.end('x'.repeat(65537));
  });
  const { service } = await fixture(t);
  await service.configure({ endpoint: p.endpoint, model: 'local', apiKey: 'private-test-key' });
  for (const code of ['MODEL_REQUEST_FAILED', 'INVALID_MODEL_RESPONSE']) await assert.rejects(service.suggest(context()), error => {
    assert.equal(error.code, code);
    assert.equal(error.message.includes('private-test-key'), false);
    assert.equal(error.message.includes('diagnostic'), false);
    return true;
  });
});

test('redirects never forward saved authorization to another endpoint', async t => {
  const target = await provider(t, jsonReply(envelope({ suggestion: null })));
  const redirect = await provider(t, (_req, res) => { res.statusCode = 307; res.setHeader('location', `${target.endpoint}/chat/completions`); res.end(); });
  const { service } = await fixture(t);
  await service.configure({ endpoint: redirect.endpoint, model: 'local', apiKey: 'private-test-key' });
  await assert.rejects(service.suggest(context()), { code: 'MODEL_REQUEST_FAILED' });
  assert.equal(target.requests.length, 0);
});

test('a newer request cancels the prior request and its late response cannot become a suggestion', { timeout: 5000 }, async t => {
  let releaseFirst;
  let signalFirst;
  const firstArrived = new Promise(resolve => { signalFirst = resolve; });
  const p = await provider(t, (_req, res, _request, number) => {
    if (number === 1) { releaseFirst = () => res.end(JSON.stringify(envelope({ summary: 'stale', format: { bold: true } }))); signalFirst(); }
    else res.end(JSON.stringify(envelope({ summary: 'current', format: { italic: true } })));
  });
  const { service } = await fixture(t);
  await service.configure({ endpoint: p.endpoint, model: 'local' });
  const first = service.suggest(context()).then(value => ({ value }), error => ({ error }));
  await firstArrived;
  const second = service.suggest(context());
  releaseFirst();
  assert.deepEqual((await second).suggestion, { summary: 'current', format: { italic: true } });
  assert.equal((await first).error?.code, 'MODEL_CANCELLED');
});

test('explicit cancel and configuration changes abort pending provider work', { timeout: 5000 }, async t => {
  let arrived;
  let onArrival;
  const p = await provider(t, () => onArrival());
  const { service } = await fixture(t);
  await service.configure({ endpoint: p.endpoint, model: 'local' });
  for (const cancel of [() => service.cancel(), () => service.configure({ endpoint: p.endpoint, model: 'changed' })]) {
    arrived = new Promise(resolve => { onArrival = resolve; });
    const result = service.suggest(context()).then(value => ({ value }), error => ({ error }));
    await arrived;
    await cancel();
    assert.equal((await result).error?.code, 'MODEL_CANCELLED');
  }
});

test('a stalled actual HTTP response is cancelled at the 30 second deadline', { timeout: 5000 }, async t => {
  let onArrival;
  const arrived = new Promise(resolve => { onArrival = resolve; });
  const p = await provider(t, () => onArrival());
  const { service } = await fixture(t);
  await service.configure({ endpoint: p.endpoint, model: 'local' });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const result = service.suggest(context()).then(value => ({ value }), error => ({ error }));
  await arrived;
  t.mock.timers.tick(29999);
  let settled = false;
  result.then(() => { settled = true; });
  await Promise.resolve();
  assert.equal(settled, false);
  t.mock.timers.tick(1);
  assert.equal((await result).error?.code, 'MODEL_TIMEOUT');
});

test('chunked oversized responses and invalid completion envelopes are rejected locally', async t => {
  let number = 0;
  const p = await provider(t, (_req, res) => {
    if (number++ === 0) { res.write('x'.repeat(40000)); res.end('y'.repeat(30000)); }
    else if (number === 2) res.end('{invalid-json');
    else res.end(JSON.stringify({ choices: [{ finish_reason: 'length', message: { role: 'assistant', content: '{"suggestion":null}' } }] }));
  });
  const { service } = await fixture(t);
  await service.configure({ endpoint: p.endpoint, model: 'local' });
  for (let i = 0; i < 3; i++) await assert.rejects(service.suggest(context()), { code: 'INVALID_MODEL_RESPONSE' });
});

test('current unresolved formats may be empty and omitted without widening the request', async t => {
  const p = await provider(t, jsonReply(envelope({ suggestion: null })));
  const { service } = await fixture(t);
  await service.configure({ endpoint: p.endpoint, model: 'local' });
  assert.deepEqual(await service.suggest({ paragraph: { text: 'a', runs: [{ text: 'a' }] }, standard: context().standard }), { suggestion: null, usage: null });
  assert.deepEqual(JSON.parse(JSON.parse(p.requests[0].body).messages[1].content).paragraph, { text: 'a', format: {}, runs: [{ text: 'a', format: {} }] });
});

test('existing DOCX formatting outside proposal ranges can receive a correction through actual HTTP', async t => {
  const correction = { summary: '按规范调整字号和段落格式', format: { fontSize: 12, lineSpacing: 1.5, spaceBefore: 0, spaceAfter: 0, alignment: 'justify' } };
  let requestNumber = 0;
  const p = await provider(t, (req, res) => jsonReply(envelope(requestNumber++ === 0 ? correction : { summary: '越界建议', format: { fontSize: 120, lineSpacing: 5, spaceBefore: 150, alignment: 'distribute' } }))(req, res));
  const { service } = await fixture(t);
  await service.configure({ endpoint: p.endpoint, model: 'local' });
  const current = { ...context(), paragraph: { text: '现有格式', format: { fontSize: 120, lineSpacing: 5, spaceBefore: 150, spaceAfter: -12, alignment: 'distribute' }, runs: [{ text: '现有格式', format: { fontSize: 5 } }] } };
  assert.deepEqual(await service.suggest(current), { suggestion: correction, usage: null });
  assert.deepEqual(JSON.parse(JSON.parse(p.requests[0].body).messages[1].content), current);
  await assert.rejects(service.suggest(current), { code: 'INVALID_MODEL_RESPONSE' });
});

test('source formatting accepts only bounded finite data without nested objects or extra fields', async t => {
  const p = await provider(t, jsonReply(envelope({ suggestion: null })));
  const { service } = await fixture(t);
  await service.configure({ endpoint: p.endpoint, model: 'local' });
  const invalid = [
    { fontSize: 0 }, { fontSize: -1 }, { fontSize: 1001 }, { fontSize: NaN }, { fontSize: Infinity },
    { lineSpacing: 0 }, { lineSpacing: 101 }, { spaceBefore: -10001 }, { spaceAfter: 10001 },
    { fontFamily: 'x'.repeat(101) }, { alignment: 'x'.repeat(101) }, { alignment: '\nscript' },
    { fontSize: { value: 12 } }, { bold: () => true }, { execute: 'process.exit()' },
  ];
  for (const format of invalid) {
    await assert.rejects(service.suggest({ ...context(), paragraph: { text: 'a', format } }), { code: 'INVALID_CONTEXT' });
    await assert.rejects(service.suggest({ ...context(), paragraph: { text: 'a', runs: [{ text: 'a', format }] } }), { code: 'INVALID_CONTEXT' });
  }
  assert.equal(p.requests.length, 0);
});

test('even a fetch implementation that ignores AbortSignal cannot return an obsolete result', async t => {
  let releaseFirst;
  let started;
  const firstStarted = new Promise(resolve => { started = resolve; });
  let count = 0;
  const f = await fixture(t, { fetchImpl: async () => {
    if (count++ === 0) { started(); return new Promise(resolve => { releaseFirst = () => resolve(new Response(JSON.stringify(envelope({ summary: 'old', format: { bold: true } })))); }); }
    return new Response(JSON.stringify(envelope({ summary: 'new', format: { bold: false } })));
  } });
  await f.service.configure({ endpoint: 'http://127.0.0.1:1234/v1', model: 'local' });
  const first = f.service.suggest(context()).then(value => ({ value }), error => ({ error }));
  await firstStarted;
  const second = f.service.suggest(context());
  releaseFirst();
  assert.deepEqual((await second).suggestion, { summary: 'new', format: { bold: false } });
  assert.equal((await first).error?.code, 'MODEL_CANCELLED');
});

test('four bounded attachment image parts fit the chat transport while plain text remains bounded',async t=>{const sent=[];const f=await fixture(t,{fetchImpl:async(_url,request)=>{sent.push(JSON.parse(request.body));return new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{role:'assistant',content:'ok'}}]}));}});await f.service.configure({endpoint:'http://127.0.0.1:1234/v1',model:'image-model'});const images=Array.from({length:4},()=>({type:'image_url',image_url:{url:'data:image/jpeg;base64,'+'A'.repeat(220000),detail:'high'}}));await f.service.requestChat({messages:[{role:'user',content:[{type:'text',text:'检查这些附件'},...images]}]});assert.equal(sent[0].messages[0].content.length,5);await assert.rejects(f.service.requestChat({messages:[{role:'user',content:'x'.repeat(800000)}]}),{code:'INVALID_CHAT_REQUEST'});});
