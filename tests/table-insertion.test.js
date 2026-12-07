import test from 'node:test';
import assert from 'node:assert/strict';
import { Editor, getStarterExtensions } from 'superdoc/super-editor';
import { insertDrawnTable, resizeTable } from '../src/table-commands.js';

const paragraph = text => ({ type: 'paragraph', content: [{ type: 'run', content: [{ type: 'text', text }] }] });
const image = { type: 'paragraph', content: [{ type: 'run', content: [{ type: 'image', attrs: { src: 'data:image/png;base64,iVBORw0KGgo=' } }] }] };
const size = { rows: 2, cols: 2, width: 320, height: 80, columnWidths: [160, 160], rowHeight: 40 };
function editor(content) {
  return new Editor({ isHeadless: true, extensions: getStarterExtensions(), loadFromSchema: true, content: { type: 'doc', content }, telemetry: { enabled: false } });
}

test('insert at boundary preserves the following image-only paragraph', () => {
  const e = editor([paragraph('FIRST'), image, paragraph('THIRD')]);
  try {
    const anchor = e.state.doc.resolve(2).after(1);
    assert.equal(insertDrawnTable(e, anchor, size), true);
    const json = e.state.doc.toJSON();
    let imageCount = 0; e.state.doc.descendants(node => { if (node.type.name === 'image') imageCount++; });
    assert.equal(imageCount, 1);
    assert.deepEqual(json.content.map(node => node.type), ['paragraph', 'table', 'paragraph', 'paragraph']);
  } finally { e.destroy(); }
});
test('table belongs after the requested paragraph, not after the next one', () => {
  const e = editor([paragraph('FIRST'), paragraph('SECOND'), paragraph('THIRD')]);
  try {
    assert.equal(insertDrawnTable(e, e.state.doc.resolve(2).after(1), size), true);
    assert.deepEqual(e.state.doc.content.content.map(node => node.type.name === 'table' ? 'TABLE' : node.textContent), ['FIRST', 'TABLE', 'SECOND', 'THIRD']);
  } finally { e.destroy(); }
});
test('drawing after an image-only paragraph preserves the image and content order', () => {
  const e = editor([image, paragraph('AFTER')]);
  try {
    const before = e.state.doc.child(0).toJSON();
    assert.equal(insertDrawnTable(e, e.state.doc.resolve(2).after(1), size), true);
    assert.deepEqual(e.state.doc.child(0).toJSON(), before);
    assert.equal(e.state.doc.child(1).type.name, 'table');
    assert.equal(e.state.doc.child(2).textContent, 'AFTER');
  } finally { e.destroy(); }
});

test('candidate row and column controls change the real empty grid', () => {
  const e = editor([paragraph('KEEP')]);
  try {
    insertDrawnTable(e, 0, size);
    const table = e.state.doc.child(0);
    const next = resizeTable(table, { ...size, rows: 4, cols: 5, columnWidths: Array(5).fill(64), rowHeight: 30 });
    assert.equal(next.childCount, 4);
    assert.equal(next.child(3).childCount, 5);
    assert.equal(next.attrs.grid.length, 5);
    assert.equal(e.state.doc.child(1).textContent, 'KEEP');
  } finally { e.destroy(); }
});

test('growing preserves cell text and shrinking cannot discard text or images', () => {
  const e = editor([paragraph('KEEP')]);
  try {
    insertDrawnTable(e, 0, size);
    const table = e.state.doc.child(0), row = table.child(0), cell = row.child(1);
    for (const content of [paragraph('CELL_CONTENT'), image]) {
      const filled = cell.type.create(cell.attrs, e.schema.nodeFromJSON(content));
      const withContent = table.type.create(table.attrs, [row.type.create(row.attrs, [row.child(0), filled]), table.child(1)]);
      const grown = resizeTable(withContent, { ...size, cols: 3, columnWidths: [100, 100, 100] });
      assert.deepEqual(grown.child(0).child(1).content.toJSON(), withContent.child(0).child(1).content.toJSON());
      assert.throws(() => resizeTable(withContent, { ...size, cols: 1, columnWidths: [320] }), /删除内容/);
    }
  } finally { e.destroy(); }
});

test('floating placement and first-cell diagonal are represented in the DOCX model', () => {
  const e = editor([paragraph('KEEP')]);
  try {
    insertDrawnTable(e, 0, { ...size, position: { x: 120, y: 240 }, diagonal: true });
    const table = e.state.doc.child(0);
    assert.deepEqual(table.attrs.tableProperties.floatingTableProperties, { horzAnchor: 'page', vertAnchor: 'page', tblpX: 1800, tblpY: 3600, leftFromText: 0, rightFromText: 0, topFromText: 0, bottomFromText: 0 });
    assert.equal(table.child(0).child(0).attrs.tableCellProperties.borders.tl2br.val, 'single');
    assert.equal(table.child(0).child(1).attrs.tableCellProperties.borders?.tl2br, undefined);
    const without = resizeTable(table, { ...size, diagonal: false });
    assert.equal(without.child(0).child(0).attrs.tableCellProperties.borders?.tl2br, undefined);
  } finally { e.destroy(); }
});
