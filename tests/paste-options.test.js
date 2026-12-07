import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { TextSelection, Plugin, PluginKey } from '@tiptap/pm/state';
import { undoDepth, closeHistory } from '@tiptap/pm/history';
import { JSDOM } from 'jsdom';
import fs from 'node:fs/promises';
import JSZip from 'jszip';

const environment = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true });
for (const name of ['window', 'document', 'Document', 'ShadowRoot', 'screen', 'navigator', 'Node', 'HTMLElement', 'Element', 'DOMParser', 'MutationObserver', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame']) {
  const value = ['getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame'].includes(name) ? environment.window[name].bind(environment.window) : environment.window[name];
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
}
after(() => environment.window.close());
// JSDOM has no layout engine. Supply geometry only for the kernel's undo
// scroll hook; this suite makes no claims about caret or popover coordinates.
environment.window.Range.prototype.getClientRects = () => [];
environment.window.Range.prototype.getBoundingClientRect = () => ({ top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 });
const { Editor, getStarterExtensions, helpers } = await import('superdoc/super-editor');
const api = await import('../src/paste-options.js').catch(() => ({}));
const editing = await import('../src/basic-editing.js');
const text = (value, marks = []) => ({ type: 'text', text: value, marks });
const run = (...content) => ({ type: 'run', content });
const p = (...content) => ({ type: 'paragraph', content });
const clean = doc => JSON.parse(JSON.stringify(doc.toJSON(), (key, value) => key === 'sdBlockRev' ? undefined : value));
const rich = { text: 'BOLDLINK', html: '<p><span style="font-family:Arial;font-size:40pt;font-weight:bold">BOLD</span><a href="https://example.com">LINK</a></p>' };
function setup(content = [p(run(text('BEFOREAFTER', [{ type: 'textStyle', attrs: { fontFamily: '宋体', fontSize: '12pt' } }]))), p(run(text('KEEP')))]) {
  const host = document.createElement('div'); document.body.append(host);
  const editor = new Editor({ element: host, extensions: getStarterExtensions(), loadFromSchema: true, telemetry: { enabled: false }, content: { type: 'doc', content } });
  editor.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 8)).setMeta('addToHistory', false));
  const notices = []; let active = editor, busy = false;
  const options = api.attachPasteOptions({ getEditor: () => active, container: document, notify: (message, error) => notices.push({ message, error }), isBusy: () => busy });
  options.setEditor(editor);
  return { editor, options, notices, initialDepth: undoDepth(editor.state), setActive: value => { active = value; options.setEditor(value); }, setBusy: value => { busy = value; }, dispose: () => { options.destroy(); editor.destroy(); host.remove(); } };
}
function paste(editor, clipboard = rich) {
  const event = new window.Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', { value: { types: Object.keys(clipboard).map(key => key === 'html' ? 'text/html' : key === 'native' ? 'application/x-superdoc-slice' : 'text/plain'), getData: type => type === 'text/html' ? clipboard.html ?? '' : type === 'text/plain' ? clipboard.text ?? '' : type === 'application/x-superdoc-slice' ? clipboard.native ?? '' : '', files: [] } });
  editor.view.dom.dispatchEvent(event); return event;
}
function key(type, key, extra = {}, target = document) { const event = new window.KeyboardEvent(type, { key, bubbles: true, cancelable: true, ...extra }); target.dispatchEvent(event); return event; }
const button = () => document.querySelector('[data-paste-options-trigger]');
const menu = () => document.querySelector('[data-paste-options-menu]');
function choose(mode) { button().click(); menu().querySelector(`[data-paste-mode="${mode}"]`).click(); }
function boldStyle(editor) {
  let pos, node;
  editor.state.doc.descendants((value, offset) => { if (value.isText && value.text === 'BOLD') { node = value; pos = offset; } });
  return { node, style: pos === undefined ? {} : helpers.getFormattingStateAtPos(editor.state, pos + 1, editor).resolvedRunProperties };
}

test('paste options attach API is available', () => assert.equal(typeof api.attachPasteOptions, 'function'));

