import test from 'node:test';
import assert from 'node:assert/strict';
import { Editor, getStarterExtensions } from 'superdoc/super-editor';
import { TextSelection } from '@tiptap/pm/state';
import * as tables from '../src/table-commands.js';

const size = { rows: 2, cols: 2, width: 320, columnWidths: [120, 200], rowHeight: 40, position: { x: 90, y: 160 } };
function open() {
  const e = new Editor({ isHeadless: true, extensions: getStarterExtensions(), loadFromSchema: true,
    content: { type: 'doc', content: [{ type: 'paragraph' }] }, telemetry: { enabled: false } });
  tables.insertDrawnTable(e, 0, size);
  return e;
}
const clean = node => JSON.parse(JSON.stringify(node.toJSON(), (key, value) => key === 'sdBlockRev' ? undefined : value));
function rewriteCell(e, row, col, change) {
  const table = e.state.doc.child(0), rows = [...table.content.content];
  const cells = [...rows[row].content.content]; cells[col] = change(cells[col]);
  rows[row] = rows[row].type.create(rows[row].attrs, cells);
  e.dispatch(e.state.tr.replaceWith(0, table.nodeSize, table.type.create(table.attrs, rows)));
  e.dispatch(e.state.tr.setSelection(TextSelection.near(e.state.doc.resolve(4))));
}

test('released table grows without resetting retained text, formatting, row heights, widths or floating anchor', () => {
  const e = open();
  try {
    rewriteCell(e, 0, 1, cell => cell.type.create({ ...cell.attrs, background: '#ffeeaa', verticalAlign: 'center' },
      e.schema.nodeFromJSON({ type: 'paragraph', content: [{ type: 'run', content: [{ type: 'text', text: '保留', marks: [{ type: 'bold' }] }] }] })));
    const before = e.state.doc.child(0), retained = clean(before.child(0).child(1));
    assert.equal(tables.changeCommittedTable(e, tables.captureSelectedTable(e), { rows: 3, cols: 3, diagonal: false }), true);
    const after = e.state.doc.child(0);
    assert.equal(after.childCount, 3); assert.equal(after.child(2).childCount, 3);
    assert.deepEqual(clean(after.child(0).child(1)), retained);
    assert.deepEqual(after.attrs.grid.slice(0, 2), [{ col: 1800 }, { col: 3000 }]);
    assert.deepEqual(after.child(0).child(0).attrs.colwidth, [120]);
    assert.deepEqual(after.attrs.tableProperties.floatingTableProperties, before.attrs.tableProperties.floatingTableProperties);
    assert.deepEqual(after.child(0).attrs, before.child(0).attrs);
    assert.equal(after.child(2).textContent, '');
    const ids = []; after.descendants(node => { if (node.attrs.sdBlockId) ids.push(node.attrs.sdBlockId); });
    assert.equal(ids.length, new Set(ids).size, 'new rows/cells must not duplicate retained block identities');
  } finally { e.destroy(); }
});

test('each count/diagonal update has its own undo and a diagonal-only change preserves exact dimensions', () => {
  const e = open();
  try {
    const before = clean(e.state.doc.child(0));
    tables.changeCommittedTable(e, tables.captureSelectedTable(e), { rows: 3, cols: 2, diagonal: false });
    const grown = clean(e.state.doc.child(0));
    tables.changeCommittedTable(e, tables.captureSelectedTable(e), { rows: 3, cols: 2, diagonal: true });
    assert.deepEqual(clean(e.state.doc.child(0)).attrs, grown.attrs);
    assert.equal(e.state.doc.child(0).child(0).child(0).attrs.tableCellProperties.borders.tl2br.val, 'single');
    assert.equal(e.doc.history.get().undoDepth, 3);
    assert.equal(e.commands.undo(), true); assert.deepEqual(clean(e.state.doc.child(0)), grown);
    assert.equal(e.commands.undo(), true); assert.deepEqual(clean(e.state.doc.child(0)), before);
    assert.equal(e.commands.undo(), true); assert.equal(e.state.doc.child(0).type.name, 'paragraph');
  } finally { e.destroy(); }
});

