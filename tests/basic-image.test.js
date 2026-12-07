import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import JSZip from 'jszip';
import { Editor, getStarterExtensions } from 'superdoc/super-editor';
import {
  validateImageSource, listImages, selectImage, captureSelectedImage, insertImage,
  resizeImage, cropImage, resetImageCrop, setImageInline, setImageAspectLock, resizeImageFromDrag, setImageWrap,
} from '../src/basic-image.js';

const fixture = new URL('../public/samples/basic.docx', import.meta.url);

test('absolute floating position in every OOXML true spelling rejects unsupported corner translation without mutation',async()=>{
 const e=await open();try{
  let snapshot=selectImage(e,listImages(e)[0].id);setImageWrap(e,snapshot,'square');
  for(const flag of ['1','true',true]){
   snapshot=captureSelectedImage(e);e.dispatch(e.state.tr.setNodeMarkup(snapshot.pos,undefined,{...snapshot.node.attrs,originalAttributes:{...snapshot.node.attrs.originalAttributes,simplePos:flag}}));snapshot=selectImage(e,snapshot.id);const before=e.state.doc;
   assert.throws(()=>resizeImageFromDrag(e,snapshot,{width:snapshot.width+30,height:snapshot.height+20,deltaX:-30,deltaY:-20}),/绝对定位/);assert.equal(e.state.doc,before);
  }
 }finally{e.destroy();}
});
const png = new URL('../public/samples/fixture-image.png', import.meta.url);
async function open(bytes) { return Editor.open(bytes ?? await fs.readFile(fixture), { telemetry: { enabled: false } }); }
async function source() { return `data:image/png;base64,${(await fs.readFile(png)).toString('base64')}`; }
function imageNode(e, id) { let result; e.state.doc.descendants((node, pos) => { if (node.type.name === 'image' && node.attrs.sdImageId === id) result = { node, pos }; }); return result; }
function clean(json) { return JSON.parse(JSON.stringify(json, (key, value) => key === 'sdBlockRev' ? undefined : value)); }
async function zip(bytes) { return JSZip.loadAsync(bytes); }
async function media(z) { const entries = Object.values(z.files).filter(entry => !entry.dir && entry.name.startsWith('word/media/')); return Promise.all(entries.map(async entry => [entry.name, await entry.async('base64')])); }
// A 2x1 RGB JPEG generated in memory with Pillow, retained here as test data.
const jpeg = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQgJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAIDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDi6KKK+UP38//Z';

test('validates bounded PNG bytes and dimensions while rejecting URLs, SVG, damaged and oversized inputs', async () => {
  const valid = await source(), data = validateImageSource(valid);
  assert.equal(data.mime, 'image/png'); assert.equal(data.width, 600); assert.equal(data.height, 120);
  assert.equal(data.byteLength, (await fs.readFile(png)).length);
  for (const input of ['https://example.com/x.png', 'data:image/svg+xml;base64,PHN2Zz4=', 'data:image/png;base64,aGVsbG8=',
    'data:image/png;base64,iVBORw0KGgo=', valid + '?bad', 'data:image/png;base64,' + 'A'.repeat(12 * 1024 * 1024)]) {
    assert.throws(() => validateImageSource(input), /图片|PNG|JPEG|大小|格式|上限|损坏/);
  }
  const damaged = Buffer.from((await fs.readFile(png))); damaged.writeUInt32BE(50000, 16);
  assert.throws(() => validateImageSource(`data:image/png;base64,${damaged.toString('base64')}`), /尺寸|像素|上限|损坏/);
});

test('JPEG header parsing accepts real JPEG and rejects missing end or malformed segments', () => {
  const image = validateImageSource(`data:image/jpeg;base64,${jpeg}`);
  assert.equal(image.width, 2); assert.equal(image.height, 1); assert.equal(image.mime, 'image/jpeg');
  const bytes = Buffer.from(jpeg, 'base64');
  assert.throws(() => validateImageSource(`data:image/jpeg;base64,${bytes.subarray(0, -2).toString('base64')}`), /JPEG/);
  bytes.writeUInt16BE(65535, 4);
  assert.throws(() => validateImageSource(`data:image/jpeg;base64,${bytes.toString('base64')}`), /JPEG/);
});

