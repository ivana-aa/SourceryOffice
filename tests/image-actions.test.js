import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import JSZip from 'jszip';
import { Editor } from 'superdoc/super-editor';
import * as images from '../src/basic-image.js';

const actions = await import('../src/image-actions.js').catch(() => ({}));
const fixture = new URL('../public/samples/basic.docx', import.meta.url);
const open = async bytes => Editor.open(bytes ?? await fs.readFile(fixture), { telemetry: { enabled: false } });
const selected = e => images.selectImage(e, images.listImages(e)[0].id);
const clean = e => JSON.parse(JSON.stringify(e.state.doc.toJSON(), (key, value) => key === 'sdBlockRev' ? undefined : value));
async function media(bytes) {
  const z = await JSZip.loadAsync(bytes);
  return Promise.all(Object.values(z.files).filter(x => x.name.startsWith('word/media/') && !x.dir).map(async x => [x.name, await x.async('base64')]));
}

test('rotation changes only editable DrawingML, exports/reopens with original bytes and one undo', async () => {
  assert.equal(typeof images.rotateImage, 'function', 'rotation action is available');
  const e = await open(); let reopened;
  try {
    const snapshot = selected(e), before = clean(e), text = e.state.doc.textContent;
    assert.equal(images.rotateImage(e, snapshot, 90), true);
    assert.equal(images.captureSelectedImage(e).node.attrs.transformData.rotation, 90);
    assert.equal(e.doc.history.get().undoDepth, 1);
    assert.equal(e.commands.undo(), true); assert.deepEqual(clean(e), before);
    assert.equal(e.commands.redo(), true);
    const bytes = await e.exportDocx(), z = await JSZip.loadAsync(bytes);
    assert.match(await z.file('word/document.xml').async('string'), /<a:xfrm[^>]*rot="5400000"/);
    assert.deepEqual(await media(bytes), await media(await fs.readFile(fixture)));
    reopened = await open(bytes);
    assert.equal(selected(reopened).node.attrs.transformData.rotation, 90);
    assert.equal(reopened.state.doc.textContent, text);
  } finally { e.destroy(); reopened?.destroy(); }
});

test('all seven wrap modes export/reopen natively, preserve media, and each take one undo', async () => {
  assert.equal(typeof images.setImageWrap, 'function', 'wrap action is available');
  const e = await open(); let reopened;
  try {
    const originalMedia = await media(await fs.readFile(fixture)), text = e.state.doc.textContent;
    for (const [mode, type, xml, behind] of [
      ['square', 'Square', 'wrapSquare', false], ['tight', 'Tight', 'wrapTight', false],
      ['through', 'Through', 'wrapThrough', false], ['topBottom', 'TopAndBottom', 'wrapTopAndBottom', false],
      ['behind', 'None', 'wrapNone', true], ['inFront', 'None', 'wrapNone', false], ['inline', 'Inline', null, false],
    ]) {
      const snapshot = selected(e), before = clean(e), depth = e.doc.history.get().undoDepth;
      assert.equal(images.setImageWrap(e, snapshot, mode), true, mode);
      assert.equal(e.doc.history.get().undoDepth, depth + 1, mode);
      assert.equal(e.commands.undo(), true); assert.deepEqual(clean(e), before, mode);
      assert.equal(e.commands.redo(), true);
      const bytes = await e.exportDocx(), z = await JSZip.loadAsync(bytes), documentXml = await z.file('word/document.xml').async('string');
      assert.deepEqual(await media(bytes), originalMedia, mode);
      if (xml) {
        assert.match(documentXml, new RegExp(`<wp:${xml}\\b`));
        assert.match(documentXml, /<wp:positionH[^>]*relativeFrom="column"/);
        assert.match(documentXml, /<wp:positionV[^>]*relativeFrom="paragraph"/);
        assert.match(documentXml, new RegExp(`behindDoc="${behind ? 1 : 0}"`));
        const anchor = documentXml.match(/<wp:anchor\b[\s\S]*?<\/wp:anchor>/)[0];
        assert.ok(anchor.indexOf('<wp:effectExtent') > anchor.indexOf('<wp:extent'), 'effect extent follows extent');
        assert.ok(anchor.indexOf('<wp:effectExtent') < anchor.indexOf(`<wp:${xml}`), 'effect extent precedes wrapping as required by DrawingML');
        assert.ok(anchor.indexOf(`<wp:${xml}`) < anchor.indexOf('<wp:docPr'), 'wrap precedes drawing properties');
      } else { assert.match(documentXml, /<wp:inline/); assert.doesNotMatch(documentXml, /<wp:wrap|<wp:positionH|<wp:positionV/); }
      reopened = await open(bytes); const result = selected(reopened);
      assert.equal(result.node.attrs.wrap.type, type, mode); assert.equal(result.inline, mode === 'inline');
      if (type === 'None') assert.equal(result.node.attrs.wrap.attrs.behindDoc, behind);
      assert.equal(reopened.state.doc.textContent, text); reopened.destroy(); reopened = null;
    }
  } finally { e.destroy(); reopened?.destroy(); }
});

