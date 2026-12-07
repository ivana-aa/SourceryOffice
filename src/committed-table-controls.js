import { captureSelectedTable, changeCommittedTable } from './table-commands.js';
import { isProtected } from './protection-guard.js';

const EVENTS = ['transaction', 'selectionUpdate', 'focus', 'protectionChanged', 'documentModeChange', 'destroy'];

/** Reuse drawing controls against the committed model; never retain a draft. */
export function attachCommittedTableControls({ controls, documents, viewport, getEditor, isBusy = () => false, isDrawing = () => false, notify, record }) {
  const win = documents.ownerDocument.defaultView;
  let editor = null, snapshot = null, changing = false, dismissed = false, frame = 0;
  const closeButton = documents.ownerDocument.createElement('button');
  closeButton.id = 'table-draw-close'; closeButton.type = 'button'; closeButton.textContent = '×';
  closeButton.title = '关闭表格控件'; closeButton.setAttribute('aria-label', '关闭表格控件'); closeButton.hidden = true;
  controls.element.append(closeButton);

  function writable() {
    return editor && getEditor() === editor && !editor.isDestroyed && editor.options?.editable !== false &&
      editor.options?.documentMode !== 'viewing' && !isProtected(editor);
  }
  function close() {
    snapshot = null; dismissed = true; closeButton.hidden = true;
    if (!isDrawing()) controls.element.hidden = true;
    controls.element.classList.remove('table-committed-controls');
    if (frame) win.cancelAnimationFrame(frame); frame = 0;
  }
  function eligible() {
    if (isDrawing() || !writable()) return null;
    const selected = captureSelectedTable(editor);
    // Imported/merged tables remain with the kernel's own table tools. This
    // adapter is scoped to the rectangular tables this drawing tool created.
    return selected?.node.attrs.tableProperties?.description === 'OfficeLab: drawn table; v1' &&
      selected.rows <= 10 && selected.cols <= 10 ? selected : null;
  }
  function tableElements(selected) {
    const host = documents.querySelector('.engine-stage:not(.staging)');
    if (!host) return [];
    const result = [];
    for (const element of host.querySelectorAll('.superdoc-table-fragment[data-layout-story="body"]')) {
      // Layout table fragments carry the first paragraph/run model position,
      // not the model table identity; resolve it back to this exact table.
      const marker = element.hasAttribute('data-pm-start') ? element : element.querySelector('[data-pm-start]');
      const pos = Number(marker?.dataset.pmStart);
      if (!Number.isInteger(pos) || pos <= selected.pos || pos >= selected.pos + selected.node.nodeSize) continue;
      result.push(element);
    }
    return result;
  }
  function position() {
    frame = 0;
    if (!snapshot || isDrawing()) return;
    if (getEditor() !== editor) { close(); return; }
    const parts = tableElements(snapshot);
    if (!parts.length) { controls.element.hidden = true; return; }
    const box = parts[0].getBoundingClientRect();
    controls.element.hidden = false; controls.position(box, documents);
    const origin = documents.getBoundingClientRect();
    Object.assign(closeButton.style, { left: `${box.right - origin.left + 6}px`, top: `${box.top - origin.top - 36}px` });
  }
  const schedule = () => { if (!frame) frame = win.requestAnimationFrame(position); };
  function show() {
    let selected;
    try { selected = eligible(); } catch { close(); return false; }
    if (!selected) { close(); return false; }
    snapshot = selected; dismissed = false;
    controls.setValues(selected); controls.element.classList.add('table-committed-controls'); closeButton.hidden = false;
    position(); schedule();
    return true;
  }
  function refresh() {
    if (changing || isDrawing()) return;
    let selected;
    try { selected = eligible(); } catch { close(); return; }
    if (!selected) { close(); dismissed = false; return; }
    if (dismissed) return;
    if (!snapshot || snapshot.id !== selected.id) { show(); return; }
    snapshot = selected; controls.setValues(selected); schedule();
  }
  function change() {
    if (!snapshot || isDrawing()) return;
    try {
      if (getEditor() !== editor) throw new Error('当前文档已切换，请重新选中表格');
      if (isBusy()) throw new Error('请等待当前操作完成后再调整表格');
      if (!writable()) throw new Error('当前文档只读或存在保护，无法调整表格');
      if (!controls.valid) return;
      changing = true;
      const changed = changeCommittedTable(editor, snapshot, controls.values());
      snapshot = captureSelectedTable(editor); controls.setValues(snapshot); position(); schedule();
      if (changed) {
        notify(`已调整为 ${snapshot.rows} 行 × ${snapshot.cols} 列；可撤销，尚未保存`);
        record(`调整表格 ${snapshot.rows} × ${snapshot.cols}${snapshot.diagonal ? '，首格斜线表头' : ''}`);
      }
    } catch (error) {
      // Failed shrink keeps the original model and restores the displayed count.
      if (getEditor() === editor && snapshot?.doc === editor?.state.doc) controls.setValues(snapshot);
      try { if (!writable()) close(); } catch { close(); }
      notify(error.message ?? String(error), true);
    } finally { changing = false; }
  }
  function setEditor(next) {
    close();
    if (editor) {
      for (const name of EVENTS) editor.off(name, refresh);
      editor.presentationEditor?.off('layoutUpdated', schedule);
    }
    editor = next;
    if (editor) {
      for (const name of EVENTS) editor.on(name, refresh);
      editor.presentationEditor?.on('layoutUpdated', schedule);
    }
    // Switching documents closes the old controls, even if the next document
    // happens to have a selected table at the same numerical model position.
  }
  const pointer = event => {
    if (isDrawing() || controls.element.contains(event.target)) return;
    if (getEditor() !== editor) { close(); return; }
    const table = event.target.closest?.('.superdoc-table-fragment');
    let selected;
    try { selected = eligible(); } catch { close(); return; }
    if (selected && tableElements(selected).includes(table)) show();
    else { close(); dismissed = false; }
  };
  const key = event => { if (snapshot && event.key === 'Escape') { close(); event.preventDefault(); } };
  closeButton.onclick = close;
  documents.ownerDocument.addEventListener('pointerdown', pointer, true);
  win.addEventListener('keydown', key, true); win.addEventListener('resize', schedule); viewport.addEventListener('scroll', schedule);
  return { show, change, close, setEditor, destroy() {
    setEditor(null); closeButton.remove();
    documents.ownerDocument.removeEventListener('pointerdown', pointer, true);
    win.removeEventListener('keydown', key, true); win.removeEventListener('resize', schedule); viewport.removeEventListener('scroll', schedule);
  } };
}
