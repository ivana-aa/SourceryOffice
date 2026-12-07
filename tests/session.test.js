import test from 'node:test';
import assert from 'node:assert/strict';
import { createSession } from '../src/session.js';

function fixture(text = '标题\n中文 English 123\n尾段') {
  let current = text;
  let calls = 0;
  let reject = false;
  const session = createSession({
    readText: async () => current,
    replaceExact: async (search, replacement) => {
      calls++;
      if (reject) throw new Error('引擎拒绝修改');
      current = current.replace(search, () => replacement);
    },
  });
  return {
    session,
    get text() { return current; },
    get calls() { return calls; },
    manual(text) { current = text; session.changed(); },
    silent(text) { current = text; },
    fail() { reject = true; },
  };
}

test('preview leaves document unchanged; commit performs one exact replacement', async () => {
  const f = fixture();
  const preview = await f.session.preview({ search: 'English', replacement: 'English & AI' });
  assert.equal(f.calls, 0);
  assert.equal(f.text, '标题\n中文 English 123\n尾段');
  const committed = await f.session.commit(preview.id);
  assert.equal(committed.busy, false, 'a completed receipt must not report an operation still running');
  assert.equal(f.text, '标题\n中文 English & AI 123\n尾段');
  assert.equal(f.calls, 1);
});

test('reads current unsaved text', async () => {
  const f = fixture();
  f.manual('未保存的中文');
  assert.equal((await f.session.read()).text, '未保存的中文');
});

test('manual editing invalidates preview before mutation', async () => {
  const f = fixture();
  const p = await f.session.preview({ search: 'English', replacement: 'AI' });
  f.manual('新内容');
  await assert.rejects(f.session.commit(p.id), /过期|预览/);
  assert.equal(f.calls, 0);
});

test('document replacement invalidates a pending preview', async () => {
  const f = fixture();
  const p = await f.session.preview({ search: 'English', replacement: 'AI' });
  f.session.reset();
  await assert.rejects(f.session.commit(p.id), /过期|预览/);
  assert.equal(f.calls, 0);
});

test('unobserved text changes are checked again at commit', async () => {
  const f = fixture();
  const p = await f.session.preview({ search: 'English', replacement: 'AI' });
  f.silent('标题\n中文 English 123\n另一段已改变');
  await assert.rejects(f.session.commit(p.id), /变化|过期/);
  assert.equal(f.calls, 0);
});

test('repeated and overlapping targets are rejected', async () => {
  for (const text of ['重复 重复', 'aaa']) {
    const f = fixture(text);
    await assert.rejects(f.session.preview({ search: text === 'aaa' ? 'aa' : '重复', replacement: 'X' }), /唯一|多处/);
    assert.equal(f.calls, 0);
  }
});

test('empty search, missing search and no-op are rejected', async () => {
  const f = fixture();
  for (const request of [{ search: '', replacement: 'X' }, { search: '不存在', replacement: 'X' }, { search: 'English', replacement: 'English' }]) {
    await assert.rejects(f.session.preview(request));
  }
  assert.equal(f.calls, 0);
});

test('engine failure is reported, is not a successful commit and can be retried', async () => {
  const f = fixture();
  const p = await f.session.preview({ search: 'English', replacement: 'AI' });
  f.fail();
  await assert.rejects(f.session.commit(p.id), /引擎拒绝/);
  assert.equal(f.text, '标题\n中文 English 123\n尾段');
  assert.equal(f.session.status().busy, false);
});

test('one preview cannot be submitted twice', async () => {
  const f = fixture();
  const p = await f.session.preview({ search: 'English', replacement: 'AI' });
  await f.session.commit(p.id);
  await assert.rejects(f.session.commit(p.id), /预览/);
  assert.equal(f.calls, 1);
});

test('replacement uses literal dollar and XML punctuation characters', async () => {
  const f = fixture();
  const p = await f.session.preview({ search: 'English', replacement: '$& <AI> & "测试"' });
  await f.session.commit(p.id);
  assert.ok(f.text.includes('$& <AI> & "测试"'));
});
