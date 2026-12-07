import { captureSelectedImage, selectImage, verifyImageSnapshot, moveImageFromDrag } from './basic-image.js';

const PAINTED = '.superdoc-image-fragment[data-pm-start], .superdoc-inline-image-clip-wrapper[data-pm-start], img[data-pm-start], [data-node-type="image"][data-pm-start]';
const EVENTS = ['transaction', 'selectionUpdate', 'protectionChanged', 'destroy'];
const finite = value => typeof value === 'number' && Number.isFinite(value);
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

function floating(snapshot) {
  const attrs = snapshot?.node?.attrs;
  return Boolean(attrs?.isAnchor && !snapshot.inline && !attrs.isPict && !attrs.vmlWatermark &&
    !attrs.anchorData?.alignH && !attrs.anchorData?.alignV &&
    !['1', 'true'].includes(String(attrs.originalAttributes?.simplePos ?? '0').toLowerCase()));
}
function paragraphAt(editor, pos) {
  const resolved = editor.state.doc.resolve(pos);
  for (let depth = resolved.depth; depth > 0; depth--) if (resolved.node(depth).type.name === 'paragraph') {
    const node = resolved.node(depth), start = resolved.start(depth); let text = null;
    node.descendants((child, offset) => { if (text == null && child.isText) text = start + offset; });
    return { start, end: start + node.content.size, hasText: text != null, text: text ?? start + Math.min(1, node.content.size) };
  }
  return null;
}
function paragraphRect(presentation, paragraph) {
  if (!paragraph) return null;
  const element = presentation.getElementAtPos?.(paragraph.text);
  const line = element?.closest?.('.superdoc-line');
  const rect = line?.getBoundingClientRect() ?? presentation.coordsAtPos?.(paragraph.text);
  return rect && [rect.left, rect.top].every(finite) ? rect : null;
}

/** Floating images retain their native anchor references and DOCX offsets.
 * Only the preview is fixed to the viewport; it is removed before the single
 * native transaction. Inline images and text retain their native drag path. */
