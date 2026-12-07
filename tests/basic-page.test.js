import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { Editor, getStarterExtensions } from 'superdoc/super-editor';
import { TextSelection } from '@tiptap/pm/state';
import { undoDepth } from '@tiptap/pm/history';
import JSZip from 'jszip';
import { JSDOM } from 'jsdom';
import { readPageSettings, applyPageSettings, attachPageSettings, capturePrintSnapshot } from '../src/basic-page.js';
import printService from '../desktop/print-service.cjs';

const fixture = new URL('../public/samples/basic.docx', import.meta.url);
const clone = value => JSON.parse(JSON.stringify(value));
const prune = value => JSON.parse(JSON.stringify(value, (key, item) => key === 'sdBlockRev' ? undefined : item));
async function loaded(t) {
  const e = await Editor.open(await fs.readFile(fixture), { telemetry: { enabled: false } });
  const dispose = attachPageSettings(e);
  t.after(() => { dispose(); e.destroy(); });
  return e;
}

test('reads actual paper geometry and centimeter margins at the current section', async t => {
  const e = await loaded(t);
  const settings = readPageSettings(e);
  assert.ok(settings, 'body page settings should be available');
  assert.equal(settings.paper, 'Letter');
  assert.equal(settings.orientation, 'portrait');
  assert.deepEqual(settings.marginsCm, { top: 2.54, right: 3.175, bottom: 2.54, left: 3.175 });
  assert.equal(settings.sectionIndex, 0);
  assert.equal(settings.sectionCount, 1);
});

test('one structured edit preserves text, references and caret and undoes and redoes as a unit', async t => {
  const e = await loaded(t), before = prune(e.state.doc.toJSON());
  e.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc, 6)));
  const caret = e.state.selection.toJSON(), originalText = e.state.doc.textContent;
  assert.equal(applyPageSettings(e, { paper: 'A4', orientation: 'landscape', marginsCm: { top: 1, right: 2, bottom: 1.5, left: 2.5 } }), true);
  assert.equal(e.state.doc.textContent, originalText);
  assert.deepEqual(e.state.selection.toJSON(), caret);
  assert.equal(undoDepth(e.state), 1);
  let settings = readPageSettings(e);
  assert.equal(settings.paper, 'A4');
  assert.equal(settings.orientation, 'landscape');
  assert.ok(Math.abs(settings.marginsCm.left - 2.5) < 0.002);
  const changed = clone(e.state.doc.attrs.bodySectPr);
  assert.ok(changed.elements.some(node => node.name === 'w:headerReference'));
  assert.ok(changed.elements.some(node => node.name === 'w:footerReference'));
  assert.equal(e.commands.undo(), true);
  assert.deepEqual(prune(e.state.doc.toJSON()), before);
  assert.equal(readPageSettings(e).paper, 'Letter');
  assert.equal(e.doc.sections.list().items[0].pageSetup.width, 8.5, 'upstream converter cache must also undo');
  assert.equal(e.commands.redo(), true);
  assert.equal(readPageSettings(e).orientation, 'landscape');
  assert.deepEqual(e.state.doc.attrs.bodySectPr, changed);
});

test('invalid and impossible settings fail before any mutation, and identical settings are no-op', async t => {
  const e = await loaded(t), before = e.state.doc;
  for (const invalid of [null, {}, { paper: 'A3' }, { orientation: 'up' }, { marginsCm: { top: -1 } },
    { marginsCm: { right: '2' } }, { marginsCm: { top: 20, bottom: 20 } }, { path: 'evil' },
    { marginsCm: { gutter: 1 } }, { paper: 'A4', marginsCm: { left: 11, right: 11 } }]) {
    assert.throws(() => applyPageSettings(e, invalid), Error, JSON.stringify(invalid));
    assert.equal(e.state.doc, before);
  }
  assert.equal(applyPageSettings(e, { paper: 'Letter', orientation: 'portrait', marginsCm: readPageSettings(e).marginsCm }), false);
  assert.equal(undoDepth(e.state), 0);
});

