import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { attachSkillLibraryUi } from '../src/skill-library-ui.js';

const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const item = (id, source = 'sourcery', name = id) => ({ id, source, name, description: `${name} description`, directory: `D:/skills/${id}`, enabled: true, readOnly: source === 'codex' });
const read = id => ({ id, name: id, source: 'sourcery', resource: 'SKILL.md', text: `# ${id}`, resources: ['SKILL.md', 'references/help.md', 'assets/sample.png'] });
function fixture(t, overrides = {}) {
  const dom = new JSDOM('<section id="settings-skills"></section>');
  const document = dom.window.document, calls = [], notices = [];
  let entries = [item('reference', 'codex'), item('owned')];
  const host = {
    listSkills: async query => { calls.push(['list', query]); return { items: entries.filter(entry => entry.source === query.source && entry.name.includes(query.query)), nextCursor: null }; },
    readSkill: async query => { calls.push(['read', query]); return { ...read(query.id), resource: query.resource ?? 'SKILL.md' }; },
    saveSkill: async value => { calls.push(['save', value]); const saved = { ...item(value.id ?? 'created'), ...value }; entries = [...entries.filter(entry => entry.id !== saved.id), saved]; return saved; },
    removeSkill: async value => { calls.push(['remove', value]); entries = entries.filter(entry => entry.id !== value.id); return true; },
    importSkill: async () => { calls.push(['import']); const saved = item('imported'); entries.push(saved); return saved; },
    ...overrides,
  };
  const ui = attachSkillLibraryUi({ document, container: document.querySelector('#settings-skills'), host, notify: value => notices.push(value) });
  t.after(() => { ui.destroy(); dom.window.close(); });
  const $ = id => document.getElementById(id);
  return { ui, document, calls, notices, $, click: id => $(id).onclick(), choose: id => document.querySelector(`[data-skill-id="${id}"]`).onclick(), submit: () => $('skills-form').onsubmit({ preventDefault() {} }) };
}

test('Codex skills display safe read-only text and paths, with management available only under Sourcery', async t => {
  assert.equal(typeof attachSkillLibraryUi, 'function');
  const f = fixture(t);
  await f.ui.refresh();
  assert.equal(f.$('skills-source-codex').textContent, 'Codex 技能');
  assert.equal(f.$('skills-new').hidden, true);
  await f.choose('reference');
  assert.equal(f.$('skills-content').value, '# reference');
  assert.equal(f.$('skills-content').readOnly, true);
  assert.equal(f.$('skills-name').readOnly, true);
  assert.equal(f.$('skills-directory').value, 'D:/skills/reference');
  assert.equal(f.$('skills-directory').readOnly, true);
  assert.equal(f.$('skills-save').hidden, true);
  await f.submit();
  assert.equal(f.calls.filter(call => call[0] === 'save').length, 0);
  await f.click('skills-source-sourcery');
  assert.equal(f.$('skills-new').hidden, false);
  await f.choose('owned');
  assert.equal(f.$('skills-content').readOnly, false);
});

test('managed create edit disable delete reload the visible catalog through fixed host methods', async t => {
  const f = fixture(t);
  await f.click('skills-source-sourcery');
  await f.click('skills-new');
  f.$('skills-name').value = '新技能'; f.$('skills-description').value = '说明'; f.$('skills-content').value = '# 本地文本';
  await f.submit();
  const saved = f.calls.find(call => call[0] === 'save')[1];
  assert.deepEqual(saved, { name: '新技能', description: '说明', content: '# 本地文本', enabled: true });
  assert.ok(f.document.querySelector('[data-skill-id="created"]'));
  f.$('skills-enabled').checked = false;
  await f.submit();
  assert.equal(f.calls.filter(call => call[0] === 'save').at(-1)[1].enabled, false);
  await f.click('skills-remove');
  assert.deepEqual(f.calls.filter(call => call[0] === 'remove').at(-1)[1], { id: 'created' });
  assert.equal(f.document.querySelector('[data-skill-id="created"]'), null);
});

test('import cancellation leaves the editor intact and real errors appear inline without HTML interpretation', async t => {
  let fail = false;
  const f = fixture(t, { importSkill: async () => { if (fail) throw new Error('<img src=x onerror=alert(1)> import failed'); return { canceled: true }; } });
  await f.click('skills-source-sourcery'); await f.choose('owned');
  f.$('skills-content').value = 'unsaved edit';
  await f.click('skills-import');
  assert.equal(f.$('skills-content').value, 'unsaved edit');
  fail = true; await f.click('skills-import');
  assert.match(f.$('skills-status').textContent, /import failed/);
  assert.equal(f.$('skills-status').querySelector('img'), null);
  f.ui.setLocale('en-US');
  assert.equal(f.$('skills-new').textContent, 'New skill');
  assert.equal(f.$('skills-content').value, 'unsaved edit');
});

