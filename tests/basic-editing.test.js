import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { TextSelection } from '@tiptap/pm/state';
import { undoDepth } from '@tiptap/pm/history';
import { JSDOM } from 'jsdom';
import fs from 'node:fs/promises';
import JSZip from 'jszip';

// Native paste is additionally exercised in JSDOM. SuperDoc detects DOM support
// when its module is imported, so install that environment before importing it.
const environment = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true });
for (const name of ['window', 'document', 'screen', 'navigator', 'Node', 'HTMLElement', 'Element', 'DOMParser', 'MutationObserver', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame']) {
  const value = ['getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame'].includes(name) ? environment.window[name].bind(environment.window) : environment.window[name];
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
}
after(() => environment.window.close());
const { Editor, getStarterExtensions, helpers } = await import('superdoc/super-editor');

const api = await import('../src/basic-editing.js');
const text = (value, marks = []) => ({ type: 'text', text: value, marks });
const run = (...content) => ({ type: 'run', content });
const p = (...content) => ({ type: 'paragraph', content });
function editor(content = [p(run(text('Hello hello'))), p(run(text('KEEP')))]) {
  return new Editor({ isHeadless: true, extensions: getStarterExtensions(), loadFromSchema: true,
    content: { type: 'doc', content }, telemetry: { enabled: false } });
}
function select(e, from, to = from) { e.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc, from, to))); }
function clean(doc) { return JSON.parse(JSON.stringify(doc.toJSON(), (key, value) => key === 'sdBlockRev' ? undefined : value)); }

test('public editing API is available', () => {
  for (const name of ['captureEditingScope', 'findMatches', 'navigateMatch', 'replaceMatches', 'capturePasteTarget', 'pasteContent', 'prepareMatchHtml'])
    assert.equal(typeof api[name], 'function', name);
});

test('literal search spans adjacent runs but never spans paragraphs, images or breaks; includes table paragraphs', () => {
  const e = editor([p(run(text('A[', [{ type: 'bold' }])), run(text('B]'))),
    p(run(text('A'), { type: 'image', attrs: { src: 'data:image/png;base64,AA==' } }, text('B'))),
    p(run(text('A'), { type: 'lineBreak' }, text('B'))),
    { type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [p(run(text('A[B]')))] }] }] }]);
  try {
    const scope = api.captureEditingScope(e, 'document');
    const result = api.findMatches(e, '[B]', scope);
    assert.equal(result.matches.length, 2);
    assert.equal(api.findMatches(e, 'AB', scope).matches.length, 0);
    assert.equal(api.findMatches(e, ']A', scope).matches.length, 0);
    assert.equal(api.findMatches(e, '.', scope).matches.length, 0);
  } finally { e.destroy(); }
});

test('frozen selection limits whole matches and is not changed by navigation', () => {
  const e = editor();
  try {
    select(e, 2, 7);
    const scope = api.captureEditingScope(e, 'selection');
    const result = api.findMatches(e, 'Hello', scope);
    assert.equal(result.matches.length, 1);
    api.navigateMatch(e, result, 0);
    assert.deepEqual(e.state.selection.toJSON(), { type: 'text', anchor: 2, head: 7 });
    assert.equal(api.findMatches(e, 'hello', scope).matches.length, 0);
    select(e, 3);
    assert.equal(api.findMatches(e, 'Hello', scope).matches.length, 1);
    assert.throws(() => api.captureEditingScope(e, 'selection'), /选区/);
  } finally { e.destroy(); }
});