test('controlled native paste shows an adjacent options button, replays modes twice, and undoes as one logical paste', () => {
  const t = setup();
  try {
    const before = clean(t.editor.state.doc);
    assert.ok(!button() || button().hidden);
    assert.equal(paste(t.editor).defaultPrevented, true);
    assert.equal(t.editor.state.doc.textContent, 'BEFOREBOLDLINKAFTERKEEP');
    assert.equal(button().hidden, false, JSON.stringify(t.notices));
    assert.equal(boldStyle(t.editor).style.fontFamily.ascii, 'Arial', JSON.stringify(t.notices));
    choose('match');
    assert.equal(t.editor.state.doc.textContent, 'BEFOREBOLDLINKAFTERKEEP');
    assert.equal(boldStyle(t.editor).style.fontFamily.ascii, '宋体', JSON.stringify(t.notices));
    assert.equal(boldStyle(t.editor).style.fontSize, 24);
    choose('text');
    assert.equal(t.editor.state.doc.textContent, 'BEFOREBOLDLINKAFTERKEEP');
    let sourceBold = false, sourceLink = false;
    t.editor.state.doc.descendants(node => { if (node.isText && node.text.includes('BOLDLINK')) { sourceBold ||= node.marks.some(mark => mark.type.name === 'bold'); sourceLink ||= node.marks.some(mark => mark.type.name === 'link'); } });
    assert.equal(sourceBold, false); assert.equal(sourceLink, false);
    choose('source');
    assert.equal(boldStyle(t.editor).style.fontFamily.ascii, 'Arial', JSON.stringify(t.notices));
    assert.equal(undoDepth(t.editor.state), t.initialDepth + 1);
    assert.equal(t.editor.commands.undo(), true);
    assert.deepEqual(clean(t.editor.state.doc), before);
    assert.equal(button().hidden, true);
    assert.equal(t.editor.commands.redo(), true);
    assert.equal(t.editor.state.doc.textContent, 'BEFOREBOLDLINKAFTERKEEP');
  } finally { t.dispose(); }
});

test('replay replaces an actual selected range without duplicates or touching outside paragraphs', () => {
  const t = setup();
  try {
    t.editor.dispatch(t.editor.state.tr.setSelection(TextSelection.create(t.editor.state.doc, 4, 8)));
    const before = clean(t.editor.state.doc), tail = clean(t.editor.state.doc.lastChild);
    paste(t.editor, { text: 'A\nB', html: '<p><b>A</b></p><p><i>B</i></p>' });
    assert.equal(t.editor.state.doc.textContent, 'BEABAFTERKEEP');
    choose('text'); choose('source'); choose('match');
    assert.equal(t.editor.state.doc.textContent, 'BEABAFTERKEEP');
    assert.deepEqual(clean(t.editor.state.doc.lastChild), tail);
    assert.equal(undoDepth(t.editor.state), t.initialDepth + 1);
    assert.equal(t.editor.commands.undo(), true);
    assert.deepEqual(clean(t.editor.state.doc), before);
  } finally { t.dispose(); }
});

test('Ctrl alone opens accessible K/M/T menu without stealing Ctrl+C, Ctrl+Z, ordinary letters or composition', () => {
  const t = setup();
  try {
    paste(t.editor);
    key('keydown', 'Control', { ctrlKey: true }); key('keyup', 'Control');
    assert.equal(menu().hidden, false);
    assert.match(menu().textContent, /K.*M.*T/s);
    assert.equal(key('keydown', 'm').defaultPrevented, true);
    assert.equal(boldStyle(t.editor).style.fontFamily.ascii, '宋体');
    assert.equal(key('keydown', 't').defaultPrevented, false);
    key('keydown', 'Control', { ctrlKey: true });
    assert.equal(key('keydown', 'c', { ctrlKey: true }).defaultPrevented, false);
    key('keyup', 'Control'); assert.equal(menu().hidden, true);
    key('keydown', 'Control', { ctrlKey: true });
    assert.equal(key('keydown', 'z', { ctrlKey: true }).defaultPrevented, false);
    key('keyup', 'Control'); assert.equal(menu().hidden, true);
    key('keydown', 'Control', { ctrlKey: true });
    assert.equal(key('keydown', 'Process', { isComposing: true, keyCode: 229 }).defaultPrevented, false);
    key('keyup', 'Control'); assert.equal(menu().hidden, true);
    assert.equal(button().hidden, true);
  } finally { t.dispose(); }
});