test('lists and selects real imported images without changing document content or revision', async () => {
  const e = await open();
  try {
    const doc = e.state.doc, images = listImages(e);
    assert.equal(images.length, 1); assert.ok(images[0].id); assert.equal(images[0].inline, true);
    assert.equal(images[0].width, 461); assert.equal(images[0].height, 92);
    assert.equal(captureSelectedImage(e), null);
    const snapshot = selectImage(e, images[0].id);
    assert.equal(e.state.selection.toJSON().type, 'node');
    assert.equal(snapshot.id, images[0].id); assert.equal(snapshot.doc, doc);
    assert.equal(captureSelectedImage(e).id, snapshot.id);
    assert.equal(e.state.doc, doc); assert.equal(e.doc.history.get().undoDepth, 0);
  } finally { e.destroy(); }
});

test('inserts a real PNG at a collapsed caret, preserves existing text and supports one undo', async () => {
  const e = await open();
  try {
    e.dispatch(e.state.tr.setSelection(e.state.selection.constructor.create(e.state.doc, 3)));
    const before = clean(e.state.doc.toJSON()), text = e.state.doc.textContent;
    const inserted = insertImage(e, await source(), { width: 280, alt: '本地图片' });
    assert.equal(inserted.width, 280); assert.equal(inserted.height, 56); assert.equal(inserted.inline, true);
    assert.equal(inserted.alt, '本地图片'); assert.equal(listImages(e).length, 2);
    assert.equal(e.state.doc.textContent, text);
    assert.equal(e.doc.history.get().undoDepth, 1);
    assert.equal(e.commands.undo(), true); assert.deepEqual(clean(e.state.doc.toJSON()), before);
  } finally { e.destroy(); }
});

test('resizes with or without ratio, records a persistent aspect lock and leaves other content unchanged', async () => {
  const e = await open();
  try {
    let snapshot = selectImage(e, listImages(e)[0].id);
    const text = e.state.doc.textContent, src = imageNode(e, snapshot.id).node.attrs.src;
    assert.equal(setImageAspectLock(e, snapshot, true), true);
    snapshot = captureSelectedImage(e); assert.equal(snapshot.lockAspectRatio, true);
    assert.equal(resizeImage(e, snapshot, { width: 230.5 }), true);
    snapshot = captureSelectedImage(e); assert.equal(snapshot.width, 230.5); assert.equal(snapshot.height, 46);
    assert.equal(resizeImage(e, snapshot, { width: 200, height: 100, keepAspectRatio: false }), true);
    snapshot = captureSelectedImage(e); assert.equal(snapshot.width, 200); assert.equal(snapshot.height, 100);
    assert.equal(resizeImage(e, snapshot, { width: 200, height: 100, keepAspectRatio: false }), false);
    assert.equal(imageNode(e, snapshot.id).node.attrs.src, src); assert.equal(e.state.doc.textContent, text);
  } finally { e.destroy(); }
});

test('editable crop and reset preserve media source, text, dimensions and undo independently', async () => {
  const e = await open();
  try {
    let snapshot = selectImage(e, listImages(e)[0].id);
    const before = imageNode(e, snapshot.id).node.toJSON(), text = e.state.doc.textContent;
    const crop = { left: 10, top: 5, right: 20, bottom: 15 };
    assert.equal(cropImage(e, snapshot, crop), true);
    snapshot = captureSelectedImage(e); assert.deepEqual(snapshot.crop, crop);
    const attrs = imageNode(e, snapshot.id).node.attrs;
    assert.deepEqual(attrs.rawSrcRect.attributes, { l: '10000', t: '5000', r: '20000', b: '15000' });
    assert.equal(attrs.src, before.attrs.src); assert.deepEqual(attrs.size, before.attrs.size); assert.equal(e.state.doc.textContent, text);
    assert.equal(cropImage(e, snapshot, crop), false);
    assert.equal(resetImageCrop(e, snapshot), true); assert.equal(captureSelectedImage(e).crop, null);
    assert.equal(e.commands.undo(), true); selectImage(e, snapshot.id); assert.deepEqual(captureSelectedImage(e).crop, crop);
    assert.equal(e.commands.undo(), true); assert.deepEqual(imageNode(e, snapshot.id).node.toJSON(), before);
  } finally { e.destroy(); }
});

