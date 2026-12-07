import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { JSDOM } from 'jsdom';
import JSZip from 'jszip';
import { Editor } from 'superdoc/super-editor';
import { listImages, selectImage, captureSelectedImage, setImageAspectLock, setImageWrap, cropImage, rotateImage } from '../src/basic-image.js';

const resize = await import('../src/image-resize.js').catch(() => ({}));
const base = { left: 100, top: 80, width: 200, height: 100 };
const clean = json => JSON.parse(JSON.stringify(json, (key, value) => key === 'sdBlockRev' ? undefined : value));

// These literal rectangles catch the original fixed-top-left guideline bug.
test('each dragged corner follows both pointer axes while its opposite corner stays fixed', () => {
  assert.equal(typeof resize.imageResizeRect, 'function');
  for (const [handle, dx, dy, expected] of [
    ['nw', -30, -20, { left: 70, top: 60, width: 230, height: 120 }],
    ['ne', 30, -20, { left: 100, top: 60, width: 230, height: 120 }],
    ['sw', -30, 20, { left: 70, top: 80, width: 230, height: 120 }],
    ['se', 30, 20, { left: 100, top: 80, width: 230, height: 120 }],
  ]) assert.deepEqual(resize.imageResizeRect(base, handle, dx, dy, { lockAspectRatio: false }), expected);
});

test('aspect lock projects the dragged corner onto its ratio diagonal; unlocking permits distortion', () => {
  assert.equal(typeof resize.imageResizeRect, 'function');
  assert.deepEqual(resize.imageResizeRect(base, 'nw', -40, -20, { lockAspectRatio: true }), { left: 60, top: 60, width: 240, height: 120 });
  assert.deepEqual(resize.imageResizeRect(base, 'se', 50, 0, { lockAspectRatio: true }), { left: 100, top: 80, width: 240, height: 120 });
  assert.deepEqual(resize.imageResizeRect(base, 'se', 50, 0, { lockAspectRatio: false }), { left: 100, top: 80, width: 250, height: 100 });
});

test('minimum/maximum bounds preserve the fixed opposite corner and reject invalid geometry', () => {
  assert.equal(typeof resize.imageResizeRect, 'function');
  assert.deepEqual(resize.imageResizeRect(base, 'nw', 500, 500, { minWidth: 20, minHeight: 10 }), { left: 280, top: 170, width: 20, height: 10 });
  assert.deepEqual(resize.imageResizeRect(base, 'nw', -500, -500, { lockAspectRatio: true, maxWidth: 300, maxHeight: 130 }), { left: 40, top: 50, width: 260, height: 130 });
  assert.throws(() => resize.imageResizeRect(base, 'north', 1, 1), /角|handle/);
  assert.throws(() => resize.imageResizeRect(base, 'nw', NaN, 1), /尺寸|坐标|geometry/);
});