test('navigation preserves native selection class and rejects stale or malformed requests', () => {
  const e = editor();
  try {
    select(e, 3);
    const ctor = e.state.selection.constructor;
    const result = api.findMatches(e, 'hello', api.captureEditingScope(e, 'document'));
    api.navigateMatch(e, result, 0);
    assert.equal(e.state.selection.constructor, ctor);
    assert.equal(e.state.doc.textBetween(e.state.selection.from, e.state.selection.to), 'hello');
    assert.throws(() => api.navigateMatch(e, result, 9), /匹配/);
    for (const needle of ['', 'x'.repeat(10001), null]) assert.throws(() => api.findMatches(e, needle, result.scope));
    for (const scope of [{ ...result.scope, from: -1 }, { ...result.scope, to: 9999 }, { ...result.scope, from: 7, to: 2 }])
      assert.throws(() => api.findMatches(e, 'hello', scope));
    e.dispatch(e.state.tr.insertText('X', 3));
    assert.throws(() => api.navigateMatch(e, result, 0), /过期/);
    assert.throws(() => api.replaceMatches(e, result, 'Y'), /过期/);
    assert.throws(() => api.findMatches(e, 'hello', result.scope), /过期/);
  } finally { e.destroy(); }
});

test('replace all is one transaction/undo and preserves untouched text, marks, pictures and paragraphs', () => {
  const e = editor([p(run(text('left '), text('ne', [{ type: 'bold' }])), run(text('edle', [{ type: 'italic' }]), text(' right'))),
    p(run(text('needle'), { type: 'image', attrs: { src: 'data:image/png;base64,AA==', alt: 'KEEP' } }, text(' tail', [{ type: 'underline' }]))), p(run(text('KEEP')))]);
  try {
    const before = clean(e.state.doc), untouched = e.state.doc.lastChild.toJSON();
    const result = api.findMatches(e, 'needle', api.captureEditingScope(e, 'document'));
    let transactions = 0; e.on('transaction', () => transactions++);
    assert.equal(api.replaceMatches(e, result, 'N & <AI>'), 2);
    assert.equal(transactions, 1);
    assert.equal(undoDepth(e.state), 1);
    assert.deepEqual(e.state.doc.lastChild.toJSON(), untouched);
    assert.equal(e.state.doc.textContent, 'left N & <AI> rightN & <AI> tailKEEP');
    let images = 0, underline = 0;
    e.state.doc.descendants(node => { if (node.type.name === 'image') images++; if (node.isText && node.text === ' tail' && node.marks.some(m => m.type.name === 'underline')) underline++; });
    assert.equal(images, 1); assert.equal(underline, 1);
    assert.equal(e.commands.undo(), true);
    assert.deepEqual(clean(e.state.doc), before);
  } finally { e.destroy(); }
});

test('replace single and identity replacement do not affect other matches or create a no-op undo', () => {
  const e = editor([p(run(text('XX XX XX')))]);
  try {
    let result = api.findMatches(e, 'XX', api.captureEditingScope(e, 'document'));
    assert.equal(api.replaceMatches(e, result, 'XX'), 0);
    assert.equal(undoDepth(e.state), 0);
    assert.equal(api.replaceMatches(e, result, 'Y', 1), 1);
    assert.equal(e.state.doc.textContent, 'XX Y XX');
    assert.throws(() => api.replaceMatches(e, result, 'Z'), /过期/);
  } finally { e.destroy(); }
});

test('selection boundaries exclude partial matches and empty replacement only deletes matched text', () => {
  const e = editor([p(run(text('KEEP needle TAIL needle')))]);
  try {
    select(e, 8, 13); // only five of the first needle's six letters
    assert.equal(api.findMatches(e, 'needle', api.captureEditingScope(e, 'selection')).matches.length, 0);
    const result = api.findMatches(e, 'needle');
    assert.equal(api.replaceMatches(e, result, '', 0), 1);
    assert.equal(e.state.doc.textContent, 'KEEP  TAIL needle');
    const fresh = api.findMatches(e, 'needle');
    for (const value of [null, 'x'.repeat(100001), 'A\nB']) assert.throws(() => api.replaceMatches(e, fresh, value));
  } finally { e.destroy(); }
});

