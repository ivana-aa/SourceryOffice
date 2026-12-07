const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { createMemoryStore } = require('../desktop/memory-store.cjs');

const context = { projectId: 'course-project', sessionId: 'editing-session', documentId: 'D:\\reports\\private-paper.docx' };
const preference = { scope: 'user', kind: 'preference', title: '正文格式', content: '正文使用宋体。', enabled: true };

async function fixture(t) {
  const dir = path.resolve(__dirname, '../.local/test-memory', randomUUID());
  await fs.mkdir(dir, { recursive: true });
  t.after(async () => {
    const expected = path.resolve(__dirname, '../.local/test-memory') + path.sep;
    assert.ok(dir.startsWith(expected));
    await fs.rm(dir, { recursive: true, force: true });
  });
  const root = path.join(dir, 'memory');
  return { dir, root, store: createMemoryStore({ root }) };
}

async function recordPath(root, id) {
  assert.ok((await fs.readdir(root)).includes(`${id}.md`));
  return path.join(root, `${id}.md`);
}

test('CRUD persists a readable editable Markdown record across store restarts', async t => {
  const { root, store } = await fixture(t);
  assert.deepEqual(await store.list(context), []);
  const saved = await store.save({ context, entry: preference });
  assert.match(saved.id, /^[a-f0-9-]{36}$/);
  assert.equal(saved.content, '正文使用宋体。');
  assert.equal(saved.enabled, true);
  const file = await recordPath(root, saved.id);
  const markdown = await fs.readFile(file, 'utf8');
  assert.match(markdown, /正文使用宋体。/);
  assert.ok(!markdown.includes(context.documentId));
  assert.ok(!markdown.includes(context.projectId));
  const index = JSON.parse(await fs.readFile(path.join(root, 'index.json'), 'utf8'));
  assert.equal(index.version, 1);
  await fs.writeFile(file, markdown.replace('正文使用宋体。', '正文使用仿宋。'));
  const reopened = createMemoryStore({ root });
  assert.equal((await reopened.list(context))[0].content, '正文使用仿宋。');
  const updated = await reopened.save({ context, entry: { ...saved, content: '使用小四号。', enabled: false } });
  assert.equal(updated.id, saved.id);
  assert.equal(updated.enabled, false);
  assert.equal((await store.list(context))[0].content, '使用小四号。');
  assert.equal(await store.remove({ context, id: saved.id }), true);
  assert.deepEqual(await reopened.list(context), []);
  await assert.rejects(() => fs.stat(file), { code: 'ENOENT' });
  assert.equal(await store.remove({ context, id: saved.id }), false);
});

test('Markdown edited with Windows line endings and a UTF-8 BOM remains readable', async t => {
  const { root, store } = await fixture(t);
  const saved = await store.save({ context, entry: preference });
  const file = await recordPath(root, saved.id);
  const markdown = await fs.readFile(file, 'utf8');
  await fs.writeFile(file, '\uFEFF' + markdown.replaceAll('\n', '\r\n'));
  assert.equal((await createMemoryStore({ root }).list(context))[0].content, '正文使用宋体。');
  await store.save({ context, entry: { ...saved, content: 'Windows 编辑后仍可保存。' } });
  assert.equal((await store.list(context))[0].content, 'Windows 编辑后仍可保存。');
});

test('invalid UTF-8 memory content is rejected instead of silently replacing bytes', async t => {
  const { root, store } = await fixture(t);
  const saved = await store.save({ context, entry: preference });
  const file = await recordPath(root, saved.id);
  const markdown = await fs.readFile(file);
  await fs.writeFile(file, Buffer.concat([markdown, Buffer.from([0xff])]));
  await assert.rejects(() => store.list(context), /UTF-8|encoding/i);
  await assert.rejects(() => store.clear({ context, scope: 'user' }));
  assert.equal((await fs.readFile(file)).at(-1), 0xff);
});

