import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { Editor, getStarterExtensions } from 'superdoc/super-editor';
import { TextSelection } from '@tiptap/pm/state';
import { insertDrawnTable } from '../src/table-commands.js';
import { createDrawControls } from '../src/table-draw-controls.js';
const api = await import('../src/committed-table-controls.js').catch(() => ({}));

function open() {
  const e = new Editor({ isHeadless: true, extensions: getStarterExtensions(), loadFromSchema: true,
    content: { type: 'doc', content: [{ type: 'paragraph' }] }, telemetry: { enabled: false } });
  insertDrawnTable(e, 0, { rows: 2, cols: 2, width: 320, columnWidths: [160, 160], rowHeight: 40, position: { x: 80, y: 120 } });
  return e;
}
function fixture() {
  const dom = new JSDOM('<!doctype html><body><div id="bar"></div><div id="viewport"><div id="documents"><div class="engine-stage"><div class="superdoc-table-fragment" data-layout-story="body" data-pm-start="4"><span>table</span></div><div id="outside">outside</div></div></div></div></body>', { pretendToBeVisual: true });
  const d = dom.window.document, e = open(), notices = [];
  let current = e, ui, busy = false;
  const controls = createDrawControls(d.getElementById('bar'), () => ui?.change());
  const painted = d.querySelector('.superdoc-table-fragment');
  painted.getBoundingClientRect = () => ({ left: 100, top: 150, right: 420, bottom: 230, width: 320, height: 80 });
  ui = api.attachCommittedTableControls({ controls, documents: d.getElementById('documents'), viewport: d.getElementById('viewport'),
    getEditor: () => current, isBusy: () => busy, isDrawing: () => false, notify: message => notices.push(message), record() {} });
  ui.setEditor(e);
  return { e, dom, d, controls, ui, painted, notices, busy: value => { busy = value; },
    activate(next, bind = true) { current = next; if (bind) ui.setEditor(next); },
    input(name, value) { const el = d.getElementById(`table-draw-${name}`); el.value = String(value); el.dispatchEvent(new dom.window.Event('input', { bubbles: true })); },
    dispose() { ui.destroy(); e.destroy(); dom.window.close(); } };
}

test('released-table controls resize and toggle the committed native table while preserving numeric input focus', () => {
  const f = fixture();
  try {
    f.ui.show();
    assert.equal(f.controls.element.hidden, false);
    assert.equal(f.controls.element.parentElement.id, 'documents');
    assert.deepEqual(f.controls.values(), { rows: 2, cols: 2, diagonal: false });
    const rows = f.d.getElementById('table-draw-rows'); rows.focus(); f.input('rows', 4);
    assert.equal(f.e.state.doc.child(0).childCount, 4);
    assert.equal(f.d.activeElement, rows);
    f.input('cols', 3); assert.equal(f.e.state.doc.child(0).child(0).childCount, 3);
    f.d.getElementById('table-draw-diagonal').click();
    assert.equal(f.e.state.doc.child(0).child(0).child(0).attrs.tableCellProperties.borders.tl2br.val, 'single');
    assert.equal(f.e.doc.history.get().undoDepth, 4);
    assert.equal(f.e.commands.undo(), true);
    assert.equal(f.d.getElementById('table-draw-diagonal').getAttribute('aria-pressed'), 'false');
  } finally { f.dispose(); }
});

test('dismissal and selection outside hide controls, while reselecting the drawn table can reopen them', () => {
  const f = fixture();
  try {
    f.ui.show(); f.d.getElementById('table-draw-close').click();
    assert.equal(f.controls.element.hidden, true);
    f.painted.dispatchEvent(new f.dom.window.Event('pointerdown', { bubbles: true }));
    assert.equal(f.controls.element.hidden, false);
    f.d.getElementById('outside').dispatchEvent(new f.dom.window.Event('pointerdown', { bubbles: true }));
    assert.equal(f.controls.element.hidden, true);
    f.ui.show();
    f.e.dispatch(f.e.state.tr.setSelection(TextSelection.near(f.e.state.doc.resolve(f.e.state.doc.content.size - 1))));
    assert.equal(f.controls.element.hidden, true);
    f.e.dispatch(f.e.state.tr.setSelection(TextSelection.near(f.e.state.doc.resolve(4))));
    assert.equal(f.controls.element.hidden, false);
  } finally { f.dispose(); }
});

test('document switches, stale getters, busy state and protection deny UI writes without changing either document', () => {
  const f = fixture(), other = open();
  try {
    f.ui.show(); const before = f.e.state.doc, otherBefore = other.state.doc;
    f.activate(other, false); f.input('rows', 4);
    assert.equal(f.e.state.doc, before); assert.equal(other.state.doc, otherBefore); assert.equal(f.controls.element.hidden, true);
    f.activate(f.e); f.ui.show(); f.busy(true); f.input('rows', 3);
    assert.equal(f.e.state.doc, before); f.busy(false);
    f.ui.show(); const get = f.e.doc.protection.get;
    f.e.doc.protection.get = () => ({ editingRestriction: { enforced: true, formattingRestricted: false }, writeProtection: { enabled: false } });
    f.input('cols', 3); assert.equal(f.e.state.doc, before); assert.equal(f.controls.element.hidden, true);
    f.e.doc.protection.get = get;
    f.activate(other); assert.equal(f.controls.element.hidden, true);
  } finally { other.destroy(); f.dispose(); }
});
