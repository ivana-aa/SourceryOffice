const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { createSkillLibrary } = require('../desktop/skill-library.cjs');

async function fixture(t) {
  const parent = path.resolve(__dirname, '../.local/test-skills');
  const dir = path.join(parent, randomUUID());
  await fs.mkdir(dir, { recursive: true });
  t.after(async () => { assert.ok(dir.startsWith(parent + path.sep)); await fs.rm(dir, { recursive: true, force: true }); });
  const codexRoot = path.join(dir, 'codex');
  const managedRoot = path.join(dir, 'managed');
  return { dir, codexRoot, managedRoot, library: () => createSkillLibrary({ codexRoots: [codexRoot], managedRoot }) };
}
async function skill(root, relative, name, description = 'Useful local guidance') {
  const directory = path.join(root, relative);
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(path.join(directory, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\n\nUse this skill.\n`);
  return directory;
}

test('discovers nested Codex and agent skills, keeps namespaces, and selects newest plugin version', async t => {
  assert.equal(typeof createSkillLibrary, 'function');
  const f = await fixture(t);
  await skill(f.codexRoot, '.codex/skills/local', '本地技能', '"中文说明"');
  await skill(f.codexRoot, '.agents/skills/team', 'team');
  await skill(f.codexRoot, 'plugins/cache/vendor/report/1.0.0/skills/render', 'render', 'old version');
  const newest = await skill(f.codexRoot, 'plugins/cache/vendor/report/1.10.0/skills/render', 'render', 'new version');
  await skill(f.codexRoot, 'plugins/cache/other/report/1.10.0/skills/render', 'render', 'distinct namespace');
  const store = f.library();
  const result = await store.list({ limit: 100 });
  assert.equal(result.items.length, 4);
  assert.equal(result.nextCursor, null);
  assert.ok(result.items.every(item => item.source === 'codex' && item.readOnly && item.enabled));
  assert.ok(result.items.some(item => item.name === '本地技能' && item.description === '中文说明'));
  assert.ok(result.items.some(item => item.directory === newest));
  assert.ok(!result.items.some(item => item.description === 'old version'));
  const first = await store.list({ query: 'version', limit: 1 });
  assert.equal(first.items.length, 1);
  assert.equal(first.nextCursor, null);
  const page = await store.list({ limit: 2 });
  assert.equal((await store.list({ limit: 2, cursor: page.nextCursor })).items.length, 2);
});

test('discovers parent and child skills together under both Codex and agent roots without cataloging ordinary resources', async t => {
  const f = await fixture(t);
  for (const owner of ['.codex', '.agents']) {
    const parent = await skill(f.codexRoot, `${owner}/skills/workctl`, 'workctl');
    await skill(parent, 'workctl-operator', 'workctl-operator');
    await fs.mkdir(path.join(parent, 'references'));
    await fs.writeFile(path.join(parent, 'references/help.md'), 'Read this as guidance, never execute.');
    await fs.mkdir(path.join(parent, 'scripts'));
    await fs.writeFile(path.join(parent, 'scripts/check.py'), 'raise Exception("not executable by library")');
  }
  const store = f.library();
  const result = await store.list({ limit: 100 });
  assert.equal(result.items.length, 4);
  assert.deepEqual(result.items.map(item => item.name).sort(), ['workctl', 'workctl', 'workctl-operator', 'workctl-operator']);
  assert.equal(new Set(result.items.map(item => item.id)).size, 4);
  const codexParent = result.items.find(item => item.name === 'workctl' && item.directory.includes(`${path.sep}.codex${path.sep}`));
  const resources = await store.read({ id: codexParent.id });
  assert.ok(resources.resources.includes('references/help.md'));
  assert.ok(resources.resources.includes('workctl-operator/SKILL.md'));
  assert.equal((await store.list()).items.length, 4);
});

test('creates, edits, disables and removes managed skills across restarts without changing Codex originals', async t => {
  const f = await fixture(t);
  const original = await skill(f.codexRoot, 'reference', 'reference');
  const originalText = await fs.readFile(path.join(original, 'SKILL.md'), 'utf8');
  const store = f.library();
  const saved = await store.save({ name: '论文格式', description: '本地说明', content: '正文用宋体。' });
  assert.equal(saved.source, 'sourcery');
  assert.equal(saved.readOnly, false);
  assert.equal(saved.enabled, true);
  assert.match((await store.read({ id: saved.id })).text, /正文用宋体。/);
  const reopened = f.library();
  const changed = await reopened.save({ id: saved.id, name: '论文格式', content: '改用仿宋。', enabled: false });
  assert.equal(changed.enabled, false);
  assert.equal((await f.library().list({ source: 'sourcery' })).items[0].enabled, false);
  const codex = (await store.list({ source: 'codex' })).items[0];
  await assert.rejects(() => store.save({ id: codex.id, name: 'bad', content: 'overwrite' }), /read.only|Codex/i);
  await assert.rejects(() => store.remove({ id: codex.id }), /read.only|Codex/i);
  assert.equal(await fs.readFile(path.join(original, 'SKILL.md'), 'utf8'), originalText);
  assert.equal(await reopened.remove({ id: saved.id }), true);
  assert.equal(await reopened.remove({ id: saved.id }), false);
  assert.deepEqual((await reopened.list({ source: 'sourcery' })).items, []);
});

test('imports a separate copy with bounded Markdown and Python resources that are read but never run', async t => {
  const f = await fixture(t);
  const source = await skill(f.dir, 'chosen-skill', '导入技能', '>\n  多行中文\n  说明');
  await fs.mkdir(path.join(source, 'references'));
  await fs.mkdir(path.join(source, 'scripts'));
  await fs.writeFile(path.join(source, 'references/help.md'), '辅助说明');
  await fs.writeFile(path.join(source, 'scripts/check.py'), 'raise Exception("NEVER EXECUTE")');
  const store = f.library();
  const imported = await store.importDirectory(source);
  assert.equal(imported.description, '多行中文 说明');
  assert.notEqual(imported.directory, source);
  const resource = await store.read({ id: imported.id, resource: 'scripts/check.py' });
  assert.equal(resource.text, 'raise Exception("NEVER EXECUTE")');
  assert.deepEqual(resource.resources, ['SKILL.md', 'references/help.md', 'scripts/check.py']);
  await fs.writeFile(path.join(source, 'references/help.md'), 'source changed');
  assert.equal((await store.read({ id: imported.id, resource: 'references/help.md' })).text, '辅助说明');
  await store.remove({ id: imported.id });
  assert.equal(await fs.readFile(path.join(source, 'SKILL.md'), 'utf8'), '---\nname: 导入技能\ndescription: >\n  多行中文\n  说明\n---\n\nUse this skill.\n');
});

test('rejects traversal, absolute and alternate-stream paths, binary/invalid UTF-8/oversize text and invalid inputs', async t => {
  const f = await fixture(t);
  const directory = await skill(f.codexRoot, 'safe', 'safe');
  await fs.writeFile(path.join(directory, 'binary.md'), Buffer.from([0, 1, 2]));
  await fs.writeFile(path.join(directory, 'invalid.md'), Buffer.from([0xff]));
  await fs.writeFile(path.join(directory, 'large.md'), 'x'.repeat(262145));
  const store = f.library();
  const { id } = (await store.list()).items[0];
  for (const resource of ['../outside.md', '..\\outside.md', '/etc/passwd', 'C:\\secret.md', 'C:secret.md', 'SKILL.md:secret', '\\\\server\\share', './SKILL.md']) {
    await assert.rejects(() => store.read({ id, resource }), /resource|path/i);
  }
  for (const resource of ['binary.md', 'invalid.md', 'large.md']) await assert.rejects(() => store.read({ id, resource }), /text|binary|UTF.8|size|limit/i);
  await assert.rejects(() => store.read({ id: directory }), /ID|identifier|found/i);
  await assert.rejects(() => store.list({ source: 'other' }), /source/i);
  await assert.rejects(() => store.list({ limit: 100000 }), /limit/i);
  await assert.rejects(() => store.list({ cursor: '../../bad' }), /cursor/i);
  await assert.rejects(() => store.save({ name: '../escape', content: 'x' }), /name/i);
  await assert.rejects(() => store.save({ name: 'large', content: 'x'.repeat(262145) }), /content|size|limit/i);
});

test('skips malformed skill manifests and revalidates a catalog ID after its directory changes', async t => {
  const f = await fixture(t);
  const good = await skill(f.codexRoot, 'good', 'good');
  const invalid = await skill(f.codexRoot, 'invalid', 'invalid');
  await fs.writeFile(path.join(invalid, 'SKILL.md'), Buffer.from([0xff]));
  const store = f.library();
  const listed = await store.list();
  assert.equal(listed.items.length, 1);
  await fs.rm(good, { recursive: true });
  await assert.rejects(() => store.read({ id: listed.items[0].id }), /found|missing/i);
});

test('refuses junction escapes and never imports a linked resource tree', async t => {
  const f = await fixture(t);
  const directory = await skill(f.codexRoot, 'safe', 'safe');
  const outside = await skill(f.dir, 'outside', 'outside');
  await fs.writeFile(path.join(outside, 'secret.md'), 'private');
  await fs.symlink(outside, path.join(directory, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  const store = f.library();
  const { id } = (await store.list()).items[0];
  await assert.rejects(() => store.read({ id, resource: 'linked/secret.md' }), /link|escape|path/i);
  await assert.rejects(() => store.importDirectory(directory), /link|escape|path/i);
  await fs.rm(directory, { recursive: true });
  await fs.symlink(outside, directory, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(() => store.read({ id }), /found|link|path/i);
  assert.deepEqual((await store.list()).items, []);
});

test('rejects aggregate resource overflow and leaves no partial managed import', async t => {
  const f = await fixture(t);
  const source = await skill(f.dir, 'large-skill', 'large-skill');
  for (let index = 0; index < 9; index++) await fs.writeFile(path.join(source, `resource-${index}.md`), 'x'.repeat(262000));
  const store = f.library();
  await assert.rejects(() => store.importDirectory(source), /total size limit/i);
  assert.deepEqual((await store.list({ source: 'sourcery' })).items, []);
});

test('rejects configured and canonical root overlap so managed writes cannot modify Codex references', async t => {
  const f = await fixture(t);
  assert.throws(() => createSkillLibrary({ codexRoots: [f.codexRoot], managedRoot: path.join(f.codexRoot, 'nested') }), /separate|overlap/i);
  await fs.mkdir(f.codexRoot, { recursive: true });
  const alias = path.join(f.dir, 'alias-parent');
  await fs.symlink(f.codexRoot, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const store = createSkillLibrary({ codexRoots: [f.codexRoot], managedRoot: path.join(alias, 'managed') });
  await assert.rejects(() => store.save({ name: 'forbidden', content: 'x' }), /separate|overlap/i);
  assert.deepEqual(await fs.readdir(f.codexRoot), []);
});

test('serializes managed mutations across instances and binds pagination cursors to filters', async t => {
  const f = await fixture(t);
  const one = f.library(); const two = f.library();
  const results = await Promise.all([one.save({ name: 'first', content: 'one' }), two.save({ name: 'second', content: 'two' })]);
  assert.equal(new Set(results.map(item => item.id)).size, 2);
  const page = await one.list({ source: 'sourcery', limit: 1 });
  assert.equal((await two.list({ source: 'sourcery', limit: 1, cursor: page.nextCursor })).items[0].name, 'second');
  await assert.rejects(() => one.list({ source: 'codex', limit: 1, cursor: page.nextCursor }), /cursor/i);
});

test('imports binary assets without changing their bytes but exposes only text to readers', async t => {
  const f = await fixture(t);
  const source = await skill(f.dir, 'assets-skill', 'assets');
  await fs.mkdir(path.join(source, 'assets'));
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 0xff]);
  await fs.writeFile(path.join(source, 'assets/example.png'), png);
  await fs.writeFile(path.join(source, 'assets/template.docx'), png);
  const store = f.library();
  const saved = await store.importDirectory(source);
  assert.deepEqual(await fs.readFile(path.join(saved.directory, 'assets/example.png')), png);
  assert.deepEqual((await store.read({ id: saved.id })).resources, ['SKILL.md', 'assets/example.png', 'assets/template.docx']);
  await assert.rejects(() => store.read({ id: saved.id, resource: 'assets/example.png' }), /text|unsupported/i);
  await assert.rejects(() => store.read({ id: saved.id, resource: 'assets/template.docx' }), /text|unsupported/i);
  const oversize = await skill(f.dir, 'oversize-skill', 'oversize');
  await fs.writeFile(path.join(oversize, 'too-large.png'), Buffer.alloc(8388609));
  await assert.rejects(() => store.importDirectory(oversize), /size|limit/i);
  assert.equal((await store.list({ source: 'sourcery' })).items.length, 1);
});
