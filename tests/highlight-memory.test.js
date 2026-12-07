import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { Editor, getStarterExtensions } from 'superdoc/super-editor';
import { AllSelection, NodeSelection, TextSelection } from '@tiptap/pm/state';
import { undoDepth } from '@tiptap/pm/history';
import fs from 'node:fs/promises';
import JSZip from 'jszip';

const { attachHighlightMemory } = await import('../src/highlight-memory.js');
const text = (value, marks = []) => ({ type: 'text', text: value, marks });
const run = (...content) => ({ type: 'run', content });
const p = (...content) => ({ type: 'paragraph', content });
function createEditor() {
  return new Editor({ isHeadless: true, extensions: getStarterExtensions(), loadFromSchema: true,
    telemetry: { enabled: false }, content: { type: 'doc', content: [p(run(text('AAA BBB CCC'))),
      p(run(text('KEEP', [{ type: 'bold' }]), { type: 'image', attrs: { src: 'data:image/png;base64,AA==', alt: 'KEEP' } }))] } });
}
function select(e, from, to = from) { e.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc, from, to))); }
function colorAt(e, pos) { return e.state.doc.nodeAt(pos)?.marks.find(mark => mark.type.name === 'highlight')?.attrs.color ?? null; }
function positionOf(e, word) {
  let found;
  e.state.doc.descendants((node, pos) => { if (node.isText && node.text.includes(word)) found = pos + node.text.indexOf(word); });
  assert.notEqual(found, undefined, `text ${word} exists`); return found;
}
function selectWord(e, word) { const pos = positionOf(e, word); select(e, pos, pos + word.length); }
function colorOf(e, word) { return colorAt(e, positionOf(e, word)); }
function clean(doc) { return JSON.parse(JSON.stringify(doc.toJSON(), (key, value) => key === 'sdBlockRev' ? undefined : value)); }
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
function toolbar(document) {
  const el = document.createElement('div');
  el.innerHTML = '<div class="sd-toolbar-item-ctn"><div class="sd-toolbar-item" role="button" aria-label="Highlight"><div class="sd-toolbar-button" data-item="btn-highlight"></div></div></div>';
  return el;
}
function fixture(e = createEditor(), storage) {
  const dom = new JSDOM('<!doctype html><body><div id="toolbar-area"></div></body>', { url: 'https://officelab.local' });
  const area = dom.window.document.getElementById('toolbar-area');
  area.append(toolbar(dom.window.document));
  let active = e;
  const messages = [];
  const ui = attachHighlightMemory({ getEditor: () => active, toolbarArea: area, storage: storage ?? dom.window.localStorage,
    notify: message => messages.push(message) });
  const main = () => area.querySelector('[data-office-highlight-action="apply"]');
  const open = () => area.querySelector('[data-office-highlight-action="palette"]').click();
  const choose = value => { open(); dom.window.document.querySelector(`[data-office-highlight-color="${value}"]`).click(); };
  return { dom, area, ui, messages, main, open, choose, activate(next) { active = next; ui.setEditor(next); },
    close() { ui.destroy(); e.destroy(); dom.window.close(); } };
}

test('the main button repeats remembered yellow on new selections with separate native undo and preserves untouched content', () => {
  const f = fixture(), e = createEditor();
  try {
    f.activate(e);
    const untouched = e.state.doc.lastChild.toJSON(), original = clean(e.state.doc);
    selectWord(e, 'AAA'); f.main().click();
    assert.equal(colorOf(e, 'AAA'), '#FFFF00');
    selectWord(e, 'BBB'); f.main().click();
    assert.equal(colorOf(e, 'BBB'), '#FFFF00');
    assert.equal(e.state.doc.textContent, 'AAA BBB CCCKEEP');
    assert.deepEqual(e.state.doc.lastChild.toJSON(), untouched);
    assert.equal(undoDepth(e.state), 2);
    assert.equal(e.commands.undo(), true);
    assert.equal(colorOf(e, 'BBB'), null);
    assert.equal(colorOf(e, 'AAA'), '#FFFF00');
    assert.equal(e.commands.undo(), true);
    assert.deepEqual(clean(e.state.doc), original);
    assert.equal(e.commands.redo(), true);
    assert.equal(colorOf(e, 'AAA'), '#FFFF00');
  } finally { e.destroy(); f.close(); }
});

test('picking a color applies it immediately; selection formatting and clear never replace the next color', () => {
  const f = fixture(), e = createEditor();
  try {
    f.activate(e); selectWord(e, 'AAA'); f.choose('#00FF00');
    assert.equal(colorOf(e, 'AAA'), '#00FF00');
    selectWord(e, 'BBB'); e.commands.setHighlight('#FF0000');
    selectWord(e, 'BBB');
    assert.equal(f.main().dataset.color, '#00FF00');
    f.main().click(); assert.equal(colorOf(e, 'BBB'), '#00FF00');
    selectWord(e, 'BBB');
    f.open(); f.dom.window.document.querySelector('[data-office-highlight-action="clear"]').click();
    assert.equal(colorOf(e, 'BBB'), 'transparent');
    assert.equal(f.main().dataset.color, '#00FF00');
    selectWord(e, 'CCC'); f.main().click(); assert.equal(colorOf(e, 'CCC'), '#00FF00');
  } finally { e.destroy(); f.close(); }
});

