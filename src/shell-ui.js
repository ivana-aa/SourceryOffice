/** The menu command callback is shared by desktop and browser entry points.
 * Window capabilities are optional; a browser keeps the same menus. */
export function attachShellUi({ document = globalThis.document, host, onCommand = () => {} } = {}) {
  const menubar = document.querySelector('[data-app-menubar]');
  const controls = document.querySelector('[data-window-controls]');
  if (!menubar) throw new Error('应用菜单容器不存在');
  let active = null, destroyed = false;
  const triggers = [...menubar.querySelectorAll('[aria-controls]')];
  const menus = triggers.map(trigger => document.getElementById(trigger.getAttribute('aria-controls')));
  const items = menu => [...menu.querySelectorAll('[role="menuitem"]')].filter(item => !item.disabled && !item.hidden);
  function close(refocus = false) {
    const old = active;
    menus.forEach(menu => { menu.hidden = true; });
    triggers.forEach(trigger => trigger.setAttribute('aria-expanded', 'false'));
    active = null;
    if (refocus) old?.focus();
  }
  function open(trigger, focus = false) {
    close(); active = trigger;
    const menu = document.getElementById(trigger.getAttribute('aria-controls'));
    menu.hidden = false; trigger.setAttribute('aria-expanded', 'true');
    if (focus) items(menu)[0]?.focus();
  }
  function menuClick(event) {
    const trigger = event.target.closest('[aria-controls]');
    if (trigger && menubar.contains(trigger)) { if (active === trigger) close(); else open(trigger); return; }
    const command = event.target.closest('[data-command]');
    if (!command || command.disabled || !menubar.contains(command)) return;
    close(); onCommand(command.dataset.command);
  }
  function hover(event) { const trigger = event.target.closest('[aria-controls]'); if (active && trigger && trigger !== active) open(trigger); }
  function outside(event) { if (!menubar.contains(event.target)) close(); }
  function keydown(event) {
    if (event.isComposing) return;
    const focusedTrigger = triggers.find(trigger => trigger === document.activeElement);
    if (event.altKey && ['f', 'e', 'v'].includes(event.key.toLowerCase())) {
      event.preventDefault(); open(triggers[['f', 'e', 'v'].indexOf(event.key.toLowerCase())], true); return;
    }
    if (event.key === 'Escape' && active) { event.preventDefault(); close(true); return; }
    if (!active && !focusedTrigger) return;
    if (['ArrowLeft', 'ArrowRight'].includes(event.key)) {
      event.preventDefault();
      const index = triggers.indexOf(active ?? focusedTrigger), delta = event.key === 'ArrowLeft' ? -1 : 1;
      const next = triggers[(index + delta + triggers.length) % triggers.length];
      if (active) open(next, true); else next.focus(); return;
    }
    if (event.key === 'Tab' && active) { close(); return; }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    if (!active) open(focusedTrigger);
    const menu = document.getElementById(active.getAttribute('aria-controls')), choices = items(menu);
    const index = choices.indexOf(document.activeElement), delta = event.key === 'ArrowUp' ? -1 : 1;
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? choices.length - 1 : (index + delta + choices.length) % choices.length;
    choices[next]?.focus();
  }
  function applyState(state) {
    if (destroyed || !controls) return;
    const maximize = controls.querySelector('[data-window-action="maximize"]');
    const label = state?.maximized ? '还原窗口' : '最大化窗口';
    maximize?.setAttribute('aria-label', label); maximize?.setAttribute('title', label);
    maximize?.querySelector('[data-maximize-icon]')?.setAttribute('d', state?.maximized ? 'M3.5 1.5h7v7M1.5 3.5h7v7h-7z' : 'M1.5 1.5h9v9h-9z');
  }
  function windowClick(event) {
    const action = event.target.closest('[data-window-action]')?.dataset.windowAction;
    if (!['minimize', 'maximize', 'close'].includes(action)) return;
    Promise.resolve(host.windowControl(action)).then(applyState).catch(() => {});
  }
  const desktop = typeof host?.windowControl === 'function';
  if (controls) { controls.hidden = !desktop; controls.addEventListener('click', windowClick); }
  document.documentElement.toggleAttribute('data-office-window-chrome', desktop);
  let unsubscribe;
  if (desktop) {
    unsubscribe = host.onWindowState?.(applyState);
    Promise.resolve(host.getWindowState?.()).then(applyState).catch(() => {});
  }
  menubar.addEventListener('click', menuClick); menubar.addEventListener('pointerover', hover);
  document.addEventListener('pointerdown', outside, true); document.addEventListener('keydown', keydown);
  return { closeMenus: close, destroy() {
    if (destroyed) return; destroyed = true; close(); unsubscribe?.();
    menubar.removeEventListener('click', menuClick); menubar.removeEventListener('pointerover', hover);
    controls?.removeEventListener('click', windowClick);
    document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', keydown);
    document.documentElement.removeAttribute('data-office-window-chrome');
  } };
}
