const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { randomUUID } = require('node:crypto');
const { createExternalOpenQueue } = require('../desktop/external-open.cjs');
const { createWorkspaceFiles } = require('../desktop/workspace-files.cjs');
let drop; try { drop = require('../desktop/file-drop.cjs'); } catch { drop = {}; }
const root = path.resolve(__dirname, '..');

function receiver(queue, notify = () => {}) {
  assert.equal(typeof drop.createFileDropReceiver, 'function');
  return drop.createFileDropReceiver({ queue, notify });
}

test('dropped paths enter the existing queue without reading or activating the current document', async () => {
  const opened = [], commands = [];
  const queue = createExternalOpenQueue({ openPath: async file => { opened.push(file); return { ticket: file }; } });
  const receive = receiver(queue, () => commands.push('external-open'));
  const a = path.join(root, 'a.docx'), b = path.join(root, 'b.DOCX');
  const result = receive({ paths: [a, a, b], skipped: 1, unavailable: 1, overflow: 0 });
  assert.equal(result.queued, 2); assert.equal(result.pending, 2); assert.equal(result.skipped, 1); assert.equal(result.unavailable, 1);
  assert.equal(result.notQueued, 1); assert.deepEqual(opened, []); assert.deepEqual(commands, ['external-open']);
  assert.deepEqual(await queue.next(), { ticket: a }); assert.deepEqual(await queue.next(), { ticket: b });
});

test('drop receiver rejects malformed, relative and non-DOCX path batches without granting any queue entry', () => {
  const queue = createExternalOpenQueue({ openPath: async () => ({}) }), receive = receiver(queue);
  for (const input of [null, [], { paths: ['relative.docx'] }, { paths: [path.join(root, 'image.png')] },
    { paths: ['https://example.test/a.docx'] }, { paths: [path.join(root, 'bad\u0000.docx')] },
    { paths: Array.from({ length: 17 }, (_, i) => path.join(root, `${i}.docx`)) },
    { paths: [path.join(root, 'a.docx')], skipped: -1 }]) {
    assert.throws(() => receive(input), /拖入|DOCX|路径|参数|16/); assert.equal(queue.size, 0);
  }
});

test('drop batch reports a full queue and never overwrites or drains older requests', async () => {
  const queue = createExternalOpenQueue({ openPath: async file => ({ ticket: file }) });
  const receive = receiver(queue);
  queue.add(Array.from({ length: 16 }, (_, i) => path.join(root, `old-${i}.docx`)));
  const result = receive({ paths: [path.join(root, 'new.docx')], skipped: 0, unavailable: 0, overflow: 2 });
  assert.equal(result.queued, 0); assert.equal(result.pending, 16); assert.equal(result.notQueued, 1); assert.equal(result.overflow, 2);
  assert.deepEqual(await queue.next(), { ticket: path.join(root, 'old-0.docx') });
});

test('a drop arriving during an in-flight open waits in the queue without consuming the current ticket', async () => {
  let finish; const original = path.join(root, 'original.docx'), later = path.join(root, 'later.docx');
  const queue = createExternalOpenQueue({ openPath: file => file === original ? new Promise(resolve => { finish = () => resolve({ ticket: original }); }) : Promise.resolve({ ticket: file }) });
  queue.add([original]); const current = queue.next();
  const result = receiver(queue)({ paths: [later] }); assert.equal(result.queued, 1); assert.equal(result.pending, 1);
  await assert.rejects(queue.next(), /正在/); finish(); assert.deepEqual(await current, { ticket: original });
  assert.deepEqual(await queue.next(), { ticket: later });
});

