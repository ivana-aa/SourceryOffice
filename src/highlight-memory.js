import { closeHistory } from '@tiptap/pm/history';
import { isProtected } from './protection-guard.js';

const STORAGE_KEY = 'officelab.highlight.nextColor.v1';
const COLORS = [
  ['#FFFF00', '黄色'], ['#00FF00', '亮绿色'], ['#00FFFF', '青色'], ['#FF00FF', '粉红色'],
  ['#0000FF', '蓝色'], ['#FF0000', '红色'], ['#000080', '深蓝色'], ['#008080', '深青色'],
  ['#008000', '绿色'], ['#800080', '紫色'], ['#800000', '深红色'], ['#808000', '深黄色'],
  ['#808080', '灰色'], ['#C0C0C0', '浅灰色'], ['#000000', '黑色'], ['#FFFFFF', '白色'],
];
const ALLOWED_COLORS = new Set(COLORS.map(([value]) => value));
const EVENTS = ['transaction', 'selectionUpdate', 'update', 'protectionChanged', 'documentModeChange', 'destroy'];
let paletteId = 0;

function writable(editor, composing) {
  if (!editor?.state?.doc || editor.isDestroyed) throw new Error('文档编辑内核未就绪');
  if (composing || editor.view?.composing || editor.presentationEditor?.isComposing) throw new Error('请完成当前输入后再设置高亮');
  if (editor.options?.editable === false || editor.options?.documentMode === 'viewing')
    throw new Error('当前文档只读，无法设置高亮');
  if (isProtected(editor)) throw new Error('文档存在编辑或格式保护，无法设置高亮');
  const { selection, doc } = editor.state;
  if (!['text','all'].includes(selection?.toJSON?.().type)) throw new Error('请先将光标或文字选区置于正文');
  let control = false;
  const isControl = node => ['structuredContent', 'structuredContentBlock'].includes(node.type.name);
  for (const pos of [selection.from, selection.to]) {
    const resolved = doc.resolve(pos);
    for (let depth = resolved.depth; depth > 0; depth--) if (isControl(resolved.node(depth))) control = true;
  }
  if (!selection.empty) doc.nodesBetween(selection.from, selection.to, node => { if (isControl(node)) control = true; });
  if (control) throw new Error('此高亮工具暂不支持内容控件内的修改');
  if (typeof editor.commands?.setHighlight !== 'function') throw new Error('文档内核不支持高亮命令');
}

/** Toolbar color is the next action's preference, never the selection's format.
 * Import highlight-memory.css alongside this adapter in the renderer entry point.
 */
