import test from 'node:test';
import assert from 'node:assert/strict';
import * as geometry from '../src/table-geometry.js';

const start = { x: 100, y: 100 };
const options = { zoom: 1, rows: 3, cols: 3, bounds: { left: 0, top: 0, right: 700, bottom: 900 }, origin: { x: 0, y: 0 } };
const move = (state, raw, settings = options) => geometry.advanceDrawingPointer(state, raw, start, settings);

test('minimum size: outward movement of one pixel responds immediately, even after a large overshoot', () => {
  let state = move(null, start);
  assert.deepEqual(state.end, { x: 172, y: 172 });
  state = move(state, { x: 100, y: -500 });
  assert.equal(state.end.y, 172);
  state = move(state, { x: 100, y: -499 });
  assert.equal(state.end.y, 173, 'no hidden distance needs to be repaid');
});

test('page edge: one pixel back immediately shrinks the table on both axes', () => {
  let state = move(null, start);
  state = move(state, { x: 2000, y: 2000 });
  assert.deepEqual(state.end, { x: 700, y: 900 });
  state = move(state, { x: 1999, y: 1999 });
  assert.deepEqual(state.end, { x: 699, y: 899 });
});

test('monotonic motion has the same result with one event or many small events', () => {
  const initial = move(null, start);
  const fast = move(initial, { x: 300, y: 140 });
  let slow = initial;
  for (let i = 1; i <= 40; i++) slow = move(slow, { x: 100 + 5 * i, y: 100 + i });
  assert.deepEqual(slow.end, fast.end);
  assert.deepEqual(slow.end, { x: 372, y: 212 });
});

test('zoom and scrolling use the same content coordinate deltas', () => {
  const zoomed = { ...options, zoom: 1.5 };
  let state = move(null, start, zoomed);
  assert.deepEqual(state.end, { x: 208, y: 208 });
  state = move(state, { x: 100, y: 101.5 }, zoomed);
  assert.equal(state.end.y, 209.5);
  // With a stationary screen pointer, scrolling by 20 adds 20 content pixels.
  state = move(state, { x: 100, y: 121.5 }, zoomed);
  assert.equal(state.end.y, 229.5);
  state = move(state, { x: 100, y: 101.5 }, zoomed);
  assert.equal(state.end.y, 209.5);
});

test('regrab retains the effective corner rather than snapping to the raw mouse', () => {
  const held = { raw: { x: 250, y: 250 }, end: { x: 400, y: 350 } };
  const state = move(held, { x: 250, y: 251 });
  assert.deepEqual(state.end, { x: 400, y: 351 });
  assert.deepEqual(held.end, { x: 400, y: 350 }, 'previous state is immutable');
});