export function attachImageMove({ getEditor, container, notify = () => {}, isBusy = () => false } = {}) {
  if (!container?.ownerDocument) throw new Error('图片移动需要文档容器');
  const document = container.ownerDocument, window = document.defaultView;
  let editor = null, presentation = null, drag = null, selected = null, destroyed = false, epoch = 0, frame = 0;
  const grip = document.createElement('button'); grip.type = 'button'; grip.className = 'office-image-move-grip';
  grip.dataset.officeImageMoveGrip = ''; grip.textContent = '移动图片'; grip.setAttribute('aria-label', '拖动移动浮动图片'); grip.hidden = true; document.body.append(grip);

  function validPaint(active, painted) {
    const host = active?.presentationEditor?.visibleHost;
    if (!host?.contains?.(painted) || !container.contains(host) || !painted.isConnected || painted.closest('[hidden], .parked-stage')) return null;
    const story = painted.closest('[data-layout-story]')?.dataset.layoutStory;
    if (story && story !== 'body') return null;
    const pos = Number(painted.dataset.pmStart), node = Number.isInteger(pos) ? active.state.doc.nodeAt(pos) : null;
    if (node?.type.name !== 'image' || Number(painted.dataset.pmEnd) !== pos + node.nodeSize || !node.attrs.sdImageId ||
      painted.dataset.sdImageId && painted.dataset.sdImageId !== node.attrs.sdImageId) return null;
    const picture = painted.tagName === 'IMG' ? painted : painted.querySelector('img');
    const src = picture?.getAttribute('src'), expected = active.storage?.image?.media?.[node.attrs.src] ?? node.attrs.src;
    if (!src || src !== expected && src !== node.attrs.src) return null;
    return node.attrs.sdImageId;
  }
  function current(target) {
    if (destroyed || !target || target.epoch !== epoch || getEditor?.() !== target.editor || isBusy()) throw new Error('文档已切换或正忙，已取消图片移动');
    verifyImageSnapshot(target.editor, target.snapshot);
    return target;
  }
  function refresh() {
    grip.hidden = true; selected = null;
    if (destroyed || drag || isBusy()) return;
    const active = getEditor?.(), snapshot = captureSelectedImage(active);
    if (!floating(snapshot)) return;
    const candidates = [...container.querySelectorAll(PAINTED)].filter(el => !el.parentElement?.closest(PAINTED) && validPaint(active, el) === snapshot.id);
    if (candidates.length !== 1) return;
    const painted = candidates[0], rect = painted.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    selected = { editor: active, snapshot, painted, epoch };
    Object.assign(grip.style, { left: `${clamp(rect.left + rect.width / 2 - 42, 8, window.innerWidth - 92)}px`, top: `${clamp(rect.bottom + 9, 8, window.innerHeight - 35)}px` });
    grip.hidden = false;
  }
  function bind(active) {
    if (editor === active) return;
    for (const event of EVENTS) editor?.off?.(event, changed);
    presentation?.off?.('layoutUpdated', changed); presentation?.off?.('zoomChange', zoomChanged);
    editor = active; presentation = active?.presentationEditor;
    for (const event of EVENTS) editor?.on?.(event, changed);
    presentation?.on?.('layoutUpdated', changed); presentation?.on?.('zoomChange', zoomChanged);
  }
  function changed() { if (drag) { try { current(drag); } catch { cancel(); } } else refresh(); }
  function zoomChanged() { cancel(); refresh(); }
  function cancel() {
    if (frame) window.cancelAnimationFrame(frame); frame = 0;
    const previous = drag; drag = null;
    if (previous) {
      previous.painted.style.visibility = previous.visibility; previous.preview?.remove();
      try { if (previous.capture?.hasPointerCapture?.(previous.pointerId)) previous.capture.releasePointerCapture(previous.pointerId); } catch { /* The pointer may already be gone. */ }
    }
    document.body.classList.remove('office-image-moving'); refresh();
  }
  function begin(event) {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || drag || destroyed || isBusy()) return;
    if (!event.target?.nodeType) return;
    const own = event.target === grip && !grip.hidden;
    if (!own && (event.target?.closest?.('[data-office-image-resize-handle], [data-handle-position], .resize-handle') || !container.contains(event.target))) return;
    const painted = own ? selected?.painted : event.target?.closest?.(PAINTED);
    if (!painted) return;
    const active = getEditor?.(), id = validPaint(active, painted);
    if (!id) return;
    const node = active.state.doc.nodeAt(Number(painted.dataset.pmStart));
    if (!node.attrs.isAnchor || node.attrs.wrap?.type === 'Inline') return;
    try {
      bind(active);
      const snapshot = selectImage(active, id);
      if (!floating(snapshot)) return;
      const page = painted.closest('.superdoc-page[data-page-index]'), pageRect = page?.getBoundingClientRect(), rect = painted.getBoundingClientRect();
      const zoom = active.presentationEditor.zoom ?? rect.width / snapshot.width;
      if (!page || !finite(zoom) || zoom <= 0 || ![rect.left, rect.top, rect.width, rect.height].every(finite) || rect.width <= 0 || rect.height <= 0) throw new Error('无法确认图片页面或缩放坐标');
      const para = paragraphAt(active, snapshot.pos), paraRect = paragraphRect(active.presentationEditor, para);
      const offset = snapshot.node.attrs.marginOffset ?? {};
      drag = { editor: active, snapshot, painted, epoch, pageIndex: Number(page.dataset.pageIndex), zoom, rect, sourcePage: page, sourcePageRect: pageRect,
        localX: (rect.left - pageRect.left) / zoom, localY: (rect.top - pageRect.top) / zoom,
        paragraphCorrection: para?.hasText && paraRect ? (rect.top - (offset.top ?? 0) * zoom - paraRect.top) / zoom : 0,
        initialX: event.clientX, initialY: event.clientY, x: event.clientX, y: event.clientY, visibility: painted.style.visibility, capture: container, pointerId: event.pointerId };
      event.preventDefault(); event.stopImmediatePropagation();
      try { drag.capture.setPointerCapture?.(event.pointerId); } catch { /* Window capture remains a fallback. */ }
      grip.hidden = true;
    } catch (error) { cancel(); notify(error.message, true); }
  }
  function preview(target) {
    if (!target.preview) {
      const preview = document.createElement('div'); preview.className = 'office-image-move-preview'; preview.dataset.officeImageMovePreview = ''; preview.setAttribute('aria-hidden', 'true');
      const clone = target.painted.cloneNode(true);
      for (const element of [clone, ...clone.querySelectorAll('*')]) for (const attr of [...element.attributes]) if (attr.name === 'id' || attr.name === 'draggable' || attr.name === 'contenteditable' || attr.name.startsWith('data-')) element.removeAttribute(attr.name);
      Object.assign(clone.style, { position: 'relative', left: '0', top: '0', margin: '0', width: '100%', height: '100%', maxWidth: 'none', maxHeight: 'none', visibility: 'visible' });
      clone.classList.remove('superdoc-image-selected'); preview.append(clone);
      Object.assign(preview.style, { left: `${target.rect.left}px`, top: `${target.rect.top}px`, width: `${target.rect.width}px`, height: `${target.rect.height}px` });
      document.body.append(preview); target.preview = preview; target.painted.style.visibility = 'hidden'; document.body.classList.add('office-image-moving');
    }
    target.preview.style.transform = `translate3d(${target.x - target.initialX}px, ${target.y - target.initialY}px, 0)`;
  }
  function autoScroll() {
    frame = 0;
    if (!drag?.preview) return;
    try {
      current(drag);
      const scroller = drag.editor.presentationEditor.scrollContainer, rect = scroller?.getBoundingClientRect();
      if (scroller && rect) {
        const dy = drag.y < rect.top + 36 ? -12 : drag.y > rect.bottom - 36 ? 12 : 0;
        if (dy) scroller.scrollTop += dy;
      }
      frame = window.requestAnimationFrame(autoScroll);
    } catch { cancel(); }
  }
  function motion(event) {
    if (!drag || event.pointerId != null && drag.pointerId != null && event.pointerId !== drag.pointerId) return;
    event.preventDefault(); event.stopImmediatePropagation();
    try {
      const target = current(drag); target.x = event.clientX; target.y = event.clientY;
      if (!target.preview && Math.hypot(target.x - target.initialX, target.y - target.initialY) < 4) return;
      preview(target); if (!frame) frame = window.requestAnimationFrame(autoScroll);
    } catch (error) { cancel(); notify(error.message, true); }
  }
  function destination(target) {
    const pe = target.editor.presentationEditor;
    const page = [...pe.visibleHost.querySelectorAll('.superdoc-page[data-page-index]')].find(page => { const r = page.getBoundingClientRect(); return target.x >= r.left && target.x <= r.right && target.y >= r.top && target.y <= r.bottom; });
    if (!page) throw new Error('请将图片放到文档页面内');
    const pageRect = page.getBoundingClientRect(), index = Number(page.dataset.pageIndex), offset = target.snapshot.node.attrs.marginOffset ?? {};
    const left = target.rect.left + target.x - target.initialX, top = target.rect.top + target.y - target.initialY;
    if (index === target.pageIndex) return { horizontal: (offset.horizontal ?? 0) + (left - pageRect.left) / target.zoom - target.localX,
      top: (offset.top ?? 0) + (top - pageRect.top) / target.zoom - target.localY };
    const hit = pe.hitTest?.(target.x, target.y);
    let pos = hit?.pos, para = Number.isInteger(pos) ? paragraphAt(target.editor, pos) : null, paraRect = paragraphRect(pe, para);
    const inside = rect => rect && rect.top >= pageRect.top && rect.top < pageRect.bottom;
    if (!para?.hasText || !inside(paraRect)) {
      // A continuation of a very long paragraph can start on another page.
      // Anchor to the closest paragraph that actually begins on this page.
      const candidates = [];
      for (const line of page.querySelectorAll('.superdoc-line[data-pm-start]')) {
        const at = Number(line.dataset.pmStart); if (!Number.isInteger(at)) continue;
        const candidate = paragraphAt(target.editor, at), rect = paragraphRect(pe, candidate);
        if (candidate?.hasText && inside(rect)) candidates.push({ pos: candidate.text, para: candidate, rect });
      }
      candidates.sort((a, b) => Math.abs(a.rect.top - target.y) - Math.abs(b.rect.top - target.y));
      if (!candidates.length) throw new Error('目标页尚无可定位的正文段落，请稍后重试');
      ({ pos, para, rect: paraRect } = candidates[0]);
    }
    const pages = pe.getLayoutSnapshot?.().layout?.pages ?? [], sourceModel = pages[target.pageIndex], targetModel = pages[index];
    const anchor = target.snapshot.node.attrs.anchorData ?? {};
    const marginDeltaX = anchor.hRelativeFrom === 'page' ? 0 : (targetModel?.margins?.left ?? 0) - (sourceModel?.margins?.left ?? 0);
    const referenceX = target.localX - (offset.horizontal ?? 0) + marginDeltaX;
    let referenceY;
    if (!anchor.vRelativeFrom || anchor.vRelativeFrom === 'paragraph') referenceY = paraRect.top + target.paragraphCorrection * target.zoom;
    else if (['page', 'margin'].includes(anchor.vRelativeFrom)) {
      const marginDeltaY = anchor.vRelativeFrom === 'page' ? 0 : (targetModel?.margins?.top ?? 0) - (sourceModel?.margins?.top ?? 0);
      referenceY = pageRect.top + (target.localY - (offset.top ?? 0) + marginDeltaY) * target.zoom;
    } else throw new Error('该图片锚点暂不支持跨页移动');
    return { horizontal: (left - pageRect.left) / target.zoom - referenceX, top: (top - referenceY) / target.zoom, targetPos: pos };
  }
  function end(event) {
    if (!drag || event.pointerId != null && drag.pointerId != null && event.pointerId !== drag.pointerId) return;
    event.preventDefault(); event.stopImmediatePropagation();
    try {
      const target = current(drag); target.x = event.clientX; target.y = event.clientY;
      if (!target.preview) { cancel(); return; }
      const position = destination(target); cancel(); current(target);
      moveImageFromDrag(target.editor, target.snapshot, position); target.editor.view?.focus?.(); notify('图片位置已修改，可撤销'); refresh();
    } catch (error) { cancel(); notify(error.message, true); }
  }
  function key(event) { if (!drag) return; event.preventDefault(); event.stopImmediatePropagation(); if (event.key === 'Escape') cancel(); }
  const lost = event => { if (drag && (event.pointerId == null || drag.pointerId == null || event.pointerId === drag.pointerId)) cancel(); }, layout = () => { if (!drag) refresh(); };
  window.addEventListener('pointerdown', begin, true); window.addEventListener('pointermove', motion, true); window.addEventListener('pointerup', end, true);
  window.addEventListener('pointercancel', lost, true); window.addEventListener('lostpointercapture', lost, true); window.addEventListener('blur', lost); window.addEventListener('keydown', key, true);
  window.addEventListener('scroll', layout, true); window.addEventListener('resize', zoomChanged);
  const observer = new window.MutationObserver(changed); observer.observe(container, { subtree: true, childList: true });
  bind(getEditor?.()); refresh();
  return { setEditor(active) { if (destroyed) return; epoch++; cancel(); bind(active); refresh(); }, cancel,
    destroy() { if (destroyed) return; destroyed = true; epoch++; cancel(); bind(null); observer.disconnect(); grip.remove();
      window.removeEventListener('pointerdown', begin, true); window.removeEventListener('pointermove', motion, true); window.removeEventListener('pointerup', end, true);
      window.removeEventListener('pointercancel', lost, true); window.removeEventListener('lostpointercapture', lost, true); window.removeEventListener('blur', lost); window.removeEventListener('keydown', key, true);
      window.removeEventListener('scroll', layout, true); window.removeEventListener('resize', zoomChanged);
    } };
}