test('user project and session preferences are isolated by their captured owners', async t => {
  const { store } = await fixture(t);
  const user = await store.save({ context, entry: preference });
  const project = await store.save({ context, entry: { ...preference, scope: 'project' } });
  const session = await store.save({ context, entry: { ...preference, scope: 'session' } });
  assert.equal((await store.list(context)).length, 3);
  const nextSession = { ...context, sessionId: 'new-session' };
  assert.deepEqual((await store.list(nextSession)).map(item => item.id).sort(), [user.id, project.id].sort());
  const otherProject = { ...context, projectId: 'other-project' };
  assert.deepEqual((await store.list(otherProject)).map(item => item.id), [user.id]);
  assert.deepEqual((await store.list({})).map(item => item.id), [user.id]);
  await assert.rejects(() => store.save({ context: otherProject, entry: { ...session, content: 'hijack' } }), /owner|context|scope/i);
  assert.equal(await store.remove({ context: otherProject, id: project.id }), false);
  assert.equal((await store.list(context)).length, 3);
});

test('document standards in every scope apply only to the associated document', async t => {
  const { store } = await fixture(t);
  const entries = [];
  for (const scope of ['user', 'project', 'session']) {
    entries.push(await store.save({ context, entry: { ...preference, scope, kind: 'standard' } }));
  }
  assert.equal((await store.list(context)).length, 3);
  const otherDocument = { ...context, documentId: 'D:\\reports\\other.docx' };
  assert.deepEqual(await store.list(otherDocument), []);
  await assert.rejects(() => store.save({ context: {}, entry: { ...preference, kind: 'standard' } }), /document/i);
  assert.deepEqual(await store.clear({ context: otherDocument, scope: 'user', kind: 'standard' }), { removed: 0 });
  assert.equal(await store.remove({ context: otherDocument, id: entries[0].id }), false);
});

test('clear removes only the requested applicable scope and kind and leaves unrelated files', async t => {
  const { root, store } = await fixture(t);
  const user = await store.save({ context, entry: preference });
  const project = await store.save({ context, entry: { ...preference, scope: 'project' } });
  await store.save({ context, entry: { ...preference, scope: 'project', kind: 'standard' } });
  const other = { ...context, documentId: 'other-doc' };
  const otherStandard = await store.save({ context: other, entry: { ...preference, scope: 'project', kind: 'standard' } });
  const unrelated = path.join(root, 'personal-notes.md');
  await fs.writeFile(unrelated, 'Leave this file alone.');
  assert.deepEqual(await store.clear({ context, scope: 'project', kind: 'standard' }), { removed: 1 });
  assert.deepEqual((await store.list(context)).map(item => item.id).sort(), [user.id, project.id].sort());
  assert.ok((await store.list(other)).some(item => item.id === otherStandard.id));
  assert.deepEqual(await store.clear({ context, scope: 'project' }), { removed: 1 });
  assert.equal(await fs.readFile(unrelated, 'utf8'), 'Leave this file alone.');
});

test('captured request objects cannot be changed while asynchronous writes are queued', async t => {
  const { store } = await fixture(t);
  const owner = { ...context };
  const entry = { ...preference, scope: 'project' };
  const pending = store.save({ context: owner, entry });
  owner.projectId = 'wrong-project';
  entry.content = 'wrong-content';
  await pending;
  assert.equal((await store.list(context))[0].content, '正文使用宋体。');
  assert.deepEqual(await store.list(owner), []);
});

test('invalid IDs contexts entries and scope changes cannot write arbitrary paths', async t => {
  const { root, dir, store } = await fixture(t);
  const sentinel = path.join(dir, 'sentinel.md');
  await fs.writeFile(sentinel, 'keep');
  const invalidEntries = [
    { ...preference, id: '../sentinel' }, { ...preference, id: sentinel },
    { ...preference, scope: 'all' }, { ...preference, kind: 'command' },
    { ...preference, title: '' }, { ...preference, content: 'x'.repeat(16001) },
    { ...preference, enabled: 'true' }, { ...preference, path: sentinel },
    { ...preference, styleId: 'x'.repeat(81) }, { ...preference, content: '\u0000' },
  ];
  for (const entry of invalidEntries) await assert.rejects(() => store.save({ context, entry }));
  await assert.rejects(() => store.save({ context: {}, entry: { ...preference, scope: 'project' } }));
  await assert.rejects(() => store.save({ context: { ...context, documentId: 'x'.repeat(1201) }, entry: preference }));
  await assert.rejects(() => store.remove({ context, id: '../sentinel' }));
  await assert.rejects(() => store.clear({ context, scope: '../' }));
  await assert.rejects(() => store.clear({ context, scope: 'user', kind: 'all' }));
  assert.equal(await fs.readFile(sentinel, 'utf8'), 'keep');
  assert.deepEqual(await store.list(context), []);
  assert.deepEqual((await fs.readdir(root)).filter(name => name.endsWith('.md')), []);
});

