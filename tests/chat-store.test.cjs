const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
let createChatStore;
try { ({ createChatStore } = require('../desktop/chat-store.cjs')); }
catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; }

const MAX_BYTES = 32 * 1024 * 1024;
const id = number => `00000000-0000-4000-8000-${number.toString(16).padStart(12, '0')}`;
function chat(chatId = 'main', text = '第一条完整消息') {
  return { id: chatId, title: '实验报告', messages: [{ role: 'user', text }, { role: 'assistant', text: '保留原始回答\n第二段' }],
    summary: { text: '仅作为模型上下文摘要', through: 1 },
    usage: { used: 1200, limit: 128000, estimated: true, model: 'gpt-6.1-sol', provider: 'codex' } };
}
const snapshot = (text = '第一条完整消息') => ({ version: 2, documents: { 'D:\\reports\\实验报告.docx': { active: 'main', chats: { main: chat('main', text) } } } });
const firstChat = value => value.documents['D:\\reports\\实验报告.docx'].chats.main;
test('structured quotes and public lifecycle metadata survive disk restart with strict validation',async t=>{
 const {file,store}=await fixture(t),value=snapshot();
 firstChat(value).messages[0]={role:'user',text:'',metadata:{id:'request-1',quotes:[{id:'q1',kind:'document',text:'引用原文',source:{documentId:'doc',name:'论文.docx',revision:4,from:2,to:6}}]}};
 firstChat(value).messages[1].metadata={id:'reply-1',durationMs:61023,status:'stopped',phases:{connecting:1000,processing:59023,tools:1000,compacting:0}};
 await store.save(value);assert.deepEqual(await createChatStore({file}).load(),value);
 for(const metadata of [{durationMs:-1},{privateReasoning:'secret'},{quotes:[{id:'q',kind:'document',text:'x',source:{documentId:'doc',name:'x',revision:1,from:5,to:2}}]}]){
  const invalidValue=structuredClone(value);firstChat(invalidValue).messages[1].metadata=metadata;await assert.rejects(store.save(invalidValue),/Invalid chat/);
 }
 assert.deepEqual(await store.load(),value);
});
async function fixture(t) {
  assert.equal(typeof createChatStore, 'function', 'createChatStore must provide fixed-path local chat persistence');
  const root = path.resolve(__dirname, '../.local/test-chat-store'), dir = path.join(root, randomUUID());
  await fs.mkdir(dir, { recursive: true });
  t.after(async () => {
    assert.ok(path.resolve(dir).startsWith(root + path.sep));
    await fs.rm(dir, { recursive: true, force: true });
  });
  const file = path.join(dir, 'chats-v2.json');
  return { dir, file, store: createChatStore({ file }) };
}

test('fixed local store returns null when absent and preserves every message, independent chat, summary and usage across restart', async t => {
  const { file, store } = await fixture(t);
  assert.equal(await store.load(), null);
  const value = snapshot();
  const messages = Array.from({ length: 420 }, (_, index) => ({ role: index % 2 ? 'assistant' : 'user', text: `第${index}条\n${'完整历史'.repeat(200)}` }));
  firstChat(value).messages = messages;
  firstChat(value).summary.through = 400;
  value.documents['D:\\reports\\实验报告.docx'].chats[id(1)] = { ...chat(id(1)), summary: null, usage: null };
  value.documents['D:\\reports\\实验报告.docx'].active = id(1);
  value.documents['other-document'] = { active: 'main', chats: { main: { ...chat(), usage: { used: 0, limit: 4096, estimated: false, model: 'http-model', provider: 'http' } } } };
  assert.deepEqual(await store.save(value), { ok: true });
  const restarted = createChatStore({ file }), restored = await restarted.load();
  assert.deepEqual(restored, value);
  assert.equal(firstChat(restored).messages.length, 420);
  assert.deepEqual(firstChat(restored).messages[0], messages[0]);
  assert.deepEqual(firstChat(restored).messages.at(-1), messages.at(-1));
  assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), value);
});

