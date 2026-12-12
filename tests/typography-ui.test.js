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

test('Chinese font names display intuitively, preserve English fonts, and deduplicate SimSun/宋体', () => {
  assert.equal(typography.formatFontFamilyLabel('SimSun'), '宋体');
  assert.equal(typography.formatFontFamilyLabel('simsun, serif'), '宋体');
  assert.equal(typography.formatFontFamilyLabel('"宋体"'), '宋体');
  assert.equal(typography.formatFontFamilyLabel('SimHei'), '黑体');
  assert.equal(typography.formatFontFamilyLabel('KaiTi'), '楷体');
  assert.equal(typography.formatFontFamilyLabel('FangSong'), '仿宋');
  assert.equal(typography.formatFontFamilyLabel('Microsoft YaHei'), '微软雅黑');
  assert.equal(typography.formatFontFamilyLabel('Times New Roman'), 'Times New Roman');
  assert.equal(typography.formatFontFamilyLabel('Arial'), 'Arial');

  assert.equal(typography.resolveFontFamilyValue('宋体'), 'SimSun');
  assert.equal(typography.resolveFontFamilyValue('SimSun'), 'SimSun');
  assert.equal(typography.resolveFontFamilyValue('simsun'), 'SimSun');
  assert.equal(typography.resolveFontFamilyValue('黑体'), 'SimHei');
  assert.equal(typography.resolveFontFamilyValue('Georgia'), 'Georgia');

  const merged = typography.normalizeFontFamilyOptions([
    { label: 'Arial', key: 'Arial, sans-serif' },
    { label: 'SimHei', key: 'SimHei' },
    { label: '黑体', key: '黑体' },
    { label: 'SimSun', key: 'SimSun' },
    { label: '宋体', key: '宋体' },
    { label: 'Times New Roman', key: 'Times New Roman, serif' },
  ]);
  const songOptions = merged.filter(o => o.label === '宋体' || String(o.label).toLowerCase() === 'simsun' || String(o.key).toLowerCase() === 'simsun');
  const heiOptions = merged.filter(o => o.label === '黑体' || String(o.label).toLowerCase() === 'simhei' || String(o.key).toLowerCase() === 'simhei');
  assert.equal(songOptions.length, 1, 'SimSun and 宋体 must collapse to a single option');
  assert.equal(songOptions[0].label, '宋体');
  assert.equal(songOptions[0].key, 'SimSun');
  assert.equal(heiOptions.length, 1, 'SimHei and 黑体 must collapse to a single option');
  assert.equal(heiOptions[0].label, '黑体');
  assert.equal(heiOptions[0].key, 'SimHei');
  assert.ok(merged.some(o => o.label === 'Arial'), 'English fonts stay intact');
  assert.ok(merged.some(o => o.label === 'Times New Roman'), 'English fonts stay intact');
  assert.ok(merged.some(o => o.label === 'Consolas'), 'Consolas stays intact');
});

test('selecting or typing 宋体/SimSun applies font, exports DOCX, and reopens as 宋体 without duplicates', async () => {
  const f = await fixture();
  try {
    // Inject duplicate document font entries and refresh to verify deduplication.
    f.family.nestedOptions.value = [
      ...f.family.nestedOptions.value,
      { label: 'SimSun', key: 'SimSun', props: { 'data-item': 'btn-fontFamily-option' } },
      { label: '宋体', key: '宋体', props: { 'data-item': 'btn-fontFamily-option' } },
      { label: 'SimHei', key: 'SimHei', props: { 'data-item': 'btn-fontFamily-option' } },
    ];
    f.ui.refresh();
    const songMatches = f.family.nestedOptions.value.filter(o => o.label === '宋体' || String(o.label).toLowerCase() === 'simsun');
    assert.equal(songMatches.length, 1);
    const songOption = songMatches[0];
    assert.equal(songOption.key, 'SimSun');

    // Selecting 宋体 dispatches canonical SimSun and displays 宋体.
    f.editor.dispatch(f.editor.state.tr.setSelection(f.editor.state.selection.constructor.create(f.editor.state.doc, 3, 8)));
    f.native.emitCommand({ item: f.family, argument: songOption.label, option: songOption });
    f.native.flushPendingMarkCommands();
    assert.ok(String(f.editor.getAttributes('textStyle').fontFamily).startsWith('SimSun'));
    f.family.activate({ fontFamily: f.editor.getAttributes('textStyle').fontFamily });
    assert.equal(f.family.label.value, '宋体');
    assert.equal(f.family.selectedValue.value, 'SimSun');
    assert.equal(f.document.querySelector('.sd-font-combobox__input').value, '宋体');

    // Export DOCX and reopen in a fresh editor; toolbar still recognizes 宋体.
    const exported = await f.editor.exportDocx();
    const reopened = await Editor.open(Buffer.from(exported), { telemetry: { enabled: false } });
    try {
      reopened.dispatch(reopened.state.tr.setSelection(reopened.state.selection.constructor.create(reopened.state.doc, 4, 6)));
      const reopenedFamily = reopened.getAttributes('textStyle').fontFamily;
      assert.ok(String(reopenedFamily).startsWith('SimSun'), `expected SimSun after reopen, got ${reopenedFamily}`);
      f.family.activate({ fontFamily: reopenedFamily });
      assert.equal(f.family.label.value, '宋体');
      assert.equal(f.family.selectedValue.value, 'SimSun');
    } finally { reopened.destroy(); }

    // Legacy document value '宋体' also activates cleanly to '宋体' / 'SimSun'.
    f.family.activate({ fontFamily: '宋体' });
    assert.equal(f.family.label.value, '宋体');
    assert.equal(f.family.selectedValue.value, 'SimSun');

    // Typing 'SimSun', 'simsun', 'SimS', and '黑体' into the font combobox all match and apply.
    const input = f.document.querySelector('.sd-font-combobox__input');
    for (const [typed, expectedKey, expectedLabel] of [['SimHei', 'SimHei', '黑体'], ['simsun', 'SimSun', '宋体'], ['SimS', 'SimSun', '宋体'], ['黑体', 'SimHei', '黑体']]) {
      input.value = typed;
      input.dispatchEvent(new f.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      f.native.flushPendingMarkCommands();
      assert.ok(String(f.editor.getAttributes('textStyle').fontFamily).startsWith(expectedKey), `typed ${typed}`);
      assert.equal(f.family.label.value, expectedLabel, `label for ${typed}`);
      assert.equal(f.family.selectedValue.value, expectedKey, `selectedValue for ${typed}`);
    }
  } finally { f.close(); }
});
