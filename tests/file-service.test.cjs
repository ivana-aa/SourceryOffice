const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const JSZip = require('jszip');
const { createFileService } = require('../desktop/file-service.cjs');
const { checkDocx } = require('../desktop/docx-check.cjs');
const root = path.resolve(__dirname, '..');
const basicPath = path.join(root, 'public/samples/basic.docx');
const complexPath = path.join(root, 'public/samples/complex.docx');

async function fixture(t) {
  const dir = path.join(root, '.local/test-files', randomUUID());
  await fs.mkdir(dir, { recursive: true });
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const source = path.join(dir, '输入.docx');
  await fs.copyFile(basicPath, source);
  const choices = { open: source, save: path.join(dir, '输出.docx') };
  const service = createFileService({ backupDir: path.join(dir, 'backups'), dialogs: {
    open: async () => choices.open,
    save: async () => choices.save,
  } });
  return { dir, source, choices, service, basic: await fs.readFile(basicPath), edited: await fs.readFile(complexPath) };
}

test('open requires successful activation before replacing the current file session', async t => {
  const f = await fixture(t);
  const initial = await f.service.unsaved('basic.docx');
  const opened = await f.service.chooseOpen();
  assert.equal(f.service.status().token, initial.token);
  assert.deepEqual(Buffer.from(opened.bytes), f.basic);
  const active = await f.service.activate(opened.ticket);
  assert.equal(active.path, f.source);
  assert.notEqual(active.token, initial.token);
  await assert.rejects(() => f.service.activate(opened.ticket), /过期|无效/);
});

test('newer open ticket invalidates the earlier candidate', async t => {
  const f = await fixture(t);
  const first = await f.service.chooseOpen();
  const second = await f.service.chooseOpen();
  await assert.rejects(() => f.service.activate(first.ticket), /过期|无效/);
  assert.equal((await f.service.activate(second.ticket)).path, f.source);
});

test('source changed during editor import cannot become the active file', async t => {
  const f = await fixture(t);
  const previous = await f.service.unsaved('old.docx');
  const candidate = await f.service.chooseOpen();
  await fs.writeFile(f.source, f.edited);
  await assert.rejects(() => f.service.activate(candidate.ticket), /变化|修改/);
  assert.equal(f.service.status().token, previous.token);
});

test('save of an unsaved sample asks for a path and verifies disk bytes', async t => {
  const f = await fixture(t);
  const current = await f.service.unsaved('basic.docx');
  const result = await f.service.save({ token: current.token, bytes: f.edited });
  assert.equal(result.canceled, false);
  assert.equal(result.path, f.choices.save);
  assert.deepEqual(await fs.readFile(result.path), f.edited);
  assert.equal(f.service.status().path, result.path);
  assert.deepEqual(await fs.readFile(f.source), f.basic);
});

test('saving an opened file preserves the previous bytes as an emergency backup', async t => {
  const f = await fixture(t);
  const active = await f.service.activate((await f.service.chooseOpen()).ticket);
  const result = await f.service.save({ token: active.token, bytes: f.edited });
  assert.equal(result.path, f.source);
  assert.deepEqual(await fs.readFile(f.source), f.edited);
  assert.deepEqual(await fs.readFile(result.backupPath), f.basic);
  assert.deepEqual((await fs.readdir(f.dir)).sort(), ['backups', '输入.docx']);
});

test('save rejects an externally modified file without replacing it', async t => {
  const f = await fixture(t);
  const active = await f.service.activate((await f.service.chooseOpen()).ticket);
  await fs.writeFile(f.source, f.edited);
  await assert.rejects(() => f.service.save({ token: active.token, bytes: f.basic }), /其他程序|变化|修改/);
  assert.deepEqual(await fs.readFile(f.source), f.edited);
  assert.equal(f.service.status().token, active.token);
});

test('verification of a clean document detects removal and never recreates it', async t => {
  const f = await fixture(t);
  const active = await f.service.activate((await f.service.chooseOpen()).ticket);
  assert.equal((await f.service.verify({ token: active.token })).path, f.source);
  await fs.unlink(f.source);
  await assert.rejects(() => f.service.verify({ token: active.token }), /修改|移除|变化/);
  await assert.rejects(() => fs.stat(f.source), { code: 'ENOENT' });
});

test('canceling save-as leaves the active path and disk content unchanged', async t => {
  const f = await fixture(t);
  const active = await f.service.activate((await f.service.chooseOpen()).ticket);
  f.choices.save = null;
  assert.equal((await f.service.save({ token: active.token, bytes: f.edited, saveAs: true })).canceled, true);
  assert.equal(f.service.status().path, f.source);
  assert.deepEqual(await fs.readFile(f.source), f.basic);
});

test('failed save-as does not adopt a new path', async t => {
  const f = await fixture(t);
  const active = await f.service.activate((await f.service.chooseOpen()).ticket);
  f.choices.save = path.join(f.dir, 'missing-parent', 'output.docx');
  await assert.rejects(() => f.service.save({ token: active.token, bytes: f.edited, saveAs: true }));
  assert.equal(f.service.status().path, f.source);
  assert.deepEqual(await fs.readFile(f.source), f.basic);
});

test('arbitrary paths and stale tokens cannot write files', async t => {
  const f = await fixture(t);
  const old = await f.service.unsaved('old.docx');
  await f.service.unsaved('new.docx');
  await assert.rejects(() => f.service.save({ token: old.token, bytes: f.edited, path: f.source }), /会话|授权/);
  assert.deepEqual(await fs.readFile(f.source), f.basic);
});

test('corrupt export cannot replace a valid existing document', async t => {
  const f = await fixture(t);
  const active = await f.service.activate((await f.service.chooseOpen()).ticket);
  await assert.rejects(() => f.service.save({ token: active.token, bytes: Buffer.from('bad docx') }), /DOCX|ZIP/);
  assert.deepEqual(await fs.readFile(f.source), f.basic);
});

test('bad or canceled open preserves the existing session', async t => {
  const f = await fixture(t);
  const active = await f.service.unsaved('keep.docx');
  f.choices.open = null;
  assert.equal((await f.service.chooseOpen()).canceled, true);
  assert.equal(f.service.status().token, active.token);
  const bad = path.join(f.dir, 'bad.docx');
  await fs.writeFile(bad, 'not zip');
  f.choices.open = bad;
  await assert.rejects(() => f.service.chooseOpen(), /DOCX|ZIP/);
  assert.equal(f.service.status().token, active.token);
});

test('validator rejects truncated ZIP, wrong content type and malformed body XML', async () => {
  const bytes = await fs.readFile(basicPath);
  await assert.rejects(() => checkDocx(bytes.subarray(0, 100)), /ZIP|DOCX/);
  const zip = await JSZip.loadAsync(bytes);
  const types = await zip.file('[Content_Types].xml').async('string');
  zip.file('[Content_Types].xml', types.replace('wordprocessingml.document.main+xml', 'spreadsheetml.sheet.main+xml'));
  const wrongType = await zip.generateAsync({ type: 'nodebuffer' });
  await assert.rejects(() => checkDocx(wrongType), /正文|DOCX|类型/);
  const broken = await JSZip.loadAsync(bytes);
  broken.file('word/document.xml', '<w:document>unclosed');
  const awaitableBroken = await broken.generateAsync({ type: 'nodebuffer' });
  await assert.rejects(() => checkDocx(awaitableBroken), /XML/);
});