test('queued saves capture snapshots at invocation and the latest save survives concurrent callers and store instances', async t => {
  const { file, store } = await fixture(t), second = createChatStore({ file });
  const captured = snapshot('captured before caller mutation');
  const writing = store.save(captured);
  firstChat(captured).messages[0].text = 'mutated after enqueue';
  await writing;
  assert.equal(firstChat(await store.load()).messages[0].text, 'captured before caller mutation');
  await Promise.all(Array.from({ length: 24 }, (_, index) => (index % 2 ? store : second).save(snapshot(`saved ${index}`))));
  assert.deepEqual(await createChatStore({ file }).load(), snapshot('saved 23'));
  assert.deepEqual(await fs.readdir(path.dirname(file)), ['chats-v2.json']);
});

test('schema validation rejects malformed fields and unsafe object keys without replacing valid full history', async t => {
  const { file, store } = await fixture(t), good = snapshot();
  await store.save(good);
  const before = await fs.readFile(file);
  const invalid = [
    value => { value.version = 1; }, value => { value.path = '../outside.json'; },
    value => { value.documents['D:\\reports\\实验报告.docx'].path = 'elsewhere'; },
    value => { value.documents['D:\\reports\\实验报告.docx'].active = id(4); },
    value => { firstChat(value).id = id(3); }, value => { firstChat(value).title = ''; }, value => { firstChat(value).title = 'a'.repeat(161); },
    value => { firstChat(value).messages[0].role = 'system'; }, value => { firstChat(value).messages[0].command = 'save'; },
    value => { firstChat(value).messages[0].text = 'x'.repeat(40001); }, value => { firstChat(value).messages[0].text = 123; },
    value => { firstChat(value).summary.through = -1; }, value => { firstChat(value).summary.through = 3; }, value => { firstChat(value).summary.through = 0.5; },
    value => { firstChat(value).summary.text = 'x'.repeat(16001); }, value => { firstChat(value).summary.action = 'prune'; },
    value => { firstChat(value).usage.used = -1; }, value => { firstChat(value).usage.used = Infinity; },
    value => { firstChat(value).usage.limit = 4095; }, value => { firstChat(value).usage.limit = 2000001; },
    value => { firstChat(value).usage.estimated = 'yes'; }, value => { firstChat(value).usage.model = 123; },
    value => { firstChat(value).usage.provider = 'untrusted'; }, value => { firstChat(value).usage.extra = true; },
    value => { delete firstChat(value).messages; }, value => { delete value.documents['D:\\reports\\实验报告.docx'].active; },
  ];
  for (const [index, mutate] of invalid.entries()) {
    const value = structuredClone(good); mutate(value);
    await assert.rejects(store.save(value), /chat|snapshot|history|schema|invalid/i, `case ${index}`);
    assert.deepEqual(await fs.readFile(file), before, `case ${index}`);
  }
  for (const key of ['__proto__', 'constructor', 'prototype', '', 'x'.repeat(1001)]) {
    const value = snapshot();
    Object.defineProperty(value.documents, key, { enumerable: true, value: value.documents['D:\\reports\\实验报告.docx'] });
    await assert.rejects(store.save(value), /chat|key|invalid/i);
  }
  for (const key of ['__proto__', 'constructor', 'prototype', '../outside']) {
    const value = snapshot(), chats = value.documents['D:\\reports\\实验报告.docx'].chats;
    Object.defineProperty(chats, key, { enumerable: true, value: chat(key) });
    await assert.rejects(store.save(value), /chat|key|invalid/i);
  }
  assert.deepEqual(await store.load(), good);
});

test('document and chat caps reject growth without evicting or pruning existing messages', async t => {
  const { store } = await fixture(t);
  const maxDocuments = { version: 2, documents: Object.fromEntries(Array.from({ length: 256 }, (_, index) => [`doc-${index}`, { active: 'main', chats: { main: chat() } }])) };
  await store.save(maxDocuments);
  const overflowDocuments = structuredClone(maxDocuments);
  overflowDocuments.documents.extra = { active: 'main', chats: { main: chat() } };
  await assert.rejects(store.save(overflowDocuments), /limit|256|bound|invalid/i);
  assert.deepEqual(await store.load(), maxDocuments);
  const maxChats = snapshot(), document = maxChats.documents['D:\\reports\\实验报告.docx'];
  document.chats = Object.fromEntries(Array.from({ length: 256 }, (_, index) => [id(index), chat(id(index))]));
  document.active = id(255);
  await store.save(maxChats);
  document.chats[id(256)] = chat(id(256));
  await assert.rejects(store.save(maxChats), /limit|256|bound|invalid/i);
  assert.equal(Object.keys((await store.load()).documents['D:\\reports\\实验报告.docx'].chats).length, 256);
});