test('plain text paste treats HTML as text, inherits target marks/paragraphs, creates paragraphs and undoes once', () => {
  const e = editor([{ ...p(run(text('BEFORE AFTER', [{ type: 'bold' }, { type: 'textStyle', attrs: { fontFamily: '宋体', fontSize: '12pt' } }]))),
    attrs: { paragraphProperties: { justification: 'center', spacing: { line: 360, lineRule: 'auto' } } } }, p(run(text('KEEP')))]);
  try {
    select(e, 9);
    const snapshot = api.capturePasteTarget(e), before = clean(e.state.doc);
    assert.equal(api.pasteContent(e, { text: '<b>A</b>\nB', html: '<b>IGNORED</b>' }, 'text', snapshot), true);
    assert.equal(e.state.doc.childCount, 3);
    assert.equal(e.state.doc.textContent, 'BEFORE <b>A</b>BAFTERKEEP');
    assert.equal(e.state.doc.child(1).attrs.paragraphProperties.justification, 'center');
    assert.equal(undoDepth(e.state), 1);
    assert.equal(e.commands.undo(), true);
    assert.deepEqual(clean(e.state.doc), before);
  } finally { e.destroy(); }
});

test('plain text paste preserves blank/trailing lines, omits source semantics, and rejects moved selections', () => {
  const e = editor([p(run(text('START END')))]);
  try {
    select(e, 8);
    const target = api.capturePasteTarget(e);
    select(e, 9);
    assert.throws(() => api.pasteContent(e, { text: 'X' }, 'text', target), /过期/);
    select(e, 8);
    assert.equal(api.pasteContent(e, { text: 'A\r\n\r\nB\n', html: '<b>IGNORED</b>' }, 'text'), true);
    assert.equal(e.state.doc.childCount, 4);
    assert.equal(e.state.doc.child(0).textContent, 'START A');
    assert.equal(e.state.doc.child(1).textContent, '');
    assert.equal(e.state.doc.child(2).textContent, 'B');
    assert.equal(e.state.doc.child(3).textContent, 'END');
    assert.equal(JSON.stringify(e.state.doc.toJSON()).includes('"type":"bold"'), false);
  } finally { e.destroy(); }
});

test('matching target HTML keeps semantic emphasis and links while discarding source fonts, paragraph formats and embedded native slices', () => {
  const document = new JSDOM('').window.document;
  const result = api.prepareMatchHtml('<meta><style>p{font-size:99pt}</style><span hidden data-superdoc-slice="BAD">HIDDEN</span><p style="font-family:Arial;font-size:40pt;text-align:right;margin-left:2cm;color:red"><strong>A</strong><i>B</i><a href="https://example.com">C</a><span style="font-weight:bold;font-style:italic;text-decoration:underline;font-size:30px">D</span></p>', document);
  assert.doesNotMatch(result, /font-family|font-size|text-align|margin|BAD|HIDDEN|<style|<meta/);
  assert.match(result, /<strong>A<\/strong>/); assert.match(result, /<i>B<\/i>/);
  assert.match(result, /href="https:\/\/example.com"/);
  assert.match(result, /font-weight: bold/); assert.match(result, /font-style: italic/);
  assert.match(result, /text-decoration: underline/);
});

test('matching destination preserves visible children in clipboard metadata containers', () => {
  const document = new JSDOM('').window.document;
  const result = api.prepareMatchHtml('<div data-superdoc-slice="BAD"><p>VISIBLE</p></div><span style="display:none" data-superdoc-slice="BAD">HIDDEN</span><span style="display:none" data-sd-body-sect-pr="BAD">HIDDEN</span><span hidden data-sd-superdoc-media="BAD">HIDDEN</span>', document);
  assert.match(result, /VISIBLE/); assert.doesNotMatch(result, /BAD|HIDDEN|data-superdoc-slice/);
});

