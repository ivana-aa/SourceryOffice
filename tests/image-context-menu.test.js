import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { JSDOM } from 'jsdom';
import { Editor } from 'superdoc/super-editor';
import { listImages, selectImage, insertImage } from '../src/basic-image.js';

const menuModule = await import('../src/image-context-menu.js').catch(() => ({}));
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
async function fixture({ host, onCrop } = {}) {
  const editor = await Editor.open(await fs.readFile(new URL('../public/samples/basic.docx', import.meta.url)), { telemetry: { enabled: false } });
  editor.dispatch(editor.state.tr.setSelection(editor.state.selection.constructor.create(editor.state.doc, 3)));
  const second = insertImage(editor, `data:image/png;base64,${(await fs.readFile(new URL('../public/samples/fixture-image.png', import.meta.url))).toString('base64')}`, { width: 200, alt: 'SECOND' });
  const first = listImages(editor).find(image => image.id !== second.id);
  selectImage(editor, first.id);
  const dom = new JSDOM('<!doctype html><body><div id="container"></div></body>', { url: 'https://sourceryoffice.local' });
  const document = dom.window.document, container = document.getElementById('container');
  let current = editor, busy = false;
  const messages = [];
  const ui = menuModule.attachImageContextMenu({ getEditor: () => current, container, host, onCrop,
    isBusy: () => busy, notify: (message, error) => messages.push({ message, error }) });
  const paint = (id, cropWrapper = false) => {
    let result; editor.state.doc.descendants((node, pos) => { if (node.type.name === 'image' && node.attrs.sdImageId === id) result = { node, pos }; });
    const image = document.createElement('img'); image.src = editor.storage.image.media[result.node.attrs.src] ?? result.node.attrs.src;
    image.className = 'superdoc-inline-image'; image.dataset.pmStart = String(result.pos); image.dataset.pmEnd = String(result.pos + result.node.nodeSize);
    image.dataset.nodeType = 'image'; image.dataset.layoutEpoch = '1';
    if (cropWrapper) { const wrapper = document.createElement('span'); wrapper.className = 'superdoc-inline-image-clip-wrapper'; wrapper.dataset.pmStart = image.dataset.pmStart; wrapper.dataset.pmEnd = image.dataset.pmEnd; wrapper.dataset.nodeType = 'image'; wrapper.append(image); container.append(wrapper); }
    else container.append(image);
    return image;
  };
  const painted = { first: paint(first.id), second: paint(second.id, true) };
  const click = selector => { const el = document.querySelector(selector); assert.ok(el, selector); el.click(); };
  const open = which => painted[which].dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 30 }));
  return { dom, document, container, editor, first, second, ui, painted, messages, click, open,
    busy(value) { busy = value; }, activate(value) { current = value; ui.setEditor(value); },
    close() { ui.destroy(); editor.destroy(); dom.window.close(); } };
}

test('right click selects the painted second image and exact-target crop never edits the prior selection', async () => {
  assert.equal(typeof menuModule.attachImageContextMenu, 'function', 'context image adapter is available');
  const f = await fixture();
  try {
    const depth = f.editor.doc.history.get().undoDepth;
    f.open('second');
    assert.equal(f.document.querySelector('[data-office-image-menu]').hidden, false);
    f.click('[data-image-action="crop"]');
    const dialog = f.document.querySelector('[data-office-image-crop]'); assert.equal(dialog.open, true);
    dialog.querySelector('[name="left"]').value = '12';
    f.click('[data-image-crop-apply]'); await tick();
    assert.equal(listImages(f.editor).find(x => x.id === f.first.id).crop, null);
    assert.deepEqual(listImages(f.editor).find(x => x.id === f.second.id).crop, { left: 12, top: 0, right: 0, bottom: 0 });
    assert.equal(f.editor.doc.history.get().undoDepth, depth + 1);
  } finally { f.close(); }
});

test('a stale native table image ID cannot open actions for a replacement at the same range and resource', async () => {
  const f = await fixture();
  try {
    f.painted.first.dataset.sdImageId = 'replaced-picture';
    f.open('first');
    assert.equal(f.document.querySelector('[data-office-image-menu]').hidden, true);
    assert.ok(f.messages.some(message => message.error));
  } finally { f.close(); }
});

test('rotation, wrapping and delete operate on the clicked image through a vertical menu', async () => {
  assert.equal(typeof menuModule.attachImageContextMenu, 'function');
  const f = await fixture();
  try {
    f.open('second'); f.click('[data-image-action="rotate"]'); await tick();
    assert.equal(selectImage(f.editor, f.second.id).node.attrs.transformData.rotation, 90);
    assert.equal(selectImage(f.editor, f.first.id).node.attrs.transformData.rotation ?? 0, 0);
    f.open('second'); f.click('[data-image-action="wrap"]');
    const choices = f.document.querySelectorAll('[data-image-wrap]'); assert.equal(choices.length, 7);
    f.click('[data-image-wrap="behind"]'); await tick();
    assert.equal(selectImage(f.editor, f.second.id).node.attrs.wrap.attrs.behindDoc, true);
    f.open('second'); f.click('[data-image-action="delete"]'); await tick();
    assert.deepEqual(listImages(f.editor).map(x => x.id), [f.first.id]);
  } finally { f.close(); }
});