test('converts a floating image to inline using the kernel placement command and can undo', async () => {
  const e = await open();
  try {
    const id = listImages(e)[0].id;
    assert.equal(e.doc.images.convertToFloating({ imageId: id }).success, true);
    let snapshot = selectImage(e, id); assert.equal(snapshot.inline, false);
    assert.equal(setImageInline(e, snapshot), true); snapshot = captureSelectedImage(e);
    assert.equal(snapshot.inline, true); assert.equal(imageNode(e, id).node.attrs.isAnchor, false);
    assert.equal(setImageInline(e, snapshot), false);
    assert.equal(e.commands.undo(), true); assert.equal(listImages(e)[0].inline, false);
  } finally { e.destroy(); }
});

test('rejects stale snapshots, readonly mode, ranges, bad dimensions and invalid crop without mutation', async () => {
  const e = await open();
  try {
    let snapshot = selectImage(e, listImages(e)[0].id), doc = e.state.doc;
    for (const size of [{ width: 0 }, { width: NaN }, { width: 9000 }, { width: '20' }, { width: 100, height: 100 }]) {
      assert.throws(() => resizeImage(e, snapshot, { ...size, keepAspectRatio: true }), /尺寸|宽|高|比例|上限/);
      assert.equal(e.state.doc, doc);
    }
    for (const crop of [{ left: -1 }, { right: 100 }, { left: 60, right: 40 }, { top: NaN }, { top: null }, { bogus: 10 }]) {
      assert.throws(() => cropImage(e, snapshot, crop), /裁剪|百分比|范围/); assert.equal(e.state.doc, doc);
    }
    resizeImage(e, snapshot, { width: 200 }); doc = e.state.doc;
    assert.throws(() => cropImage(e, snapshot, { left: 5 }), /过期|失效/); assert.equal(e.state.doc, doc);
    snapshot = captureSelectedImage(e); e.setEditable(false, false);
    assert.throws(() => resizeImage(e, snapshot, { width: 100 }), /只读|编辑/); assert.equal(e.state.doc, doc);
    e.setEditable(true, false); e.commands.setTextSelection({ from: 2, to: 4 });
    assert.throws(() => insertImage(e, 'data:image/png;base64,aGVsbG8='), Error); assert.equal(e.state.doc, doc);
  } finally { e.destroy(); }
});

test('new PNG and JPEG inserted in the middle of a run export and reopen with original bytes and caret order', async () => {
  for (const src of [await source(), `data:image/jpeg;base64,${jpeg}`]) {
    const e = await open(); let reopened;
    try {
      e.dispatch(e.state.tr.setSelection(e.state.selection.constructor.create(e.state.doc, 3)));
      const original = e.state.doc.child(0), before = e.state.doc.textContent;
      const snapshot = insertImage(e, src, { width: 200, alt: 'INSERTED' });
      const paragraph = e.state.doc.child(0); let prefix = '';
      paragraph.descendants(node => { if (node.type.name === 'image') return false; if (node.isText && !prefix.includes('|')) prefix += node.text; });
      assert.equal(paragraph.textContent, original.textContent);
      const xmlOrder = [];
      paragraph.descendants(node => { if (node.isText) xmlOrder.push(node.text); if (node.type.name === 'image') xmlOrder.push('[IMAGE]'); });
      assert.deepEqual(xmlOrder, ['D', '[IMAGE]', 'OCX 引擎对照样本']);
      cropImage(e, snapshot, { left: 5, top: 10, right: 0, bottom: 0 });
      const bytes = await e.exportDocx(), exported = await zip(bytes);
      assert.ok((await media(exported)).some(([, data]) => data === src.split(',')[1]));
      reopened = await open(bytes); const image = listImages(reopened).find(item => item.alt === 'INSERTED');
      assert.ok(image); assert.equal(image.width, 200); assert.equal(image.inline, true);
      assert.deepEqual(image.crop, { left: 5, top: 10, right: 0, bottom: 0 });
      assert.equal(reopened.state.doc.textContent, before);
    } finally { e.destroy(); reopened?.destroy(); }
  }
});