test('shrinking refuses text, image objects and meaningful formatting in otherwise blank cells', () => {
  for (const change of [
    (cell, e) => cell.type.create(cell.attrs, e.schema.nodeFromJSON({ type: 'paragraph', content: [{ type: 'run', content: [{ type: 'text', text: ' ' }] }] })),
    (cell, e) => cell.type.create(cell.attrs, e.schema.nodeFromJSON({ type: 'paragraph', content: [{ type: 'run', content: [{ type: 'image', attrs: { src: 'data:image/png;base64,iVBORw0KGgo=' } }] }] })),
    cell => cell.type.create({ ...cell.attrs, background: '#ff0000' }, cell.content),
    (cell, e) => cell.type.create(cell.attrs, e.schema.nodeFromJSON({ type: 'paragraph', attrs: { paragraphProperties: { justification: 'center' } } })),
  ]) {
    const e = open();
    try {
      rewriteCell(e, 1, 1, cell => change(cell, e));
      const before = e.state.doc, undoDepth = e.doc.history.get().undoDepth;
      assert.throws(() => tables.changeCommittedTable(e, tables.captureSelectedTable(e), { rows: 1, cols: 1 }), /删除.*内容|格式/);
      assert.equal(e.state.doc, before); assert.equal(e.doc.history.get().undoDepth, undoDepth);
    } finally { e.destroy(); }
  }
});

test('shrinking blank cells keeps the first-cell text and widths and supports no-op updates', () => {
  const e = open();
  try {
    rewriteCell(e, 0, 0, cell => cell.type.create(cell.attrs, e.schema.nodeFromJSON({ type: 'paragraph', content: [{ type: 'run', content: [{ type: 'text', text: '留下' }] }] })));
    assert.equal(tables.changeCommittedTable(e, tables.captureSelectedTable(e), { rows: 1, cols: 1 }), true);
    assert.equal(e.state.doc.child(0).textContent, '留下');
    assert.deepEqual(e.state.doc.child(0).child(0).child(0).attrs.colwidth, [120]);
    const before = e.state.doc;
    assert.equal(tables.changeCommittedTable(e, tables.captureSelectedTable(e), { rows: 1, cols: 1 }), false);
    assert.equal(e.state.doc, before);
  } finally { e.destroy(); }
});

test('stale, other-editor, outside-selection, invalid-count and protected writes cannot mutate the table', () => {
  const e = open(), other = open();
  try {
    const snapshot = tables.captureSelectedTable(e), before = e.state.doc;
    for (const change of [{ rows: 0 }, { cols: 11 }, { rows: 1.2 }, { cols: '3' }]) {
      assert.throws(() => tables.changeCommittedTable(e, snapshot, change), /1.*10|整数/); assert.equal(e.state.doc, before);
    }
    assert.throws(() => tables.changeCommittedTable(other, snapshot, { rows: 3 }), /文档|失效|过期/);
    e.dispatch(e.state.tr.setSelection(TextSelection.near(e.state.doc.resolve(e.state.doc.content.size - 1))));
    assert.throws(() => tables.changeCommittedTable(e, snapshot, { rows: 3 }), /选中|表格|失效/);
    e.dispatch(e.state.tr.setSelection(TextSelection.near(e.state.doc.resolve(4))));
    e.options.editable = false;
    assert.throws(() => tables.changeCommittedTable(e, snapshot, { rows: 3 }), /只读/); e.options.editable = true;
    const original = e.doc.protection.get;
    e.doc.protection.get = () => ({ editingRestriction: { enforced: true, formattingRestricted: false }, writeProtection: { enabled: false } });
    assert.throws(() => tables.changeCommittedTable(e, snapshot, { rows: 3 }), /保护/); e.doc.protection.get = original;
    tables.changeCommittedTable(e, snapshot, { rows: 3 });
    const after = e.state.doc;
    assert.throws(() => tables.changeCommittedTable(e, snapshot, { cols: 3 }), /失效|过期/); assert.equal(e.state.doc, after);
  } finally { e.destroy(); other.destroy(); }
});

test('a selection crossing out of the table cannot resize it', () => {
  const e = open();
  try {
    const snapshot = tables.captureSelectedTable(e), before = e.state.doc;
    e.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc, 4, e.state.doc.content.size - 1)));
    assert.equal(tables.captureSelectedTable(e) === null, true);
    assert.throws(() => tables.changeCommittedTable(e, snapshot, { rows: 3 }), /选中|表格/);
    assert.equal(e.state.doc, before);
  } finally { e.destroy(); }
});