test('late skill loads and list responses cannot replace a newly selected skill or source', async t => {
  const a = deferred(), oldList = deferred(); let delayList = false;
  const f = fixture(t, {
    listSkills: async query => delayList && query.source === 'sourcery' ? oldList.promise : { items: query.source === 'sourcery' ? [item('A'), item('B')] : [item('reference', 'codex')], nextCursor: null },
    readSkill: async ({ id }) => id === 'A' ? a.promise : read(id),
  });
  await f.click('skills-source-sourcery');
  const pendingA = f.choose('A'); await f.choose('B');
  a.resolve(read('A')); await pendingA;
  assert.equal(f.$('skills-content').value, '# B');
  delayList = true; const pendingList = f.ui.refresh();
  await f.click('skills-source-codex'); await f.choose('reference');
  oldList.resolve({ items: [item('old')], nextCursor: null }); await pendingList;
  assert.equal(f.$('skills-content').value, '# reference');
  assert.equal(f.document.querySelector('[data-skill-id="old"]'), null);
});

test('resources preview separately from the draft and stale resource results cannot overwrite another selection', async t => {
  const oldResource = deferred();
  const f = fixture(t, { readSkill: async ({ id, resource }) => resource === 'references/help.md' ? oldResource.promise : resource === 'assets/sample.png' ? Promise.reject(new Error('Unsupported binary resource')) : read(id) });
  await f.click('skills-source-sourcery'); await f.choose('owned');
  f.$('skills-content').value = 'unsaved';
  f.$('skills-resources').value = 'references/help.md'; const pending = f.$('skills-resources').onchange();
  await f.click('skills-new'); f.$('skills-content').value = 'new draft';
  oldResource.resolve({ ...read('owned'), text: 'old resource', resource: 'references/help.md' }); await pending;
  assert.equal(f.$('skills-content').value, 'new draft');
  assert.equal(f.$('skills-resource-preview').value, '');
  await f.choose('owned'); f.$('skills-resources').value = 'assets/sample.png'; await f.$('skills-resources').onchange();
  assert.match(f.$('skills-status').textContent, /Unsupported binary/);
  assert.equal(f.$('skills-content').value, '# owned');
});

test('query and pagination pass bounded filters to the host and append separate catalog pages', async t => {
  const requests = [];
  const f = fixture(t, { listSkills: async query => { requests.push(query); return query.cursor ? { items: [item('last', 'codex')], nextCursor: null } : { items: [item('first', 'codex')], nextCursor: 'next' }; } });
  f.$('skills-query').value = '论文'; await f.$('skills-search-form').onsubmit({ preventDefault() {} });
  await f.click('skills-more');
  assert.deepEqual(requests, [{ source: 'codex', query: '论文', limit: 100 }, { source: 'codex', query: '论文', limit: 100, cursor: 'next' }]);
  assert.equal(f.document.querySelectorAll('[data-skill-id]').length, 2);
  assert.equal(f.$('skills-more').hidden, true);
  const pending = deferred();
  f.ui.destroy(); pending.resolve();
  assert.equal(f.document.querySelector('#skills-form'), null);
});

test('a failed skill read cannot save an empty replacement and a delayed save preserves newer input', async t => {
  const gate = deferred(); let broken = true;
  const f = fixture(t, { readSkill: async ({ id }) => { if (broken) throw new Error('Cannot read file'); return read(id); }, saveSkill: async value => { f.calls.push(['save', value]); return gate.promise; } });
  await f.click('skills-source-sourcery'); await f.choose('owned');
  assert.equal(f.$('skills-save').disabled, true);
  f.$('skills-content').value = 'accidental empty replacement';
  await f.submit();
  assert.equal(f.calls.filter(call => call[0] === 'save').length, 0);
  broken = false; await f.choose('owned');
  const pending = f.submit();
  f.$('skills-content').value = 'typed while saving';
  f.$('skills-content').dispatchEvent(new f.document.defaultView.Event('input'));
  gate.resolve(item('owned')); await pending;
  assert.equal(f.$('skills-content').value, 'typed while saving');
});

test('native search click submits once and a successful import reloads and opens its managed copy', async t => {
  const f = fixture(t);
  f.$('skills-query').value = 'reference'; f.$('skills-search').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.calls.filter(call => call[0] === 'list').length, 1);
  f.$('skills-query').value = '';
  await f.$('skills-search-form').onsubmit({ preventDefault() {} });
  await f.click('skills-source-sourcery'); await f.click('skills-import');
  assert.equal(f.$('skills-content').value, '# imported');
  assert.ok(f.document.querySelector('[data-skill-id="imported"]'));
});

test('a failed post-save catalog refresh remains visible instead of reporting success', async t => {
  let failReload = false;
  const f = fixture(t, {
    listSkills: async () => { if (failReload) throw new Error('Catalog unavailable'); return { items: [item('owned')], nextCursor: null }; },
    saveSkill: async () => { failReload = true; return item('owned'); },
  });
  await f.click('skills-source-sourcery'); await f.choose('owned'); await f.submit();
  assert.match(f.$('skills-status').textContent, /Catalog unavailable/);
  assert.equal(f.$('skills-status').classList.contains('skills-error'), true);
});
