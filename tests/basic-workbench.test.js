import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { JSDOM } from 'jsdom';
import { TextSelection } from '@tiptap/pm/state';

const html = await fs.readFile(new URL('../index.html', import.meta.url), 'utf8');
const environment = new JSDOM(html, { pretendToBeVisual: true, url: 'http://localhost/' });
for (const name of ['window', 'document', 'screen', 'navigator', 'Node', 'HTMLElement', 'Element', 'DOMParser', 'MutationObserver', 'Option', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame']) {
  const value = ['getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame'].includes(name) ? environment.window[name].bind(environment.window) : environment.window[name];
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
}
environment.window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
environment.window.HTMLDialogElement.prototype.close = function () { this.open = false; };
after(() => environment.window.close());
const { Editor, getStarterExtensions } = await import('superdoc/super-editor');
let source = await fs.readFile(new URL('../src/basic-workbench.js', import.meta.url), 'utf8');
source = source.replace("import './basic-workbench.css';", '').replace(/from '(\.\/[^']+)'/g, (_m, path) => `from '${new URL('../src/' + path.slice(2), import.meta.url).href}'`);
const { attachBasicWorkbench } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));

function createEditor(text = 'AAA BBB AAA') {
  const element = document.createElement('div'); document.getElementById('documents').append(element);
  return new Editor({ element, extensions: getStarterExtensions(), loadFromSchema: true, telemetry: { enabled: false }, content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'run', content: [{ type: 'text', text }] }] }] } });
}
function fixture() {
  const editors = [createEditor()], messages = [], records = [];
  let active = editors[0];
  const ui = attachBasicWorkbench({ container: document.querySelector('.document-area'), getEditor: () => active, getEngine: () => active, host: {}, isBusy: () => false, onNew() {}, notify: text => messages.push(text), record: text => records.push(text) });
  return { ui, messages, records, get editor() { return active; }, switchEditor() { active = createEditor('SECOND AAA'); editors.push(active); ui.setEditor(active); }, destroy() { ui.destroy(); for (const editor of editors) { const parent = editor.view.dom.parentNode; editor.destroy(); parent?.remove(); } } };
}
const $ = id => document.getElementById(id);

test('common rail opens and closes each preserved workspace panel without a persistent drawer', async () => {
  const f = fixture();
  try {
    assert.equal(typeof f.ui.openTool, 'function', 'workbench exposes common tool entry point');
    assert.equal($('workspace-drawer').hidden, true);
    for (const [tool, panel, title] of [['edit', 'edit-panel', '结构化修改'], ['format', 'format-panel', '格式偏好'], ['draft', 'draft-panel', '规范与草稿']]) {
      await f.ui.openTool(tool);
      assert.equal($('workspace-drawer').hidden, false);
      assert.equal($(panel).hidden, false);
      assert.equal($('workspace-drawer-title').textContent, title);
      assert.equal($('tab-' + tool).getAttribute('aria-selected'), 'true');
    }
    $('workspace-drawer-close').click();
    assert.equal($('workspace-drawer').hidden, true);
    assert.equal($('office-paragraph').closest('#office-actions') !== null, true);
    assert.equal($('office-find').closest('#office-actions') !== null, true);
    assert.equal($('open').closest('[hidden]') !== null, true, 'file commands are available to menu handlers but hidden in header');
    assert.equal($('office-copy'), null);
    assert.equal($('office-cut'), null);
    assert.equal($('office-paste'), null);
  } finally { f.destroy(); }
});