test('native HTML paste mode requires an actual editor view and never silently falls back to text', () => {
  const e = editor();
  try {
    const before = e.state.doc;
    for (const mode of ['source', 'match']) assert.throws(() => api.pasteContent(e, { text: 'A', html: '<b>A</b>' }, mode), /原生|界面/);
    assert.equal(e.state.doc, before);
    const snapshot = api.capturePasteTarget(e); e.dispatch(e.state.tr.insertText('X', 3));
    assert.throws(() => api.pasteContent(e, { text: 'A' }, 'text', snapshot), /过期/);
    assert.throws(() => api.pasteContent(e, { text: 'A' }, 'fake'));
  } finally { e.destroy(); }
});

test('real native DOM paste keeps source fonts versus destination fonts and preserves source bold/link semantics', () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="editor"></div></body></html>', { pretendToBeVisual: true });
  const previous = new Map();
  for (const name of ['window', 'document', 'screen', 'navigator', 'Node', 'HTMLElement', 'Element', 'DOMParser', 'MutationObserver', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame']) {
    previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    const value = name === 'getComputedStyle' ? dom.window.getComputedStyle : name === 'requestAnimationFrame' ? fn => setTimeout(fn, 0) : name === 'cancelAnimationFrame' ? clearTimeout : dom.window[name];
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }
  try {
    const html = '<p style="text-align:right"><span style="font-family:Arial;font-size:40pt;font-weight:bold">BOLD</span><a href="https://example.com">LINK</a></p>';
    for (const mode of ['source', 'match']) {
      const e = new Editor({ element: document.getElementById('editor'), extensions: getStarterExtensions(), loadFromSchema: true,
        content: { type: 'doc', content: [{ ...p({ ...run(text('HELLO', [{ type: 'textStyle', attrs: { fontFamily: '宋体', fontSize: '12pt' } }])), marks: [{ type: 'textStyle', attrs: {} }] }), attrs: { paragraphProperties: { justification: 'center' } } }] }, telemetry: { enabled: false } });
      try {
        select(e, 4);
        const before = clean(e.state.doc), initialUndoDepth = undoDepth(e.state);
        let transactions = 0; e.on('transaction', () => transactions++);
        assert.equal(api.pasteContent(e, { text: 'BOLDLINK', html }, mode), true);
        assert.equal(transactions, 1);
        assert.equal(e.state.doc.textContent, 'HEBOLDLINKLLO');
        let bold, link, boldPos;
        e.state.doc.descendants((node, pos) => { if (!node.isText) return; if (node.text === 'BOLD') { bold = node; boldPos = pos; } if (node.text === 'LINK') link = node; });
        assert.ok(bold?.marks.some(mark => mark.type.name === 'bold'));
        assert.equal(link?.marks.find(mark => mark.type.name === 'link')?.attrs.href, 'https://example.com');
        const style = helpers.getFormattingStateAtPos(e.state, boldPos + 1, e).resolvedRunProperties;
        assert.ok(style.fontFamily, JSON.stringify({ mode, doc: e.state.doc.toJSON(), style }));
        assert.equal(style.fontFamily.ascii, mode === 'match' ? '宋体' : 'Arial');
        assert.equal(style.fontSize, mode === 'match' ? 24 : 80);
        assert.equal(undoDepth(e.state), initialUndoDepth + 1);
        assert.equal(e.commands.undo(), true);
        assert.deepEqual(clean(e.state.doc), before);
      } finally { e.destroy(); }
      document.getElementById('editor').replaceChildren();
    }
  } finally {
    dom.window.close();
    for (const [name, descriptor] of previous) { if (descriptor) Object.defineProperty(globalThis, name, descriptor); else delete globalThis[name]; }
  }
});

