import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { TextSelection } from '@tiptap/pm/state';
import { JSDOM } from 'jsdom';
import fs from 'node:fs/promises';

const environment = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true });
for (const name of ['window', 'document', 'screen', 'navigator', 'Node', 'HTMLElement', 'Element', 'DOMParser', 'MutationObserver', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame']) {
  const value = ['getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame'].includes(name) ? environment.window[name].bind(environment.window) : environment.window[name];
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
}
after(() => environment.window.close());
environment.window.Range.prototype.getClientRects = () => [];
environment.window.Range.prototype.getBoundingClientRect = () => ({ top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 });
const { Editor, getStarterExtensions } = await import('superdoc/super-editor');
const shortcuts = await import('../src/document-shortcuts.js').catch(() => ({}));
const paragraph = text => ({ type: 'paragraph', content: [{ type: 'run', content: [{ type: 'text', text }] }] });
const clean = doc => JSON.parse(JSON.stringify(doc.toJSON(), (key, value) => key === 'sdBlockRev' ? undefined : value));

function fixture(options = {}) {
  assert.equal(typeof shortcuts.attachDocumentShortcuts, 'function', 'document shortcut adapter is available');
  const host = options.host ?? document.createElement('div'); if (!host.isConnected) document.body.append(host);
  const editor = options.editor ?? new Editor({ element: host, extensions: getStarterExtensions(), loadFromSchema: true, telemetry: { enabled: false }, content: { type: 'doc', content: [paragraph('BEFOREAFTER')] } });
  if (options.editor && !editor.view) editor.mount(host);
  const surface = document.createElement('div'); surface.tabIndex = 0; host.append(surface);
  // Adapt only the layout surface boundary. Native keymaps, transactions,
  // list numbering, cell navigation, tab nodes and undo use the mounted core.
  editor.presentationEditor = { element: host, getActiveEditor: () => editor };
  let active = editor, busy = false;
  const api = shortcuts.attachDocumentShortcuts({ document, getEditor: () => active, isBusy: () => busy, ...options });
  const select = (from, to = from) => editor.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, from, to)).setMeta('addToHistory', false));
  if (!options.editor) select(8);
  return { editor, surface, host, api, select, setActive(value) { active = value; }, setBusy(value) { busy = value; }, close() { api.destroy(); editor.presentationEditor = null; editor.destroy(); host.remove(); } };
}
function key(target, extra = {}) {
  const event = new window.KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', keyCode: 9, bubbles: true, cancelable: true, ...extra });
  target.dispatchEvent(event); return event;
}
const tabCount = editor => { let count = 0; editor.state.doc.descendants(node => { if (node.type.name === 'tab') count++; }); return count; };

test('plain document Tab with no candidate consumes native input and focus navigation', () => {
  const f = fixture({ acceptSuggestion: () => false });
  try {
    for (const target of [f.editor.view.dom, f.surface]) {
      target.focus(); const before = f.editor.state.doc, focus = document.activeElement;
      assert.equal(key(target).defaultPrevented, true);
      assert.equal(f.editor.state.doc, before);
      assert.equal(document.activeElement, focus);
    }
  } finally { f.close(); }
});

test('plain Tab accepts once through the caller and a stale rejection still cannot insert a tab', () => {
  let calls = 0;
  const f = fixture({ acceptSuggestion: () => { calls++; if (calls === 1) { f.editor.commands.setBold(); return true; } return false; } });
  try {
    assert.equal(key(f.editor.view.dom).defaultPrevented, true);
    assert.equal(f.editor.state.storedMarks.some(mark => mark.type.name === 'bold'), true);
    const before = f.editor.state.doc;
    assert.equal(key(f.surface).defaultPrevented, true);
    assert.equal(calls, 2); assert.equal(f.editor.state.doc, before); assert.equal(tabCount(f.editor), 0);
  } finally { f.close(); }
});

