import { captureSelectedImage, selectImage, verifyImageSnapshot, setImageAspectLock, resizeImageFromDrag } from './basic-image.js';

const HANDLES = '.superdoc-image-resize-overlay [data-handle-position]';
const PAINTED = '.superdoc-image-fragment[data-pm-start], .superdoc-inline-image-clip-wrapper[data-pm-start], img[data-pm-start], [data-node-type="image"][data-pm-start]';
const EVENTS = ['transaction', 'selectionUpdate', 'protectionChanged', 'destroy'];
const finite = value => typeof value === 'number' && Number.isFinite(value);
const round = value => Math.round(value * 1e6) / 1e6;
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

/** Screen-space corner geometry. Locked corners follow the nearest point on
 * the aspect diagonal; unlocked corners track each pointer axis exactly. */
export function imageResizeRect(rect, handle, dx, dy, { lockAspectRatio = false, minWidth = 1, minHeight = 1, maxWidth = 8192, maxHeight = 8192 } = {}) {
  if (!['nw', 'ne', 'sw', 'se'].includes(handle)) throw new Error('不支持的图片缩放角 handle');
  if (![rect?.left, rect?.top, rect?.width, rect?.height, dx, dy, minWidth, minHeight, maxWidth, maxHeight].every(finite) ||
      rect.width <= 0 || rect.height <= 0 || minWidth <= 0 || minHeight <= 0 || minWidth > maxWidth || minHeight > maxHeight) throw new Error('图片尺寸或坐标 geometry 无效');
  let width = rect.width + (handle.includes('w') ? -dx : dx), height = rect.height + (handle.includes('n') ? -dy : dy);
  if (lockAspectRatio) {
    const minimum = Math.max(minWidth / rect.width, minHeight / rect.height), maximum = Math.min(maxWidth / rect.width, maxHeight / rect.height);
    if (minimum > maximum) throw new Error('图片尺寸范围无法保持比例');
    const scale = clamp((width * rect.width + height * rect.height) / (rect.width ** 2 + rect.height ** 2), minimum, maximum);
    width = rect.width * scale; height = rect.height * scale;
  } else { width = clamp(width, minWidth, maxWidth); height = clamp(height, minHeight, maxHeight); }
  return { left: round(rect.left + (handle.includes('w') ? rect.width - width : 0)), top: round(rect.top + (handle.includes('n') ? rect.height - height : 0)), width: round(width), height: round(height) };
}

function paintedImages(container) {
  return [...container.querySelectorAll(PAINTED)].filter(element => !element.parentElement?.closest(PAINTED) && element.isConnected && !element.closest('[hidden], .parked-stage'));
}

function validatePaint(editor, painted) {
  const pos = Number(painted.dataset.pmStart), end = Number(painted.dataset.pmEnd), node = Number.isInteger(pos) ? editor?.state?.doc?.nodeAt(pos) : null;
  if (node?.type.name !== 'image' || !node.attrs.sdImageId || !Number.isInteger(end) || end !== pos + node.nodeSize) throw new Error('图片页面位置已过期，请等待页面更新');
  if (painted.dataset.sdImageId && painted.dataset.sdImageId !== node.attrs.sdImageId) throw new Error('图片页面位置已过期，请等待页面更新');
  const story = painted.closest('[data-layout-story]')?.dataset.layoutStory;
  if (story && story !== 'body') throw new Error('拖角缩放目前仅支持正文图片');
  const picture = painted.tagName === 'IMG' ? painted : painted.querySelector('img');
  const expected = editor.storage?.image?.media?.[node.attrs.src] ?? node.attrs.src;
  if (!picture || !expected || picture.getAttribute('src') !== expected && picture.getAttribute('src') !== node.attrs.src) throw new Error('图片资源已更新，请等待页面更新');
  return node.attrs.sdImageId;
}