test('actual DOCX protection metadata blocks every replacement/paste mode while search and navigation stay readable', async () => {
  const original = await fs.readFile(new URL('../public/samples/basic.docx', import.meta.url));
  for (const fragment of [
    '<w:documentProtection w:edit="comments" w:enforcement="1"/>',
    '<w:documentProtection w:edit="forms" w:enforcement="1"/>',
    '<w:documentProtection w:edit="trackedChanges" w:enforcement="1"/>',
    '<w:documentProtection w:edit="readOnly" w:enforcement="1"/>',
    '<w:documentProtection w:edit="none" w:enforcement="0" w:formatting="1"/>',
    '<w:writeProtection w:recommended="1"/>',
  ]) {
    const zip = await JSZip.loadAsync(original), xml = await zip.file('word/settings.xml').async('string');
    zip.file('word/settings.xml', xml.replace('</w:settings>', fragment + '</w:settings>'));
    const e = await Editor.open(await zip.generateAsync({ type: 'nodebuffer' }), { telemetry: { enabled: false } });
    try {
      const result = api.findMatches(e, 'BASELINE_TOKEN');
      assert.equal(result.matches.length, 1, fragment);
      api.navigateMatch(e, result, 0);
      const target = api.capturePasteTarget(e), doc = e.state.doc, depth = undoDepth(e.state);
      assert.throws(() => api.replaceMatches(e, result, 'UNAUTHORIZED'), /保护|受限/, fragment);
      for (const mode of ['text', 'match', 'source'])
        assert.throws(() => api.pasteContent(e, { text: 'UNAUTHORIZED', html: '<b>UNAUTHORIZED</b>' }, mode, target), /保护|受限/, `${fragment}/${mode}`);
      assert.equal(e.state.doc, doc); assert.equal(undoDepth(e.state), depth);
    } finally { e.destroy(); }
  }
});

test('write protection is re-read after capture and failures or malformed states fail closed without disabling search', () => {
  const e = editor();
  try {
    select(e, 3);
    const result = api.findMatches(e, 'Hello'), target = api.capturePasteTarget(e), doc = e.state.doc, depth = undoDepth(e.state);
    const get = e.doc.protection.get;
    for (const getter of [() => { throw new Error('unavailable'); }, () => null, () => ({}), () => ({ editingRestriction: { enforced: 'false' }, writeProtection: { enabled: false } })]) {
      e.doc.protection.get = getter;
      assert.equal(api.findMatches(e, 'Hello').matches.length, 1);
      assert.throws(() => api.replaceMatches(e, result, 'X'), /保护/);
      assert.throws(() => api.pasteContent(e, { text: 'X' }, 'text', target), /保护/);
      assert.equal(e.state.doc, doc); assert.equal(undoDepth(e.state), depth);
    }
    e.doc.protection.get = get;
    assert.equal(e.doc.protection.setEditingRestriction({ mode: 'readOnly' }).success, true);
    assert.equal(e.state.doc, doc);
    assert.throws(() => api.replaceMatches(e, result, 'X'), /保护|受限/);
    assert.throws(() => api.pasteContent(e, { text: 'X' }, 'text', target), /保护|受限/);
    assert.equal(e.state.doc, doc); assert.equal(undoDepth(e.state), depth);
  } finally { e.destroy(); }
});

test('content controls remain searchable but all replacements/pastes inside inline or block controls are conservatively rejected', () => {
  for (const type of ['structuredContent', 'structuredContentBlock']) for (const lockMode of ['unlocked', 'sdtLocked', 'contentLocked', 'sdtContentLocked']) {
    const control = { type, attrs: { id: 'EDIT_CONTROL', lockMode }, content: type === 'structuredContentBlock' ? [p(run(text('CONTROL')))] : [run(text('CONTROL'))] };
    const e = editor(type === 'structuredContentBlock' ? [control, p(run(text('OUTSIDE')))] : [p(control), p(run(text('OUTSIDE')))]);
    try {
      const result = api.findMatches(e, 'CONTROL');
      assert.equal(result.matches.length, 1, `${type}/${lockMode}`);
      api.navigateMatch(e, result, 0);
      const target = api.capturePasteTarget(e), doc = e.state.doc, depth = undoDepth(e.state);
      assert.throws(() => api.replaceMatches(e, result, 'X'), /内容控件/);
      for (const mode of ['text', 'match', 'source'])
        assert.throws(() => api.pasteContent(e, { text: 'X', html: '<b>X</b>' }, mode, target), /内容控件/);
      assert.equal(e.state.doc, doc); assert.equal(undoDepth(e.state), depth);
    } finally { e.destroy(); }
  }
});

