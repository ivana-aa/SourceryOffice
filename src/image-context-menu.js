import { selectImage, verifyImageSnapshot, imageClipboardPayload, rotateImage, setImageWrap, deleteImage, cropImage, resetImageCrop } from './basic-image.js';
import { copyImage, cutImage } from './image-actions.js';

const WRAPS = [['inline', '嵌入型（随文字排列）'], ['square', '四周型环绕'], ['tight', '紧密型环绕'], ['through', '穿越型环绕'],
  ['topBottom', '上下型环绕'], ['behind', '衬于文字下方'], ['inFront', '浮于文字上方']];
const EVENTS = ['transaction', 'protectionChanged', 'destroy'];
const IMAGE_SELECTOR = '[data-node-type="image"][data-pm-start], img[data-pm-start], .superdoc-image-fragment[data-pm-start], [data-image-metadata][data-pm-start]';

function exactPaintedImage(editor, target, container) {
  const painted = target?.closest?.(IMAGE_SELECTOR);
  if (!painted || !container.contains(painted)) return null;
  const story = painted.closest('[data-layout-story]')?.dataset.layoutStory;
  if (story && story !== 'body') throw new Error('图片菜单目前仅支持正文图片');
  const pos = Number(painted.dataset.pmStart), end = Number(painted.dataset.pmEnd);
  if (!Number.isInteger(pos) || pos < 0 || pos >= (editor?.state?.doc?.content.size ?? 0)) throw new Error('图片位置已过期，请等待页面更新后重试');
  const node = editor.state.doc.nodeAt(pos);
  if (node?.type.name !== 'image' || !node.attrs.sdImageId || (Number.isFinite(end) && end !== pos + node.nodeSize)) throw new Error('图片位置已过期，请等待页面更新后重试');
  if (painted.dataset.sdImageId && painted.dataset.sdImageId !== node.attrs.sdImageId) throw new Error('图片位置已过期，请等待页面更新后重试');
  const picture = painted.tagName === 'IMG' ? painted : painted.querySelector('img');
  const src = picture?.getAttribute('src');
  const expected = editor.storage?.image?.media?.[node.attrs.src] ?? node.attrs.src;
  // A stale painter frame must not accidentally address a replacement image
  // at the same PM position. Compare its local resource as well as its range.
  if (src && typeof expected === 'string' && src !== expected && src !== node.attrs.src) throw new Error('图片资源已更新，请等待页面更新后重试');
  return node.attrs.sdImageId;
}

/** Attach to the persistent document area. The caller imports image-context-menu.css.
 * host.writeImageClipboard({dataUrl,width,height,alt}) must resolve {ok:true}.
 * setEditor invalidates all captured UI immediately on document activation.
 */