function requirePose(snapshot) {
  const attrs = snapshot.node.attrs;
  if (attrs.isPict || attrs.vmlWatermark || (attrs.transformData?.rotation ?? 0) % 360 !== 0) throw new Error('旋转或旧式图片暂不支持拖角缩放，请使用图片尺寸工具');
  if (!snapshot.inline && (attrs.anchorData?.alignH || attrs.anchorData?.alignV || ['1', 'true'].includes(String(attrs.originalAttributes?.simplePos ?? '0').toLowerCase()))) throw new Error('该浮动图片使用对齐或绝对定位，请使用图片尺寸工具');
  if (![snapshot.width, snapshot.height].every(value => finite(value) && value > 0)) throw new Error('当前图片尺寸未知');
}

/** Caller imports image-resize.css and calls setEditor on every activation,
 * including A→B→A. Preview never writes to PM; mouseup commits one native undo.
 * Inline drop reflows at its existing text anchor. Offset-anchored pictures
 * retain the opposite corner after drop. Rotated/aligned poses fail closed. */
export function attachImageResize({ getEditor, container, notify = () => {}, isBusy = () => false } = {}) {
  if (!container?.ownerDocument) throw new Error('图片缩放需要文档容器');
  const document = container.ownerDocument, window = document.defaultView;
  let activeEditor = null, activePresentation = null, drag = null, destroyed = false, epoch = 0, toolbarTarget = null, nativeScope = null, aspectControl = null;
  const suppressedPortals = new Set();
  const toolbar = document.createElement('div'); toolbar.className = 'office-image-resize-toolbar'; toolbar.dataset.officeImageResizeToolbar = ''; toolbar.hidden = true;
  toolbar.setAttribute('role', 'toolbar'); toolbar.setAttribute('aria-label', '图片缩放选项');
  const label = document.createElement('label'), checkbox = document.createElement('input'), note = document.createElement('span');
  checkbox.type = 'checkbox'; checkbox.dataset.officeImageAspectLock = ''; label.append(checkbox, document.createTextNode('锁定纵横比'));
  note.className = 'office-image-resize-note'; toolbar.append(label, note); document.body.append(toolbar);
  const handles = document.createElement('div'); handles.className = 'office-image-resize-handles'; handles.dataset.officeImageResizeHandles = ''; handles.hidden = true;
  handles.setAttribute('aria-label', '图片四角缩放');
  for (const [direction, description] of [['nw', '左上'], ['ne', '右上'], ['sw', '左下'], ['se', '右下']]) {
    const button = document.createElement('button'); button.type = 'button'; button.tabIndex = -1;
    button.className = `office-image-resize-handle office-image-resize-handle-${direction}`;
    button.dataset.officeImageResizeHandle = direction; button.setAttribute('aria-label', `拖动${description}角缩放图片`);
    handles.append(button);
  }
  document.body.append(handles);

  function isPresentationTarget(editor, painted) {
    const host = editor?.presentationEditor?.visibleHost;
    return Boolean(host?.contains?.(painted) && container.contains(host));
  }
  function clearNativeSuppression() {
    nativeScope?.classList.remove('office-image-native-resize-owned'); nativeScope = null;
    for (const portal of suppressedPortals) portal.classList.remove('office-image-native-resize-hidden');
    suppressedPortals.clear();
  }
  function suppressNative(target) {
    if (!isPresentationTarget(target.editor, target.painted)) return;
    nativeScope = target.painted.closest('.super-editor'); nativeScope?.classList.add('office-image-native-resize-owned');
    // v1 appends its resize portal to body without an editor identifier. A PM
    // position alone can collide across documents. Own a portal only when its
    // saved geometry resolves uniquely to THIS editor's selected PM wrapper.
    const pmRoot = target.editor.view?.dom;
    if (!pmRoot) return;
    const wrappers = [...document.querySelectorAll('.sd-editor-resizable-wrapper[data-pos]')].filter(wrapper => Number(wrapper.dataset.pos) === target.snapshot.pos);
    for (const portal of document.querySelectorAll('.sd-editor-resize-container')) {
      const marker = portal.querySelector('.sd-editor-resize-handle[data-pos]');
      if (Number(marker?.dataset.pos) !== target.snapshot.pos) continue;
      const values = ['left', 'top', 'width', 'height'].map(key => Number.parseFloat(portal.style[key]));
      if (!values.every(finite) || values[2] <= 0 || values[3] <= 0) continue;
      const matches = wrappers.filter(wrapper => {
        const rect = wrapper.getBoundingClientRect();
        return [rect.left + window.scrollX, rect.top + window.scrollY, rect.width, rect.height].every((value, index) => Math.abs(value - values[index]) < 1);
      });
      if (matches.length === 1 && pmRoot.contains(matches[0])) {
        portal.classList.add('office-image-native-resize-hidden'); suppressedPortals.add(portal);
      }
    }
  }

  function current(target) {
    if (destroyed || !target || target.epoch !== epoch || getEditor?.() !== target.editor || isBusy()) throw new Error('当前文档已切换或正忙，已取消图片缩放');
    verifyImageSnapshot(target.editor, target.snapshot);
    if (!target.painted.isConnected || !container.contains(target.painted) || validatePaint(target.editor, target.painted) !== target.snapshot.id) throw new Error('图片页面已更新，已取消缩放');
    return target;
  }
  function placeToolbar() {
    if (!toolbarTarget || toolbar.hidden) return;
    const rect = toolbarTarget.painted.getBoundingClientRect();
    toolbar.style.left = `${clamp(rect.left, 8, Math.max(8, window.innerWidth - (toolbar.offsetWidth || 330) - 8))}px`;
    toolbar.style.top = `${Math.max(8, rect.top - (toolbar.offsetHeight || 34) - 8)}px`;
    Object.assign(handles.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
  }
  function refresh() {
    toolbar.hidden = true; handles.hidden = true; toolbarTarget = null; clearNativeSuppression();
    if (destroyed) return;
    if (drag) { suppressNative(drag); return; }
    if (isBusy()) return;
    const editor = getEditor?.(), snapshot = captureSelectedImage(editor);
    if (!snapshot) return;
    const candidates = paintedImages(container).filter(element => Number(element.dataset.pmStart) === snapshot.pos);
    if (candidates.length !== 1) return;
    try {
      const painted = candidates[0]; if (validatePaint(editor, painted) !== snapshot.id) return;
      if (!isPresentationTarget(editor, painted)) return;
      toolbarTarget = { editor, snapshot, painted, epoch };
      // Native checkbox activation changes checked before change is emitted.
      // A legacy document click listener can remove its portal in between;
      // that layout-only refresh must not overwrite the pending user value.
      // Model changes (including undo) and a new image/activation still sync.
      if (!aspectControl || aspectControl.editor !== editor || aspectControl.id !== snapshot.id || aspectControl.epoch !== epoch || aspectControl.locked !== snapshot.lockAspectRatio) checkbox.checked = snapshot.lockAspectRatio;
      aspectControl = { editor, id: snapshot.id, epoch, locked: snapshot.lockAspectRatio }; checkbox.disabled = false;
      note.textContent = snapshot.inline ? '嵌入型：松手后按文字流重排' : '浮动型：固定对角缩放';
      toolbar.hidden = false; placeToolbar(); suppressNative(toolbarTarget);
      try { requirePose(snapshot); handles.hidden = false; }
      catch { note.textContent = '当前姿态请使用图片尺寸工具'; }
    } catch { /* Stale paint must not expose a control for another node. */ }
  }
  function cancel() {
    if (!drag) return;
    const previous = drag; drag = null;
    previous.painted.style.visibility = previous.visibility;
    previous.preview.remove(); previous.overlay.classList.remove('office-image-resize-active');
    document.body.classList.remove('office-image-resizing');
    refresh();
  }
  function editorChanged() {
    if (drag) { try { current(drag); } catch { cancel(); } }
    refresh();
  }
  function bindEditor(editor) {
    if (activeEditor === editor) return;
    for (const event of EVENTS) activeEditor?.off?.(event, editorChanged);
    for (const event of ['layoutUpdated', 'zoomChange']) activePresentation?.off?.(event, editorChanged);
    activeEditor = editor;
    activePresentation = editor?.presentationEditor ?? null;
    for (const event of EVENTS) activeEditor?.on?.(event, editorChanged);
    for (const event of ['layoutUpdated', 'zoomChange']) activePresentation?.on?.(event, editorChanged);
  }
  function matchingPaint(overlay, handle, event) {
    const scope = overlay.closest('.super-editor') ?? container;
    const candidates = paintedImages(scope).map(painted => {
      const rect = painted.getBoundingClientRect();
      const x = rect.left + (handle.includes('e') ? rect.width : 0), y = rect.top + (handle.includes('s') ? rect.height : 0);
      return { painted, rect, distance: Math.hypot(event.clientX - x, event.clientY - y) };
    }).filter(candidate => candidate.rect.width > 0 && candidate.rect.height > 0 && candidate.distance <= 18).sort((a, b) => a.distance - b.distance);
    if (!candidates.length || candidates[1] && candidates[1].distance - candidates[0].distance < 2) throw new Error('无法唯一确认拖动的图片，请重新选中图片');
    return candidates[0];
  }
  function begin(event) {
    const ownHandle = event.target?.closest?.('[data-office-image-resize-handle]');
    const own = ownHandle && handles.contains(ownHandle) && !handles.hidden;
    const handleElement = own ? ownHandle : event.target?.closest?.(HANDLES);
    if (!handleElement || !own && !container.contains(handleElement) || event.button !== 0) return;
    const selected = own ? toolbarTarget : null;
    // Capture before native Vue/document handlers. Even rejected targets must
    // not fall through to the unsafe size-only native resize implementation.
    event.preventDefault(); event.stopImmediatePropagation(); cancel();
    try {
      if (destroyed || isBusy()) throw new Error('文档正忙，暂不能缩放图片');
      const editor = getEditor?.(); bindEditor(editor);
      if (own) current(selected);
      const overlay = own ? handles : handleElement.closest('.superdoc-image-resize-overlay'), handle = own ? handleElement.dataset.officeImageResizeHandle : handleElement.dataset.handlePosition;
      const { painted, rect } = own ? { painted: selected.painted, rect: selected.painted.getBoundingClientRect() } : matchingPaint(overlay, handle, event);
      if (!isPresentationTarget(editor, painted)) throw new Error('拖角缩放仅支持当前分页编辑器的正文图片');
      const id = validatePaint(editor, painted), snapshot = selectImage(editor, id); requirePose(snapshot);
      const scaleX = rect.width / snapshot.width, scaleY = rect.height / snapshot.height;
      if (![scaleX, scaleY].every(value => finite(value) && value > 0) || Math.abs(scaleX / scaleY - 1) > 0.02) throw new Error('图片显示姿态无法可靠换算，请使用图片尺寸工具');
      const preview = document.createElement('div'); preview.className = 'office-image-resize-preview'; preview.dataset.officeImageResizePreview = ''; preview.setAttribute('aria-hidden', 'true');
      const content = document.createElement('div'), clone = painted.cloneNode(true);
      content.className = 'office-image-resize-content'; content.style.width = `${snapshot.width}px`; content.style.height = `${snapshot.height}px`;
      for (const element of [clone, ...clone.querySelectorAll('*')]) {
        element.removeAttribute('id'); element.removeAttribute('contenteditable');
        for (const attribute of [...element.attributes]) if (attribute.name.startsWith('data-pm-') || attribute.name === 'data-image-metadata') element.removeAttribute(attribute.name);
      }
      Object.assign(clone.style, { position: 'relative', left: '0px', top: '0px', margin: '0px', width: `${snapshot.width}px`, height: `${snapshot.height}px`, minWidth: '0', minHeight: '0', maxWidth: 'none', maxHeight: 'none', visibility: 'visible' });
      clone.classList.remove('superdoc-image-selected'); content.append(clone); preview.append(content); document.body.append(preview);
      drag = { editor, snapshot, painted, overlay, handle, rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height }, epoch, scaleX, scaleY,
        initialX: event.clientX, initialY: event.clientY, visibility: painted.style.visibility, preview, content };
      painted.style.visibility = 'hidden'; overlay.classList.add('office-image-resize-active'); document.body.classList.add('office-image-resizing'); toolbar.hidden = true; handles.hidden = true;
      previewAt(event);
    } catch (error) { cancel(); notify(error.message, true); }
  }
  function previewAt(event) {
    const target = current(drag);
    const rect = imageResizeRect(target.rect, target.handle, event.clientX - target.initialX, event.clientY - target.initialY, {
      lockAspectRatio: target.snapshot.lockAspectRatio, minWidth: target.scaleX, minHeight: target.scaleY, maxWidth: 8192 * target.scaleX, maxHeight: 8192 * target.scaleY });
    Object.assign(target.preview.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
    target.content.style.transform = `scale(${rect.width / target.snapshot.width}, ${rect.height / target.snapshot.height})`;
    target.finalRect = rect;
    return target;
  }
  function move(event) {
    if (!drag) return;
    event.preventDefault(); event.stopImmediatePropagation();
    try { previewAt(event); } catch (error) { cancel(); notify(error.message, true); }
  }
  function end(event) {
    if (!drag) return;
    event.preventDefault(); event.stopImmediatePropagation();
    try {
      const target = previewAt(event), rect = target.finalRect;
      const changed = Math.abs(rect.width - target.rect.width) > 0.1 || Math.abs(rect.height - target.rect.height) > 0.1;
      cancel();
      if (changed) {
        // Recheck after preview cleanup; no async callback can revive A→B→A.
        current(target);
        resizeImageFromDrag(target.editor, target.snapshot, { width: rect.width / target.scaleX, height: rect.height / target.scaleY,
          deltaX: (rect.left - target.rect.left) / target.scaleX, deltaY: (rect.top - target.rect.top) / target.scaleY });
        notify('图片尺寸已修改，可撤销');
      }
      refresh();
    } catch (error) { cancel(); notify(error.message, true); }
  }
  function keydown(event) {
    if (!drag) return;
    // Keep the PM document stable until mouseup (including Ctrl+Z/Delete).
    event.preventDefault(); event.stopImmediatePropagation();
    if (event.key === 'Escape') cancel();
  }
  checkbox.addEventListener('change', () => {
    try { const target = current(toolbarTarget); setImageAspectLock(target.editor, target.snapshot, checkbox.checked); refresh(); }
    catch (error) { aspectControl = null; refresh(); notify(error.message, true); }
  });
  toolbar.addEventListener('mousedown', event => { event.preventDefault(); event.stopPropagation(); });
  function layoutChanged(event) {
    if (drag) cancel();
    if (!event?.target?.nodeType || !toolbar.contains(event.target)) refresh();
  }
  window.addEventListener('mousedown', begin, true); window.addEventListener('mousemove', move, true); window.addEventListener('mouseup', end, true);
  window.addEventListener('keydown', keydown, true); window.addEventListener('blur', cancel);
  window.addEventListener('scroll', layoutChanged, true); window.addEventListener('resize', layoutChanged);
  const observer = new window.MutationObserver(() => { if (!drag) refresh(); else { try { current(drag); } catch { cancel(); } } });
  observer.observe(container, { subtree: true, childList: true });
  const portalObserver = new window.MutationObserver(records => {
    if (!records.some(record => [...record.addedNodes, ...record.removedNodes].some(node => node.nodeType === 1 && node.matches('.sd-editor-resize-container')))) return;
    if (drag) { clearNativeSuppression(); suppressNative(drag); } else refresh();
  });
  portalObserver.observe(document.body, { childList: true });
  bindEditor(getEditor?.()); refresh();
  return {
    setEditor(editor) { if (destroyed) return; epoch++; cancel(); bindEditor(editor); refresh(); },
    cancel,
    destroy() {
      if (destroyed) return; destroyed = true; epoch++; cancel(); clearNativeSuppression(); bindEditor(null); observer.disconnect(); portalObserver.disconnect(); toolbar.remove(); handles.remove();
      window.removeEventListener('mousedown', begin, true); window.removeEventListener('mousemove', move, true); window.removeEventListener('mouseup', end, true);
      window.removeEventListener('keydown', keydown, true); window.removeEventListener('blur', cancel);
      window.removeEventListener('scroll', layoutChanged, true); window.removeEventListener('resize', layoutChanged);
    },
  };
}