test('next color survives active document changes, toolbar remounts, adapter restart and storage failure', async () => {
  const values = new Map(), storage = { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) };
  const f = fixture(undefined, storage), second = createEditor();
  try {
    f.choose('#00FFFF'); f.activate(second);
    selectWord(second, 'AAA'); f.main().click(); assert.equal(colorOf(second, 'AAA'), '#00FFFF');
    f.area.replaceChildren(toolbar(f.dom.window.document)); await tick();
    assert.equal(f.main().dataset.color, '#00FFFF');
    assert.equal(f.area.querySelectorAll('[data-office-highlight]').length, 1);
    assert.ok(f.area.querySelector('[data-item="btn-highlight"]').closest('[hidden]'));
    f.ui.destroy();
    const restarted = attachHighlightMemory({ getEditor: () => second, toolbarArea: f.area, storage });
    assert.equal(f.main().dataset.color, '#00FFFF'); restarted.destroy();
    const unavailable = attachHighlightMemory({ getEditor: () => second, toolbarArea: f.area,
      storage: { getItem() { throw new Error('disabled'); }, setItem() { throw new Error('disabled'); } } });
    selectWord(second, 'BBB'); f.choose('#FF00FF'); assert.equal(colorOf(second, 'BBB'), '#FF00FF'); unavailable.destroy();
  } finally { second.destroy(); f.close(); }
});

test('only bounded palette colors are loaded from storage; malformed persistence falls back to yellow', () => {
  for (const stored of ['red', '#FFFF00;display:none', 'none', 'x'.repeat(100000), '{"color":"#00FF00"}']) {
    const f = fixture(undefined, { getItem: () => stored, setItem() {} });
    try { assert.equal(f.main().dataset.color, '#FFFF00'); } finally { f.close(); }
  }
});

test('read-only, IME composition, invalid selection and fresh protection block writes without changing history or remembered color', () => {
  const f = fixture(), e = createEditor();
  try {
    f.activate(e); select(e, 2, 5);
    const original = e.state.doc, depth = undoDepth(e.state), getter = e.doc.protection.get;
    const attempt = () => { f.ui.setEditor(e); f.main().click(); assert.equal(e.state.doc, original); assert.equal(undoDepth(e.state), depth); assert.equal(f.main().dataset.color, '#FFFF00'); assert.equal(f.main().disabled, true); };
    e.setOptions({ editable: false }); attempt();
    e.setOptions({ editable: true, documentMode: 'viewing' }); attempt();
    e.setOptions({ documentMode: 'editing' });
    f.dom.window.document.dispatchEvent(new f.dom.window.CompositionEvent('compositionstart', { bubbles: true })); attempt();
    f.dom.window.document.dispatchEvent(new f.dom.window.CompositionEvent('compositionend', { bubbles: true }));
    let imagePosition;
    e.state.doc.descendants((node, pos) => { if (node.type.name === 'image') imagePosition = pos; });
    e.dispatch(e.state.tr.setSelection(NodeSelection.create(e.state.doc, imagePosition))); attempt();
    selectWord(e, 'AAA');
    for (const get of [() => { throw new Error('unavailable'); }, () => ({}), () => ({ editingRestriction: { enforced: false, formattingRestricted: true }, writeProtection: { enabled: false } })]) {
      e.doc.protection.get = get; attempt();
    }
    e.doc.protection.get = getter;
    e.doc.protection.setEditingRestriction({ mode: 'readOnly' }); attempt();
  } finally { e.destroy(); f.close(); }
});

test('actual DOCX edit, formatting and write protection all reject remembered highlight', async () => {
  const original = await fs.readFile(new URL('../public/samples/basic.docx', import.meta.url));
  for (const fragment of ['<w:documentProtection w:edit="comments" w:enforcement="1"/>',
    '<w:documentProtection w:edit="forms" w:enforcement="1"/>', '<w:documentProtection w:edit="readOnly" w:enforcement="1"/>',
    '<w:documentProtection w:edit="none" w:enforcement="0" w:formatting="1"/>', '<w:writeProtection w:recommended="1"/>']) {
    const zip = await JSZip.loadAsync(original), xml = await zip.file('word/settings.xml').async('string');
    zip.file('word/settings.xml', xml.replace('</w:settings>', fragment + '</w:settings>'));
    const e = await Editor.open(await zip.generateAsync({ type: 'nodebuffer' }), { telemetry: { enabled: false } });
    const f = fixture(e);
    try {
      select(e, 2, 6); const doc = e.state.doc, depth = undoDepth(e.state);
      f.main().click(); assert.equal(e.state.doc, doc, fragment); assert.equal(undoDepth(e.state), depth, fragment);
      assert.equal(f.main().disabled, true);
    } finally { f.close(); }
  }
});