test('page changes survive DOCX export, reopen and preserve original media bytes', async t => {
  const e = await loaded(t);
  assert.equal(applyPageSettings(e, { paper: 'A4', orientation: 'landscape', marginsCm: { top: 1, right: 1, bottom: 1, left: 1 } }), true);
  const exported = await e.exportDocx({ triggerDownload: false });
  const output = ArrayBuffer.isView(exported) ? Buffer.from(exported) : Buffer.from(await exported.arrayBuffer());
  const zip = await JSZip.loadAsync(output), originalZip = await JSZip.loadAsync(await fs.readFile(fixture));
  const xml = await zip.file('word/document.xml').async('string');
  assert.match(xml, /w:orient="landscape"/);
  assert.match(xml, /w:w="16838"/);
  assert.match(xml, /w:h="11906"/);
  assert.match(xml, /w:top="567"/);
  for (const name of Object.keys(originalZip.files).filter(name => name.startsWith('word/media/') && !originalZip.files[name].dir)) {
    assert.deepEqual(await zip.file(name).async('nodebuffer'), await originalZip.file(name).async('nodebuffer'), name);
  }
  const reopened = await Editor.open(output, { telemetry: { enabled: false } });
  t.after(() => reopened.destroy());
  assert.equal(readPageSettings(reopened).paper, 'A4');
  assert.equal(readPageSettings(reopened).orientation, 'landscape');
  assert.equal(reopened.state.doc.textContent, e.state.doc.textContent);
});

test('current section targeting leaves other section geometry and body content unchanged', () => {
  const sect = { type: 'element', name: 'w:sectPr', elements: [
    { type: 'element', name: 'w:type', attributes: { 'w:val': 'nextPage' } },
    { type: 'element', name: 'w:pgSz', attributes: { 'w:w': '12240', 'w:h': '15840' } },
    { type: 'element', name: 'w:pgMar', attributes: { 'w:top': '1440', 'w:bottom': '1440', 'w:left': '1440', 'w:right': '1440' } }
  ] };
  const p = (text, props) => ({ type: 'paragraph', attrs: { paragraphProperties: props }, content: [{ type: 'run', content: [{ type: 'text', text }] }] });
  const e = new Editor({ isHeadless: true, loadFromSchema: true, extensions: getStarterExtensions(), telemetry: { enabled: false },
    content: { type: 'doc', attrs: { bodySectPr: clone(sect) }, content: [p('FIRST', { sectPr: clone(sect) }), p('SECOND')] } });
  const dispose = attachPageSettings(e);
  try {
    e.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc, 3)));
    assert.equal(readPageSettings(e).sectionIndex, 0);
    const body = clone(e.state.doc.attrs.bodySectPr), second = prune(e.state.doc.child(1).toJSON());
    assert.equal(applyPageSettings(e, { paper: 'A4', orientation: 'landscape' }), true);
    assert.deepEqual(e.state.doc.attrs.bodySectPr, body);
    assert.deepEqual(prune(e.state.doc.child(1).toJSON()), second);
    assert.equal(readPageSettings(e).sectionCount, 2);
    e.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc, e.state.doc.child(0).nodeSize + 3)));
    assert.equal(readPageSettings(e).sectionIndex, 1);
    assert.equal(readPageSettings(e).paper, 'Letter');
    e.commands.undo();
    assert.deepEqual(e.state.doc.child(0).attrs.paragraphProperties.sectPr, sect);
  } finally { dispose(); e.destroy(); }
});

test('undoing the first page setup in an empty-schema document restores absent converter geometry', () => {
  const e = new Editor({ isHeadless: true, loadFromSchema: true, extensions: getStarterExtensions(), telemetry: { enabled: false },
    content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'run', content: [{ type: 'text', text: 'EMPTY BASELINE' }] }] }] } });
  const originalStyles = clone(e.converter.pageStyles), dispose = attachPageSettings(e);
  try {
    assert.equal(e.state.doc.attrs.bodySectPr, null);
    assert.equal(applyPageSettings(e, { paper: 'A4', orientation: 'landscape' }), true);
    assert.equal(readPageSettings(e).paper, 'A4');
    assert.equal(e.commands.undo(), true);
    assert.equal(e.state.doc.attrs.bodySectPr, null);
    assert.equal(e.converter.bodySectPr ?? null, null);
    assert.deepEqual(e.converter.pageStyles, originalStyles);
    assert.equal(readPageSettings(e).paper, 'Letter');
  } finally { dispose(); e.destroy(); }
});

test('page writes re-read actual DOCX protection metadata and reject restrictions before changing model or history', async () => {
  const original = await fs.readFile(fixture);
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
    const dispose = attachPageSettings(e);
    try {
      const doc = e.state.doc, depth = undoDepth(e.state), converter = structuredClone(e.converter.pageStyles);
      assert.ok(readPageSettings(e), 'page reading remains available');
      assert.throws(() => applyPageSettings(e, { paper: 'A4', orientation: 'landscape' }), /保护|受限/, fragment);
      assert.equal(e.state.doc, doc); assert.equal(undoDepth(e.state), depth);
      assert.deepEqual(e.converter.pageStyles, converter);
    } finally { dispose(); e.destroy(); }
  }
});