export function attachHighlightMemory({ getEditor, toolbarArea, storage, notify = () => {} }) {
  const document = toolbarArea.ownerDocument, window = document.defaultView;
  if (storage === undefined) { try { storage = window.localStorage; } catch { storage = null; } }
  let preferred = '#FFFF00';
  try {
    const saved = storage?.getItem(STORAGE_KEY);
    if (typeof saved === 'string' && saved.length === 7 && ALLOWED_COLORS.has(saved.toUpperCase())) preferred = saved.toUpperCase();
  } catch { /* Preference storage is optional; formatting stays available. */ }
  let activeEditor, destroyed = false, composing = false, menuOwner = null;
  const mounted = new Map();
  const palette = document.createElement('div');
  palette.className = 'office-highlight-palette';
  palette.dataset.officeHighlightPalette = '';
  palette.id = `office-highlight-palette-${++paletteId}`;
  palette.setAttribute('role', 'group'); palette.setAttribute('aria-label', '选择下次高亮颜色'); palette.hidden = true;
  document.body.append(palette);

  function button(label, action) {
    const el = document.createElement('button'); el.type = 'button';
    el.setAttribute('aria-label', label); el.title = label;
    if (action) el.dataset.officeHighlightAction = action;
    return el;
  }
  function hidePalette({ returnFocus = false } = {}) {
    palette.hidden = true;
    if (menuOwner) {
      menuOwner.setAttribute('aria-expanded', 'false');
      if (returnFocus && menuOwner.isConnected) menuOwner.focus();
    }
    menuOwner = null;
  }
  function positionPalette() {
    if (palette.hidden || !menuOwner) return;
    const anchor = menuOwner.getBoundingClientRect(), width = palette.offsetWidth || 214;
    const height = palette.offsetHeight || 142, viewportWidth = window.innerWidth, viewportHeight = window.innerHeight;
    palette.style.left = `${Math.max(8, Math.min(anchor.right - width, viewportWidth - width - 8))}px`;
    palette.style.top = `${Math.max(8, Math.min(anchor.bottom + 5, viewportHeight - height - 8))}px`;
  }
  function canWrite() { try { writable(activeEditor, composing); return true; } catch { return false; } }
  function refresh() {
    if (destroyed) return;
    const enabled = canWrite(), name = COLORS.find(([value]) => value === preferred)[1];
    for (const { group, main, dropdown } of mounted.values()) {
      group.style.setProperty('--office-highlight-color', preferred);
      main.dataset.color = preferred; main.disabled = !enabled; dropdown.disabled = !enabled;
      main.setAttribute('aria-label', `应用高亮（下次：${name}）`); main.title = `应用高亮（下次：${name}）`;
    }
    for (const el of palette.querySelectorAll('button')) {
      el.disabled = !enabled;
      if (el.dataset.officeHighlightColor) el.setAttribute('aria-pressed', String(el.dataset.officeHighlightColor === preferred));
    }
    if (!enabled) hidePalette();
  }
  function bindEditor(editor) {
    if (activeEditor !== editor) {
      for (const event of EVENTS) activeEditor?.off?.(event, refresh);
      activeEditor = editor;
      for (const event of EVENTS) activeEditor?.on?.(event, refresh);
      hidePalette();
    }
    refresh();
  }
  function currentEditor() {
    const editor = getEditor?.() ?? activeEditor;
    if (editor !== activeEditor) bindEditor(editor);
    return editor;
  }
  function apply(color, remember = false) {
    try {
      const editor = currentEditor(); writable(editor, composing);
      // Use the native formatting command and native history. Bound each click
      // separately so fast repeated highlighting undoes one selection at a time.
      editor.dispatch(closeHistory(editor.state.tr));
      const success = editor.commands.setHighlight(color);
      editor.dispatch(closeHistory(editor.state.tr));
      if (!success) throw new Error('当前选区无法设置高亮');
      if (remember) {
        preferred = color;
        try { storage?.setItem(STORAGE_KEY, preferred); } catch { /* Retain session preference. */ }
      }
      hidePalette(); refresh();
      editor.presentationEditor?.focus?.();
    } catch (error) { hidePalette(); refresh(); notify(error.message, true); }
  }
  for (const [color, name] of COLORS) {
    const el = button(name); el.dataset.officeHighlightColor = color;
    el.className = 'office-highlight-color'; el.style.backgroundColor = color;
    el.onclick = () => apply(color, true); palette.append(el);
  }
  const clear = button('无高亮（保留下次颜色）', 'clear');
  clear.className = 'office-highlight-clear'; clear.textContent = '无高亮';
  // This matches the public headless toolbar's "none" semantics and explicitly
  // clears inherited highlight as well as directly applied highlight.
  clear.onclick = () => apply('transparent'); palette.append(clear);

  function restore(native, record) {
    record.group.remove(); native.hidden = record.hidden;
    if (record.ariaHidden === null) native.removeAttribute('aria-hidden'); else native.setAttribute('aria-hidden', record.ariaHidden);
  }
  function mount() {
    if (destroyed) return;
    for (const [native, record] of mounted) if (!toolbarArea.contains(native) || !record.group.isConnected) {
      restore(native, record); mounted.delete(native);
    }
    for (const nativeButton of toolbarArea.querySelectorAll('[data-item="btn-highlight"]')) {
      // Dropdown/tooltip trigger wrappers live between the visible button and
      // its item container. Mount outside that whole native trigger subtree:
      // a sibling of only .sd-toolbar-item still bubbles into the native menu.
      const native = nativeButton.closest('.sd-toolbar-item-ctn') ?? nativeButton.closest('.sd-toolbar-item') ?? nativeButton;
      if (mounted.has(native)) continue;
      const group = document.createElement('div'); group.className = 'office-highlight-memory';
      group.dataset.officeHighlight = ''; group.setAttribute('role', 'group'); group.setAttribute('aria-label', '记忆高亮颜色');
      const main = button('应用高亮', 'apply'); main.className = 'office-highlight-main sd-toolbar-button';
      main.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m8 14 6-9 5 4-7 8-4-3Zm0 0-2 4 4 1 2-2M4 21h16"/></svg><span class="office-highlight-swatch" aria-hidden="true"></span>';
      main.onclick = () => apply(preferred);
      const dropdown = button('选择高亮颜色', 'palette'); dropdown.className = 'office-highlight-dropdown';
      dropdown.textContent = '▾'; dropdown.setAttribute('aria-expanded', 'false'); dropdown.setAttribute('aria-controls', palette.id);
      dropdown.onclick = () => {
        currentEditor(); refresh();
        if (!canWrite()) return;
        if (menuOwner === dropdown && !palette.hidden) { hidePalette(); return; }
        hidePalette(); menuOwner = dropdown; dropdown.setAttribute('aria-expanded', 'true');
        palette.hidden = false; positionPalette();
      };
      group.append(main, dropdown);
      // Do not blur the native caret on pointer activation. Keyboard navigation
      // remains available through ordinary buttons and the palette's Tab order.
      group.addEventListener('pointerdown', event => event.stopPropagation());
      group.addEventListener('mousedown', event => { event.preventDefault(); event.stopPropagation(); });
      group.addEventListener('click', event => event.stopPropagation());
      const record = { group, main, dropdown, hidden: native.hidden, ariaHidden: native.getAttribute('aria-hidden') };
      native.before(group); native.hidden = true; native.setAttribute('aria-hidden', 'true'); mounted.set(native, record);
    }
    refresh();
  }
  function onOutside(event) {
    if (!palette.hidden && !palette.contains(event.target) && ![...mounted.values()].some(({ group }) => group.contains(event.target))) hidePalette();
  }
  function onKey(event) {
    if (palette.hidden || event.isComposing) return;
    if (event.key === 'Escape') { event.preventDefault(); hidePalette({ returnFocus: true }); }
    if (event.key === 'ArrowDown' && [...mounted.values()].some(({ dropdown }) => dropdown === event.target)) {
      event.preventDefault(); palette.querySelector('button:not(:disabled)')?.focus();
    }
  }
  function onFocus(event) {
    if (!palette.hidden && !palette.contains(event.target) && event.target !== menuOwner) hidePalette();
  }
  const onCompositionStart = () => { composing = true; refresh(); };
  const onCompositionEnd = () => { composing = false; refresh(); };
  palette.addEventListener('mousedown', event => event.preventDefault());
  document.addEventListener('pointerdown', onOutside, true);
  document.addEventListener('keydown', onKey, true);
  document.addEventListener('focusin', onFocus, true);
  document.addEventListener('compositionstart', onCompositionStart, true);
  document.addEventListener('compositionend', onCompositionEnd, true);
  window.addEventListener('resize', positionPalette);
  window.addEventListener('scroll', positionPalette, true);
  // SuperDoc remounts the toolbar during document changes; own nodes can be
  // reattached without using or patching private reactive toolbar state.
  const observer = new window.MutationObserver(mount);
  observer.observe(toolbarArea, { childList: true, subtree: true });
  bindEditor(getEditor?.()); mount();
  return {
    setEditor(editor) { if (!destroyed) { hidePalette(); bindEditor(editor); mount(); } },
    destroy() {
      if (destroyed) return;
      destroyed = true; observer.disconnect();
      for (const event of EVENTS) activeEditor?.off?.(event, refresh);
      for (const [native, record] of mounted) restore(native, record);
      mounted.clear(); palette.remove();
      document.removeEventListener('pointerdown', onOutside, true);
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('focusin', onFocus, true);
      document.removeEventListener('compositionstart', onCompositionStart, true);
      document.removeEventListener('compositionend', onCompositionEnd, true);
      window.removeEventListener('resize', positionPalette);
      window.removeEventListener('scroll', positionPalette, true);
    },
  };
}