test('read-only UI mode permits finding/navigation but rejects document writes', () => {
  const e = editor();
  try {
    e.setDocumentMode('viewing');
    e.setOptions({ editable: false });
    const result = api.findMatches(e, 'Hello');
    assert.equal(result.matches.length, 1);
    api.navigateMatch(e, result, 0);
    assert.equal(e.state.doc.textBetween(e.state.selection.from, e.state.selection.to), 'Hello');
    const target = api.capturePasteTarget(e), doc = e.state.doc;
    assert.throws(() => api.replaceMatches(e, result, 'X'), /只读/);
    assert.throws(() => api.pasteContent(e, { text: 'X' }, 'text', target), /只读/);
    assert.equal(e.state.doc, doc);
  } finally { e.destroy(); }
});

test('a selection enclosing a content control is rejected but edits in another paragraph remain available', () => {
  const e = editor([p(run(text('BEFORE')), { type: 'structuredContent', attrs: { id: 'LOCK', lockMode: 'sdtContentLocked' }, content: [run(text('CONTROL'))] }, run(text('AFTER'))), p(run(text('OUTSIDE')))]);
  try {
    select(e, 2, e.state.doc.firstChild.nodeSize - 2);
    const target = api.capturePasteTarget(e), doc = e.state.doc;
    assert.throws(() => api.pasteContent(e, { text: 'DELETE CONTROL' }, 'text', target), /内容控件/);
    assert.equal(e.state.doc, doc);
    assert.equal(api.findMatches(e, 'BEFORECONTROL').matches.length, 0, 'control boundaries remain search boundaries');
    assert.equal(api.replaceMatches(e, api.findMatches(e, 'OUTSIDE'), 'SAFE'), 1);
    assert.equal(e.state.doc.firstChild.textContent, 'BEFORECONTROLAFTER');
    assert.equal(e.state.doc.lastChild.textContent, 'SAFE');
  } finally { e.destroy(); }
});

test('native HTML paste rejects direct run fonts without text marks while plain text preserves outside formatting', () => {
  for (const mode of ['text', 'match', 'source']) {
    const host = document.createElement('div'); document.body.appendChild(host);
    const e = new Editor({ element: host, extensions: getStarterExtensions(), loadFromSchema: true, telemetry: { enabled: false },
      content: { type: 'doc', content: [p({ ...run(text('BEFOREAFTER')), attrs: { runProperties: { fontFamily: { ascii: '黑体', hAnsi: '黑体', eastAsia: '黑体' }, fontSize: 30 }, runPropertiesInlineKeys: ['fontFamily', 'fontSize'] } })] } });
    try {
      select(e, 8);
      const doc = e.state.doc, depth = undoDepth(e.state);
      assert.equal(helpers.getFormattingStateAtPos(e.state, 3, e).resolvedRunProperties.fontSize, 30);
      if (mode === 'text') {
        assert.equal(api.pasteContent(e, { text: 'X', html: '<span>X</span>' }, mode), true);
        assert.equal(e.state.doc.textContent, 'BEFOREXAFTER');
        assert.equal(undoDepth(e.state), depth + 1);
      } else {
        assert.throws(() => api.pasteContent(e, { text: 'X', html: '<span>X</span>' }, mode), /格式|字体/, mode);
        assert.equal(e.state.doc, doc);
        assert.equal(undoDepth(e.state), depth);
      }
      assert.equal(helpers.getFormattingStateAtPos(e.state, 3, e).resolvedRunProperties.fontSize, 30);
      assert.equal(helpers.getFormattingStateAtPos(e.state, mode === 'text' ? 11 : 10, e).resolvedRunProperties.fontSize, 30);
    } finally { e.destroy(); host.remove(); }
  }
});

