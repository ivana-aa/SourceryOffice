// Page-local, nonmodal tool surface. It owns only its DOM and drag lifecycle.
export function createFloatingPanel({ document, id, title, html, dock, onClose = () => {} }) {
  const win = document.defaultView;
  const element = document.createElement('div');
  element.id = id; element.className = 'basic-dialog floating-panel'; element.hidden = true;
  element.setAttribute('role', 'dialog'); element.setAttribute('aria-modal', 'false');
  element.setAttribute('aria-labelledby', `${id}-title`);
  element.innerHTML = `<div class="basic-dialog-title floating-panel-title" data-drag-handle tabindex="0" aria-label="拖动查找与替换面板；方向键移动"><strong id="${id}-title">${title}</strong><div class="floating-panel-controls"><button type="button" data-minimize title="最小化到右侧工具栏" aria-label="最小化查找与替换">−</button><button type="button" data-close aria-label="关闭查找与替换">×</button></div></div><div class="floating-panel-content">${html}</div>`;
  document.body.append(element);
  const handle = element.querySelector('[data-drag-handle]');
  let position = null, drag = null;
  function move(left, top) {
    const width = element.getBoundingClientRect().width || Math.min(440, win.innerWidth - 16);
    const height = element.getBoundingClientRect().height || Math.min(430, win.innerHeight - 16);
    position = { left: Math.max(8, Math.min(left, win.innerWidth - width - 8)), top: Math.max(8, Math.min(top, win.innerHeight - height - 8)) };
    element.style.left = `${position.left}px`; element.style.top = `${position.top}px`;
  }
  function show() {
    element.hidden = false; dock.hidden = true;
    move(position?.left ?? win.innerWidth - 512, position?.top ?? 118);
  }
  function close() { drag = null; element.hidden = true; dock.hidden = true; onClose(); }
  function minimize() { drag = null; element.hidden = true; dock.hidden = false; dock.focus(); }
  const restore = () => { show(); element.querySelector('input,select,button')?.focus(); };
  dock.addEventListener('click', restore);
  element.querySelector('[data-close]').onclick = close;
  element.querySelector('[data-minimize]').onclick = minimize;
  const down = event => {
    if (event.button !== 0 || event.target.closest('button,input,select')) return;
    drag = { x: event.clientX, y: event.clientY, left: position?.left ?? 8, top: position?.top ?? 8, pointerId: event.pointerId };
    handle.setPointerCapture?.(event.pointerId); event.preventDefault();
  };
  const moving = event => { if (drag && (drag.pointerId === undefined || drag.pointerId === event.pointerId)) move(drag.left + event.clientX - drag.x, drag.top + event.clientY - drag.y); };
  const up = () => { drag = null; };
  const resized = () => { if (!element.hidden && position) move(position.left, position.top); };
  const keydown = event => {
    if (event.key === 'Escape') { event.preventDefault(); close(); return; }
    if (event.target !== handle || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    move(position.left + ({ ArrowLeft: -20, ArrowRight: 20 }[event.key] ?? 0), position.top + ({ ArrowUp: -20, ArrowDown: 20 }[event.key] ?? 0));
  };
  handle.addEventListener('pointerdown', down);
  document.addEventListener('pointermove', moving); document.addEventListener('pointerup', up); document.addEventListener('pointercancel', up);
  win.addEventListener('resize', resized); element.addEventListener('keydown', keydown);
  return { element, show, close, minimize, destroy() {
    document.removeEventListener('pointermove', moving); document.removeEventListener('pointerup', up); document.removeEventListener('pointercancel', up);
    win.removeEventListener('resize', resized); dock.removeEventListener('click', restore); element.remove(); dock.hidden = true;
  } };
}