test('later typing, selection changes and tab switches expire options without rolling back user history', () => {
  for (const cause of ['typing', 'selection', 'tab']) {
    const t = setup();
    try {
      paste(t.editor);
      const oldOption = menu().querySelector('[data-paste-mode="text"]');
      if (cause === 'typing') t.editor.dispatch(closeHistory(t.editor.state.tr.insertText('LATER')));
      if (cause === 'selection') t.editor.dispatch(t.editor.state.tr.setSelection(TextSelection.create(t.editor.state.doc, 3)));
      if (cause === 'tab') t.setActive(null);
      const doc = t.editor.state.doc, depth = undoDepth(t.editor.state);
      oldOption.click();
      assert.equal(t.editor.state.doc, doc);
      assert.equal(undoDepth(t.editor.state), depth);
      assert.equal(button().hidden, true);
      if (cause === 'typing') { t.editor.commands.undo(); assert.equal(t.editor.state.doc.textContent, 'BEFOREBOLDLINKAFTERKEEP'); }
    } finally { t.dispose(); }
  }
});

test('protected and busy native paste are rejected, empty clipboard creates no option or undo, and UI fields retain native paste', () => {
  const t = setup();
  try {
    const doc = t.editor.state.doc;
    t.setBusy(true); assert.equal(paste(t.editor).defaultPrevented, true); assert.equal(t.editor.state.doc, doc);
    t.setBusy(false); paste(t.editor, { text: '', html: '' }); assert.equal(t.editor.state.doc, doc); assert.equal(undoDepth(t.editor.state), t.initialDepth);
    const input = document.createElement('input'); document.body.append(input);
    const event = new window.Event('paste', { bubbles: true, cancelable: true }); input.dispatchEvent(event);
    assert.equal(event.defaultPrevented, false); input.remove();
    assert.equal(t.editor.doc.protection.setEditingRestriction({ mode: 'readOnly' }).success, true);
    const protectedDoc = t.editor.state.doc, depth = undoDepth(t.editor.state);
    assert.equal(paste(t.editor).defaultPrevented, true);
    assert.equal(t.editor.state.doc, protectedDoc); assert.equal(undoDepth(t.editor.state), depth);
    assert.ok(t.notices.some(item => /保护/.test(item.message)));
  } finally { t.dispose(); }
});

test('candidate preparation validates before dispatch and preserves the original immutable editor state', () => {
  const t = setup();
  try {
    const state = t.editor.state, target = editing.capturePasteTarget(t.editor);
    for (const mode of ['source', 'match', 'text']) {
      const candidate = editing.preparePasteTransaction(t.editor, rich, mode, target);
      assert.equal(t.editor.state, state);
      assert.equal(candidate.doc.textContent, 'BEFOREBOLDLINKAFTERKEEP');
    }
  } finally { t.dispose(); }
});

test('reselect then type keeps the later edit and paste in separate native undo events', () => {
  const t = setup();
  try {
    const before = clean(t.editor.state.doc);
    paste(t.editor); choose('match'); choose('text');
    t.editor.dispatch(t.editor.state.tr.insertText('LATER'));
    assert.equal(t.editor.state.doc.textContent, 'BEFOREBOLDLINKLATERAFTERKEEP');
    assert.equal(undoDepth(t.editor.state), t.initialDepth + 2);
    t.editor.commands.undo(); assert.equal(t.editor.state.doc.textContent, 'BEFOREBOLDLINKAFTERKEEP');
    t.editor.commands.undo(); assert.deepEqual(clean(t.editor.state.doc), before);
  } finally { t.dispose(); }
});

test('preparing replay link candidates never registers converter relationships or numbering', () => {
  const t = setup();
  try {
    const state = t.editor.state, xml = JSON.stringify(t.editor.converter.convertedXml), numbering = JSON.stringify(t.editor.converter.numbering);
    for (const mode of ['source', 'match']) {
      const candidate = editing.preparePasteTransaction(t.editor, rich, mode, editing.capturePasteTarget(t.editor), { deferLinkRelationships: true });
      assert.ok(candidate.doc.textContent.includes('BOLDLINK'));
      assert.equal(JSON.stringify(t.editor.converter.convertedXml), xml);
      assert.equal(JSON.stringify(t.editor.converter.numbering), numbering);
      assert.equal(t.editor.state, state);
    }
  } finally { t.dispose(); }
});