test('caret highlighting affects subsequently typed text and clears explicitly with native undo available', () => {
  const f = fixture(), e = createEditor();
  try {
    f.activate(e); select(e, 3); f.choose('#FF00FF');
    e.dispatch(e.state.tr.insertText('X'));
    assert.equal(colorOf(e, 'X'), '#FF00FF');
    f.open(); f.dom.window.document.querySelector('[data-office-highlight-action="clear"]').click();
    e.dispatch(e.state.tr.insertText('Y'));
    assert.equal(colorOf(e, 'Y'), 'transparent');
    assert.equal(f.main().dataset.color, '#FF00FF');
    assert.ok(undoDepth(e.state) > 0);
  } finally { e.destroy(); f.close(); }
});

test('text in content controls rejects highlighting before native commands can change the document', () => {
  const e = new Editor({ isHeadless: true, extensions: getStarterExtensions(), loadFromSchema: true,
    telemetry: { enabled: false }, content: { type: 'doc', content: [p({ type: 'structuredContent',
      attrs: { id: 'LOCKED', lockMode: 'sdtContentLocked' }, content: [run(text('CONTROL'))] })] } });
  const f = fixture(e);
  try {
    selectWord(e, 'CONTROL'); const doc = e.state.doc;
    f.main().click(); assert.equal(e.state.doc, doc); assert.equal(undoDepth(e.state), 0);
    assert.equal(f.main().disabled, true);
  } finally { f.close(); }
});

test('palette dismissal and adapter destroy remove owned UI and restore native toolbar state', () => {
  const f = fixture();
  try {
    f.open(); const palette = f.dom.window.document.querySelector('[data-office-highlight-palette]');
    assert.equal(palette.hidden, false);
    f.dom.window.document.dispatchEvent(new f.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.equal(palette.hidden, true);
    f.open(); f.dom.window.document.body.dispatchEvent(new f.dom.window.MouseEvent('pointerdown', { bubbles: true }));
    assert.equal(palette.hidden, true);
    const native = f.area.querySelector('[data-item="btn-highlight"]').closest('.sd-toolbar-item');
    f.ui.destroy();
    assert.equal(native.hidden, false); assert.equal(native.hasAttribute('aria-hidden'), false);
    assert.equal(f.area.querySelector('[data-office-highlight]'), null);
    assert.equal(f.dom.window.document.querySelector('[data-office-highlight-palette]'), null);
  } finally { f.close(); }
});

for (const nativeItemClass of ['sd-toolbar-item', 'native-highlight-trigger']) {
  test(`replacement highlight actions stay outside native dropdown trigger wrappers (${nativeItemClass})`, async () => {
    const f = fixture(), document = f.dom.window.document;
    try {
      const item = document.createElement('div'); item.className = 'sd-toolbar-item-ctn';
      item.innerHTML = `<div class="native-dropdown-trigger"><span class="native-tooltip-trigger"><div class="${nativeItemClass}" role="button"><div class="sd-toolbar-button" data-item="btn-highlight"></div></div></span></div>`;
      const nativeMenu = document.createElement('div'); nativeMenu.hidden = true;
      const nativeBlack = document.createElement('div'); nativeBlack.className = 'sd-option';
      nativeBlack.setAttribute('role', 'menuitem'); nativeBlack.setAttribute('aria-label', 'black'); nativeBlack.tabIndex = 0;
      nativeMenu.append(nativeBlack); document.body.append(nativeMenu);
      // The pinned toolbar wraps its highlight item in a dropdown and tooltip.
      // Its ancestor trigger handles a bubbling click, then focuses the first
      // native color. This real DOM focus sequence used to close our palette.
      item.querySelector('.native-dropdown-trigger').addEventListener('click', () => {
        nativeMenu.hidden = false; nativeBlack.focus();
      });
      f.area.replaceChildren(item); await tick();
      f.open();
      const palette = document.querySelector('[data-office-highlight-palette]');
      assert.equal(palette.hidden, false, 'our palette remains available after its opener click');
      assert.equal(nativeMenu.hidden, true, 'opening our palette never opens the native color menu');
      assert.notEqual(document.activeElement, nativeBlack);
      document.querySelector('[data-office-highlight-color="#FFFF00"]').click();
      assert.equal(f.main().dataset.color, '#FFFF00');
      assert.equal(nativeMenu.hidden, true);
      f.open();
      const otherInput = document.createElement('input'); document.body.append(otherInput); otherInput.focus();
      assert.equal(palette.hidden, true, 'moving focus to another control still dismisses our palette');
      f.ui.destroy();
      assert.equal(item.hidden, false, 'destroy restores the complete native item container');
    } finally { f.close(); }
  });
}

test('native body AllSelection can highlight every text while keeping images',()=>{
 const f=fixture(),e=createEditor();try{f.activate(e);const before=clean(e.state.doc);e.dispatch(e.state.tr.setSelection(new AllSelection(e.state.doc)));assert.equal(f.main().disabled,false);f.main().click();assert.equal(colorOf(e,'AAA'),'#FFFF00');assert.equal(colorOf(e,'KEEP'),'#FFFF00');let images=0;e.state.doc.descendants(n=>{if(n.type.name==='image')images++;});assert.equal(images,1);e.commands.undo();assert.deepEqual(clean(e.state.doc),before);}finally{e.destroy();f.close();}
});