test('native HTML protection covers all mark-derived run properties and partially marked runs; plain paste preserves and undoes them', () => {
  const cases = [
    { bold: true, italic: true, underline: { 'w:val': 'single' }, strike: true },
    { color: { val: 'FF0000' }, highlight: { 'w:val': 'yellow' }, letterSpacing: 20 },
    { vertAlign: 'superscript', position: 4, textTransform: 'uppercase' },
    { styleId: 'Hyperlink' },
    { fontFamily: { ascii: 'Arial', hAnsi: 'Arial', eastAsia: '宋体', cs: 'Tahoma', eastAsiaTheme: 'minorEastAsia' }, fontSize: 30, fontSizeCs: 28, boldCs: true, italicCs: true },
  ];
  for (const properties of cases) for (const mode of ['source', 'match', 'text']) {
    const host = document.createElement('div'); document.body.appendChild(host);
    const e = new Editor({ element: host, extensions: getStarterExtensions(), loadFromSchema: true, telemetry: { enabled: false },
      content: { type: 'doc', content: [p({ ...run(text('BEFOREAFTER', [{ type: 'italic' }])), attrs: { runProperties: properties, runPropertiesInlineKeys: Object.keys(properties) } })] } });
    try {
      select(e, 8);
      const doc = e.state.doc, depth = undoDepth(e.state), before = clean(doc);
      const leftFormat = structuredClone(helpers.getFormattingStateAtPos(e.state, 3, e).resolvedRunProperties);
      const rightFormat = structuredClone(helpers.getFormattingStateAtPos(e.state, 10, e).resolvedRunProperties);
      if (mode === 'text') {
        assert.equal(api.pasteContent(e, { text: 'X', html: '<span>X</span>' }, mode), true);
        assert.deepEqual(helpers.getFormattingStateAtPos(e.state, 3, e).resolvedRunProperties, leftFormat);
        assert.deepEqual(helpers.getFormattingStateAtPos(e.state, 11, e).resolvedRunProperties, rightFormat);
        assert.equal(undoDepth(e.state), depth + 1);
        assert.equal(e.commands.undo(), true);
        assert.deepEqual(clean(e.state.doc), before);
      } else {
        assert.throws(() => api.pasteContent(e, { text: 'X', html: '<span>X</span>' }, mode), /格式/, `${mode}: ${JSON.stringify(properties)}`);
        assert.equal(e.state.doc, doc);
        assert.equal(undoDepth(e.state), depth);
        assert.deepEqual(helpers.getFormattingStateAtPos(e.state, 3, e).resolvedRunProperties, leftFormat);
        assert.deepEqual(helpers.getFormattingStateAtPos(e.state, 10, e).resolvedRunProperties, rightFormat);
      }
    } finally { e.destroy(); host.remove(); }
  }
});

test('native HTML preserves non-derived language and arbitrary metadata on both untouched fragments in all paste modes', () => {
  const metadata = { lang: { val: 'en-US', eastAsia: 'zh-CN', bidi: 'ar-SA' }, noProof: true, rtl: true,
    futureRunProperty: { preserved: true, nested: ['a', 'b'] } };
  for (const mode of ['source', 'match', 'text']) {
    const host = document.createElement('div'); document.body.appendChild(host);
    const e = new Editor({ element: host, extensions: getStarterExtensions(), loadFromSchema: true, telemetry: { enabled: false },
      content: { type: 'doc', content: [p({ ...run(text('BEFOREAFTER')), attrs: { runProperties: metadata, runPropertiesInlineKeys: [] } })] } });
    try {
      select(e, 8);
      const before = clean(e.state.doc), depth = undoDepth(e.state);
      assert.equal(api.pasteContent(e, { text: 'X', html: '<span style="font-weight:bold;font-size:20pt">X</span>' }, mode), true);
      const positions = [];
      e.state.doc.descendants((node, pos) => { if (node.isText) for (const needle of ['BEFORE', 'AFTER']) { const index = node.text.indexOf(needle); if (index >= 0) positions.push(pos + index + 1); } });
      assert.equal(positions.length, 2);
      for (const pos of positions) {
        const resolved = helpers.getFormattingStateAtPos(e.state, pos, e).resolvedRunProperties;
        for (const [key, value] of Object.entries(metadata)) assert.deepEqual(resolved[key], value, `${mode}/${key}`);
      }
      assert.equal(undoDepth(e.state), depth + 1);
      assert.equal(e.commands.undo(), true);
      assert.deepEqual(clean(e.state.doc), before);
    } finally { e.destroy(); host.remove(); }
  }
});