test('resource and Word metadata clipboards stay available to native paste without speculative parsing or text loss', () => {
  for (const html of ['<p>A<img src="data:image/png;base64,AAAA"></p>', '<table><tr><td>A</td></tr></table>', '<ul><li>A</li></ul>', '<p class="MsoNormal"><span style="mso-element:field-begin">A</span></p>', '<span hidden data-superdoc-slice="{}"></span><p>A</p>']) {
    const t = setup();
    try {
      const before = t.editor.state.doc, xml = JSON.stringify(t.editor.converter.convertedXml), numbering = JSON.stringify(t.editor.converter.numbering);
      // Stop at the native boundary: the paste module must delegate the exact
      // original event, not parse resources speculatively or convert to text.
      let delegated;
      t.editor.view.dom.addEventListener('paste', event => { delegated = { prevented: event.defaultPrevented, html: event.clipboardData.getData('text/html') }; event.stopImmediatePropagation(); }, { capture: true, once: true });
      const event = paste(t.editor, { text: 'SAFE', html });
      assert.equal(event.defaultPrevented, false);
      assert.deepEqual(delegated, { prevented: false, html });
      assert.equal(t.editor.state.doc, before);
      assert.equal(JSON.stringify(t.editor.converter.convertedXml), xml);
      assert.equal(JSON.stringify(t.editor.converter.numbering), numbering);
      assert.ok(t.notices.some(item => /暂不支持切换/.test(item.message)));
      assert.equal(button().hidden, true);
    } finally { t.dispose(); }
  }
});

test('protection changed after paste blocks a mode choice and repeated tab activation removes its plugin cleanly', () => {
  const t = setup();
  try {
    t.setActive(null); t.setActive(t.editor); t.setActive(t.editor);
    paste(t.editor);
    assert.equal(t.editor.doc.protection.setEditingRestriction({ mode: 'readOnly' }).success, true);
    const before = t.editor.state.doc, depth = undoDepth(t.editor.state);
    choose('text');
    assert.equal(t.editor.state.doc, before); assert.equal(undoDepth(t.editor.state), depth);
    assert.equal(button().hidden, true);
  } finally { t.dispose(); }
});

test('deferred href relationships export to a DOCX hyperlink and reopen after repeated mode selection', async () => {
  const bytes = await fs.readFile(new URL('../public/samples/basic.docx', import.meta.url));
  const host = document.createElement('div'); document.body.append(host);
  const editor = await Editor.open(bytes, { element: host, telemetry: { enabled: false } });
  const options = api.attachPasteOptions({ getEditor: () => editor, container: document });
  try {
    let position;
    editor.state.doc.descendants((node, pos) => { if (node.isText && node.text === '手动输入位置：') position = pos + 3; });
    assert.ok(position); editor.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, position)));
    paste(editor); choose('text'); choose('match'); choose('source');
    const output = await editor.exportDocx();
    const buffer = output instanceof Blob ? Buffer.from(await output.arrayBuffer()) : output;
    const zip = await JSZip.loadAsync(buffer), xml = await zip.file('word/document.xml').async('string'), rels = await zip.file('word/_rels/document.xml.rels').async('string');
    assert.match(xml, /<w:hyperlink\b/); assert.match(rels, /Target="https:\/\/example.com"/);
    const reopened = await Editor.open(buffer, { telemetry: { enabled: false } });
    try {
      let href;
      reopened.state.doc.descendants(node => { if (node.isText && node.text === 'LINK') href = node.marks.find(mark => mark.type.name === 'link')?.attrs.href; });
      assert.equal(href, 'https://example.com');
    } finally { reopened.destroy(); }
  } finally { options.destroy(); editor.destroy(); host.remove(); }
});

test('Ctrl+Shift+V keeps plain text semantics even when its native event carries rich or resource HTML', () => {
  const t = setup();
  try {
    key('keydown', 'v', { ctrlKey: true, shiftKey: true }, t.editor.view.dom);
    assert.equal(paste(t.editor, { text: 'PLAIN', html: '<p><b>RICH</b><img src="data:image/png;base64,AA=="></p>' }).defaultPrevented, true);
    assert.equal(t.editor.state.doc.textContent, 'BEFOREPLAINAFTERKEEP');
    assert.equal(button().hidden, false);
  } finally { t.dispose(); }
});

