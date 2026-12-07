import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { JSDOM } from 'jsdom';
import { Editor } from 'superdoc/super-editor';
import { SuperToolbar } from 'superdoc';
import { listImages, selectImage } from '../src/basic-image.js';

const typography = await import('../src/typography-ui.js').catch(() => ({}));
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

async function fixture() {
  assert.equal(typeof typography.attachTypographyUi, 'function', 'typography adapter is available');
  const dom = new JSDOM('<body><div id="toolbar"><div data-item="btn-fontFamily"><input class="sd-font-combobox__input" value="Arial"></div><div data-item="btn-fontSize"><input id="inlineTextInput-fontSize" value="12"></div></div><div class="superdoc-page">12pt Arial</div></body>');
  const previousDocument = globalThis.document;
  globalThis.document = dom.window.document;
  Object.defineProperty(dom.window.document.documentElement, 'clientWidth', { value: 1500 });
  // A real native toolbar creates its items before returning for an unmounted selector.
  const native = new SuperToolbar({ selector: '#unmounted' });
  const editor = await Editor.open(await fs.readFile(new URL('../public/samples/basic.docx', import.meta.url)), { telemetry: { enabled: false } });
  native.activeEditor = editor;
  let active = editor;
  const document = dom.window.document;
  const ui = typography.attachTypographyUi({ document, toolbar: document.querySelector('#toolbar'), getEditor: () => active, getToolbar: () => native });
  const size = [...native.toolbarItems, ...native.overflowItems].find(item => item.name.value === 'fontSize');
  const family = [...native.toolbarItems, ...native.overflowItems].find(item => item.name.value === 'fontFamily');
  return { dom, document, native, editor, ui, size, family, setActive(value) { active = value; ui.setEditor(value); }, close() { ui.destroy(); native.destroy(); editor.destroy(); dom.window.close(); globalThis.document = previousDocument; } };
}

test('Chinese size labels distinguish exact standards from custom point sizes without rounding', () => {
  assert.equal(typeof typography.formatChineseFontSize, 'function');
  for (const [value, expected] of [['12pt', '小四'], ['10.5pt', '五号'], ['13pt', '13'], ['13.25pt', '13.25'], ['11.999pt', '11.999'], ['', '']]) assert.equal(typography.formatChineseFontSize(value), expected);
});

test('Chinese, point and legacy unit input retain their exact model sizes', () => {
  for (const [value, expected] of [['小四', 12], ['13', 13], ['13pt', 13], ['13磅', 13], ['13.25 磅', 13.25], ['13.25 PT', 13.25], ['0', null], ['未知', null]]) {
    assert.equal(typography.parseChineseFontSize(value), expected);
  }
});

test('native Chinese choices dispatch their exact point keys to the real editor', async () => {
  const f = await fixture();
  try {
    const originalDoc = f.editor.state.doc;
    const option = f.size.nestedOptions.value.find(option => option.label === '五号');
    assert.equal(option.key, '10.5pt');
    assert.equal(f.size.dropdownValueKey.value, 'key');
    assert.ok(f.size.nestedOptions.value.every(option => !option.label.includes('磅')), 'numeric dropdown labels have no unit suffix');
    assert.equal(f.editor.state.doc, originalDoc, 'localizing controls does not edit the document');
    f.editor.dispatch(f.editor.state.tr.setSelection(f.editor.state.selection.constructor.create(f.editor.state.doc, 3, 8)));
    f.native.emitCommand({ item: f.size, argument: option[f.size.dropdownValueKey.value], option });
    f.native.flushPendingMarkCommands(); // Headless fixture has no focus event to flush the native toolbar queue.
    assert.equal(f.editor.getAttributes('textStyle').fontSize, '10.5pt');
    f.editor.commands.setFontSize('13.25pt');
    f.size.activate({ fontSize: '13.5pt' }); // Resolved native attributes round to half-points; raw text mark is precise.
    assert.equal(f.size.label.value, '13.25');
    assert.equal(f.size.selectedValue.value, '', 'custom size is never falsely selected as a nearby Chinese standard');
  } finally { f.close(); }
});