test('preview is an internal overlay and Escape/outside click/document switch dismiss contextual state', async () => {
  assert.equal(typeof menuModule.attachImageContextMenu, 'function');
  const f = await fixture();
  try {
    f.open('second'); f.click('[data-image-action="preview"]'); await tick();
    const preview = f.document.querySelector('[data-office-image-preview]'); assert.equal(preview.open, true);
    assert.match(preview.querySelector('img').src, /^data:image\/png;base64,/);
    f.document.dispatchEvent(new f.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); assert.equal(preview.open, false);
    f.open('second'); f.document.body.dispatchEvent(new f.dom.window.MouseEvent('pointerdown', { bubbles: true }));
    assert.equal(f.document.querySelector('[data-office-image-menu]').hidden, true);
    f.open('second'); f.activate(null); assert.equal(f.document.querySelector('[data-office-image-menu]').hidden, true);
  } finally { f.close(); }
});

test('busy/readonly/protected documents, stale painted positions and stale open crop never mutate', async () => {
  assert.equal(typeof menuModule.attachImageContextMenu, 'function');
  const f = await fixture();
  try {
    f.busy(true); f.open('second'); assert.equal(f.document.querySelector('[data-office-image-menu]').hidden, true);
    f.busy(false); f.editor.setEditable(false, false); f.open('second'); assert.equal(f.document.querySelector('[data-office-image-menu]').hidden, true);
    f.editor.setEditable(true, false); f.open('second'); f.click('[data-image-action="crop"]');
    f.editor.dispatch(f.editor.state.tr.insertText('new text', 3));
    const before = f.editor.state.doc;
    f.click('[data-image-crop-apply]'); await tick(); assert.equal(f.editor.state.doc, before);
    // Native page fragments that still point at an old PM location cannot
    // fall back to the previously selected image or the first image in doc.
    f.open('second'); assert.equal(f.document.querySelector('[data-office-image-menu]').hidden, true);
    f.editor.doc.protection.setEditingRestriction({ mode: 'readOnly' });
    f.open('first'); assert.equal(f.document.querySelector('[data-office-image-menu]').hidden, true);
  } finally { f.close(); }
});

test('a pending cut cannot delete either document after activation changes', async () => {
  assert.equal(typeof menuModule.attachImageContextMenu, 'function');
  let resolve;
  const f = await fixture({ host: { writeImageClipboard: () => new Promise(done => { resolve = done; }) } });
  try {
    f.open('second'); f.click('[data-image-action="cut"]');
    assert.equal(listImages(f.editor).length, 2);
    f.activate(null); resolve({ ok: true }); await tick();
    assert.equal(listImages(f.editor).length, 2); assert.ok(f.messages.some(x => x.error));
    f.ui.destroy(); assert.equal(f.document.querySelector('[data-office-image-menu]'), null);
  } finally { f.close(); }
});

test('an optional crop callback receives the clicked snapshot and remains pending until its promise completes', async () => {
  let captured, resolve;
  const f = await fixture({ onCrop: context => { captured = context; return new Promise(done => { resolve = done; }); } });
  try {
    f.painted.second.parentElement.dispatchEvent(new f.dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    f.click('[data-image-action="crop"]'); await tick();
    assert.equal(captured.editor, f.editor); assert.equal(captured.snapshot.id, f.second.id);
    assert.equal(f.messages.length, 0, 'async crop callback has not completed');
    resolve(); await tick(); assert.equal(f.messages.length, 1);
  } finally { f.close(); }
});

test('switching away and back still invalidates a pending cut even when the document node did not change', async () => {
  let resolve;
  const f = await fixture({ host: { writeImageClipboard: () => new Promise(done => { resolve = done; }) } });
  try {
    f.open('second'); f.click('[data-image-action="cut"]');
    f.activate(null); f.activate(f.editor); resolve({ ok: true }); await tick();
    assert.equal(listImages(f.editor).length, 2, 'reactivation cannot revive an old cut');
  } finally { f.close(); }
});

test('keyboard navigation and scrolling inside a long wrap menu do not dismiss its actions', async () => {
  const f = await fixture();
  try {
    f.open('second'); f.click('[data-image-action="wrap"]');
    const menu = f.document.querySelector('[data-office-image-menu]');
    menu.dispatchEvent(new f.dom.window.Event('scroll', { bubbles: false })); assert.equal(menu.hidden, false);
    f.document.dispatchEvent(new f.dom.window.KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
    assert.equal(f.document.activeElement.dataset.imageWrap, 'inFront');
    f.document.dispatchEvent(new f.dom.window.KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }));
    assert.equal(f.document.activeElement.dataset.imageAction, 'crop');
  } finally { f.close(); }
});

