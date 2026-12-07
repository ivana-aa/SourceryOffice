import test from 'node:test';
import assert from 'node:assert/strict';
import { createStandardStore } from '../src/format-standards.js';
const memory = () => { const items = new Map(); return { getItem: k => items.get(k) ?? null, setItem: (k, v) => items.set(k, v) }; };
test('example is available but no standard is silently selected', () => {
  const s = createStandardStore(memory()); assert.ok(s.list().length); assert.equal(s.selected(), null);
});
test('editable standards and explicit selection persist across restart', () => {
  const storage = memory(), s = createStandardStore(storage);
  const saved = s.save({ name: '我的规范', instructions: '正文12磅，标题16磅' });
  assert.equal(s.selected().id, saved.id); const reopened = createStandardStore(storage);
  assert.equal(reopened.selected().instructions, saved.instructions);
  reopened.save({ ...saved, instructions: '正文14磅' }); assert.equal(reopened.selected().instructions, '正文14磅');
  reopened.remove(saved.id); assert.equal(reopened.selected(), null);
});
test('bad data, missing selection and oversized text are rejected', () => {
  const s = createStandardStore(memory());
  assert.throws(() => s.select('missing')); assert.throws(() => s.save({ name: '', instructions: 'x' }));
  assert.throws(() => s.save({ name: 'x', instructions: 'a'.repeat(6001) }));
});
test('storage failure does not silently adopt unsaved standard', () => {
  const s = createStandardStore({ getItem: () => null, setItem: () => { throw new Error('quota'); } });
  assert.throws(() => s.save({ name: '未保存', instructions: '12磅' })); assert.equal(s.selected(), null);
});