test('Ctrl+Tab runs native paragraph tab-node insertion once and remains undoable', () => {
  const f = fixture({ acceptSuggestion: () => { assert.fail('Ctrl+Tab must not accept a suggestion'); } });
  try {
    const before = clean(f.editor.state.doc);
    assert.equal(key(f.surface, { ctrlKey: true }).defaultPrevented, true);
    assert.equal(tabCount(f.editor), 1); assert.equal(f.editor.state.doc.textContent, 'BEFOREAFTER');
    const presentation = f.editor.presentationEditor; f.editor.presentationEditor = null;
    assert.equal(f.editor.commands.undo(), true); assert.deepEqual(clean(f.editor.state.doc), before);
    f.editor.presentationEditor = presentation;
    assert.equal(key(f.editor.view.dom, { ctrlKey: true }).defaultPrevented, true);
    assert.equal(tabCount(f.editor), 1, 'direct PM target is not recursively dispatched');
  } finally { f.close(); }
});

test('Ctrl+Tab uses the native table keymap for next cell and appends a row from the last cell', () => {
  const f = fixture();
  try {
    f.editor.commands.insertTable({ rows: 1, cols: 2, withHeaderRow: false });
    const cells = [];
    f.editor.state.doc.descendants((node, pos) => { if (node.type.name === 'tableCell') cells.push(pos); });
    f.select(cells[0] + 2);
    key(f.surface, { ctrlKey: true });
    const cellPosition = () => { const { $from } = f.editor.state.selection; for (let depth = $from.depth; depth > 0; depth--) if ($from.node(depth).type.name === 'tableCell') return $from.before(depth); };
    assert.equal(cellPosition(), cells[1]); assert.equal(tabCount(f.editor), 0);
    key(f.surface, { ctrlKey: true });
    let table; f.editor.state.doc.descendants(node => { if (node.type.name === 'table') table = node; });
    assert.equal(table.childCount, 2); assert.equal(table.child(1).childCount, 2); assert.ok(cellPosition() > cells[1]);
    const addedRowPosition = cellPosition();
    key(f.surface, { ctrlKey: true, shiftKey: true });
    assert.ok(cellPosition() < addedRowPosition, 'Ctrl+Shift+Tab retains the native previous-cell shortcut');
  } finally { f.close(); }
});

test('Ctrl+Tab uses native list indentation rather than inserting a literal tab', async () => {
  const host = document.createElement('div'); document.body.append(host);
  const editor = await Editor.open(await fs.readFile(new URL('../public/samples/blank.docx', import.meta.url)), { element: host, telemetry: { enabled: false } });
  const f = fixture({ editor, host });
  try {
    f.editor.commands.toggleBulletList();
    const level = () => f.editor.state.doc.child(0).attrs.paragraphProperties.numberingProperties.ilvl;
    assert.equal(Number(level()), 0);
    key(f.surface, { ctrlKey: true }); assert.equal(Number(level()), 1); assert.equal(tabCount(f.editor), 0);
    key(f.surface, { ctrlKey: true, shiftKey: true }); assert.equal(Number(level()), 0);
  } finally { f.close(); }
});

test('settings, form controls and independent editor UI retain ordinary Tab and Ctrl+Tab', () => {
  const f = fixture({ acceptSuggestion: () => assert.fail('forms cannot accept document suggestions') });
  const outside = document.createElement('form'); document.body.append(outside);
  try {
    for (const [parent, markup] of [[outside, '<input><textarea></textarea><select><option>A</option></select><button>OK</button><div contenteditable="true">chat</div>'], [f.host, '<input><textarea></textarea><select><option>A</option></select><button>OK</button><div data-editor-ui-surface tabindex="0">toolbar</div><div contenteditable="true">widget</div>']]) {
      const wrapper = document.createElement('div'); wrapper.innerHTML = markup; parent.append(wrapper);
      for (const target of wrapper.children) for (const extra of [{}, { ctrlKey: true }]) assert.equal(key(target, extra).defaultPrevented, false, target.outerHTML);
    }
    assert.equal(tabCount(f.editor), 0);
  } finally { outside.remove(); f.close(); }
});

test('document hyperlink text remains part of the document Tab target', () => {
  const f = fixture({ acceptSuggestion: () => false });
  try {
    const link = document.createElement('a'); link.href = 'https://example.com'; link.textContent = 'Document hyperlink'; f.surface.append(link);
    assert.equal(key(link).defaultPrevented, true);
    assert.equal(tabCount(f.editor), 0);
  } finally { f.close(); }
});

