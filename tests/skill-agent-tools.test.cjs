const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { createSkillLibrary } = require('../desktop/skill-library.cjs');
const { createSkillAgentTools } = require('../desktop/skill-agent-tools.cjs');
async function fixture(t) {
  const parent = path.resolve(__dirname, '../.local/test-skill-tools'), dir = path.join(parent, randomUUID());
  const library = createSkillLibrary({ managedRoot: path.join(dir, 'managed'), codexRoots: [path.join(dir, 'codex')] });
  t.after(async () => { assert.ok(dir.startsWith(parent + path.sep)); await fs.rm(dir, { recursive: true, force: true }); });
  return { dir, library, tool: createSkillAgentTools({ library }) };
}
test('lists enabled skills with source filters and pagination that does not expose or count disabled entries', async t => {
  assert.equal(typeof createSkillAgentTools, 'function');
  const { library, tool, dir } = await fixture(t);
  await library.save({ name: 'A disabled', content: 'secret disabled', enabled: false });
  const b = await library.save({ name: 'B enabled', content: 'B' });
  const c = await library.save({ name: 'C enabled', content: 'C' });
  const first = await tool('so_list_skills', { source: 'sourcery', limit: 1 });
  assert.deepEqual(first.items.map(value => value.id), [b.id]);
  assert.equal(first.items[0].directory, b.directory);
  const second = await tool('so_list_skills', { source: 'sourcery', limit: 1, cursor: first.nextCursor });
  assert.deepEqual(second.items.map(value => value.id), [c.id]); assert.equal(second.nextCursor, null);
  await assert.rejects(() => tool('so_list_skills', { query: 'other', cursor: first.nextCursor }), /cursor/i);
  const directory = path.join(dir, 'codex', 'existing'); await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(path.join(directory, 'SKILL.md'), '---\nname: Existing\ndescription: reference\n---\ntext');
  assert.equal((await tool('so_list_skills', { source: 'codex' })).items[0].source, 'codex');
});
test('reads bounded chunks and text resources, then refuses freshly disabled or deleted skills', async t => {
  const { library, tool } = await fixture(t);
  const saved = await library.save({ name: 'chunked', content: 'abcdefghijklmnop' });
  await fs.mkdir(path.join(saved.directory, 'references'));
  await fs.writeFile(path.join(saved.directory, 'references/example.py'), 'print("never executed")');
  const whole = await library.read({ id: saved.id });
  const first = await tool('so_read_skill', { id: saved.id, limit: 5 });
  assert.equal(first.text, whole.text.slice(0, 5)); assert.equal(first.nextOffset, 5); assert.equal(first.total, whole.text.length);
  const last = await tool('so_read_skill', { id: saved.id, offset: whole.text.length - 3, limit: 5 });
  assert.equal(last.text, whole.text.slice(-3)); assert.equal(last.nextOffset, null);
  const resource = await tool('so_read_skill', { id: saved.id, resource: 'references/example.py' });
  assert.equal(resource.text, 'print("never executed")'); assert.ok(resource.resources.includes('references/example.py'));
  await library.save({ id: saved.id, name: saved.name, content: 'now disabled', enabled: false });
  await assert.rejects(() => tool('so_read_skill', { id: saved.id }), /enabled|disabled|found/i);
  await library.remove({ id: saved.id });
  await assert.rejects(() => tool('so_read_skill', { id: saved.id }), /found/i);
});
test('rejects unknown tools, writes, malformed cursors, traversal and out-of-range inputs before reading', async t => {
  const { library, tool } = await fixture(t);
  const saved = await library.save({ name: 'safe', content: 'safe' });
  for (const args of [{ limit: 31 }, { limit: 0 }, { query: 'x'.repeat(201) }, { source: 'all' }, { cursor: '../../bad' }, { path: 'C:/secret' }]) await assert.rejects(() => tool('so_list_skills', args), /invalid|limit|query|source|cursor|options/i);
  for (const args of [{ offset: -1 }, { offset: 1.5 }, { limit: 24001 }, { limit: 0 }, { resource: '../secret' }, { resource: 'C:\\secret' }, { resource: '/etc/passwd' }, { resource: 'SKILL.md:stream' }, { content: 'write' }]) await assert.rejects(() => tool('so_read_skill', { id: saved.id, ...args }), /invalid|offset|limit|resource|options/i);
  await assert.rejects(() => tool('so_save_skill', { id: saved.id }), /unknown|unsupported/i);
  await assert.rejects(() => tool('so_read_skill', { id: saved.directory }), /ID|identifier/i);
});
test('caps resource metadata and rechecks enablement after an in-flight read', async () => {
  const entry = { id: `codex:${'a'.repeat(64)}`, name: 'fixture', source: 'codex', directory: 'D:/registered/fixture', description: '', enabled: true };
  let enabled = true;
  const tool = createSkillAgentTools({ library: {
    list: async () => ({ items: [{ ...entry, enabled }], nextCursor: null }),
    read: async () => { enabled = false; return { id: entry.id, resource: 'SKILL.md', text: 'secret', resources: Array.from({ length: 200 }, (_, index) => `r-${index}.md`) }; },
  } });
  await assert.rejects(() => tool('so_read_skill', { id: entry.id }), /enabled|disabled|found/i);
  enabled = true;
  const bounded = createSkillAgentTools({ library: { list: async () => ({ items: [entry], nextCursor: null }), read: async () => ({ id: entry.id, resource: 'SKILL.md', text: 'abc', resources: Array.from({ length: 200 }, (_, index) => `r-${index}.md`) }) } });
  assert.equal((await bounded('so_read_skill', { id: entry.id })).resources.length, 128);
});

test('traverses disabled-only library pages before applying model pagination and default text chunks', async () => {
  const rows = Array.from({ length: 122 }, (_, index) => ({ id: `codex:${index.toString(16).padStart(64, '0')}`, name: `skill ${index}`, description: '', source: 'codex', directory: `D:/skills/${index}`, enabled: index >= 100 }));
  const tool = createSkillAgentTools({ library: {
    list: async ({ cursor }) => cursor ? { items: rows.slice(100), nextCursor: null } : { items: rows.slice(0, 100), nextCursor: 'page-2' },
    read: async ({ id, resource }) => ({ id, resource, text: 'x'.repeat(25000), resources: ['SKILL.md'] }),
  } });
  const first = await tool('so_list_skills', {});
  assert.equal(first.items.length, 20); assert.equal(first.items[0].name, 'skill 100');
  const next = await tool('so_list_skills', { cursor: first.nextCursor });
  assert.deepEqual(next.items.map(entry => entry.name), ['skill 120', 'skill 121']);
  const chunk = await tool('so_read_skill', { id: rows[100].id });
  assert.equal(chunk.text.length, 16000); assert.equal(chunk.nextOffset, 16000); assert.equal(chunk.total, 25000);
});