test('ordinary native SuperDoc copy payload retains source bold/font and offers all three post-paste modes', () => {
  const host = document.createElement('div'); document.body.append(host);
  const source = new Editor({ element: host, extensions: getStarterExtensions(), loadFromSchema: true, telemetry: { enabled: false }, content: { type: 'doc', content: [p(run(text('COPIED', [{ type: 'bold' }, { type: 'textStyle', attrs: { fontFamily: 'Arial', fontSize: '40pt' } }])))] } });
  const t = setup();
  try {
    source.dispatch(source.state.tr.setSelection(TextSelection.create(source.state.doc, 2, 8)));
    source.commands.setHighlight('#FFFF00');
    source.view.focus();
    const values = {}, copy = new window.Event('copy', { bubbles: true, cancelable: true });
    Object.defineProperty(copy, 'clipboardData', { value: { clearData: () => { for (const key of Object.keys(values)) delete values[key]; }, setData: (type, value) => { values[type] = value; }, getData: type => values[type] ?? '' } });
    source.view.dom.dispatchEvent(copy);
    assert.ok(values['text/html']); assert.match(values['text/html'], /data-superdoc-slice/);
    const before = clean(t.editor.state.doc);
    paste(t.editor, { text: values['text/plain'], html: values['text/html'] });
    assert.equal(button().hidden, false, JSON.stringify(t.notices));
    assert.equal(t.editor.state.doc.textContent, 'BEFORECOPIEDAFTERKEEP');
    const inspect = () => {
      let result;
      t.editor.state.doc.descendants((node, pos) => { if (node.isText && node.text === 'COPIED') result = { node, props: helpers.getFormattingStateAtPos(t.editor.state, pos + 1, t.editor).resolvedRunProperties }; });
      return result;
    };
    assert.equal(inspect().props.fontFamily.ascii, 'Arial'); assert.ok(inspect().node.marks.some(mark => mark.type.name === 'bold'));
    assert.ok(inspect().node.marks.some(mark=>mark.type.name==='highlight'&&mark.attrs.color.toUpperCase()==='#FFFF00'));
    choose('match'); assert.equal(inspect().props.fontFamily.ascii, '宋体'); assert.ok(inspect().node.marks.some(mark => mark.type.name === 'bold'));
    choose('text'); assert.equal(t.editor.state.doc.textContent, 'BEFORECOPIEDAFTERKEEP');
    t.editor.commands.undo(); assert.deepEqual(clean(t.editor.state.doc), before);
  } finally { t.dispose(); source.destroy(); host.remove(); }
});

test('ordinary Word and WPS text metadata still exposes three modes with inline font and emphasis preserved', () => {
  const t = setup();
  try {
    const before = clean(t.editor.state.doc);
    paste(t.editor, { text: 'WPS', html: '<html xmlns:o="urn:schemas-microsoft-com:office:office"><head><meta name="Generator" content="WPS"><style>p.MsoNormal{mso-style-name:正文}</style></head><body><!--[if gte mso 9]><![endif]--><p class="MsoNormal" style="text-align:right"><b><span style="font-family:Arial;font-size:24pt;mso-ascii-font-family:Arial">WPS</span></b><o:p></o:p></p></body></html>' });
    assert.equal(button().hidden, false, JSON.stringify(t.notices));
    const inspect = () => {
      let result;
      t.editor.state.doc.descendants((node, pos) => { if (node.isText && node.text === 'WPS') result = { node, props: helpers.getFormattingStateAtPos(t.editor.state, pos + 1, t.editor).resolvedRunProperties }; });
      return result;
    };
    assert.equal(inspect().props.fontFamily.ascii, 'Arial'); assert.ok(inspect().node.marks.some(mark => mark.type.name === 'bold'));
    choose('match'); assert.equal(inspect().props.fontFamily.ascii, '宋体');
    choose('text'); assert.equal(t.editor.state.doc.textContent, 'BEFOREWPSAFTERKEEP');
    t.editor.commands.undo(); assert.deepEqual(clean(t.editor.state.doc), before);
  } finally { t.dispose(); }
});