test('byte bounds count UTF-8 bytes and reject oversized saves and reads without truncation', async t => {
  const { file, store } = await fixture(t), good = snapshot();
  await store.save(good);
  const large = snapshot();
  firstChat(large).messages = Array.from({ length: 300 }, () => ({ role: 'user', text: '汉'.repeat(40000) }));
  await assert.rejects(store.save(large), /byte|size|large|limit/i);
  assert.deepEqual(await store.load(), good);
  await fs.writeFile(file, Buffer.alloc(MAX_BYTES + 1, 32));
  await assert.rejects(store.load(), /byte|size|large|limit/i);
  await assert.rejects(store.save(good), /byte|size|large|limit/i);
  assert.equal((await fs.stat(file)).size, MAX_BYTES + 1);
});

test('corrupt JSON, invalid UTF-8 and valid JSON with the wrong schema fail visibly and remain recoverable on disk', async t => {
  const { file, store } = await fixture(t);
  for (const bytes of [Buffer.from('{broken'), Buffer.from([0xff, 0xfe, 0xf0]), Buffer.from('{"version":2,"documents":[],"path":"ignored"}')]) {
    await fs.writeFile(file, bytes);
    await assert.rejects(store.load(), /chat|JSON|UTF|schema|invalid/i);
    await assert.rejects(store.save(snapshot()), /chat|JSON|UTF|schema|invalid/i);
    assert.deepEqual(await fs.readFile(file), bytes);
  }
});

test('symlinked parents, unsafe target files and hard links are rejected before touching another target', async t => {
  const { dir, file, store } = await fixture(t), outside = path.join(dir, 'unrelated');
  await fs.mkdir(outside);
  const sentinel = path.join(outside, 'sentinel.json');
  await fs.writeFile(sentinel, JSON.stringify(snapshot('unrelated sentinel')));
  const linkedParent = path.join(dir, 'linked-parent');
  await fs.symlink(outside, linkedParent, process.platform === 'win32' ? 'junction' : 'dir');
  const linked = createChatStore({ file: path.join(linkedParent, 'chats.json') });
  await assert.rejects(linked.load(), /symlink|symbolic|unsafe/i);
  await assert.rejects(linked.save(snapshot()), /symlink|symbolic|unsafe/i);
  await fs.symlink(outside, file, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(store.load(), /symlink|symbolic|unsafe/i);
  await assert.rejects(store.save(snapshot()), /symlink|symbolic|unsafe/i);
  await fs.unlink(file);
  await fs.link(sentinel, file);
  await assert.rejects(store.load(), /unsafe|link|ordinary/i);
  await assert.rejects(store.save(snapshot()), /unsafe|link|ordinary/i);
  assert.equal(firstChat(JSON.parse(await fs.readFile(sentinel, 'utf8'))).messages[0].text, 'unrelated sentinel');
  assert.deepEqual(await fs.readdir(outside), ['sentinel.json']);
});

test('atomic rename failure retains the prior snapshot, reports the actual error and does not poison later queued saves', async t => {
  const { dir, file, store } = await fixture(t);
  await store.save(snapshot('before failure'));
  const rename = fs.rename, denied = Object.assign(new Error('simulated atomic rename denial'), { code: 'EACCES' });
  fs.rename = async (from, to) => { if (to === file) throw denied; return rename(from, to); };
  try { await assert.rejects(store.save(snapshot('failed save')), error => error === denied); }
  finally { fs.rename = rename; }
  assert.deepEqual(await store.load(), snapshot('before failure'));
  assert.deepEqual(await fs.readdir(dir), ['chats-v2.json']);
  await store.save(snapshot('after recovery'));
  assert.deepEqual(await createChatStore({ file }).load(), snapshot('after recovery'));
});

test('store path is supplied only by main process and cannot be redirected by snapshot fields', async t => {
  await fixture(t);
  for (const file of ['', '../chats.json', 'relative.json', null]) assert.throws(() => createChatStore({ file }), /absolute|path/i);
});