async function fixture({ zoom = 1, cropped = false, floating = false, presentation = true } = {}) {
  assert.equal(typeof resize.attachImageResize, 'function', 'resize adapter is available');
  const editor = await Editor.open(await fs.readFile(new URL('../public/samples/basic.docx', import.meta.url)), { telemetry: { enabled: false } });
  let snapshot = selectImage(editor, listImages(editor)[0].id);
  setImageAspectLock(editor, snapshot, true); snapshot = captureSelectedImage(editor);
  if (floating) { setImageWrap(editor, snapshot, typeof floating === 'string' ? floating : 'square'); snapshot = captureSelectedImage(editor); }
  if (cropped) { cropImage(editor, snapshot, { left: 10, top: 5 }); snapshot = captureSelectedImage(editor); }
  const dom = new JSDOM('<!doctype html><body><div id="container"><div class="super-editor"></div></div></body>', { url: 'https://sourceryoffice.local' });
  const document = dom.window.document, container = document.getElementById('container'), story = container.firstElementChild;
  const img = document.createElement('img'); img.src = editor.storage.image.media[snapshot.node.attrs.src] ?? snapshot.node.attrs.src;
  img.className = 'superdoc-inline-image'; img.dataset.pmStart = String(snapshot.pos); img.dataset.pmEnd = String(snapshot.pos + snapshot.node.nodeSize);
  img.dataset.imageMetadata = '{}'; img.style.width = `${snapshot.width}px`; img.style.height = `${snapshot.height}px`;
  let painted = img;
  if (cropped) {
    const wrapper = document.createElement('span'); wrapper.className = 'superdoc-inline-image-clip-wrapper';
    wrapper.dataset.pmStart = img.dataset.pmStart; wrapper.dataset.pmEnd = img.dataset.pmEnd;
    wrapper.style.overflow = 'hidden'; img.style.clipPath = 'inset(5% 0% 0% 10%)'; wrapper.append(img); painted = wrapper;
  }
  const rect = { left: 100, top: 80, width: snapshot.width * zoom, height: snapshot.height * zoom };
  rect.right = rect.left + rect.width; rect.bottom = rect.top + rect.height;
  painted.getBoundingClientRect = () => rect;
  story.append(painted);
  const overlay = document.createElement('div'); overlay.className = 'superdoc-image-resize-overlay'; overlay.getBoundingClientRect = () => rect;
  for (const direction of ['nw', 'ne', 'sw', 'se']) {
    const handle = document.createElement('div'); handle.dataset.handlePosition = direction; overlay.append(handle);
  }
  story.append(overlay);
  // The real PM document/history stays headless. Only its presentation DOM
  // boundary is supplied here; the parent runs native Electron separately.
  if (presentation) editor.presentationEditor = { visibleHost: story };
  let current = editor, busy = false;
  const messages = [], ui = resize.attachImageResize({ getEditor: () => current, container, isBusy: () => busy, notify: (message, error) => messages.push({ message, error }) });
  function pointer(type, x, y, target = document) { target.dispatchEvent(new dom.window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 })); }
  const start = (handle = 'nw') => pointer('mousedown', handle.includes('w') ? rect.left : rect.right, handle.includes('n') ? rect.top : rect.bottom, overlay.querySelector(`[data-handle-position="${handle}"]`));
  return { editor, dom, document, container, painted, img, overlay, rect, ui, messages, snapshot, pointer, start,
    busy(value) { busy = value; }, activate(value) { current = value; ui.setEditor(value); },
    close() { ui.destroy(); editor.destroy(); dom.window.close(); } };
}