test('an apparently simple native slice never hides actual visible image or table content from native paste', () => {
  const t = setup();
  try {
    const slice = window.btoa(JSON.stringify({ content: [text('VISIBLE')] }));
    const html = `<div style="display:none" data-superdoc-slice="${slice}"></div><p>VISIBLE<img src="data:image/png;base64,AAAA"></p>`;
    let delegated = false;
    t.editor.view.dom.addEventListener('paste', event => { delegated = !event.defaultPrevented; event.stopImmediatePropagation(); }, { capture: true, once: true });
    paste(t.editor, { text: 'VISIBLE', html });
    assert.equal(delegated, true); assert.equal(button().hidden, true);
  } finally { t.dispose(); }
});

test('a filtered external edit cannot make subsequent typing merge into the paste undo event', () => {
  const t = setup();
  try {
    t.editor.registerPlugin(new Plugin({ key: new PluginKey('rejectPasteTest'), filterTransaction: tr => !tr.getMeta('rejectThis') }));
    paste(t.editor); choose('match');
    const before = t.editor.state.doc;
    t.editor.dispatch(t.editor.state.tr.insertText('REJECTED').setMeta('rejectThis', true));
    assert.equal(t.editor.state.doc, before);
    t.editor.dispatch(t.editor.state.tr.insertText('LATER'));
    assert.equal(undoDepth(t.editor.state), t.initialDepth + 2);
    t.editor.commands.undo(); assert.equal(t.editor.state.doc.textContent, 'BEFOREBOLDLINKAFTERKEEP');
  } finally { t.dispose(); }
});

test('a later stored-mark or history-boundary transaction expires paste options without undoing that change', () => {
  for (const cause of ['marks', 'history']) {
    const t = setup();
    try {
      paste(t.editor);
      const action = menu().querySelector('[data-paste-mode="text"]');
      if (cause === 'marks') t.editor.dispatch(t.editor.state.tr.setStoredMarks([t.editor.state.schema.marks.italic.create()]));
      else t.editor.dispatch(closeHistory(t.editor.state.tr));
      const doc = t.editor.state.doc, marks = t.editor.state.storedMarks, depth = undoDepth(t.editor.state);
      action.click();
      assert.equal(t.editor.state.doc, doc); assert.equal(t.editor.state.storedMarks, marks); assert.equal(undoDepth(t.editor.state), depth);
      assert.equal(button().hidden, true);
    } finally { t.dispose(); }
  }
});

test('oversized original text, HTML and native JSON are rejected before either replay parsing or native delegation', () => {
  for (const kind of ['text', 'html', 'native']) {
    const t = setup();
    try {
      const clipboard = { text: 'SAFE', html: '<p>SAFE</p>', [kind]: 'A'.repeat(2 * 1024 * 1024 + 1) };
      let delegated = false;
      t.editor.view.dom.addEventListener('paste', event => { delegated = true; event.stopImmediatePropagation(); }, { capture: true, once: true });
      const doc = t.editor.state.doc, xml = JSON.stringify(t.editor.converter.convertedXml), depth = undoDepth(t.editor.state);
      const event = paste(t.editor, clipboard);
      assert.equal(event.defaultPrevented, true); assert.equal(delegated, false);
      assert.equal(t.editor.state.doc, doc); assert.equal(undoDepth(t.editor.state), depth); assert.equal(JSON.stringify(t.editor.converter.convertedXml), xml);
      assert.equal(button().hidden, true); assert.ok(t.notices.some(item => /过大/.test(item.message)));
    } finally { t.dispose(); }
  }
});

test('simple Word stylesheet classes preserve their source font before matching destination format', () => {
  const t = setup();
  try {
    paste(t.editor, { text: 'CLASS', html: '<style>p.MsoNormal {font-family: Arial; font-size: 24pt; font-weight:bold; mso-style-name:正文}</style><p class="MsoNormal">CLASS</p>' });
    assert.equal(button().hidden, false, JSON.stringify(t.notices));
    const inspect = () => {
      let result;
      t.editor.state.doc.descendants((node, pos) => { if (node.isText && node.text === 'CLASS') result = helpers.getFormattingStateAtPos(t.editor.state, pos + 1, t.editor).resolvedRunProperties; });
      return result;
    };
    assert.equal(inspect().fontFamily.ascii, 'Arial'); assert.equal(inspect().fontSize, 48); assert.equal(inspect().bold, true);
    choose('match'); assert.equal(inspect().fontFamily.ascii, '宋体'); assert.equal(inspect().bold, true);
  } finally { t.dispose(); }
});