test('crop synchronizes only editable DrawingML fields and preserves unknown picture extensions', async () => {
  const e = await open();
  try {
    let snapshot = selectImage(e, listImages(e)[0].id);
    const attrs = { ...snapshot.node.attrs, originalDrawingChildren: structuredClone(snapshot.node.attrs.originalDrawingChildren) };
    const graphic = attrs.originalDrawingChildren.find(entry => entry.xml.name === 'a:graphic').xml;
    graphic.elements.push({ name: 'a:extLst', elements: [{ name: 'a:ext', attributes: { uri: 'OFFICELAB_KEEP' } }] });
    e.dispatch(e.state.tr.setNodeMarkup(snapshot.pos, undefined, attrs)); snapshot = selectImage(e, snapshot.id);
    cropImage(e, snapshot, { left: 12 });
    const exported = await zip(await e.exportDocx()), xml = await exported.file('word/document.xml').async('string');
    assert.match(xml, /OFFICELAB_KEEP/); assert.match(xml, /<a:srcRect[^>]*l="12000"/);
    assert.deepEqual(await media(exported), await media(await zip(await fs.readFile(fixture))));
  } finally { e.destroy(); }
});

test('DOCX export and reopen retain editable crop, inline size, aspect lock and identical original media bytes', async () => {
  const e = await open(); let reopened;
  try {
    const original = await zip(await fs.readFile(fixture)), text = e.state.doc.textContent;
    let snapshot = selectImage(e, listImages(e)[0].id);
    setImageAspectLock(e, snapshot, true); snapshot = captureSelectedImage(e);
    resizeImage(e, snapshot, { width: 230.5 }); snapshot = captureSelectedImage(e);
    const crop = { left: 10, top: 5, right: 20, bottom: 15 }; cropImage(e, snapshot, crop);
    const bytes = await e.exportDocx(), exported = await zip(bytes), xml = await exported.file('word/document.xml').async('string');
    assert.match(xml, /<a:srcRect[^>]*l="10000"[^>]*t="5000"[^>]*r="20000"[^>]*b="15000"/);
    assert.match(xml, /<wp:inline/); assert.match(xml, /noChangeAspect="1"/);
    assert.deepEqual(await media(exported), await media(original));
    reopened = await open(bytes); const image = listImages(reopened)[0];
    // The upstream DOCX importer rounds EMU dimensions to whole CSS pixels.
    assert.equal(image.inline, true); assert.ok(Math.abs(image.width - 230.5) <= 0.5); assert.equal(image.height, 46);
    assert.deepEqual(image.crop, crop); assert.equal(image.lockAspectRatio, true); assert.equal(reopened.state.doc.textContent, text);
    selectImage(reopened, image.id); assert.equal(resetImageCrop(reopened, captureSelectedImage(reopened)), true);
    assert.equal(captureSelectedImage(reopened).crop, null);
  } finally { e.destroy(); reopened?.destroy(); }
});

async function protectedFixture(fragment) {
  const z = await zip(await fs.readFile(fixture));
  const xml = await z.file('word/settings.xml').async('string');
  z.file('word/settings.xml', xml.replace('</w:settings>', `${fragment}</w:settings>`));
  return z.generateAsync({ type: 'nodebuffer' });
}
function snapshotFor(e, id = listImages(e)[0].id) {
  const { node, pos } = imageNode(e, id);
  return { ...listImages(e).find(item => item.id === id), node, pos, doc: e.state.doc, _editor: e };
}