test('actual basic DOCX permits all paste modes and preserves unchanged paragraph formatting including imported language metadata', async () => {
  const file = await fs.readFile(new URL('../public/samples/basic.docx', import.meta.url));
  for (const mode of ['source', 'match', 'text']) {
    const host = document.createElement('div'); document.body.appendChild(host);
    const e = await Editor.open(file, { element: host, telemetry: { enabled: false } });
    try {
      let targetPos, paragraph;
      e.state.doc.descendants((node, pos) => { if (node.isText && node.text === '手动输入位置：') { targetPos = pos + 3; paragraph = e.state.doc.resolve(pos + 1).node(1); } });
      assert.ok(targetPos); select(e, targetPos);
      const doc = e.state.doc, before = clean(doc), depth = undoDepth(e.state), text = paragraph.textContent;
      const collect = (document, selectedParagraph, omit = -1) => {
        const entries = []; let paragraphPos, counter = 0;
        document.descendants((node, pos) => { if (node === selectedParagraph) { paragraphPos = pos; return false; } });
        selectedParagraph.descendants((node, offset) => {
          if (!node.isText) return;
          for (let index = 0; index < node.text.length; index++, counter++) {
            if (counter === omit) continue;
            entries.push({ character: node.text[index], format: structuredClone(helpers.getFormattingStateAtPos({ ...e.state, schema: e.state.schema, doc: document }, paragraphPos + offset + index + 2, e).resolvedRunProperties) });
          }
        });
        return entries;
      };
      const oldPrefix = text.slice(0, 3), oldSuffix = text.slice(3);
      const original = collect(doc, paragraph);
      assert.equal(api.pasteContent(e, { text: 'X', html: '<span style="font-size:20pt;font-weight:bold">X</span>' }, mode), true, mode);
      let changedParagraph;
      e.state.doc.descendants(node => { if (node.type.name === 'paragraph' && node.textContent.includes('手动输X')) changedParagraph = node; });
      assert.ok(changedParagraph, mode);
      assert.equal(changedParagraph.textContent, oldPrefix + 'X' + oldSuffix);
      const after = collect(e.state.doc, changedParagraph, 3);
      assert.deepEqual(after, original, `${mode}: outside text and resolved formatting`);
      assert.equal(undoDepth(e.state), depth + 1);
      assert.equal(e.commands.undo(), true);
      assert.deepEqual(clean(e.state.doc), before);
    } finally { e.destroy(); host.remove(); }
  }
});
test('filling a template preserves value underline and unchanged label formatting across native runs',t=>{
 const e=editor([p(run(text('班级：')) ,run(text('________',[{type:'underline',attrs:{underlineType:'single'}}])))]);t.after(()=>e.destroy());select(e,2);
 const scope=api.captureEditingScope(e),result=api.findMatches(e,'班级：________',scope),prepared=api.prepareTextReplacement(e,result,'班级：测试班____');api.applyTextReplacement(e,prepared);
 assert.equal(e.state.doc.textContent,'班级：测试班____');let value,label;e.state.doc.descendants(n=>{if(n.isText&&n.text.includes('测试班'))value=n;if(n.isText&&n.text.includes('班级'))label=n;});assert.ok(value.marks.some(m=>m.type.name==='underline'));assert.equal(label.marks.some(m=>m.type.name==='underline'),false);assert.equal(e.commands.undo(),true);assert.equal(e.state.doc.textContent,'班级：________');
});
