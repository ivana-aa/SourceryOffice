import test from 'node:test';
import assert from 'node:assert/strict';
import * as geometry from '../src/table-geometry.js';
const { drawDimensions } = geometry;

test('drag dimensions use document pixels at 150% zoom', () => {
  const result = drawDimensions({ x: 100, y: 200 }, { x: 550, y: 380 }, { zoom: 1.5, maxWidth: 576, rows: 3, cols: 3 });
  assert.equal(result.width, 300); assert.equal(result.height, 120);
  assert.deepEqual(result.columnWidths, [100, 100, 100]);
});
test('reverse drag, minimum cell size and page width are bounded', () => {
  const result = drawDimensions({ x: 700, y: 400 }, { x: -200, y: 399 }, { zoom: 1, maxWidth: 576, rows: 4, cols: 2 });
  assert.equal(result.width, 576); assert.equal(result.height, 96);
});
test('reject invalid or unbounded geometry before an editing command', () => {
  for (const bad of [{ zoom: 0 }, { rows: 1000 }, { cols: 0 }, { maxWidth: NaN }]) {
    assert.throws(() => drawDimensions({ x: 0, y: 0 }, { x: 300, y: 100 }, { zoom: 1, maxWidth: 576, rows: 3, cols: 3, ...bad }));
  }
});

test('both row and column counts are limited to ten', () => {
  for (const bad of [{ rows: 11 }, { cols: 11 }]) {
    assert.throws(() => drawDimensions({ x: 0, y: 0 }, { x: 300, y: 300 }, { zoom: 1, maxWidth: 576, rows: 3, cols: 3, ...bad }));
  }
});

test('drawn corners use the same screen coordinates at 150 percent', () => {
  assert.equal(typeof geometry.drawPlacement, 'function');
  const result = geometry.drawPlacement({ x: 200, y: 300 }, { x: 650, y: 480 }, {
    zoom: 1.5, rows: 3, cols: 3, bounds: { left: 100, top: 150, right: 900, bottom: 950 }, origin: { x: 10, y: 20 },
  });
  assert.deepEqual(result.box, { left: 200, top: 300, right: 650, bottom: 480 });
  assert.equal(result.width, 300); assert.equal(result.height, 120);
  assert.equal(result.limited, false);
});

test('effective drawing pointer stops at minimum size and page edge', () => {
  assert.equal(typeof geometry.drawPlacement, 'function');
  const options = { zoom: 1, rows: 3, cols: 3, bounds: { left: 100, top: 100, right: 700, bottom: 900 }, origin: { x: 0, y: 0 } };
  const small = geometry.drawPlacement({ x: 200, y: 300 }, { x: 205, y: 305 }, options);
  assert.deepEqual(small.box, { left: 200, top: 300, right: 272, bottom: 372 });
  assert.equal(small.limited, true);
  const large = geometry.drawPlacement({ x: 200, y: 300 }, { x: 999, y: 999 }, options);
  assert.deepEqual(large.box, { left: 200, top: 300, right: 700, bottom: 900 });
  assert.equal(large.limited, true);
});