test('absolute and long context identifiers are hashed rather than interpreted as filenames', async t => {
  const { root, store } = await fixture(t);
  const long = { ...context, projectId: 'P'.repeat(1200), documentId: 'D:\\private\\' + 'x'.repeat(1100) + '.docx' };
  await store.save({ context: long, entry: { ...preference, scope: 'project', kind: 'standard' } });
  assert.equal((await store.list(long)).length, 1);
  for (const filename of await fs.readdir(root)) {
    const text = await fs.readFile(path.join(root, filename), 'utf8');
    assert.ok(!text.includes('P'.repeat(1200)));
    assert.ok(!text.includes('D:\\\\private'));
  }
});

test('format observations validate paragraph values and retain no filled field values', async t => {
  const { root, store } = await fixture(t);
  const fields = { kind: 'fields', intent: { rows: [{ fields: [{ label: '姓名', value: 'Private Person', text: 'secret', startTwips: 0, endTwips: 2400, labelAlignment: 'distribute' }] }] } };
  const saved = await store.save({ context, entry: { ...preference, content: '', format: fields, styleId: 'Normal' } });
  assert.deepEqual(saved.format, { kind: 'fields', rows: [{ fields: [{ label: '姓名', startTwips: 0, endTwips: 2400, labelAlignment: 'distribute' }] }] });
  const disk = await fs.readFile(await recordPath(root, saved.id), 'utf8');
  assert.ok(!disk.includes('Private Person'));
  assert.ok(!disk.includes('secret'));
  const reopened = createMemoryStore({ root });
  assert.deepEqual((await reopened.list(context))[0].format, saved.format);
  const valid = await store.save({ context, entry: { ...preference, format: { fontFamily: '宋体', fontSize: 12, alignment: 'justify', lineSpacing: 1.5, bold: false } } });
  assert.equal(valid.format.fontSize, 12);
  for (const format of [{ fontSize: 200 }, { fontFamily: '<script>' }, { text: 'Do a write' }, { lineSpacing: NaN }, { kind: 'fields', rows: [] }, { kind: 'fields', rows: Array(17).fill({ fields: [] }) }, { kind: 'fields', rows: [{ fields: [{ label: '姓名', startTwips: 200, endTwips: 100, labelAlignment: 'left' }] }] }]) {
    await assert.rejects(() => store.save({ context, entry: { ...preference, format } }));
  }
});

test('malformed index or Markdown is rejected without deleting unrelated data', async t => {
  const { root, store } = await fixture(t);
  const saved = await store.save({ context, entry: preference });
  const file = await recordPath(root, saved.id);
  const original = await fs.readFile(file, 'utf8');
  await fs.writeFile(file, 'broken front matter');
  await assert.rejects(() => store.list(context), /memory|record|markdown/i);
  await assert.rejects(() => store.clear({ context, scope: 'user' }));
  assert.equal(await fs.readFile(file, 'utf8'), 'broken front matter');
  await fs.writeFile(file, original);
  await fs.writeFile(path.join(root, 'index.json'), JSON.stringify({ version: 1, ids: ['../sentinel'] }));
  await assert.rejects(() => store.remove({ context, id: saved.id }));
  assert.equal(await fs.readFile(file, 'utf8'), original);
  await fs.writeFile(path.join(root, 'index.json'), 'x'.repeat(524289));
  await assert.rejects(() => store.list(context), /large|limit|bound/i);
});

test('a manually removed record is omitted and never recreated by listing', async t => {
  const { root, store } = await fixture(t);
  const saved = await store.save({ context, entry: preference });
  const file = await recordPath(root, saved.id);
  await fs.unlink(file);
  assert.deepEqual(await store.list(context), []);
  await assert.rejects(() => fs.stat(file), { code: 'ENOENT' });
});

test('queued concurrent writes leave every record in a valid restartable index', async t => {
  const { root, store } = await fixture(t);
  const second = createMemoryStore({ root });
  const entries = await Promise.all(Array.from({ length: 12 }, (_, i) => (i % 2 ? store : second).save({ context, entry: { ...preference, title: `Preference ${i}` } })));
  const reopened = createMemoryStore({ root });
  assert.deepEqual((await reopened.list(context)).map(item => item.id).sort(), entries.map(item => item.id).sort());
  assert.deepEqual((await fs.readdir(root)).filter(name => name.endsWith('.tmp')), []);
});