test('copy supplies actual portable media plus display dimensions without changing document or history', async () => {
  assert.equal(typeof actions.copyImage, 'function', 'copy action is available');
  const e = await open();
  try {
    const snapshot = selected(e), before = e.state.doc, depth = e.doc.history.get().undoDepth;
    let payload;
    await actions.copyImage({ editor: e, snapshot, getEditor: () => e, host: { writeImageClipboard: async data => { payload = data; return { ok: true }; } } });
    assert.match(payload.dataUrl, /^data:image\/png;base64,/); assert.equal(payload.width, 461); assert.equal(payload.height, 92);
    assert.equal(payload.alt, 'Picture 1');
    assert.equal(payload.dataUrl.split(',')[1], (await media(await fs.readFile(fixture)))[0][1]);
    assert.equal(e.state.doc, before); assert.equal(e.doc.history.get().undoDepth, depth);
  } finally { e.destroy(); }
});

test('cut deletes only after acknowledged clipboard write and is a single undoable exact-image action', async () => {
  assert.equal(typeof actions.cutImage, 'function', 'cut action is available');
  const e = await open();
  try {
    const snapshot = selected(e), before = clean(e), text = e.state.doc.textContent;
    let resolve; const pending = new Promise(done => { resolve = done; });
    const cut = actions.cutImage({ editor: e, snapshot, getEditor: () => e, host: { writeImageClipboard: () => pending } });
    assert.equal(images.listImages(e).length, 1); assert.equal(e.doc.history.get().undoDepth, 0);
    resolve({ ok: true }); await cut;
    assert.equal(images.listImages(e).length, 0); assert.equal(e.state.doc.textContent, text);
    assert.equal(e.doc.history.get().undoDepth, 1); assert.equal(e.commands.undo(), true); assert.deepEqual(clean(e), before);
  } finally { e.destroy(); }
});

test('failed clipboard, changed editor/document, protection and busy state never delete an image', async () => {
  assert.equal(typeof actions.cutImage, 'function', 'guarded cut action is available');
  for (const mode of ['reject', 'false', 'missingAck', 'editor', 'doc', 'protected', 'readOnly', 'busy']) {
    const e = await open(), other = await open();
    try {
      const snapshot = selected(e); let current = e, busy = false;
      const host = { writeImageClipboard: async () => {
        if (mode === 'reject') throw new Error('系统剪贴板不可用');
        if (mode === 'false') return { ok: false };
        if (mode === 'missingAck') return undefined;
        if (mode === 'editor') current = other;
        if (mode === 'doc') e.dispatch(e.state.tr.insertText('changed', 3));
        if (mode === 'protected') e.doc.protection.setEditingRestriction({ mode: 'readOnly' });
        if (mode === 'readOnly') e.setEditable(false, false);
        if (mode === 'busy') busy = true;
        return { ok: true };
      } };
      await assert.rejects(actions.cutImage({ editor: e, snapshot, getEditor: () => current, isBusy: () => busy, host }), /剪贴板|切换|过期|保护|只读|忙|编辑/);
      assert.equal(images.listImages(e).length, 1, mode);
    } finally { e.destroy(); other.destroy(); }
  }
});

test('all new mutations reject stale, protected and readonly snapshots without changing state', async () => {
  assert.equal(typeof images.deleteImage, 'function', 'delete action is available');
  for (const mode of ['stale', 'protected', 'readOnly']) {
    const e = await open();
    try {
      const snapshot = selected(e);
      if (mode === 'stale') e.commands.insertContent('changed');
      if (mode === 'protected') e.doc.protection.setEditingRestriction({ mode: 'readOnly' });
      if (mode === 'readOnly') e.setEditable(false, false);
      const before = e.state.doc;
      for (const action of [() => images.rotateImage(e, snapshot, 90), () => images.setImageWrap(e, snapshot, 'square'), () => images.deleteImage(e, snapshot)]) {
        assert.throws(action, /过期|保护|只读|编辑/); assert.equal(e.state.doc, before);
      }
    } finally { e.destroy(); }
  }
});

