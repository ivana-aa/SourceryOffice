import test from 'node:test';
import assert from 'node:assert/strict';
const drop = await import('../src/file-drop.js').catch(() => ({}));

function fixture() {
  assert.equal(typeof drop.attachFileDrop, 'function');
  let listener; const messages = [], queued = [];
  const attached = drop.attachFileDrop({ host: { onFileDrop(callback) { listener = callback; return () => { listener = null; }; } },
    notify: (...args) => messages.push(args), onQueued: value => queued.push(value) });
  return { attached, messages, queued, emit: value => listener(value), get listener() { return listener; } };
}

test('queued DOCX reports wake the existing external drain and mixed input describes ignored files', () => {
  const f = fixture(); const result = { queued: 2, pending: 2, skipped: 1, unavailable: 1, overflow: 0, notQueued: 0 };
  f.emit(result); assert.deepEqual(f.queued, [result]);
  assert.match(f.messages[0][0], /2.*DOCX/); assert.match(f.messages[0][0], /忽略.*1.*非 DOCX/); assert.match(f.messages[0][0], /1.*路径/);
  f.attached.destroy(); assert.equal(f.listener, null);
});

test('queue failure and missing paths are visible without starting an unauthorized open', () => {
  const f = fixture(); f.emit({ queued: 0, pending: 0, unavailable: 1 });
  f.emit({ error: 'cannot read dropped file' }); assert.equal(f.queued.length, 0);
  assert.match(f.messages[0][0], /路径/); assert.match(f.messages[1][0], /cannot read dropped file/); assert.equal(f.messages[1][1], true);
});

test('full queue report keeps pending requests wakeable and tells how many documents were not queued', () => {
  const f = fixture(); f.emit({ queued: 0, pending: 16, notQueued: 1, overflow: 2 });
  assert.equal(f.queued.length, 1); assert.match(f.messages[0][0], /1.*队列/); assert.match(f.messages[0][0], /2.*16/);
  assert.doesNotThrow(() => drop.attachFileDrop({ host: null }).destroy());
});