test('Consolas extends the native font choices once and uses the installed font family', async () => {
  const f = await fixture();
  try {
    f.ui.refresh(); f.ui.refresh();
    const options = f.family.nestedOptions.value.filter(option => option.label === 'Consolas');
    assert.equal(options.length, 1);
    assert.equal(options[0].key, 'Consolas');
    assert.equal(options[0].props.style.fontFamily, 'Consolas');
    assert.ok(f.family.nestedOptions.value.some(option => option.label === 'Arial'));
    f.family.activate({ fontFamily: 'Consolas' });
    assert.equal(f.family.label.value, 'Consolas');
    assert.equal(f.family.selectedValue.value, 'Consolas', 'added font must not highlight the old Arial option');
  } finally { f.close(); }
});

test('selecting an image clears font and size immediately and native refresh cannot revive old text labels', async () => {
  const f = await fixture();
  try {
    f.family.activate({ fontFamily: 'Arial' }); f.size.activate({ fontSize: '12pt' });
    const before = f.editor.state.doc;
    selectImage(f.editor, listImages(f.editor)[0].id);
    f.ui.refresh(); await tick();
    assert.equal(f.family.label.value, ''); assert.equal(f.size.label.value, '');
    assert.equal(f.document.querySelector('.sd-font-combobox__input').value, '');
    assert.equal(f.document.querySelector('#inlineTextInput-fontSize').value, '');
    f.family.activate({ fontFamily: 'Arial' }); f.size.activate({ fontSize: '12pt' });
    assert.equal(f.family.label.value, ''); assert.equal(f.size.label.value, '');
    assert.equal(f.editor.state.doc, before);
    f.editor.dispatch(f.editor.state.tr.setSelection(f.editor.state.selection.constructor.create(f.editor.state.doc, 3)));
    f.size.activate({ fontSize: '12pt' }); f.family.activate({ fontFamily: 'Arial' });
    assert.equal(f.size.label.value, '小四'); assert.equal(f.family.label.value, 'Arial');
    f.setActive(null); assert.equal(f.document.querySelector('#inlineTextInput-fontSize').value, '');
  } finally { f.close(); }
});

test('Chinese input and a nonstandard point label use the native editor command', async () => {
  const f = await fixture();
  try {
    f.editor.dispatch(f.editor.state.tr.setSelection(f.editor.state.selection.constructor.create(f.editor.state.doc, 3, 8)));
    const input = f.document.querySelector('#inlineTextInput-fontSize');
    for (const value of ['13磅', '13pt', '13']) {
      input.value = value; input.dispatchEvent(new f.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      f.native.flushPendingMarkCommands();
      assert.equal(f.editor.getAttributes('textStyle').fontSize, '13pt');
      assert.equal(f.size.label.value, '13');
      assert.equal(input.value, '13');
    }
    input.value = '小四'; input.dispatchEvent(new f.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    f.native.flushPendingMarkCommands();
    assert.equal(f.editor.getAttributes('textStyle').fontSize, '12pt');
    assert.equal(f.document.querySelector('.superdoc-page').textContent, '12pt Arial');
  } finally { f.close(); }
});

test('typography adds no separate distributed-alignment button and preserves native alignment commands', async () => {
  const f = await fixture();
  try {
    const before = f.editor.state.doc;
    assert.equal(f.document.querySelector('[data-office-distribute]'), null);
    const nativeItems = [...f.native.toolbarItems, ...f.native.overflowItems];
    const alignment = nativeItems.find(item => item.name.value === 'textAlign');
    assert.ok(alignment, 'the native alignment control remains available');
    f.editor.dispatch(f.editor.state.tr.setSelection(f.editor.state.selection.constructor.create(f.editor.state.doc, 3, 8)));
    f.native.emitCommand({ item: alignment, argument: 'center' });
    assert.notEqual(f.editor.state.doc, before);
    assert.equal(f.editor.state.doc.child(0).attrs.paragraphProperties.justification, 'center');
  } finally { f.close(); }
});