test('dropped DOCX uses the ZIP and activation checks while invalid input preserves existing saved and unsaved identities', async t => {
  const dir = path.join(root, '.local/drop-tests', randomUUID()); await fs.mkdir(dir, { recursive: true });
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const good = path.join(dir, 'good.docx'), bad = path.join(dir, 'bad.docx');
  const bytes = await fs.readFile(path.join(root, 'public/samples/basic.docx'));
  await fs.writeFile(good, bytes); await fs.writeFile(bad, 'not a zip');
  const files = createWorkspaceFiles({ dialogs: { open: async () => good, save: async () => null }, backupDir: path.join(dir, 'backups') });
  const original = await files.activate((await files.chooseOpen()).ticket), unsaved = await files.unsaved('work.docx');
  const queue = createExternalOpenQueue({ openPath: file => files.openPath(file) }), receive = receiver(queue);
  receive({ paths: [bad, good] });
  await assert.rejects(queue.next(), /ZIP|DOCX|文件/);
  assert.equal((await files.verify({ token: original.token })).unchanged, true);
  const candidate = await queue.next(); assert.deepEqual(Buffer.from(candidate.bytes), bytes);
  const again = await files.activate(candidate.ticket); assert.equal(again.token, original.token); assert.equal(again.existing, true);
  assert.equal((await files.save({ token: unsaved.token, bytes })).canceled, true);
  assert.deepEqual(await fs.readFile(good), bytes);
});

async function preloadFixture({ mainFrame = true, receive } = {}) {
  const listeners = new Map(), calls = [], resolvedFiles = [], ipc = new EventEmitter(); let exposed;
  ipc.invoke = async (channel, payload) => { calls.push({ channel, payload }); return receive ? receive(payload) : { queued: payload.paths.length, pending: payload.paths.length, skipped: payload.skipped, unavailable: payload.unavailable, overflow: payload.overflow, notQueued: 0 }; };
  ipc.send = () => {};
  const window = { addEventListener(type, callback, capture) { if (!listeners.has(type)) listeners.set(type, []); listeners.get(type).push({ callback, capture }); } };
  vm.runInNewContext(await fs.readFile(path.join(root, 'desktop/preload.cjs'), 'utf8'), {
    process: { isMainFrame: mainFrame }, window,
    require(name) { assert.equal(name, 'electron'); return { ipcRenderer: ipc, contextBridge: { exposeInMainWorld(_name, api) { exposed = api; } }, webUtils: { getPathForFile(file) { resolvedFiles.push(file); if (file.nativePath instanceof Error) throw file.nativePath; return file.nativePath ?? ''; } } }; },
  });
  async function event(type, files = [], extra = {}) {
    const value = { isTrusted: true, dataTransfer: { files, types: files.length ? ['Files'] : [], items: files.map(file => ({ kind: 'file', type: file.type ?? '' })) }, prevented: false, stopped: false,
      preventDefault() { this.prevented = true; }, stopImmediatePropagation() { this.stopped = true; }, ...extra };
    for (const item of listeners.get(type) ?? []) item.callback(value);
    await new Promise(resolve => setImmediate(resolve)); return value;
  }
  return { get api() { return exposed; }, event, calls, resolvedFiles, listeners };
}

test('trusted DOCX drop is canceled in capture before editor insertion and resolves only native File paths', async () => {
  const f = await preloadFixture(), reports = [];
  assert.equal(typeof f.api.onFileDrop, 'function'); const unsubscribe = f.api.onFileDrop(value => reports.push(value));
  const docx = { name: '中文.DOCX', nativePath: path.join(root, '中文.DOCX'), path: path.join(root, 'forged.docx') };
  const image = { name: 'photo.png', nativePath: path.join(root, 'photo.png') };
  const event = await f.event('drop', [docx, image]);
  assert.equal(event.prevented, true); assert.equal(event.stopped, true);
  assert.equal(f.listeners.get('drop')[0].capture, true); assert.deepEqual(f.resolvedFiles, [docx]);
  assert.equal(f.calls.length, 1); assert.equal(f.calls[0].channel, 'office:drop-docx');
  assert.deepEqual(Array.from(f.calls[0].payload.paths), [docx.nativePath]); assert.equal(f.calls[0].payload.skipped, 1);
  assert.equal(reports[0].queued, 1); assert.equal(reports[0].skipped, 1);
  unsubscribe(); await f.event('drop', [docx]); assert.equal(reports.length, 1);
  assert.equal(f.api.dropFiles, undefined); assert.equal(f.api.getPathForFile, undefined);
});