test('native wrap transitions preserve an edited contour, supported distances and unrelated DrawingML extensions', async () => {
  const e = await open(); let reopened;
  try {
    let snapshot = selected(e); images.setImageWrap(e, snapshot, 'tight'); snapshot = selected(e);
    const drawing = structuredClone(snapshot.node.attrs.originalDrawingChildren);
    const graphic = drawing.find(entry => entry.xml.name === 'a:graphic').xml;
    graphic.elements.push({ name: 'a:extLst', elements: [{ name: 'a:ext', attributes: { uri: 'KEEP_IMAGE_EFFECT' } }] });
    e.dispatch(e.state.tr.setNodeMarkup(snapshot.pos, undefined, { ...snapshot.node.attrs, originalDrawingChildren: drawing,
      wrap: { type: 'Tight', attrs: { polygon: [[0, 0], [180, 0], [225, 225], [0, 225]], polygonEdited: '1',
        wrapText: 'left', distLeft: 7, distRight: 11, distTop: 3, distBottom: 4 } } }));
    snapshot = selected(e); images.setImageWrap(e, snapshot, 'through');
    const bytes = await e.exportDocx(), z = await JSZip.loadAsync(bytes), xml = await z.file('word/document.xml').async('string');
    assert.match(xml, /KEEP_IMAGE_EFFECT/); assert.match(xml, /<wp:wrapThrough[^>]*wrapText="left"/);
    assert.match(xml, /<wp:wrapPolygon[^>]*edited="1"/); assert.match(xml, /<wp:lineTo[^>]*x="17280"[^>]*y="0"/);
    reopened = await open(bytes); const wrap = selected(reopened).node.attrs.wrap;
    assert.deepEqual(wrap.attrs.polygon, [[0, 0], [180, 0], [225, 225], [0, 225]]);
    assert.equal(wrap.attrs.distLeft, 7); assert.equal(wrap.attrs.distRight, 11); assert.equal(wrap.attrs.wrapText, 'left');
    assert.deepEqual(await media(bytes), await media(await fs.readFile(fixture)));
  } finally { e.destroy(); reopened?.destroy(); }
});

test('rotation adds a missing optional transform before geometry in preserved picture XML', async () => {
  const z = await JSZip.loadAsync(await fs.readFile(fixture));
  z.file('word/document.xml', (await z.file('word/document.xml').async('string')).replace(/<a:xfrm\b[\s\S]*?<\/a:xfrm>/, ''));
  const e = await open(await z.generateAsync({ type: 'nodebuffer' }));
  try {
    images.rotateImage(e, selected(e), 90);
    const exported = await JSZip.loadAsync(await e.exportDocx()), xml = await exported.file('word/document.xml').async('string');
    assert.ok(xml.indexOf('<a:xfrm') < xml.indexOf('<a:prstGeom'), 'transform precedes preset geometry');
    assert.match(xml, /<a:xfrm[^>]*rot="5400000"/);
  } finally { e.destroy(); }
});

test('a newly inserted picture uses native rotation/wrap serialization without a preserved DrawingML cache', async () => {
  const e = await open(); let reopened;
  try {
    e.dispatch(e.state.tr.setSelection(e.state.selection.constructor.create(e.state.doc, 3)));
    const src = `data:image/png;base64,${(await fs.readFile(new URL('../public/samples/fixture-image.png', import.meta.url))).toString('base64')}`;
    let snapshot = images.insertImage(e, src, { width: 200, alt: 'NEW_NATIVE' });
    images.rotateImage(e, snapshot, 90); snapshot = images.captureSelectedImage(e);
    images.setImageWrap(e, snapshot, 'through');
    const bytes = await e.exportDocx(); reopened = await open(bytes);
    const result = images.listImages(reopened).find(item => item.alt === 'NEW_NATIVE');
    const actual = images.selectImage(reopened, result.id);
    assert.equal(actual.node.attrs.transformData.rotation, 90); assert.equal(actual.node.attrs.wrap.type, 'Through');
    assert.deepEqual(actual.node.attrs.wrap.attrs.polygon, [[0, 0], [225, 0], [225, 225], [0, 225]]);
    assert.ok((await media(bytes)).some(([, base64]) => base64 === src.split(',')[1]));
  } finally { e.destroy(); reopened?.destroy(); }
});