test('all image writes reject enforced document restrictions, formatting restrictions and write protection before changing state', async () => {
  const inputs = [
    '<w:documentProtection w:edit="comments" w:enforcement="1"/>',
    '<w:documentProtection w:edit="forms" w:enforcement="1"/>',
    '<w:documentProtection w:edit="trackedChanges" w:enforcement="1"/>',
    '<w:documentProtection w:edit="readOnly" w:enforcement="1"/>',
    '<w:documentProtection w:edit="none" w:enforcement="0" w:formatting="1"/>',
    '<w:writeProtection w:recommended="1"/>',
  ];
  const src = await source();
  for (const fragment of inputs) {
    const e = await open(await protectedFixture(fragment));
    try {
      const snapshot = snapshotFor(e), doc = e.state.doc, depth = e.doc.history.get().undoDepth;
      for (const action of [
        () => resizeImage(e, snapshot, { width: 200 }), () => cropImage(e, snapshot, { left: 10 }),
        () => resetImageCrop(e, snapshot), () => setImageInline(e, snapshot), () => setImageAspectLock(e, snapshot, true),
        () => insertImage(e, src),
      ]) {
        assert.throws(action, /保护|受限/, fragment); assert.equal(e.state.doc, doc);
        assert.equal(e.doc.history.get().undoDepth, depth);
      }
      assert.equal(captureSelectedImage(e), null);
    } finally { e.destroy(); }
  }
});

test('a protection change after capture invalidates image writes even if document node identity did not change', async () => {
  const e = await open();
  try {
    const snapshot = selectImage(e, listImages(e)[0].id), doc = e.state.doc;
    assert.equal(e.doc.protection.setEditingRestriction({ mode: 'readOnly' }).success, true);
    assert.equal(e.state.doc, doc);
    assert.throws(() => cropImage(e, snapshot, { left: 5 }), /保护|受限/);
    assert.equal(e.state.doc, doc);
  } finally { e.destroy(); }
});

test('image tools conservatively reject pictures and insertion inside inline or block content controls, locked or unlocked', async () => {
  const src = await source();
  for (const type of ['structuredContent', 'structuredContentBlock']) for (const lockMode of ['unlocked', 'sdtContentLocked', 'contentLocked', 'sdtLocked']) {
    const image = { type: 'image', attrs: { sdImageId: 'CONTROL_IMAGE', id: '1', rId: 'rIdControlImage', src, size: { width: 600, height: 120 } } };
    const run = { type: 'run', content: [{ type: 'text', text: 'TEXT' }, image] };
    const paragraph = { type: 'paragraph', content: [run] };
    const control = { type, attrs: { id: 'CONTROL', lockMode }, content: type === 'structuredContentBlock' ? [paragraph] : [run] };
    const content = type === 'structuredContentBlock' ? [control] : [{ type: 'paragraph', content: [control] }];
    const e = new Editor({ isHeadless: true, extensions: getStarterExtensions(), loadFromSchema: true,
      content: { type: 'doc', content }, telemetry: { enabled: false } });
    try {
      const snapshot = snapshotFor(e), doc = e.state.doc, depth = e.doc.history.get().undoDepth;
      for (const action of [() => resizeImage(e, snapshot, { width: 200 }), () => cropImage(e, snapshot, { left: 5 }),
        () => resetImageCrop(e, snapshot), () => setImageInline(e, snapshot), () => setImageAspectLock(e, snapshot, false)]) {
        assert.throws(action, /内容控件/, `${type}/${lockMode}`); assert.equal(e.state.doc, doc);
      }
      let textPosition;
      e.state.doc.descendants((node, pos) => { if (node.isText) textPosition = pos + 1; });
      const Selection = Object.getPrototypeOf(e.state.selection.constructor);
      e.dispatch(e.state.tr.setSelection(Selection.fromJSON(e.state.doc, { type: 'text', anchor: textPosition, head: textPosition })));
      assert.throws(() => insertImage(e, src), /内容控件/, `${type}/${lockMode}`);
      assert.equal(e.state.doc, doc); assert.equal(e.doc.history.get().undoDepth, depth);
    } finally { e.destroy(); }
  }
});
