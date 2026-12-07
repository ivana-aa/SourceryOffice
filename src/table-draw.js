import { PresentationEditor, SuperConverter, getStarterExtensions } from 'superdoc/super-editor';
import { selectedTable, insertDrawnTable, resizeTable } from './table-commands.js';
import { drawPlacement, advanceDrawingPointer } from './table-geometry.js';
import { createDrawControls } from './table-draw-controls.js';
import { attachTableDiagonals } from './table-diagonals.js';
import { attachCommittedTableControls } from './committed-table-controls.js';

// Keep all SuperDoc 1.47.x-specific commands and DOM contracts in this adapter.
const TABLE_BUTTON = '[data-item="btn-table"]';

/** A disposable preview editor owns every speculative edit and layout pass. */
export function createTableDrawing({ viewport, documents, toolbar, getEngine, revision, isBusy, onState, notify, record }) {
  let active = null;
  const bar = document.createElement('div');
  bar.id = 'table-draw-bar'; bar.hidden = true;
  bar.innerHTML = '<strong>拖动绘表</strong><span id="table-draw-hint" role="status">正在准备预览…</span><button id="table-draw-insert">在光标处插入</button><button id="table-draw-cancel">取消 · Esc</button>';
  toolbar.after(bar);
  const hint = bar.querySelector('#table-draw-hint');
  const insertButton = bar.querySelector('#table-draw-insert');
  const controls = createDrawControls(bar, () => {
    if (active?.start) schedule(active);
    else if (!active) committed.change();
  });
  const committed = attachCommittedTableControls({ controls, documents, viewport, getEditor: () => getEngine()?.activeEditor,
    isBusy, isDrawing: () => Boolean(active), notify, record });
  const win = viewport.ownerDocument.defaultView;

  function valid(a) {
    return active === a && getEngine() === a.engine && revision() === a.revision && a.engine.activeEditor.state.doc === a.baseDoc;
  }
  function finish(message) {
    const a = active;
    if (!a) return;
    active = null;
    if (a.frame) win.cancelAnimationFrame(a.frame);
    a.surface?.remove(); a.previewHost?.remove(); a.cursor?.remove();
    a.abort?.();
    a.engine.activeEditor.off('transaction', a.checkSnapshot);
    viewport.removeEventListener('scroll', a.onScroll);
    a.detachDiagonals?.(); a.preview?.destroy();
    a.source.style.visibility = a.visibility;
    a.source.inert = a.wasInert;
    a.input.inert = a.inputWasInert;
    bar.hidden = true; bar.dataset.ready = 'false'; bar.dataset.preview = 'false';
    bar.style.minHeight = '';
    controls.element.classList.remove('beside-table'); bar.append(controls.element);
    controls.element.hidden = true;
    viewport.classList.remove('table-draw-active');
    onState(false);
    if (message) notify(message);
  }
  function fail(error) { finish(); notify(error.message ?? String(error), true); }
  function dimensions(a, end) {
    // Content-space points survive scrolling without drifting the drawing origin.
    const origin = documents.getBoundingClientRect();
    const start = { x: a.start.x + origin.left, y: a.start.y + origin.top };
    const bounds = Object.fromEntries(Object.entries(a.bounds).map(([key, value]) => [key, value + (['left', 'right'].includes(key) ? origin.left : origin.top)]));
    const point = { x: end.x + origin.left, y: end.y + origin.top };
    const { diagonal, ...counts } = controls.values();
    return { ...drawPlacement(start, point, { zoom: a.zoom, bounds, origin: { x: a.origin.x + origin.left, y: a.origin.y + origin.top }, ...counts }), diagonal };
  }
  function render(a) {
    a.frame = 0;
    if (active !== a) return;
    if (!valid(a)) { finish('文档已改变，已取消绘表'); return; }
    if (!a.start || !a.end || !controls.valid) return;
    try {
      a.dimensions = dimensions(a, a.end);
      // Row/column controls can change the minimum size between gestures.
      const origin = documents.getBoundingClientRect();
      a.end = { x: a.dimensions.box.right - origin.left, y: a.dimensions.box.bottom - origin.top };
      if (a.pointerState) a.pointerState.end = a.end;
      if (a.dragging && a.pointerState?.limited) a.dimensions.limited = true;
      const editor = a.preview.editor;
      if (!a.table) {
        if (!insertDrawnTable(editor, a.anchor, a.dimensions)) throw new Error('当前位置无法插入表格');
        a.table = selectedTable(editor.state);
      } else {
        const node = editor.state.doc.nodeAt(a.table.pos);
        editor.view.dispatch(editor.state.tr.replaceWith(a.table.pos, a.table.pos + node.nodeSize, resizeTable(node, a.dimensions)));
      }
      bar.dataset.preview = 'true';
      hint.textContent = `${a.dimensions.rows} 行 × ${a.dimensions.cols} 列 · ${Math.round(a.dimensions.width)} × ${Math.round(a.dimensions.height)}${a.dimensions.limited ? ' · 端点已限位' : ''} · 松开左键即插入`;
      a.source.style.visibility = 'hidden';
      a.previewHost.style.visibility = 'visible';
      updateHandles(a);
    } catch (error) { fail(error); }
  }
  function schedule(a) { if (!a.frame) a.frame = win.requestAnimationFrame(() => render(a)); }

  function updateHandles(a) {
    if (active !== a || !a.dimensions) return;
    // The actual painted geometry drives controls and the limited drawing cursor.
    // The painter's sd-block-id is a layout ID, not the model sdBlockId.
    // A newly drawn empty table starts its first cell's paragraph at pos + 4.
    const table = a.previewHost.querySelector(`.superdoc-table-fragment[data-layout-story="body"][data-pm-start="${a.table.pos + 4}"]`);
    if (!table) return;
    const rect = table.getBoundingClientRect();
    // Moving the preset controls out of the bar must not shift the document
    // underneath a stationary pointer (even by one pixel).
    if (controls.element.parentElement !== documents) bar.style.minHeight = `${bar.getBoundingClientRect().height}px`;
    controls.position(rect, documents);
    const origin = documents.getBoundingClientRect();
    a.cursor.hidden = !a.dragging;
    a.cursor.style.left = `${rect.right - origin.left}px`; a.cursor.style.top = `${rect.bottom - origin.top}px`;
    a.cursor.classList.toggle('limited', a.dimensions.limited);
    a.surface.style.height = `${Math.max(documents.scrollHeight, viewport.clientHeight)}px`;
  }

  // Resolve a body paragraph from the original painted surface BEFORE hiding it.
  // Drawing over existing tables, headers or protected blocks is rejected.
  function locate(a, x, y) {
    const editor = a.engine.activeEditor;
    const hit = editor.posAtCoords({ left: x, top: y });
    if (!hit) throw new Error('请在正文段落处开始拖动');
    const pos = editor.state.doc.resolve(hit.pos);
    if (pos.depth < 1 || pos.node(1).type.name !== 'paragraph') throw new Error('请在正文段落处绘表；暂不在表格、页眉或页脚中绘制');
    const element = editor.getElementAtPos(hit.pos);
    const fragment = element?.closest('.superdoc-fragment');
    const page = fragment?.closest('.superdoc-page');
    if (!fragment || !page || fragment.getAttribute('data-layout-story') !== 'body') throw new Error('请在正文段落处开始拖动');
    const firstFragment = a.source.querySelector(`.superdoc-fragment[data-layout-story="body"][data-block-id="${CSS.escape(fragment.dataset.blockId)}"]`);
    if (firstFragment && firstFragment.closest('.superdoc-page') !== page) throw new Error('这是跨页段落的续行；请在该段起始页或新的正文段落处绘表');
    a.zoom = page.getBoundingClientRect().width / page.offsetWidth;
    const pageRect = page.getBoundingClientRect(), fragmentRect = fragment.getBoundingClientRect();
    const origin = documents.getBoundingClientRect();
    const layoutPage = editor.presentationEditor.getLayoutSnapshot().layout.pages[Number(page.dataset.pageIndex) || 0];
    const bottomMargin = layoutPage?.margins?.bottom ?? 96;
    a.origin = { x: pageRect.left + page.clientLeft * a.zoom - origin.left, y: pageRect.top + page.clientTop * a.zoom - origin.top };
    a.bounds = { left: fragmentRect.left - origin.left, top: pageRect.top + (layoutPage?.margins?.top ?? 96) * a.zoom - origin.top,
      right: fragmentRect.left + parseFloat(fragment.style.width) * a.zoom - origin.left, bottom: pageRect.bottom - bottomMargin * a.zoom - origin.top };
    // Word anchors a float to its preceding paragraph. The marked-table engine
    // patch registers its wrap zone before that paragraph is painted, even
    // though the table is a following sibling in the persisted DOCX model.
    a.anchor = pos.after(1);
  }

  async function begin() {
    if (active) { finish('已取消绘表，正文保持原样'); return; }
    const engine = getEngine();
    if (!engine || isBusy()) return;
    const editor = engine.activeEditor;
    committed.setEditor(editor);
    if (editor.presentationEditor.getActiveEditor() !== editor) { notify('请先返回正文，再绘制表格', true); return; }
    const source = documents.querySelector('.engine-stage:not(.staging)');
    const input = editor.view.dom.closest('.presentation-editor__hidden-host-wrapper');
    const a = { engine, source, input, inputWasInert: input.inert, revision: revision(), baseDoc: editor.state.doc, visibility: source.style.visibility, wasInert: source.inert };
    a.checkSnapshot = () => { if (active === a && !valid(a)) finish('文档已改变，已取消绘表'); };
    active = a; bar.hidden = false; bar.dataset.ready = 'false'; bar.dataset.preview = 'false';
    editor.on('transaction', a.checkSnapshot);
    controls.element.hidden = false; controls.reset(); insertButton.disabled = true;
    hint.textContent = '正在准备预览…';
    source.inert = true; input.inert = true; viewport.classList.add('table-draw-active'); onState(true);
    // The surface catches pointer events while the original editor is inert.
    const surface = document.createElement('div'); surface.id = 'table-draw-surface';
    surface.style.height = `${Math.max(documents.scrollHeight, viewport.clientHeight)}px`;
    documents.append(surface); a.surface = surface;
    const cursor = document.createElement('div'); cursor.id = 'table-draw-cursor'; cursor.hidden = true; documents.append(cursor); a.cursor = cursor;
    const contentPoint = event => { const rect = documents.getBoundingClientRect(); return { x: event.clientX - rect.left, y: event.clientY - rect.top }; };
    const movePointer = event => {
      a.pointerState = advanceDrawingPointer(a.pointerState, contentPoint(event), a.start, {
        zoom: a.zoom, bounds: a.bounds, origin: a.origin, ...controls.values(),
      });
      a.end = a.pointerState.end;
      a.client = { clientX: event.clientX, clientY: event.clientY };
    };
    a.onScroll = () => { if (a.dragging && a.client) { movePointer(a.client); schedule(a); } };
    viewport.addEventListener('scroll', a.onScroll);
    surface.addEventListener('pointerdown', event => {
      if (event.button !== 0 || !a.ready) return;
      if (!valid(a)) { finish('文档已改变，已取消绘表'); return; }
      try {
        if (!a.table) { locate(a, event.clientX, event.clientY); a.start = contentPoint(event); }
        // Start at the constrained corner; on regrab retain the existing corner.
        a.newGesture = !a.table;
        a.pointerState = a.table ? { raw: contentPoint(event), end: a.end } : null;
        movePointer(event);
        a.gestureStart = { x: event.clientX, y: event.clientY }; a.gestureDistance = 0;
        a.pointer = event.pointerId; a.dragging = true;
        surface.classList.add('dragging'); insertButton.disabled = true;
        surface.setPointerCapture(event.pointerId); event.preventDefault(); schedule(a);
      } catch (error) { hint.textContent = error.message; }
    });
    surface.addEventListener('pointermove', event => {
      if (active !== a || event.pointerId !== a.pointer || !a.dragging) return;
      movePointer(event);
      a.gestureDistance = Math.max(a.gestureDistance, Math.hypot(event.clientX - a.gestureStart.x, event.clientY - a.gestureStart.y));
      schedule(a);
    });
    surface.addEventListener('pointerup', event => {
      if (active !== a || event.pointerId !== a.pointer || !a.dragging) return;
      movePointer(event);
      a.gestureDistance = Math.max(a.gestureDistance, Math.hypot(event.clientX - a.gestureStart.x, event.clientY - a.gestureStart.y));
      // The virtual corner already includes minimum dimensions. Use the real
      // gesture distance to reject a click, rather than that virtual offset.
      if (a.newGesture && a.gestureDistance < 8) {
        finish('拖动距离太短，已取消绘表'); return;
      }
      a.dragging = false; surface.classList.remove('dragging'); cursor.hidden = true;
      if (a.frame) win.cancelAnimationFrame(a.frame);
      render(a);
      // Release ends the size gesture and commits immediately. The model-bound
      // controls below remain available after the speculative editor is gone.
      if (active === a && a.table) commit(a);
    });
    surface.addEventListener('pointercancel', () => finish('已取消绘表，正文保持原样'));
    surface.addEventListener('lostpointercapture', () => { if (active === a && a.dragging) finish('已取消绘表，正文保持原样'); });
    try {
      const previewHost = document.createElement('div');
      previewHost.id = `table-preview-${crypto.randomUUID()}`; previewHost.className = 'table-preview-host';
      previewHost.inert = true; documents.append(previewHost); a.previewHost = previewHost;
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('绘表预览准备超时')), 20000);
        const done = callback => value => { clearTimeout(timer); a.abort = null; callback(value); };
        a.abort = done(() => reject(new Error('已取消预览')));
        try {
          // Do not export the live editor here: 1.47.x's exporter normalizes
          // some XML attrs in place. Clone inputs and use its supported JSON
          // override so even model metadata remains untouched during preview.
          const documentId = crypto.randomUUID();
          const content = structuredClone(editor.options.content);
          const mediaFiles = structuredClone(editor.storage.image?.media ?? editor.options.mediaFiles ?? {});
          const fonts = structuredClone(editor.options.fonts ?? {});
          const converter = new SuperConverter({ docx: content, media: mediaFiles, fonts, documentId });
          // Pin-specific snapshot: header/footer and numbering edits live in
          // the converter, separately from the body PM model. Never share
          // those mutable caches or substitute the original imported parts.
          for (const key of ['convertedXml', 'headers', 'footers', 'headerIds', 'footerIds', 'numbering',
            'translatedNumbering', 'translatedLinkedStyles', 'linkedStyles', 'pageStyles', 'bodySectPr', 'themeColors',
            'comments', 'footnotes', 'endnotes', 'footnoteProperties', 'inlineDocumentFonts', 'bibliographyPart',
            'documentAttributes', 'declaration', 'viewSetting', 'importedBodyHasHeaderRef', 'importedBodyHasFooterRef']) {
            if (key in editor.converter) converter[key] = structuredClone(editor.converter[key]);
          }
          a.preview = new PresentationEditor({
            element: previewHost, documentId, converter,
            extensions: getStarterExtensions(),
            content: structuredClone(a.baseDoc.toJSON()), loadFromSchema: true,
            mediaFiles, fonts, documentMode: 'editing',
            layoutEngineOptions: { zoom: editor.presentationEditor.zoom },
          });
          a.detachDiagonals = attachTableDiagonals(a.preview, previewHost);
          a.preview.on('layoutUpdated', () => win.requestAnimationFrame(() => updateHandles(a)));
          a.preview.once('layoutUpdated', done(resolve));
          a.preview.once('layoutError', done(value => reject(new Error(value?.message ?? '预览排版失败'))));
          if (a.preview.getLayoutSnapshot().layout) done(resolve)();
        } catch (error) { done(reject)(error); }
      });
      if (!valid(a)) {
        if (active === a) finish('文档已改变，已取消绘表');
        else { a.preview?.destroy(); previewHost.remove(); }
        return;
      }
      a.ready = true; bar.dataset.ready = 'true'; insertButton.disabled = false;
      hint.textContent = '可先设置行列/斜线；正文中拖动，松开左键即插入。Esc 取消';
    } catch (error) { if (active === a) fail(error); }
  }
  function commit(a) {
    if (!valid(a)) { finish('文档已改变，已取消绘表'); return; }
    try {
      if (!controls.valid) throw new Error('行列数必须是 1～10 的整数');
      const size = dimensions(a, a.end);
      // Remove the preview before returning focus to the real document.
      finish();
      if (!insertDrawnTable(a.engine.activeEditor, a.anchor, size)) throw new Error('内核拒绝插入表格');
      if (a.engine.activeEditor.state.doc === a.baseDoc) throw new Error('文档保护规则拒绝插入表格，正文保持原样');
      a.engine.activeEditor.presentationEditor.focus();
      committed.setEditor(a.engine.activeEditor); committed.show();
      notify(`已插入 ${size.rows} 行 × ${size.cols} 列表格；可继续设置行列和首格斜线，可撤销，尚未保存`);
      record(`绘制表格 ${size.rows} × ${size.cols}${size.diagonal ? '，首格斜线表头' : ''}`);
    } catch (error) { fail(error); }
  }
  const intercept = event => {
    const button = event.target.closest(TABLE_BUTTON);
    const item = event.target.closest('[role="button"]');
    if (!button && !item?.querySelector(TABLE_BUTTON)) return;
    if (event.type === 'keydown' && !['Enter', ' '].includes(event.key)) return;
    event.preventDefault(); event.stopImmediatePropagation();
    if (['click', 'keydown'].includes(event.type)) begin().catch(fail);
  };
  for (const event of ['pointerdown', 'mousedown', 'click', 'keydown']) toolbar.addEventListener(event, intercept, true);
  bar.querySelector('#table-draw-cancel').onclick = () => finish('已取消绘表，正文保持原样');
  insertButton.onclick = () => {
    const a = active;
    if (!a?.ready) return;
    const editor = a.engine.activeEditor;
    const rect = editor.coordsAtPos(editor.state.selection.head);
    if (!rect) return;
    try {
      locate(a, rect.left, rect.top + 2);
      const origin = documents.getBoundingClientRect();
      a.start = { x: rect.left - origin.left, y: rect.top - origin.top };
      a.end = { x: a.start.x + 360 * a.zoom, y: a.start.y + controls.values().rows * 32 * a.zoom };
      render(a); // Explicit shortcut uses the same validated insertion boundary.
      if (active === a && a.table) commit(a);
    } catch (error) { hint.textContent = error.message; }
  };
  const cancel = event => { if (active && event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); finish('已取消绘表，正文保持原样'); } };
  win.addEventListener('keydown', cancel, true);
  const blur = () => { if (active) finish('窗口失去焦点，已取消绘表'); };
  win.addEventListener('blur', blur);
  return { get active() { return Boolean(active); }, cancel() { finish(); committed.close(); },
    setEditor(editor) { if (active) finish(); committed.setEditor(editor); }, destroy() {
    finish(); committed.destroy(); controls.element.remove(); bar.remove();
    for (const event of ['pointerdown', 'mousedown', 'click', 'keydown']) toolbar.removeEventListener(event, intercept, true);
    win.removeEventListener('keydown', cancel, true); win.removeEventListener('blur', blur);
  } };
}