test('symlinked roots and indexed files are refused without touching their targets', async t => {
  const { dir, root, store } = await fixture(t);
  const saved = await store.save({ context, entry: preference });
  const target = path.join(dir, 'unrelated');
  await fs.mkdir(target);
  await fs.writeFile(path.join(target, 'keep.md'), 'keep');
  const link = path.join(dir, 'linked-root');
  await fs.symlink(target, link, process.platform === 'win32' ? 'junction' : 'dir');
  const linked = createMemoryStore({ root: link });
  await assert.rejects(() => linked.list(context), /symbolic|symlink/i);
  await assert.rejects(() => linked.clear({ context, scope: 'user' }), /symbolic|symlink/i);
  assert.equal(await fs.readFile(path.join(target, 'keep.md'), 'utf8'), 'keep');
  const file = await recordPath(root, saved.id);
  await fs.unlink(file);
  await fs.symlink(target, file, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(() => store.list(context), /symbolic|symlink/i);
  await assert.rejects(() => store.clear({ context, scope: 'user' }), /symbolic|symlink/i);
  assert.equal(await fs.readFile(path.join(target, 'keep.md'), 'utf8'), 'keep');
});

test('failed atomic writes retain the original filesystem error and remove only their own orphan record', async t => {
  const { root, store } = await fixture(t);
  await store.list(context);
  await fs.writeFile(path.join(root, 'unrelated.md'), 'keep');
  const original = Object.assign(new Error('simulated disk write error'), { code: 'EIO' });
  const rename = fs.rename;
  fs.rename = async (from, to) => {
    if (to === path.join(root, 'index.json')) throw original;
    return rename(from, to);
  };
  try { await assert.rejects(() => store.save({ context, entry: preference }), error => error === original); }
  finally { fs.rename = rename; }
  assert.equal(await fs.readFile(path.join(root, 'unrelated.md'), 'utf8'), 'keep');
  assert.deepEqual((await fs.readdir(root)).filter(name => name !== 'unrelated.md'), []);
  assert.deepEqual(await store.list(context), []);
});

test('a cleanup failure cannot mask the original atomic write error', async t => {
  const { root, store } = await fixture(t);
  const original = Object.assign(new Error('simulated disk write error'), { code: 'EIO' });
  const rename = fs.rename, unlink = fs.unlink;
  fs.rename = async (from, to) => {
    if (to === path.join(root, 'index.json')) throw original;
    return rename(from, to);
  };
  fs.unlink = async file => {
    if (file.endsWith('.tmp')) throw Object.assign(new Error('cleanup denied'), { code: 'EACCES' });
    return unlink(file);
  };
  try { await assert.rejects(() => store.save({ context, entry: preference }), error => error === original); }
  finally { fs.rename = rename; fs.unlink = unlink; }
  assert.deepEqual((await fs.readdir(root)).filter(name => name.endsWith('.md')), []);
});

test('a failed record unlink restores the prior visible memory and retains the actual error', async t => {
  const { root, store } = await fixture(t);
  const first = await store.save({ context, entry: preference });
  const second = await store.save({ context, entry: { ...preference, title: 'Second' } });
  const failedFile = await recordPath(root, second.id);
  const original = Object.assign(new Error('record deletion denied'), { code: 'EACCES' });
  const unlink = fs.unlink;
  fs.unlink = async file => {
    if (file === failedFile) throw original;
    return unlink(file);
  };
  try { await assert.rejects(() => store.clear({ context, scope: 'user' }), error => error === original); }
  finally { fs.unlink = unlink; }
  assert.deepEqual((await store.list(context)).map(item => item.id).sort(), [first.id, second.id].sort());
  assert.equal((await fs.readdir(root)).filter(name => name.endsWith('.md')).length, 2);
});

test('a file-handle cleanup failure cannot replace an earlier write error', async t => {
  const { store } = await fixture(t);
  const original = Object.assign(new Error('write failed'), { code: 'EIO' });
  const open = fs.open;
  fs.open = async (file, ...args) => {
    const handle = await open(file, ...args);
    if (!file.endsWith('.tmp')) return handle;
    return {
      writeFile: async () => { throw original; },
      sync: () => handle.sync(),
      close: async () => { await handle.close(); throw Object.assign(new Error('close failed'), { code: 'EACCES' }); },
    };
  };
  try { await assert.rejects(() => store.save({ context, entry: preference }), error => error === original); }
  finally { fs.open = open; }
});

test('the entry cap refuses growth without evicting existing memory', async t => {
  const { root, store } = await fixture(t);
  const first = await store.save({ context, entry: preference });
  const template = await fs.readFile(await recordPath(root, first.id), 'utf8');
  const ids = [first.id];
  for (let i = 1; i < 256; i++) {
    const id = randomUUID();
    ids.push(id);
    await fs.writeFile(path.join(root, `${id}.md`), template.replace(first.id, id));
  }
  await fs.writeFile(path.join(root, 'index.json'), JSON.stringify({ version: 1, ids }));
  assert.equal((await store.list(context)).length, 256);
  await assert.rejects(() => store.save({ context, entry: preference }), /limit/i);
  assert.equal((await store.list(context)).length, 256);
  assert.equal((await fs.readdir(root)).filter(name => name.endsWith('.md')).length, 256);
  await store.remove({ context, id: first.id });
  await store.save({ context, entry: preference });
  assert.equal((await store.list(context)).length, 256);
});

test('oversized Markdown and overfull or duplicate indexes fail without modifying records', async t => {
  const { root, store } = await fixture(t);
  const saved = await store.save({ context, entry: preference });
  const file = await recordPath(root, saved.id), indexFile = path.join(root, 'index.json');
  const original = await fs.readFile(file);
  const index = await fs.readFile(indexFile);
  await fs.writeFile(file, 'x'.repeat(65537));
  await assert.rejects(() => store.clear({ context, scope: 'user' }), /limit/i);
  assert.equal((await fs.stat(file)).size, 65537);
  await fs.writeFile(file, original);
  for (const ids of [[saved.id, saved.id], Array.from({ length: 257 }, () => randomUUID())]) {
    await fs.writeFile(indexFile, JSON.stringify({ version: 1, ids }));
    await assert.rejects(() => store.list(context), /index|limit/i);
    assert.deepEqual(await fs.readFile(file), original);
  }
  await fs.writeFile(indexFile, index);
  assert.equal((await store.list(context)).length, 1);
});

test('indexed metadata cannot introduce unknown fields or executable format values', async t => {
  const { root, store } = await fixture(t);
  const saved = await store.save({ context, entry: preference });
  const file = await recordPath(root, saved.id);
  const original = await fs.readFile(file, 'utf8');
  for (const [find, replacement] of [
    ['"version": 1', '"version": 1, "path": "../outside.md"'],
    ['"enabled": true', '"enabled": true, "format": {"command": "delete"}'],
    ['"owner": {}', '"owner": {"projectId": "../outside"}'],
  ]) {
    assert.notEqual(original.replace(find, replacement), original);
    await fs.writeFile(file, original.replace(find, replacement));
    await assert.rejects(() => store.list(context));
    await assert.rejects(() => store.clear({ context, scope: 'user' }));
  }
  await fs.writeFile(file, original);
  assert.equal((await store.list(context)).length, 1);
});

test('a symlinked index and an ancestor junction are refused before any memory write', async t => {
  const { dir, root, store } = await fixture(t);
  await store.list(context);
  const target = path.join(dir, 'unrelated');
  await fs.mkdir(target);
  await fs.writeFile(path.join(target, 'keep'), 'keep');
  await fs.symlink(target, path.join(root, 'index.json'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(() => store.save({ context, entry: preference }), /symbolic|symlink/i);
  const ancestor = path.join(dir, 'linked-ancestor');
  await fs.symlink(target, ancestor, process.platform === 'win32' ? 'junction' : 'dir');
  const linked = createMemoryStore({ root: path.join(ancestor, 'child') });
  await assert.rejects(() => linked.save({ context, entry: preference }), /symbolic|symlink/i);
  assert.deepEqual(await fs.readdir(target), ['keep']);
  assert.deepEqual((await fs.readdir(root)).filter(name => name.endsWith('.md') || name.endsWith('.tmp')), []);
});
