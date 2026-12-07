const test = require('node:test');
const assert = require('node:assert/strict');
const { Schema } = require('@tiptap/pm/model');
const { CellSelection } = require('@tiptap/pm/tables');
const { resolveCellSelectionTableBlock, paintNestedCellSelection } = require('../scripts/superdoc-cell-selection.cjs');

const schema = new Schema({ nodes: {
  doc: { content: 'block+' }, text: {},
  paragraph: { group: 'block', content: 'text*' },
  container: { group: 'block', content: 'block+' },
  table: { group: 'block', content: 'tableRow+', tableRole: 'table', attrs: { id: { default: null } } },
  tableRow: { content: 'tableCell+', tableRole: 'row' },
  tableCell: { content: 'block+', tableRole: 'cell', attrs: { colspan: { default: 1 }, rowspan: { default: 1 }, colwidth: { default: null } } },
} });
const p = text => schema.node('paragraph', null, text ? schema.text(text) : []);
const c = (content, attrs) => schema.node('tableCell', attrs, content);
const r = cells => schema.node('tableRow', null, cells);
const t = (id, rows) => schema.node('table', { id }, rows);
const doc = content => schema.node('doc', null, content);
const flow = (id, rows) => ({ kind: 'table', id, rows: rows.map(cells => ({ cells: cells.map(blocks => ({ blocks })) })) });
function selection(document, id, from = 0, to = 1) {
  const cells = []; let target;
  document.descendants((node, pos) => { if (node.type.name === 'table' && node.attrs.id === id) target = { node, pos }; });
  target.node.child(0).forEach((_node, offset) => cells.push(target.pos + 2 + offset));
  return CellSelection.create(document, cells[from], cells[to]);
}

test('nested cell selection resolves its own table when the outer cell contains only a table', () => {
  const inner = t('inner', [r([c([p('A')]), c([p('B')])])]);
  const document = doc([p('before'), t('scoring', [r([c([p('score')])])]), t('outer', [r([c([inner])])])]);
  const wanted = flow('inner', [[[p('A')], [p('B')]]]);
  const blocks = [{ kind: 'paragraph' }, flow('scoring', [[[p('score')]]]), flow('outer', [[[wanted]]])];
  assert.equal(resolveCellSelectionTableBlock(selection(document, 'inner').$anchorCell, blocks), wanted);
});

test('table path survives siblings, content controls, three levels and a preceding merged cell', () => {
  const deepest = t('deepest', [r([c([p('')]), c([p('B')])])]);
  const first = t('first', [r([c([p('first')])])]);
  const second = t('second', [r([c([p('merged')], { colspan: 2 }), c([schema.node('container', null, [deepest])])])]);
  const document = doc([t('outer', [r([c([p('left')]), c([first, p('gap'), schema.node('container', null, [second])])])])]);
  const wanted = flow('deepest', [[[p('')], [p('B')]]]);
  const middle = flow('second', [[[p('merged')], [wanted]]]);
  const blocks = [flow('outer', [[[p('left')], [flow('first', [[[p('first')]]]), { kind: 'paragraph' }, middle]]])];
  assert.equal(resolveCellSelectionTableBlock(selection(document, 'deepest').$anchorCell, blocks), wanted);
  assert.equal(resolveCellSelectionTableBlock(selection(document, 'deepest').$anchorCell, []), null);
});

test('top-level native cell rendering is retained; unresolved nested tables never use outer geometry', () => {
  const inner = t('inner', [r([c([p('A')]), c([p('B')])])]);
  const document = doc([t('outer', [r([c([inner]), c([p('other')])])])]);
  const outerSelection = selection(document, 'outer');
  const innerSelection = selection(document, 'inner');
  assert.equal(paintNestedCellSelection({ selection: outerSelection, tableDepth: 1 }), false);
  assert.equal(paintNestedCellSelection({ selection: innerSelection, tableDepth: 4, blocks: [], zoom: 1 }), true);
});

test('nested highlights use painted cells, clip continuation pages, and scale once at 140%', () => {
  const document = doc([t('outer', [r([c([t('inner', [r([c([p('A')]), c([p('B')])])])])])])]);
  const nativeSelection = selection(document, 'inner'), before = nativeSelection.toJSON();
  const blocks = [flow('outer', [[[flow('inner', [[[p('A')], [p('B')]]])]]])];
  const rect = (left, top, width, height) => ({ left, top, right: left + width, bottom: top + height });
  const pageRect = rect(100, 50, 1120, 1400);
  const page = { dataset: { pageIndex: '2' }, getBoundingClientRect: () => pageRect };
  const clip = { style: { overflow: 'hidden' }, parentElement: page, getBoundingClientRect: () => rect(100, 50, 1120, 140) };
  const fragment = { dataset: { blockId: 'inner' }, style: {}, parentElement: clip,
    closest: selector => selector.includes('header') ? null : page, children: [] };
  const painted = (index, bounds) => ({ dataset: { officeCellRow: '0', officeCellIndex: String(index) }, getBoundingClientRect: () => bounds, parentElement: fragment });
  fragment.children.push(painted(0, rect(240, 120, 140, 140)), painted(1, rect(380, 120, 140, 140)), { dataset: {} });
  const elements = [], conversions = [];
  const localSelectionLayer = { ownerDocument: { createElement: () => ({ style: {} }) }, appendChild: el => elements.push(el) };
  const viewportHost = { querySelectorAll: () => [{ ...fragment, dataset: { blockId: 'outer' } }, fragment] };
  assert.equal(paintNestedCellSelection({ selection: nativeSelection, tableDepth: 4, blocks, viewportHost, localSelectionLayer, zoom: 1.4,
    convertPageLocalToOverlayCoords: (pageIndex, x, y) => { conversions.push({ pageIndex, x, y }); return { x: x + 7, y: y + 2000 }; },
  }), true);
  assert.equal(elements.length, 2);
  assert.deepEqual(conversions, [{ pageIndex: 2, x: 100, y: 50 }, { pageIndex: 2, x: 200, y: 50 }]);
  assert.deepEqual(elements.map(el => [el.style.left, el.style.top, el.style.width, el.style.height]), [['107px', '2050px', '100px', '50px'], ['207px', '2050px', '100px', '50px']]);
  assert.deepEqual(nativeSelection.toJSON(), before, 'painting cannot change the native selection');
});