test('conditional Word object markup remains native instead of consuming an empty formatted paste', () => {
  const t = setup();
  try {
    const before = t.editor.state.doc;
    let delegated = false;
    t.editor.view.dom.addEventListener('paste', event => { delegated = !event.defaultPrevented; event.stopImmediatePropagation(); }, { capture: true, once: true });
    paste(t.editor, { text: '', html: '<p><!--[if gte vml 1]><v:shape><v:imagedata src="image.png"/></v:shape><![endif]--></p>' });
    assert.equal(delegated, true); assert.equal(t.editor.state.doc, before); assert.equal(button().hidden, true);
  } finally { t.dispose(); }
});

test('real native mixed Latin, East Asian and complex-script source slots survive source-text-source and DOCX reopen', async () => {
  const sourceHost = document.createElement('div'), targetHost = document.createElement('div'); document.body.append(sourceHost, targetHost);
  const first = { fontFamily: 'Arial', eastAsiaFontFamily: '宋体', csFontFamily: 'Tahoma', fontSize: '20pt' };
  const second = { fontFamily: 'Times New Roman', eastAsiaFontFamily: '黑体', csFontFamily: 'Traditional Arabic', fontSize: '11pt' };
  const source = new Editor({ element: sourceHost, extensions: getStarterExtensions(), loadFromSchema: true, telemetry: { enabled: false }, content: { type: 'doc', content: [p(run(text('ABC中文', [{ type: 'textStyle', attrs: first }])), run(text('XYZ汉字', [{ type: 'textStyle', attrs: second }])))] } });
  const editor = await Editor.open(await fs.readFile(new URL('../public/samples/basic.docx', import.meta.url)), { element: targetHost, telemetry: { enabled: false } });
  const notices = [], options = api.attachPasteOptions({ getEditor: () => editor, container: document, notify: message => notices.push(message) });
  try {
    source.dispatch(source.state.tr.setSelection(TextSelection.create(source.state.doc, 2, source.state.doc.firstChild.nodeSize - 2)));
    source.view.focus();
    const values = {}, copy = new window.Event('copy', { bubbles: true, cancelable: true });
    Object.defineProperty(copy, 'clipboardData', { value: { clearData: () => { for (const key of Object.keys(values)) delete values[key]; }, setData: (type, value) => { values[type] = value; }, getData: type => values[type] ?? '' } });
    source.view.dom.dispatchEvent(copy);
    assert.ok(values['application/x-superdoc-slice']);
    let position;
    editor.state.doc.descendants((node, pos) => { if (node.isText && node.text === '手动输入位置：') position = pos + 3; });
    editor.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, position)));
    const before = clean(editor.state.doc), depth = undoDepth(editor.state);
    const surroundingFont = structuredClone(helpers.getFormattingStateAtPos(editor.state, position, editor).resolvedRunProperties);
    const expected = [
      { text: 'ABC中文', fontFamily: 'Arial', eastAsiaFontFamily: '宋体', csFontFamily: 'Tahoma' },
      { text: 'XYZ汉字', fontFamily: 'Times New Roman', eastAsiaFontFamily: '黑体', csFontFamily: 'Traditional Arabic' },
    ];
    const slots = e => {
      const result = [];
      e.state.doc.descendants(node => {
        if (!node.isText || !['ABC中文', 'XYZ汉字'].includes(node.text)) return;
        const attrs = node.marks.find(mark => mark.type.name === 'textStyle')?.attrs;
        result.push({ text: node.text, fontFamily: attrs?.fontFamily, eastAsiaFontFamily: attrs?.eastAsiaFontFamily, csFontFamily: attrs?.csFontFamily });
      });
      return result;
    };
    paste(editor, { text: values['text/plain'], html: values['text/html'], native: values['application/x-superdoc-slice'] });
    assert.equal(button().hidden, false, JSON.stringify(notices));
    assert.deepEqual(slots(editor), expected);
    choose('text'); assert.ok(editor.state.doc.textContent.includes('ABC中文XYZ汉字'));
    choose('source'); assert.deepEqual(slots(editor), expected);
    for (const value of ['手动输', '入位置：']) {
      let resolved;
      editor.state.doc.descendants((node, pos) => { if (node.isText && node.text === value) resolved = helpers.getFormattingStateAtPos(editor.state, pos + 1, editor).resolvedRunProperties; });
      assert.deepEqual(resolved, surroundingFont, `outside ${value}`);
    }
    assert.equal(undoDepth(editor.state), depth + 1);
    editor.commands.undo(); assert.deepEqual(clean(editor.state.doc), before);
    editor.commands.redo(); assert.deepEqual(slots(editor), expected);
    const output = await editor.exportDocx();
    const bytes = output instanceof Blob ? Buffer.from(await output.arrayBuffer()) : output;
    const zip = await JSZip.loadAsync(bytes), xml = await zip.file('word/document.xml').async('string');
    assert.match(xml, /w:eastAsia="宋体"/); assert.match(xml, /w:eastAsia="黑体"/);
    assert.match(xml, /w:cs="Tahoma"/); assert.match(xml, /w:cs="Traditional Arabic"/);
    const reopened = await Editor.open(bytes, { telemetry: { enabled: false } });
    try {
      const actual = [];
      reopened.state.doc.descendants((node, pos) => {
        if (!node.isText || !['ABC中文', 'XYZ汉字'].includes(node.text)) return;
        const family = helpers.getFormattingStateAtPos(reopened.state, pos + 1, reopened).resolvedRunProperties.fontFamily;
        actual.push({ text: node.text, fontFamily: family.ascii, eastAsiaFontFamily: family.eastAsia, csFontFamily: family.cs });
      });
      assert.deepEqual(actual, expected);
    } finally { reopened.destroy(); }
  } finally { options.destroy(); source.destroy(); editor.destroy(); sourceHost.remove(); targetHost.remove(); }
});

