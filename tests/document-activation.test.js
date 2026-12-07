import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { TextSelection } from '@tiptap/pm/state';
import { undoDepth } from '@tiptap/pm/history';
import { JSDOM } from 'jsdom';
import { attachProtectionGuard } from '../src/protection-guard.js';

const environment = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true });
for (const name of ['window', 'document', 'screen', 'navigator', 'Node', 'HTMLElement', 'Element', 'DOMParser', 'MutationObserver', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame']) {
  const value = ['getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame'].includes(name) ? environment.window[name].bind(environment.window) : environment.window[name];
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
}
after(() => environment.window.close());
environment.window.Range.prototype.getClientRects = () => [];
environment.window.Range.prototype.getBoundingClientRect = () => ({ top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 });
const { Editor, getStarterExtensions } = await import('superdoc/super-editor');
const api = await import('../src/document-activation.js').catch(() => ({}));
const run = text => ({ type: 'run', content: [{ type: 'text', text }] });
const content = doc => JSON.parse(JSON.stringify(doc.toJSON(), (key, value) => key === 'sdBlockRev' ? undefined : value));

function fixture() {
  const host = document.createElement('div'); document.body.append(host);
  const editor = new Editor({ element: host, loadFromSchema: true, extensions: getStarterExtensions(), telemetry: { enabled: false }, content: { type: 'doc', content: [
    { type: 'paragraph', content: [run('BODY TEXT')] },
    { type: 'paragraph', content: [run('BEFORE'), { type: 'structuredContent', attrs: { id: 'CONTROL', lockMode: 'unlocked' }, content: [run('CONTROL')] }, run('AFTER')] },
  ] } });
  // Only the outer SuperDoc mode/event boundary is adapted; selection, marks,
  // mode enforcement, transaction filters and history use the installed core.
  const engine = new EventEmitter(); engine.activeEditor = editor; engine.config = { documentMode: 'editing' };
  engine.setDocumentMode = mode => { engine.config.documentMode = mode; editor.setDocumentMode(mode); engine.emit('document-mode-change', { documentMode: mode }); };
  let control;
  editor.state.doc.descendants((node, pos) => { if (node.isText && node.text === 'CONTROL') control = pos; });
  return { engine, editor, control, select(from, to = from) { editor.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, from, to)).setMeta('addToHistory', false)); }, destroy() { editor.destroy(); host.remove(); } };
}

test('parking disables native input and resuming restores the content-control selection lost by viewing mode', () => {
  assert.equal(typeof api.parkDocument, 'function'); assert.equal(typeof api.resumeDocument, 'function');
  const f = fixture();
  try {
    f.select(f.control, f.control + 3);
    const before = f.editor.state.doc, selection = f.editor.state.selection.toJSON(), depth = undoDepth(f.editor.state);
    const snapshot = api.parkDocument(f.engine);
    assert.equal(snapshot.doc, before); assert.equal(snapshot.mode, 'editing');
    assert.equal(f.engine.config.documentMode, 'viewing'); assert.equal(f.editor.isEditable, false);
    assert.notDeepEqual(f.editor.state.selection.toJSON(), selection, 'the real kernel collapses content-control selections in viewing mode');
    api.resumeDocument(f.engine, snapshot);
    assert.equal(f.editor.isEditable, true); assert.equal(f.engine.config.documentMode, 'editing');
    assert.deepEqual(f.editor.state.selection.toJSON(), selection);
    assert.equal(f.editor.state.doc, before); assert.equal(undoDepth(f.editor.state), depth);
  } finally { f.destroy(); }
});

test('body selection direction and explicit next-input marks survive parking without an undo event', () => {
  assert.equal(typeof api.parkDocument, 'function');
  const f = fixture();
  try {
    f.select(8, 3);
    const selected = f.editor.state.selection.toJSON(), rangeSnapshot = api.parkDocument(f.engine);
    api.resumeDocument(f.engine, rangeSnapshot);
    assert.deepEqual(f.editor.state.selection.toJSON(), selected);
    f.select(4);
    const bold = f.editor.state.schema.marks.bold.create();
    f.editor.dispatch(f.editor.state.tr.setStoredMarks([bold]).setMeta('addToHistory', false));
    const before = f.editor.state.doc, depth = undoDepth(f.editor.state), snapshot = api.parkDocument(f.engine);
    f.editor.dispatch(f.editor.state.tr.setStoredMarks(null).setMeta('addToHistory', false));
    api.resumeDocument(f.engine, snapshot);
    assert.equal(f.editor.state.selection.head, 4); assert.equal(f.editor.state.storedMarks?.[0]?.eq(bold), true);
    assert.equal(undoDepth(f.editor.state), depth);
    f.editor.dispatch(f.editor.state.tr.insertText('X'));
    let inserted;
    f.editor.state.doc.descendants(node => { if (node.isText && node.text === 'X') inserted = node; });
    assert.equal(inserted?.marks.some(mark => mark.type.name === 'bold'), true);
    f.editor.commands.undo(); assert.deepEqual(content(f.editor.state.doc), content(before));
  } finally { f.destroy(); }
});

test('a changed document is resumed without applying a stale selection or stored marks', () => {
  assert.equal(typeof api.parkDocument, 'function');
  const f = fixture();
  try {
    f.select(f.control, f.control + 3);
    const snapshot = api.parkDocument(f.engine);
    f.editor.dispatch(f.editor.state.tr.insertText('NEW', 3));
    const changed = f.editor.state.doc, selection = f.editor.state.selection.toJSON();
    assert.notEqual(changed, snapshot.doc);
    api.resumeDocument(f.engine, snapshot);
    assert.equal(f.engine.config.documentMode, 'editing'); assert.equal(f.editor.state.doc, changed);
    assert.deepEqual(f.editor.state.selection.toJSON(), selection);
    assert.equal(f.editor.state.storedMarks, null);
  } finally { f.destroy(); }
});

test('protection acquired while parked keeps viewing mode and prevents stale editable snapshot restoration', () => {
  assert.equal(typeof api.parkDocument, 'function');
  const f = fixture(); let guard;
  try {
    guard = attachProtectionGuard(f.engine);
    f.select(f.control, f.control + 3);
    const snapshot = api.parkDocument(f.engine), parkedSelection = f.editor.state.selection.toJSON();
    assert.equal(f.editor.doc.protection.setEditingRestriction({ mode: 'readOnly' }).success, true);
    assert.equal(f.editor.state.doc, snapshot.doc, 'protection metadata changes independently of the document node');
    api.resumeDocument(f.engine, snapshot);
    assert.equal(f.engine.config.documentMode, 'viewing'); assert.equal(f.editor.isEditable, false);
    assert.deepEqual(f.editor.state.selection.toJSON(), parkedSelection);
    const before = f.editor.state.doc; f.editor.dispatch(f.editor.state.tr.insertText('NO', 3));
    assert.equal(f.editor.state.doc, before);
  } finally { guard?.destroy(); f.destroy(); }
});

test('resuming without a snapshot preserves the current mode, including initial viewing documents', () => {
  assert.equal(typeof api.resumeDocument, 'function');
  const f = fixture();
  try {
    f.select(5); api.resumeDocument(f.engine);
    assert.equal(f.engine.config.documentMode, 'editing'); assert.equal(f.editor.state.selection.head, 5);
    f.engine.setDocumentMode('viewing'); api.resumeDocument(f.engine);
    assert.equal(f.engine.config.documentMode, 'viewing'); assert.equal(f.editor.isEditable, false);
  } finally { f.destroy(); }
});