test('image context capture precedes a native document capture listener that stops propagation', async () => {
  const f = await fixture();
  try {
    let nativeReceived = 0;
    f.document.addEventListener('contextmenu', event => { nativeReceived++; event.stopImmediatePropagation(); }, true);
    f.open('second');
    assert.equal(f.document.querySelector('[data-office-image-menu]').hidden, false, 'our menu owns the image event before native capture');
    assert.equal(nativeReceived, 0);
    f.click('[data-image-action="rotate"]'); await tick();
    assert.equal(selectImage(f.editor, f.second.id).node.attrs.transformData.rotation, 90);
    assert.equal(selectImage(f.editor, f.first.id).node.attrs.transformData.rotation ?? 0, 0);
  } finally { f.close(); }
});

test('global capture leaves image context events outside its document container untouched', async () => {
  const f = await fixture();
  try {
    const outside = f.painted.second.cloneNode(true); f.document.body.append(outside);
    let nativeReceived = 0;
    f.document.addEventListener('contextmenu', () => { nativeReceived++; }, true);
    const event = new f.dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    outside.dispatchEvent(event);
    assert.equal(event.defaultPrevented, false); assert.equal(nativeReceived, 1);
    assert.equal(f.document.querySelector('[data-office-image-menu]').hidden, true);
  } finally { f.close(); }
});

test('a native selection or layout scroll after opening keeps the clicked image menu available', async () => {
  const f = await fixture();
  try {
    f.open('second');
    // Real Electron scrolls the document viewport after selecting the image
    // when an earlier table input held focus. That asynchronous layout event
    // must not immediately remove a menu that has just opened.
    f.container.dispatchEvent(new f.dom.window.Event('scroll', { bubbles: false }));
    await tick();
    assert.equal(f.document.querySelector('[data-office-image-menu]').hidden, false);
    f.click('[data-image-action="rotate"]'); await tick();
    assert.equal(selectImage(f.editor, f.second.id).node.attrs.transformData.rotation, 90);
    assert.equal(selectImage(f.editor, f.first.id).node.attrs.transformData.rotation ?? 0, 0);
  } finally { f.close(); }
});

test('wrap opens after a short hover delay as a right flyout aligned to the parent bottom', async () => {
  const f = await fixture();
  try {
    const menu = f.document.querySelector('[data-office-image-menu]'), wrap = f.document.querySelector('[data-office-image-wrap-menu]');
    menu.getBoundingClientRect = () => ({ width: 236, height: 300, left: 20, right: 256, top: 30, bottom: 330 });
    wrap.getBoundingClientRect = () => ({ width: 236, height: 260 });
    f.open('second');
    const trigger = f.document.querySelector('[data-image-action="wrap"]');
    trigger.dispatchEvent(new f.dom.window.MouseEvent('pointerenter'));
    await new Promise(resolve => setTimeout(resolve, 100)); assert.equal(wrap.hidden, true);
    await new Promise(resolve => setTimeout(resolve, 140)); assert.equal(wrap.hidden, false);
    assert.equal(menu.style.top, '30px');
    assert.equal(wrap.style.left, '256px'); assert.equal(wrap.style.top, '70px');
    assert.equal(trigger.getAttribute('aria-expanded'), 'true');
  } finally { f.close(); }
});

test('moving through the flyout transition keeps wrapping available, and leaving both menus closes only the flyout', async () => {
  const f = await fixture();
  try {
    f.open('second'); f.click('[data-image-action="wrap"]');
    const menu = f.document.querySelector('[data-office-image-menu]'), wrap = f.document.querySelector('[data-office-image-wrap-menu]');
    const trigger = f.document.querySelector('[data-image-action="wrap"]');
    trigger.dispatchEvent(new f.dom.window.MouseEvent('pointerleave'));
    menu.dispatchEvent(new f.dom.window.MouseEvent('pointerleave'));
    await new Promise(resolve => setTimeout(resolve, 70));
    wrap.dispatchEvent(new f.dom.window.MouseEvent('pointerenter'));
    await new Promise(resolve => setTimeout(resolve, 220)); assert.equal(wrap.hidden, false);
    wrap.dispatchEvent(new f.dom.window.MouseEvent('pointerleave'));
    await new Promise(resolve => setTimeout(resolve, 220)); assert.equal(wrap.hidden, true);
    assert.equal(menu.hidden, false);
  } finally { f.close(); }
});

test('ArrowRight opens wrapping and ArrowLeft returns focus without dismissing the image target', async () => {
  const f = await fixture();
  try {
    f.open('second');
    const trigger = f.document.querySelector('[data-image-action="wrap"]'); trigger.focus();
    f.document.dispatchEvent(new f.dom.window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    assert.equal(f.document.activeElement.dataset.imageWrap, 'inline');
    f.document.dispatchEvent(new f.dom.window.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
    assert.equal(f.document.activeElement, trigger);
    assert.equal(f.document.querySelector('[data-office-image-menu]').hidden, false);
    assert.equal(f.document.querySelector('[data-office-image-wrap-menu]').hidden, true);
  } finally { f.close(); }
});