test('native source fonts delegate untouched when the parser changes the actual copied text', () => {
  const t = setup();
  try {
    const native = JSON.stringify({ content: [text('  A  中\nB  ', [{ type: 'textStyle', attrs: { fontFamily: 'Arial', eastAsiaFontFamily: '宋体' } }])] });
    let delegated = false;
    t.editor.view.dom.addEventListener('paste', event => { delegated = !event.defaultPrevented; event.stopImmediatePropagation(); }, { capture: true, once: true });
    const doc = t.editor.state.doc, depth = undoDepth(t.editor.state), xml = JSON.stringify(t.editor.converter.convertedXml);
    paste(t.editor, { text: '  A  中\nB  ', html: '<p>A 中 B</p>', native });
    assert.equal(delegated, true); assert.equal(button().hidden, true);
    assert.equal(t.editor.state.doc, doc); assert.equal(undoDepth(t.editor.state), depth); assert.equal(JSON.stringify(t.editor.converter.convertedXml), xml);
    assert.ok(t.notices.some(item => /来源字体.*暂不支持切换/.test(item.message)));
  } finally { t.dispose(); }
});

test('native font spans split a merged HTML text node without applying either font to its neighbours', () => {
  const t = setup();
  try {
    const native = JSON.stringify({ content: [
      text('A中文', [{ type: 'textStyle', attrs: { fontFamily: 'Arial', eastAsiaFontFamily: '宋体', csFontFamily: 'Tahoma' } }]),
      text('B汉字', [{ type: 'textStyle', attrs: { fontFamily: 'Arial', eastAsiaFontFamily: '黑体', csFontFamily: 'Traditional Arabic' } }]),
    ] });
    const before = clean(t.editor.state.doc);
    paste(t.editor, { text: 'A中文B汉字', html: '<p>A中文B汉字</p>', native });
    assert.equal(button().hidden, false, JSON.stringify(t.notices));
    const actual = [];
    t.editor.state.doc.descendants((node, pos) => {
      if (!node.isText) return;
      const family = helpers.getFormattingStateAtPos(t.editor.state, pos + 1, t.editor).resolvedRunProperties.fontFamily;
      actual.push([node.text, family?.ascii, family?.eastAsia, family?.cs]);
    });
    assert.deepEqual(actual, [['BEFORE', '宋体', '宋体', '宋体'], ['A中文', 'Arial', '宋体', 'Tahoma'], ['B汉字', 'Arial', '黑体', 'Traditional Arabic'], ['AFTER', '宋体', '宋体', '宋体'], ['KEEP', undefined, undefined, undefined]]);
    choose('text'); choose('source'); t.editor.commands.undo(); assert.deepEqual(clean(t.editor.state.doc), before);
  } finally { t.dispose(); }
});
