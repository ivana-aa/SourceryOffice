import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { JSDOM } from 'jsdom';

const shell = await import('../src/shell-ui.js').catch(() => ({}));
const html = await fs.readFile(new URL('../index.html', import.meta.url), 'utf8');
function fixture(host) {
  assert.equal(typeof shell.attachShellUi, 'function');
  const dom = new JSDOM(html), commands = [];
  const ui = shell.attachShellUi({ document: dom.window.document, host, onCommand: command => commands.push(command) });
  return { dom, document: dom.window.document, commands, ui, close() { ui.destroy(); dom.window.close(); } };
}

test('the single brand title bar precedes file/edit/view menus with no product subtitle', () => {
  const dom = new JSDOM(html), doc = dom.window.document;
  assert.equal(doc.querySelectorAll('.brand').length, 1);
  assert.equal(doc.querySelector('#app-subtitle'), null);
  assert.ok(doc.querySelector('[data-window-titlebar]'));
  assert.ok(doc.querySelector('[data-app-menubar]'));
  assert.ok(doc.querySelector('[data-window-titlebar]').compareDocumentPosition(doc.querySelector('[data-app-menubar]')) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING);
  dom.window.close();
});

test('web menus dispatch file and edit commands and preserve keyboard navigation', () => {
  const f = fixture();
  try {
    assert.equal(f.document.querySelector('[data-window-controls]').hidden, true);
    f.document.querySelector('#file-menu-button').click();
    assert.equal(f.document.querySelector('#file-menu').hidden, false);
    f.document.querySelector('[data-command="new"]').click(); assert.deepEqual(f.commands, ['new']);
    f.document.querySelector('#edit-menu-button').click();
    f.document.dispatchEvent(new f.dom.window.KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
    assert.equal(f.document.activeElement.dataset.command, 'insert-tab');
    f.document.dispatchEvent(new f.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.equal(f.document.querySelector('#edit-menu').hidden, true);
    assert.equal(f.document.activeElement.id, 'edit-menu-button');
  } finally { f.close(); }
});

test('desktop controls send bounded actions while maximize events update the accessible restore state', async () => {
  let notify;
  const actions = [];
  const f = fixture({ windowControl: action => { actions.push(action); return { maximized: false }; }, getWindowState: async () => ({ maximized: true }), onWindowState: callback => { notify = callback; return () => { notify = null; }; } });
  try {
    await Promise.resolve();
    assert.equal(f.document.querySelector('[data-window-controls]').hidden, false);
    assert.equal(f.document.querySelector('[data-window-action="maximize"]').getAttribute('aria-label'), '还原窗口');
    for (const action of ['minimize', 'maximize', 'close']) f.document.querySelector(`[data-window-action="${action}"]`).click();
    assert.deepEqual(actions, ['minimize', 'maximize', 'close']);
    notify({ maximized: false });
    assert.equal(f.document.querySelector('[data-window-action="maximize"]').getAttribute('aria-label'), '最大化窗口');
  } finally { f.close(); }
  assert.equal(notify, null);
});