export function attachImageContextMenu({ getEditor, container, host, notify = () => {}, isBusy = () => false, onCrop } = {}) {
  if (!container?.ownerDocument) throw new Error('图片菜单需要文档容器');
  const document = container.ownerDocument, window = document.defaultView;
  let activeEditor = null, context = null, cropContext = null, previewContext = null, destroyed = false, actionBusy = false, activationEpoch = 0;
  const menu = document.createElement('div'); menu.className = 'office-image-menu'; menu.dataset.officeImageMenu = '';
  menu.setAttribute('role', 'menu'); menu.setAttribute('aria-label', '图片操作'); menu.hidden = true;
  const button = (label, action) => {
    const el = document.createElement('button'); el.type = 'button'; el.textContent = label;
    if (action) el.dataset.imageAction = action;
    el.setAttribute('role', 'menuitem'); return el;
  };
  const labels = [['crop', '裁剪图片'], ['preview', '预览图片'], ['rotate', '顺时针旋转 90°'], ['copy', '复制图片'], ['cut', '剪切图片'], ['delete', '删除图片'], ['wrap', '文字环绕']];
  const buttons = new Map(labels.map(([id, label]) => { const el = button(label, id); menu.append(el); return [id, el]; }));
  const wrapMenu = document.createElement('div'); wrapMenu.className = 'office-image-wrap-menu'; wrapMenu.dataset.officeImageWrapMenu = '';
  wrapMenu.setAttribute('role', 'menu'); wrapMenu.setAttribute('aria-label', '文字环绕'); wrapMenu.hidden = true;
  wrapMenu.id = `image-wrap-${globalThis.crypto.randomUUID()}`;
  buttons.get('wrap').setAttribute('aria-haspopup', 'menu'); buttons.get('wrap').setAttribute('aria-controls', wrapMenu.id);
  buttons.get('wrap').setAttribute('aria-expanded', 'false');
  for (const [id, label] of WRAPS) {
    const item = button(label); item.dataset.imageWrap = id; item.onclick = () => run(target => setImageWrap(target.editor, target.snapshot, id), '已设置图片文字环绕，可撤销');
    wrapMenu.append(item);
  }
  menu.append(wrapMenu); document.body.append(menu);

  function createDialog(attribute, title) {
    const dialog = document.createElement('dialog'); dialog.className = 'office-image-dialog'; dialog.setAttribute(attribute, '');
    dialog.setAttribute('aria-label', title);
    const heading = document.createElement('h2'); heading.textContent = title;
    const close = document.createElement('button'); close.type = 'button'; close.className = 'office-image-dialog-close'; close.textContent = '关闭';
    close.setAttribute('aria-label', `关闭${title}`); close.onclick = () => closeDialog(dialog);
    dialog.append(heading, close); document.body.append(dialog);
    dialog.addEventListener('cancel', event => { event.preventDefault(); closeDialog(dialog); });
    return dialog;
  }
  const preview = createDialog('data-office-image-preview', '图片预览');
  const previewImage = document.createElement('img'); previewImage.className = 'office-image-preview-picture'; preview.append(previewImage);
  const previewInfo = document.createElement('p'); previewInfo.className = 'office-image-caption'; preview.append(previewInfo);
  const crop = createDialog('data-office-image-crop', '裁剪图片');
  const cropImageEl = document.createElement('img'); cropImageEl.className = 'office-image-crop-picture'; crop.append(cropImageEl);
  const cropHint = document.createElement('p'); cropHint.className = 'office-image-caption'; cropHint.textContent = '按原图边缘裁去百分比。保留原图，可重置并撤销。'; crop.append(cropHint);
  const cropFields = document.createElement('div'); cropFields.className = 'office-image-crop-fields';
  for (const [name, label] of [['top', '上'], ['right', '右'], ['bottom', '下'], ['left', '左']]) {
    const wrapper = document.createElement('label'); wrapper.textContent = `${label}裁剪 (%)`;
    const input = document.createElement('input'); input.name = name; input.type = 'number'; input.min = '0'; input.max = '99.999'; input.step = '0.1';
    input.oninput = updateCropPreview; wrapper.append(input); cropFields.append(wrapper);
  }
  crop.append(cropFields);
  const cropError = document.createElement('p'); cropError.className = 'office-image-crop-error'; cropError.setAttribute('role', 'alert'); crop.append(cropError);
  const cropButtons = document.createElement('div'); cropButtons.className = 'office-image-dialog-buttons';
  const apply = button('应用裁剪'); apply.removeAttribute('role'); apply.dataset.imageCropApply = '';
  const reset = button('重置裁剪'); reset.removeAttribute('role'); reset.dataset.imageCropReset = '';
  const cancel = button('取消'); cancel.removeAttribute('role'); cancel.onclick = () => closeDialog(crop);
  cropButtons.append(apply, reset, cancel); crop.append(cropButtons);
  apply.onclick = () => runCrop(false); reset.onclick = () => runCrop(true);

  function showDialog(dialog) {
    if (dialog.open) return;
    if (typeof dialog.showModal === 'function') dialog.showModal(); else dialog.setAttribute('open', '');
  }
  function closeDialog(dialog) {
    if (dialog.open && typeof dialog.close === 'function') dialog.close(); else dialog.removeAttribute('open');
    if (dialog === crop) cropContext = null;
    if (dialog === preview) { previewContext = null; previewImage.removeAttribute('src'); }
  }
  let wrapOpenTimer = null, wrapCloseTimer = null;
  function clearWrapTimers() { window.clearTimeout(wrapOpenTimer); window.clearTimeout(wrapCloseTimer); wrapOpenTimer = null; wrapCloseTimer = null; }
  function closeWrap() { clearWrapTimers(); wrapMenu.hidden = true; buttons.get('wrap').setAttribute('aria-expanded', 'false'); }
  function hideMenu() { menu.hidden = true; closeWrap(); context = null; }
  function dismiss() { hideMenu(); closeDialog(crop); closeDialog(preview); }
  function current(target) {
    if (destroyed || !target || target.epoch !== activationEpoch || getEditor?.() !== target.editor) throw new Error('当前文档已经切换，请重新选择图片');
    if (isBusy()) throw new Error('文档正忙，请稍后重试');
    verifyImageSnapshot(target.editor, target.snapshot); return target;
  }
  function actionContext(target) { return { ...target, host, getEditor: () => destroyed || target.epoch !== activationEpoch ? null : getEditor?.(), isBusy: () => destroyed || isBusy() }; }
  async function run(operation, message) {
    if (actionBusy) return;
    const target = context;
    try {
      current(target); hideMenu(); actionBusy = true;
      await operation(target);
      if (!destroyed && getEditor?.() === target.editor) notify(message);
    } catch (error) { hideMenu(); notify(error.message, true); }
    finally { actionBusy = false; }
  }
  function openCrop(target) {
    if (onCrop) return onCrop({ editor: target.editor, snapshot: target.snapshot });
    cropContext = target; cropError.textContent = '';
    cropImageEl.src = imageClipboardPayload(target.editor, target.snapshot).dataUrl; cropImageEl.alt = target.snapshot.alt || '待裁剪图片';
    for (const input of cropFields.querySelectorAll('input')) input.value = String(target.snapshot.crop?.[input.name] ?? 0);
    updateCropPreview(); showDialog(crop);
  }
  function updateCropPreview() {
    const values = Object.fromEntries([...cropFields.querySelectorAll('input')].map(input => [input.name, Number(input.value)]));
    if (Object.values(values).every(value => Number.isFinite(value) && value >= 0 && value < 100)) cropImageEl.style.clipPath = `inset(${values.top}% ${values.right}% ${values.bottom}% ${values.left}%)`;
  }
  function runCrop(resetting) {
    const target = cropContext;
    try {
      current(target);
      if (resetting) resetImageCrop(target.editor, target.snapshot);
      else cropImage(target.editor, target.snapshot, Object.fromEntries([...cropFields.querySelectorAll('input')].map(input => [input.name, Number(input.value)])));
      closeDialog(crop); notify(resetting ? '已重置裁剪，可撤销' : '已裁剪图片，可重置并撤销');
    } catch (error) { cropError.textContent = error.message; notify(error.message, true); }
  }
  buttons.get('crop').onclick = () => run(openCrop, '已打开图片裁剪');
  buttons.get('preview').onclick = () => run(target => {
    const payload = imageClipboardPayload(target.editor, target.snapshot); previewContext = target;
    previewImage.src = payload.dataUrl; previewImage.alt = payload.alt || '图片预览';
    previewImage.style.transform = `rotate(${target.snapshot.node.attrs.transformData?.rotation ?? 0}deg)`;
    previewImage.style.clipPath = target.snapshot.node.attrs.clipPath ?? '';
    previewInfo.textContent = `${Math.round(payload.width)} × ${Math.round(payload.height)} 像素${payload.alt ? ` · ${payload.alt}` : ''}`;
    showDialog(preview);
  }, '已打开图片预览');
  buttons.get('rotate').onclick = () => run(target => rotateImage(target.editor, target.snapshot, 90), '图片已顺时针旋转 90°，可撤销');
  buttons.get('delete').onclick = () => run(target => deleteImage(target.editor, target.snapshot), '已删除图片，可撤销');
  buttons.get('copy').onclick = () => run(target => copyImage(actionContext(target)), '已复制图片');
  buttons.get('cut').onclick = () => run(target => cutImage(actionContext(target)), '已剪切图片，可撤销');
  function openWrap(focus = false) {
    try {
      current(context); clearWrapTimers(); wrapMenu.hidden = false;
      buttons.get('wrap').setAttribute('aria-expanded', 'true'); positionMenu();
      if (focus) wrapMenu.querySelector('button:not(:disabled)')?.focus();
    }
    catch (error) { dismiss(); notify(error.message, true); }
  }
  buttons.get('wrap').onclick = () => { if (wrapMenu.hidden) openWrap(); else closeWrap(); };
  const cancelWrapClose = () => { window.clearTimeout(wrapCloseTimer); wrapCloseTimer = null; };
  function scheduleWrapClose(event) {
    if (event.relatedTarget && (wrapMenu.contains(event.relatedTarget) || buttons.get('wrap').contains(event.relatedTarget))) { cancelWrapClose(); return; }
    window.clearTimeout(wrapOpenTimer); wrapOpenTimer = null; cancelWrapClose();
    wrapCloseTimer = window.setTimeout(closeWrap, 180);
  }
  buttons.get('wrap').addEventListener('pointerenter', () => {
    clearWrapTimers();
    if (wrapMenu.hidden && !menu.hidden) wrapOpenTimer = window.setTimeout(() => openWrap(), 200);
  });
  buttons.get('wrap').addEventListener('pointerleave', scheduleWrapClose);
  wrapMenu.addEventListener('pointerenter', cancelWrapClose);
  wrapMenu.addEventListener('pointerleave', scheduleWrapClose);
  menu.addEventListener('pointerleave', scheduleWrapClose);
  for (const [id, item] of buttons) if (id !== 'wrap') item.addEventListener('pointerenter', scheduleWrapClose);
  let point = { x: 0, y: 0 };
  function positionMenu() {
    if (menu.hidden) return;
    const box = menu.getBoundingClientRect(), width = box.width || 246, height = box.height || 292;
    const left = Math.max(8, Math.min(point.x, window.innerWidth - width - 8));
    let top = Math.max(8, Math.min(point.y, window.innerHeight - height - 8));
    if (!wrapMenu.hidden) {
      const wrapBox = wrapMenu.getBoundingClientRect(), wrapWidth = wrapBox.width || 236;
      const wrapHeight = Math.min(wrapBox.height || 260, window.innerHeight - 16);
      // Keep the two menu bottoms aligned, including near the viewport top.
      if (top + height - wrapHeight < 8) top = Math.min(window.innerHeight - height - 8, 8 + wrapHeight - height);
      const right = left + width;
      const wrapLeft = right + wrapWidth <= window.innerWidth - 8 ? right : Math.max(8, left - wrapWidth);
      wrapMenu.style.left = `${wrapLeft}px`; wrapMenu.style.top = `${Math.max(8, top + height - wrapHeight)}px`;
      wrapMenu.dataset.side = wrapLeft >= right ? 'right' : 'left';
    }
    menu.style.left = `${left}px`; menu.style.top = `${top}px`;
  }
  function contextMenu(event) {
    // Native editor UI can intercept at document capture before events reach
    // the painted host. Own image events at window capture, but only within
    // this adapter's document area; all unrelated context menus keep their path.
    if (!event.target?.nodeType || !container.contains(event.target)) return;
    if (destroyed || !event.target?.closest?.(IMAGE_SELECTOR)) { hideMenu(); return; }
    event.preventDefault(); event.stopImmediatePropagation(); dismiss();
    if (isBusy() || actionBusy) return;
    try {
      const editor = getEditor?.(); bindEditor(editor);
      const id = exactPaintedImage(editor, event.target, container); if (!id) return;
      const snapshot = selectImage(editor, id); context = { editor, snapshot, epoch: activationEpoch };
      for (const id of ['copy', 'cut']) { buttons.get(id).disabled = typeof host?.writeImageClipboard !== 'function'; buttons.get(id).title = buttons.get(id).disabled ? '当前环境未提供系统图片剪贴板' : ''; }
      point = { x: event.clientX, y: event.clientY }; menu.hidden = false; positionMenu(); buttons.get('crop').focus({ preventScroll: true });
    } catch (error) { dismiss(); notify(error.message, true); }
  }
  function onEditorChange() {
    const target = context ?? cropContext ?? previewContext;
    if (target && (target.editor !== getEditor?.() || target.editor.state?.doc !== target.snapshot.doc || target.editor.isDestroyed)) dismiss();
    else if (target) { try { current(target); } catch { dismiss(); } }
  }
  function bindEditor(editor) {
    if (activeEditor === editor) return;
    for (const event of EVENTS) activeEditor?.off?.(event, onEditorChange);
    activeEditor = editor;
    for (const event of EVENTS) activeEditor?.on?.(event, onEditorChange);
  }
  function outside(event) { if (!menu.contains(event.target) && !crop.contains(event.target) && !preview.contains(event.target)) hideMenu(); }
  function onScroll(event) {
    // Native selection/IME anchoring can scroll the document after right click,
    // especially after focus leaves table controls. Keep the exact captured
    // target and reclamp the fixed menu instead of immediately dismissing it.
    if (!event.target?.nodeType || !menu.contains(event.target)) positionMenu();
  }
  function keydown(event) {
    if (event.isComposing) return;
    if (!menu.hidden && event.key === 'ArrowRight' && document.activeElement === buttons.get('wrap')) { event.preventDefault(); openWrap(true); return; }
    if (!menu.hidden && event.key === 'ArrowLeft' && !wrapMenu.hidden) { event.preventDefault(); closeWrap(); buttons.get('wrap').focus(); return; }
    if (event.key === 'Escape' && (!menu.hidden || crop.open || preview.open)) {
      event.preventDefault();
      if (!menu.hidden && !wrapMenu.hidden) { closeWrap(); buttons.get('wrap').focus(); } else dismiss();
      return;
    }
    if (menu.hidden || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const items = [...menu.querySelectorAll('button')].filter(item => !item.disabled && (wrapMenu.hidden ? !wrapMenu.contains(item) : true));
    const index = items.indexOf(document.activeElement), direction = event.key === 'ArrowUp' ? -1 : 1;
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (index + direction + items.length) % items.length;
    event.preventDefault(); items[next]?.focus();
  }
  window.addEventListener('contextmenu', contextMenu, true);
  menu.addEventListener('pointerdown', event => event.stopPropagation());
  document.addEventListener('pointerdown', outside, true); document.addEventListener('keydown', keydown, true);
  window.addEventListener('resize', positionMenu); window.addEventListener('scroll', onScroll, true);
  bindEditor(getEditor?.());
  return {
    setEditor(editor) { if (!destroyed) { activationEpoch++; dismiss(); bindEditor(editor); } },
    destroy() {
      if (destroyed) return; destroyed = true; dismiss(); bindEditor(null);
      window.removeEventListener('contextmenu', contextMenu, true);
      document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', keydown, true);
      window.removeEventListener('resize', positionMenu); window.removeEventListener('scroll', onScroll, true);
      menu.remove(); crop.remove(); preview.remove();
    },
  };
}