test('find is nonmodal, drags within the viewport and restores from the rail after minimize', async () => {
  const f = fixture();
  try {
    assert.equal(typeof f.ui.openFind, 'function', 'find has a reusable nonmodal entry point');
    await f.ui.openFind();
    const panel = $('office-find-dialog');
    assert.equal(panel.tagName, 'DIV');
    assert.equal(panel.getAttribute('aria-modal'), 'false');
    assert.equal(panel.hidden, false);
    const title = panel.querySelector('[data-drag-handle]');
    title.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, clientX: 100, clientY: 100, button: 0 }));
    document.dispatchEvent(new window.MouseEvent('pointermove', { bubbles: true, clientX: -2000, clientY: -2000 }));
    document.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true }));
    assert.equal(panel.style.left, '8px');
    assert.equal(panel.style.top, '8px');
    panel.querySelector('[data-minimize]').click();
    assert.equal(panel.hidden, true);
    assert.equal($('office-find-restore').hidden, false);
    $('office-find-restore').click();
    assert.equal(panel.hidden, false);
    assert.equal($('office-find-restore').hidden, true);
    panel.querySelector('[data-close]').click();
    assert.equal(panel.hidden, true);
    assert.equal($('office-find-restore').hidden, true);
  } finally { f.destroy(); }
});

test('body edits stay possible while find is open and stale results cannot replace new content', async () => {
  const f = fixture();
  try {
    assert.equal(typeof f.ui.openFind, 'function');
    await f.ui.openFind(); $('find-needle').value = 'AAA'; $('find-replacement').value = 'REPLACED';
    await $('find-run').onclick();
    assert.equal($('find-status').textContent, '第 1 / 2 处');
    f.editor.view.focus();
    assert.equal(document.activeElement, f.editor.view.dom, 'find leaves document focus and input available');
    f.editor.dispatch(f.editor.state.tr.insertText('BODY', 3));
    const changed = f.editor.state.doc;
    await $('find-replace-all').onclick();
    assert.equal(f.editor.state.doc, changed);
    assert.equal($('office-find-dialog').hidden, false);
    assert.ok(f.messages.some(text => text.includes('过期')));
  } finally { f.destroy(); }
});

test('editor activation clears find results and all frozen tool snapshots', async () => {
  const f = fixture();
  try {
    assert.equal(typeof f.ui.setEditor, 'function', 'tab lifecycle has explicit snapshot invalidation');
    await f.ui.openFind(); $('find-needle').value = 'AAA'; await $('find-run').onclick();
    await f.ui.openTool('paragraph');
    $('paragraph-left').value = '1';
    const previous = f.editor, before = previous.state.doc;
    f.switchEditor();
    const current = f.editor.state.doc;
    assert.equal($('office-find-dialog').hidden, true);
    assert.equal($('office-find-restore').hidden, true);
    assert.equal($('office-paragraph-dialog').open, false);
    assert.equal($('find-needle').value, '');
    await $('paragraph-apply').onclick();
    await $('find-replace-all').onclick();
    assert.equal(previous.state.doc, before);
    assert.equal(f.editor.state.doc, current);
    assert.ok(f.messages.some(text => text.includes('过期')));
    await f.ui.openFind(); $('find-needle').value = 'AAA'; $('find-replacement').value = 'NEW';
    await $('find-replace-all').onclick();
    assert.equal(f.editor.state.doc.textContent, 'SECOND NEW');
    assert.equal(previous.state.doc, before);
  } finally { f.destroy(); }
});

test('selection search remains frozen while the document caret moves', async () => {
  const f = fixture();
  try {
    assert.equal(typeof f.ui.openFind, 'function');
    f.editor.dispatch(f.editor.state.tr.setSelection(TextSelection.create(f.editor.state.doc, 2, 5)));
    await f.ui.openFind(); $('find-scope').value = 'selection'; $('find-needle').value = 'AAA';
    f.editor.dispatch(f.editor.state.tr.setSelection(TextSelection.create(f.editor.state.doc, 7)));
    await $('find-run').onclick();
    assert.equal($('find-status').textContent, '第 1 / 1 处');
    assert.deepEqual(f.editor.state.selection.toJSON(), { type: 'text', anchor: 2, head: 5 });
  } finally { f.destroy(); }
});