test('page writes fail closed when protection cannot be read, and react to protection changes without a new doc node', async t => {
  const e = await loaded(t), doc = e.state.doc;
  const original = e.doc.protection.get;
  e.doc.protection.get = () => { throw new Error('unavailable'); };
  assert.throws(() => applyPageSettings(e, { paper: 'A4' }), /保护/);
  assert.equal(e.state.doc, doc);
  e.doc.protection.get = original;
  assert.equal(e.doc.protection.setEditingRestriction({ mode: 'readOnly' }).success, true);
  assert.equal(e.state.doc, doc);
  assert.throws(() => applyPageSettings(e, { paper: 'A4' }), /保护|受限/);
  assert.equal(e.state.doc, doc);
});

test('page writes reject caret positions inside both locked and unlocked content controls', () => {
  for (const type of ['structuredContent', 'structuredContentBlock']) for (const lockMode of ['unlocked', 'sdtContentLocked']) {
    const run = { type: 'run', content: [{ type: 'text', text: 'CONTROL TEXT' }] };
    const control = { type, attrs: { id: 'PAGE_CONTROL', lockMode }, content: type === 'structuredContentBlock' ? [{ type: 'paragraph', content: [run] }] : [run] };
    const e = new Editor({ isHeadless: true, loadFromSchema: true, extensions: getStarterExtensions(), telemetry: { enabled: false },
      content: { type: 'doc', content: type === 'structuredContentBlock' ? [control] : [{ type: 'paragraph', content: [control] }] } });
    const dispose = attachPageSettings(e);
    try {
      let caret;
      e.state.doc.descendants((node, pos) => { if (node.isText) caret = pos + 1; });
      e.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc, caret)));
      const doc = e.state.doc, depth = undoDepth(e.state);
      assert.throws(() => applyPageSettings(e, { paper: 'A4' }), /内容控件/, `${type}/${lockMode}`);
      assert.equal(e.state.doc, doc); assert.equal(undoDepth(e.state), depth);
    } finally { dispose(); e.destroy(); }
  }
});

test('print snapshot captures pages at unscaled CSS size and excludes toolbar, editor chrome and scripts', async () => {
  const dom = new JSDOM('<!doctype html><body><main><button>SAVE TOOLBAR</button><div style="transform:scale(.7)"><div class="superdoc-page" style="width:816px;height:1056px;position:relative;background-color:white;font-family:Arial"><p>正文 &lt;AI&gt;<span style="font-weight:700"> Bold</span></p><script>evil()</script><button>DELETE UI</button></div><div class="superdoc-page" style="width:1056px;height:816px"><p>Landscape</p></div></div></main></body>');
  try {
    const result = await capturePrintSnapshot(dom.window.document.querySelector('main'), { title: '中文.docx' });
    assert.equal(result.title, '中文.docx');
    assert.equal(result.pages.length, 2);
    assert.equal(result.pages[0].widthPx, 816);
    assert.equal(result.pages[0].heightPx, 1056);
    assert.equal(result.pages[1].widthPx, 1056);
    assert.doesNotMatch(JSON.stringify(result), /SAVE TOOLBAR|DELETE UI|evil|scale\(/);
    assert.match(JSON.stringify(result), /正文 <AI>/);
    assert.match(JSON.stringify(result), /"font-weight":"700"/);
    assert.equal(printService.validatePrintSnapshot(result), result);
  } finally { dom.window.close(); }
});

test('print snapshot embeds safe images, rejects remote resources and missing pages before printing', async () => {
  const dom = new JSDOM('<!doctype html><body><div id="root"><div class="superdoc-page" style="width:816px;height:1056px"><img src="data:image/png;base64,aGVsbG8=" alt="图"></div></div></body>');
  try {
    const root = dom.window.document.querySelector('#root');
    const result = await capturePrintSnapshot(root, { title: 'img.docx' });
    assert.match(JSON.stringify(result), /data:image\/png;base64,aGVsbG8=/);
    assert.equal(printService.validatePrintSnapshot(result), result);
    root.querySelector('img').src = 'https://evil.test/image.png';
    await assert.rejects(() => capturePrintSnapshot(root, { title: 'img.docx' }), /图片|外部/);
    root.innerHTML = '';
    await assert.rejects(() => capturePrintSnapshot(root, { title: 'blank.docx' }), /页面/);
  } finally { dom.window.close(); }
});