test('drag previews the actual cropped image at the moving corner without mutating native document history', async () => {
  const f = await fixture({ zoom: 2, cropped: true });
  try {
    setImageAspectLock(f.editor, captureSelectedImage(f.editor), false);
    const before = f.editor.state.doc, depth = f.editor.doc.history.get().undoDepth;
    f.start(); f.pointer('mousemove', 60, 60);
    const preview = f.document.querySelector('[data-office-image-resize-preview]');
    assert.ok(preview); assert.equal(preview.style.left, '60px'); assert.equal(preview.style.top, '60px');
    assert.equal(preview.querySelector('img').src, f.img.src); assert.equal(preview.querySelector('img').style.clipPath, f.img.style.clipPath);
    assert.equal(f.painted.style.visibility, 'hidden');
    assert.equal(f.editor.state.doc, before); assert.equal(f.editor.doc.history.get().undoDepth, depth);
    f.document.dispatchEvent(new f.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.equal(f.document.querySelector('[data-office-image-resize-preview]'), null); assert.equal(f.painted.style.visibility, '');
    assert.equal(f.editor.state.doc, before); assert.equal(f.editor.doc.history.get().undoDepth, depth);
  } finally { f.close(); }
});

test('unlocked zoomed drag uses mouseup coordinates, preserves inline placement and creates exactly one undo step', async () => {
  const f = await fixture({ zoom: 2 });
  try {
    setImageAspectLock(f.editor, f.snapshot, false); const start = captureSelectedImage(f.editor);
    const before = clean(f.editor.state.doc.toJSON()), depth = f.editor.doc.history.get().undoDepth;
    f.start(); f.pointer('mousemove', 80, 70); f.pointer('mouseup', 60, 60);
    const after = captureSelectedImage(f.editor);
    assert.equal(after.width, start.width + 20); assert.equal(after.height, start.height + 10);
    assert.equal(after.inline, true); assert.equal(after.node.attrs.src, start.node.attrs.src);
    assert.equal(f.editor.doc.history.get().undoDepth, depth + 1);
    assert.equal(f.editor.commands.undo(), true); assert.deepEqual(clean(f.editor.state.doc.toJSON()), before);
    assert.equal(f.document.querySelector('[data-office-image-resize-preview]'), null);
  } finally { f.close(); }
});

test('floating northwest drag updates size and anchor offsets together and retains those offsets on DOCX reopen', async () => {
  const f = await fixture({ floating: true }); let reopened;
  try {
    setImageAspectLock(f.editor, captureSelectedImage(f.editor), false);
    const start = captureSelectedImage(f.editor), original = clean(f.editor.state.doc.toJSON()), depth = f.editor.doc.history.get().undoDepth;
    f.start(); f.pointer('mouseup', 70, 60);
    const after = captureSelectedImage(f.editor);
    assert.equal(after.width, start.width + 30); assert.equal(after.height, start.height + 20); assert.equal(after.inline, false);
    assert.equal(after.node.attrs.marginOffset.horizontal, (start.node.attrs.marginOffset.horizontal ?? 0) - 30);
    assert.equal(after.node.attrs.marginOffset.top, (start.node.attrs.marginOffset.top ?? 0) - 20);
    assert.equal(f.editor.doc.history.get().undoDepth, depth + 1);
    assert.equal(f.editor.commands.undo(), true); assert.deepEqual(clean(f.editor.state.doc.toJSON()), original);
    assert.equal(f.editor.commands.redo(), true);
    const bytes = await f.editor.exportDocx(), exported = await JSZip.loadAsync(bytes);
    const xml = await exported.file('word/document.xml').async('string');
    assert.match(xml, /<wp:posOffset>-285750<\/wp:posOffset>/); assert.match(xml, /<wp:posOffset>-190500<\/wp:posOffset>/);
    reopened = await Editor.open(bytes, { telemetry: { enabled: false } });
    const restored = selectImage(reopened, listImages(reopened)[0].id);
    assert.equal(restored.node.attrs.marginOffset.horizontal, -30); assert.equal(restored.node.attrs.marginOffset.top, -20);
  } finally { reopened?.destroy(); f.close(); }
});

test('Through table-painted image keeps live preview, optional aspect lock, one undo and native wrap export after resizing', async () => {
  const f = await fixture({ floating: 'through', zoom: 1.5 }); let reopened;
  try {
    f.painted.className = 'superdoc-table-image'; f.painted.dataset.nodeType = 'image'; f.painted.dataset.sdImageId = f.snapshot.id;
    const start = captureSelectedImage(f.editor), depth = f.editor.doc.history.get().undoDepth;
    f.start('se'); f.pointer('mousemove', f.rect.right + 30, f.rect.bottom + 5);
    assert.ok(f.document.querySelector('[data-office-image-resize-preview]'));
    assert.equal(f.editor.state.doc, start.doc);
    f.pointer('mouseup', f.rect.right + 30, f.rect.bottom + 5);
    const after = captureSelectedImage(f.editor);
    assert.ok(after.width > start.width); assert.ok(Math.abs(after.width / after.height - start.width / start.height) < 1e-5);
    assert.equal(after.node.attrs.wrap.type, 'Through'); assert.equal(f.editor.doc.history.get().undoDepth, depth + 1);
    assert.equal(f.editor.commands.undo(), true); assert.equal(captureSelectedImage(f.editor).width, start.width);
    assert.equal(f.editor.commands.redo(), true);
    const bytes = await f.editor.exportDocx(), zip = await JSZip.loadAsync(bytes), xml = await zip.file('word/document.xml').async('string');
    assert.match(xml, /<wp:wrapThrough\b/); assert.match(xml, /<wp:wrapPolygon\b/); assert.doesNotMatch(xml, /<wp:wrapSquare\b/);
    reopened = await Editor.open(bytes, { telemetry: { enabled: false } });
    assert.equal(selectImage(reopened, listImages(reopened)[0].id).node.attrs.wrap.type, 'Through');
  } finally { reopened?.destroy(); f.close(); }
});

test('the selected image shows a persistent aspect checkbox that governs subsequent pointer dragging', async () => {
  const f = await fixture();
  try {
    const checkbox = f.document.querySelector('[data-office-image-aspect-lock]');
    assert.ok(checkbox); assert.equal(checkbox.checked, true); assert.equal(checkbox.closest('[data-office-image-resize-toolbar]').hidden, false);
    checkbox.checked = false; checkbox.dispatchEvent(new f.dom.window.Event('change', { bubbles: true }));
    assert.equal(captureSelectedImage(f.editor).lockAspectRatio, false);
    f.start('se'); f.pointer('mouseup', f.rect.right + 40, f.rect.bottom + 5);
    assert.equal(captureSelectedImage(f.editor).width, f.snapshot.width + 40);
    assert.equal(captureSelectedImage(f.editor).height, f.snapshot.height + 5);
  } finally { f.close(); }
});

test('document changes, activation round trips, protection, busy state and blur cancel a preview with no resize commit', async () => {
  for (const reason of ['transaction', 'activation', 'protection', 'busy', 'blur']) {
    const f = await fixture();
    try {
      f.start(); f.pointer('mousemove', 80, 70);
      if (reason === 'transaction') f.editor.dispatch(f.editor.state.tr.insertText('changed', 3));
      if (reason === 'activation') { f.activate(null); f.activate(f.editor); }
      if (reason === 'protection') f.editor.doc.protection.setEditingRestriction({ mode: 'readOnly' });
      if (reason === 'busy') f.busy(true);
      if (reason === 'blur') f.dom.window.dispatchEvent(new f.dom.window.Event('blur'));
      const before = f.editor.state.doc;
      f.pointer('mouseup', 70, 60);
      assert.equal(f.editor.state.doc, before, reason); assert.equal(f.document.querySelector('[data-office-image-resize-preview]'), null, reason);
      assert.equal(f.painted.style.visibility, '', reason);
    } finally { f.close(); }
  }
});

test('native handler never starts and stale paint or a rotated pose cannot resize the previously selected image', async () => {
  const f = await fixture();
  try {
    let nativeStarts = 0; f.overlay.addEventListener('mousedown', () => { nativeStarts++; });
    f.painted.dataset.pmEnd = '99999'; const before = f.editor.state.doc;
    f.start(); f.pointer('mouseup', 70, 60); assert.equal(f.editor.state.doc, before); assert.equal(nativeStarts, 0);
    f.painted.dataset.pmEnd = String(f.snapshot.pos + f.snapshot.node.nodeSize);
    rotateImage(f.editor, captureSelectedImage(f.editor), 90); const rotated = f.editor.state.doc;
    f.start(); f.pointer('mouseup', 70, 60); assert.equal(f.editor.state.doc, rotated); assert.equal(nativeStarts, 0);
    assert.ok(f.messages.some(message => message.error));
  } finally { f.close(); }
});

test('a parked document with the same PM position cannot hide the active image aspect control', async () => {
  const f = await fixture();
  try {
    const parked = f.document.createElement('div'); parked.hidden = true;
    parked.append(f.painted.cloneNode(true)); f.container.append(parked);
    f.ui.setEditor(f.editor);
    assert.equal(f.document.querySelector('[data-office-image-resize-toolbar]').hidden, false);
  } finally { f.close(); }
});

test('new offset children are saved when an imported floating picture omits positionH or positionV', async () => {
  const f = await fixture({ floating: true });
  try {
    const snapshot = captureSelectedImage(f.editor), attrs = snapshot.node.attrs;
    f.editor.dispatch(f.editor.state.tr.setNodeMarkup(snapshot.pos, undefined, { ...attrs,
      originalDrawingChildren: attrs.originalDrawingChildren.filter(entry => !['wp:positionH', 'wp:positionV'].includes(entry.xml.name)),
      drawingChildOrder: attrs.drawingChildOrder.filter(name => !['wp:positionH', 'wp:positionV'].includes(name)) }));
    setImageAspectLock(f.editor, selectImage(f.editor, snapshot.id), false);
    f.start(); f.pointer('mouseup', 70, 60);
    const exported = await JSZip.loadAsync(await f.editor.exportDocx()), xml = await exported.file('word/document.xml').async('string');
    assert.match(xml, /<wp:positionH[^>]*relativeFrom="column"[^>]*><wp:posOffset>-285750<\/wp:posOffset><\/wp:positionH>/);
    assert.match(xml, /<wp:positionV[^>]*relativeFrom="paragraph"[^>]*><wp:posOffset>-190500<\/wp:posOffset><\/wp:positionV>/);
  } finally { f.close(); }
});

test('selected presentation images keep four owned corners after lock toggle even when the native hover overlay disappears', async () => {
  const f = await fixture();
  try {
    const handles = f.document.querySelector('[data-office-image-resize-handles]');
    assert.ok(handles); assert.equal(handles.hidden, false);
    assert.equal(handles.querySelectorAll('[data-office-image-resize-handle]').length, 4);
    const checkbox = f.document.querySelector('[data-office-image-aspect-lock]');
    checkbox.checked = false; checkbox.dispatchEvent(new f.dom.window.Event('change', { bubbles: true }));
    f.overlay.remove();
    const se = handles.querySelector('[data-office-image-resize-handle="se"]');
    const before = captureSelectedImage(f.editor), depth = f.editor.doc.history.get().undoDepth;
    f.pointer('mousedown', f.rect.right, f.rect.bottom, se);
    f.pointer('mousemove', f.rect.right + 40, f.rect.bottom + 10);
    assert.ok(f.document.querySelector('[data-office-image-resize-preview]'));
    assert.equal(f.editor.state.doc, before.doc);
    f.pointer('mouseup', f.rect.right + 40, f.rect.bottom + 10);
    assert.equal(captureSelectedImage(f.editor).width, before.width + 40); assert.equal(captureSelectedImage(f.editor).height, before.height + 10);
    assert.equal(f.editor.doc.history.get().undoDepth, depth + 1); assert.equal(handles.hidden, false);
    assert.equal(f.editor.commands.undo(), true); assert.equal(captureSelectedImage(f.editor).width, before.width);
  } finally { f.close(); }
});

test('native suppression owns only the current presentation scope and its geometrically identified legacy portal', async () => {
  const f = await fixture();
  const previousView = f.editor.view;
  try {
    const pm = f.document.createElement('div'), wrapper = f.document.createElement('span');
    wrapper.className = 'sd-editor-resizable-wrapper'; wrapper.dataset.pos = String(f.snapshot.pos); pm.append(wrapper); f.container.append(pm);
    const pmRect = { left: 100, top: 780, width: 461, height: 16 }; wrapper.getBoundingClientRect = () => pmRect;
    f.editor.view = { dom: pm };
    const makePortal = (left, top, width, height) => {
      const portal = f.document.createElement('div'); portal.className = 'sd-editor-resize-container';
      Object.assign(portal.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
      const handle = f.document.createElement('div'); handle.className = 'sd-editor-resize-handle'; handle.dataset.pos = String(f.snapshot.pos); handle.dataset.handle = 'nw'; portal.append(handle);
      f.document.body.append(portal); return portal;
    };
    const owned = makePortal(100, 780, 461, 16), other = makePortal(900, 200, 461, 92);
    const classic = f.document.createElement('div'); classic.className = 'super-editor';
    const classicOverlay = f.overlay.cloneNode(true); classic.append(classicOverlay); f.document.body.append(classic);
    f.ui.setEditor(f.editor);
    assert.equal(owned.classList.contains('office-image-native-resize-hidden'), true);
    assert.equal(other.classList.contains('office-image-native-resize-hidden'), false);
    assert.equal(f.painted.closest('.super-editor').classList.contains('office-image-native-resize-owned'), true);
    assert.equal(classic.classList.contains('office-image-native-resize-owned'), false);
    f.activate(null);
    assert.equal(owned.classList.contains('office-image-native-resize-hidden'), false);
    assert.equal(f.painted.closest('.super-editor').classList.contains('office-image-native-resize-owned'), false);
    assert.equal(f.document.querySelector('[data-office-image-resize-handles]').hidden, true);
  } finally { f.editor.view = previousView; f.close(); }
});

test('a classic v1 editor receives no owned corner UI or native suppression', async () => {
  const f = await fixture({ presentation: false });
  try {
    assert.equal(f.document.querySelector('[data-office-image-resize-handles]')?.hidden ?? true, true);
    assert.equal(f.painted.closest('.super-editor').classList.contains('office-image-native-resize-owned'), false);
  } finally { f.close(); }
});

test('a stale native table image ID rejects resize even at the same PM range and media resource', async () => {
  const f = await fixture({ floating: true });
  try {
    f.painted.dataset.sdImageId = 'replaced-picture'; f.ui.setEditor(f.editor);
    assert.equal(f.document.querySelector('[data-office-image-resize-handles]').hidden, true);
    const before = f.editor.state.doc; f.start(); f.pointer('mouseup', 70, 60);
    assert.equal(f.editor.state.doc, before);
  } finally { f.close(); }
});

test('native portal cleanup between checkbox activation and change preserves the requested value after save', async () => {
  const f = await fixture();
  try {
    await f.editor.exportDocx();
    const checkbox = f.document.querySelector('[data-office-image-aspect-lock]');
    const portal = f.document.createElement('div'); portal.className = 'sd-editor-resize-container'; f.document.body.append(portal);
    await new Promise(resolve => setTimeout(resolve, 0));
    const before = f.editor.state.doc, depth = f.editor.doc.history.get().undoDepth;
    // Chromium can run MutationObserver delivery after a native document
    // click listener removes the legacy portal, before input/change fires.
    checkbox.checked = false; portal.remove();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(checkbox.checked, false, 'layout-only refresh must not undo native checkbox activation');
    assert.equal(f.editor.state.doc, before);
    checkbox.dispatchEvent(new f.dom.window.Event('change', { bubbles: true }));
    assert.equal(captureSelectedImage(f.editor).lockAspectRatio, false);
    assert.equal(f.editor.doc.history.get().undoDepth, depth + 1);
    assert.equal(f.editor.commands.undo(), true);
    assert.equal(checkbox.checked, true, 'a real model undo must update the control');
  } finally { f.close(); }
});

test('legal OOXML true values for simplePos reject owned drag handles without changing placement', async () => {
  for (const simplePos of ['true', true, 'TRUE']) {
    const f = await fixture({ floating: true });
    try {
      const snapshot = captureSelectedImage(f.editor);
      f.editor.dispatch(f.editor.state.tr.setNodeMarkup(snapshot.pos, undefined, { ...snapshot.node.attrs,
        originalAttributes: { ...snapshot.node.attrs.originalAttributes, simplePos } }));
      selectImage(f.editor, snapshot.id); f.ui.setEditor(f.editor);
      assert.equal(f.document.querySelector('[data-office-image-resize-handles]').hidden, true);
      const before = f.editor.state.doc;
      f.start(); f.pointer('mouseup', 70, 60);
      assert.equal(f.editor.state.doc, before);
    } finally { f.close(); }
  }
});