test('dropping DOCX and images over chat attaches them before the global document-open route',async()=>{
 const f=await preloadFixture({receive:value=>({scope:value.scope,batchId:value.batchId,attachments:value.paths.map((file,index)=>({id:`attachment-${index}`,name:path.basename(file),kind:index?'image':'text'})),errors:[]})}),reports=[],opens=[];
 assert.equal(typeof f.api.onChatAttachments,'function');f.api.onChatAttachments(value=>reports.push(value));f.api.onFileDrop(value=>opens.push(value));
 const target={dataset:{chatAttachmentScope:'A:main'},closest(){return this;}},files=[{name:'ref.docx',nativePath:path.join(root,'ref.docx')},{name:'photo.png',nativePath:path.join(root,'photo.png')}];const event=await f.event('drop',files,{target});
 assert.equal(event.prevented,true);assert.equal(event.stopped,true);assert.equal(f.calls.length,1);assert.equal(f.calls[0].channel,'office:chat-attachment-drop');assert.deepEqual(Array.from(f.calls[0].payload.paths),files.map(file=>file.nativePath));assert.deepEqual(opens,[]);assert.equal(reports.at(-1).attachments.length,2);assert.equal(reports.at(-1).scope,'A:main');assert.equal(f.api.attachPaths,undefined);
});

test('synthetic drops, internal drags and external image/text drops retain native behavior', async () => {
  const f = await preloadFixture(); const docx = { name: 'a.docx', nativePath: path.join(root, 'a.docx') };
  for (const event of [await f.event('drop', [docx], { isTrusted: false }), await f.event('drop', [{ name: 'a.png' }]),
    await f.event('drop', [], { dataTransfer: { files: [], types: ['text/plain'] } })]) {
    assert.equal(event.prevented, false); assert.equal(event.stopped, false);
  }
  await f.event('dragstart'); const internal = await f.event('drop', [docx]);
  assert.equal(internal.prevented, false); assert.equal(internal.stopped, false); assert.equal(f.calls.length, 0); assert.equal(f.resolvedFiles.length, 0);
  await f.event('dragend'); const external = await f.event('drop', [docx]); assert.equal(external.prevented, true); assert.equal(f.calls.length, 1);
});

test('missing native path never falls back to File.path, and queue errors become subscriber reports', async () => {
  const f = await preloadFixture({ receive() { throw new Error('queue rejected'); } }), reports = [];
  assert.equal(typeof f.api.onFileDrop, 'function'); f.api.onFileDrop(value => reports.push(value));
  await f.event('drop', [{ name: 'generated.docx', path: path.join(root, 'forged.docx') }]);
  assert.equal(f.calls.length, 0); assert.equal(reports[0].unavailable, 1);
  await f.event('drop', [{ name: 'native.docx', nativePath: path.join(root, 'native.docx') }]);
  assert.match(reports[1].error, /queue rejected/);
  const draft = await preloadFixture({ mainFrame: false }); assert.equal(draft.api, undefined); assert.equal(draft.listeners.size, 0);
});

test('native drop bounds path extraction and makes excess DOCX files visible in the report', async () => {
  const f = await preloadFixture(), reports = []; f.api.onFileDrop(value => reports.push(value));
  await f.event('dragstart', [], { isTrusted: false });
  const files = Array.from({ length: 19 }, (_, i) => ({ name: `${i}.docx`, nativePath: path.join(root, `${i}.docx`) }));
  const event = await f.event('drop', files); assert.equal(event.prevented, true); assert.equal(f.resolvedFiles.length, 16);
  assert.equal(f.calls[0].payload.paths.length, 16); assert.equal(reports[0].overflow, 3);
});