test('Ctrl+Tab delegates to the active story editor instead of the body editor', () => {
  const f = fixture();
  const storyHost = document.createElement('div'); document.body.append(storyHost);
  const story = new Editor({ element: storyHost, extensions: getStarterExtensions(), loadFromSchema: true, telemetry: { enabled: false }, content: { type: 'doc', content: [paragraph('HEADER')] } });
  try {
    story.dispatch(story.state.tr.setSelection(TextSelection.create(story.state.doc, 3)));
    f.editor.presentationEditor.getActiveEditor = () => story;
    key(f.surface, { ctrlKey: true });
    assert.equal(tabCount(story), 1); assert.equal(tabCount(f.editor), 0);
  } finally { story.destroy(); storyHost.remove(); f.close(); }
});

test('IME keyboard flags and composition sessions pass through without acceptance or delegation', () => {
  let calls = 0;
  const f = fixture({ acceptSuggestion: () => { calls++; return true; } });
  try {
    const before = f.editor.state.doc;
    assert.equal(key(f.surface, { isComposing: true }).defaultPrevented, false);
    assert.equal(key(f.surface, { keyCode: 229 }).defaultPrevented, false);
    f.surface.dispatchEvent(new window.CompositionEvent('compositionstart', { bubbles: true }));
    assert.equal(key(f.surface).defaultPrevented, false);
    assert.equal(key(f.surface, { ctrlKey: true }).defaultPrevented, false);
    f.surface.dispatchEvent(new window.CompositionEvent('compositionend', { bubbles: true }));
    assert.equal(key(f.surface).defaultPrevented, true);
    assert.equal(calls, 1); assert.equal(f.editor.state.doc, before);
    f.editor.view.input.composing = true;
    assert.equal(key(f.surface).defaultPrevented, false);
    f.editor.view.input.composing = false;
    f.editor.presentationEditor.isComposing = true;
    assert.equal(key(f.surface, { ctrlKey: true }).defaultPrevented, false);
  } finally { f.close(); }
});

test('busy document consumes Tab without acceptance and destroy removes all interception', () => {
  let calls = 0;
  const f = fixture({ acceptSuggestion: () => { calls++; return true; } });
  try {
    f.setBusy(true);
    assert.equal(key(f.surface).defaultPrevented, true); assert.equal(calls, 0);
    assert.equal(key(f.surface, { ctrlKey: true }).defaultPrevented, true); assert.equal(tabCount(f.editor), 0);
    f.setBusy(false); f.api.destroy(); f.api.destroy();
    assert.equal(key(f.surface).defaultPrevented, false); assert.equal(calls, 0);
    key(f.editor.view.dom); assert.equal(tabCount(f.editor), 1, 'native PM Tab is restored after cleanup');
  } finally { f.close(); }
});

test('native Escape is preserved unless the caller dismisses a visible suggestion', () => {
  let visible = false;
  const f = fixture({ dismissSuggestion: () => { if (!visible) return false; visible = false; return true; } });
  try {
    assert.equal(key(f.surface, { key: 'Escape', code: 'Escape' }).defaultPrevented, false);
    visible = true;
    assert.equal(key(f.surface, { key: 'Escape', code: 'Escape' }).defaultPrevented, true); assert.equal(visible, false);
  } finally { f.close(); }
});

test('viewing and non-DOCX targets stay with their existing native key handling', () => {
  const f = fixture({ acceptSuggestion: () => assert.fail('inactive documents cannot accept suggestions') });
  try {
    f.editor.setDocumentMode('viewing'); assert.equal(key(f.surface).defaultPrevented, false);
    f.editor.setDocumentMode('editing'); f.editor.options.mode = 'html'; assert.equal(key(f.surface).defaultPrevented, false);
    f.editor.options.mode = 'docx'; f.setActive(null); assert.equal(key(f.surface).defaultPrevented, false);
  } finally { f.close(); }
});

test('literal-tab menu action inserts a native tab node inside a table instead of navigating cells', () => {
  const f = fixture();
  try {
    assert.equal(typeof shortcuts.insertLiteralTab, 'function');
    f.editor.commands.insertTable({ rows: 1, cols: 2, withHeaderRow: false });
    const cellBefore = f.editor.state.selection.$from.parent.textContent;
    assert.equal(shortcuts.insertLiteralTab(f.editor), true); assert.equal(tabCount(f.editor), 1);
    assert.equal(f.editor.state.selection.$from.parent.textContent, cellBefore);
    f.editor.setDocumentMode('viewing'); assert.equal(shortcuts.insertLiteralTab(f.editor), false); assert.equal(tabCount(f.editor), 1);
  } finally { f.close(); }
});
