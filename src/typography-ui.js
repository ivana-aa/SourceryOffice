// Native toolbar keys stay in points. Chinese names are presentation labels only.
const CHINESE_SIZES = [['初号', 42], ['小初', 36], ['一号', 26], ['小一', 24], ['二号', 22], ['小二', 18], ['三号', 16], ['小三', 15], ['四号', 14], ['小四', 12], ['五号', 10.5], ['小五', 9], ['六号', 7.5], ['小六', 6.5], ['七号', 5.5], ['八号', 5]];
const SIZE_NAMES = new Map(CHINESE_SIZES.map(([name, points]) => [points, name]));
const EVENTS = ['selectionUpdate', 'transaction', 'focus', 'fontsChanged'];
const SIZE_INPUT = '[data-item="btn-fontSize"] input,#inlineTextInput-fontSize,.button-text-input--font-size';
const FONT_INPUT = '[data-item="btn-fontFamily"] input,.sd-font-combobox__input';

function selectedRawFontSize(editor) {
  const state = editor?.state, selection = state?.selection;
  if (!selection || selection.node) return null;
  if (selection.empty) {
    const marks = state.storedMarks ?? selection.$from.marks();
    return marks.find(mark => mark.type.name === 'textStyle')?.attrs.fontSize ?? null;
  }
  const values = new Set(); let inherited = false;
  state.doc.nodesBetween(selection.from, selection.to, node => {
    if (!node.isText) return;
    const value = node.marks.find(mark => mark.type.name === 'textStyle')?.attrs.fontSize;
    if (value == null) inherited = true; else values.add(value);
  });
  return !inherited && values.size === 1 ? [...values][0] : null;
}

export function parseChineseFontSize(value) {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : null;
  const text = String(value ?? '').trim();
  const named = CHINESE_SIZES.find(([name]) => name === text);
  if (named) return named[1];
  const match = /^(\d+(?:\.\d+)?)\s*(?:pt|磅)?$/i.exec(text);
  const points = match ? Number(match[1]) : NaN;
  return Number.isFinite(points) && points > 0 ? points : null;
}

export function formatChineseFontSize(value) {
  const points = parseChineseFontSize(value);
  return points == null ? '' : SIZE_NAMES.get(points) ?? String(points);
}

/** Adapt the pinned SuperToolbar's own item/value contract, never document data.
 * getToolbar normally returns engine.toolbar; editor.toolbar is a fallback.
 * The caller imports typography-ui.css and calls setEditor on activation.
 */
export function attachTypographyUi({ document = globalThis.document, toolbar, getEditor, getToolbar } = {}) {
  if (!toolbar?.ownerDocument) throw new Error('字号界面需要工具栏容器');
  let editor = null, native = null, stopped = false, queued = false;
  const patched = new Map();
  let restoreToolbar = null;
  const imageSelected = () => getEditor?.()?.state?.selection?.node?.type?.name === 'image';
  const noTextContext = () => !getEditor?.() || imageSelected();
  const find = name => native?.getToolbarItemByName?.(name) ?? [...native?.toolbarItems ?? [], ...native?.overflowItems ?? []].find(item => item.name?.value === name);

  function clearItem(item) {
    if (!item) return;
    item.label.value = ''; item.selectedValue.value = '';
  }
  function patchItem(item, kind) {
    if (!item || patched.has(item)) return;
    const activate = item.activate, deactivate = item.deactivate;
    const options = item.nestedOptions.value, valueKey = item.dropdownValueKey.value;
    const state = { activate, deactivate, options, valueKey, kind, raw: item.label.value };
    patched.set(item, state);
    item.activate = function(attrs = {}, mixed = false, ...rest) {
      const result = activate.call(this, attrs, mixed, ...rest);
      if (noTextContext()) clearItem(item);
      else if (kind === 'size' && !mixed) {
        state.raw = attrs.fontSize ?? item.defaultLabel.value;
        const points = parseChineseFontSize(state.raw);
        item.label.value = formatChineseFontSize(state.raw);
        item.selectedValue.value = points != null && item.nestedOptions.value.some(option => option.key === `${points}pt`) ? `${points}pt` : '';
      }
      else if (kind === 'family' && !mixed && attrs.fontFamily) {
        const label = String(attrs.fontFamily).split(',')[0].trim().replace(/^['"]|['"]$/g, '');
        const option = item.nestedOptions.value.find(option => String(option.label).toLowerCase() === label.toLowerCase());
        if (option) item.selectedValue.value = option.key;
      }
      syncControls(); return result;
    };
    item.deactivate = function(...args) {
      const result = deactivate.apply(this, args);
      if (noTextContext()) clearItem(item);
      else if (kind === 'size') { state.raw = item.defaultLabel.value; item.label.value = formatChineseFontSize(state.raw); }
      syncControls(); return result;
    };
    if (kind === 'size') {
      // The upstream dropdown otherwise emits option.label as its argument.
      item.dropdownValueKey.value = 'key';
      const merged = new Map(options.map(option => [option.key, { ...option, label: formatChineseFontSize(option.key) || option.label }]));
      // The pinned editor accepts 8–96 pt when applying a toolbar command.
      // Imported smaller values still display exactly; do not advertise a
      // smaller choice which that command would silently clamp to 8 pt.
      for (const [name, points] of CHINESE_SIZES.filter(([, points]) => points >= 8)) {
        const key = `${points}pt`;
        merged.set(key, { ...merged.get(key), key, label: name, props: { 'data-item': 'btn-fontSize-option', 'data-office-font-size': key } });
      }
      item.nestedOptions.value = [...merged.values()].sort((a, b) => parseFloat(a.key) - parseFloat(b.key));
      item.label.value = formatChineseFontSize(state.raw);
    }
  }
  function syncControls() {
    if (stopped) return;
    const empty = noTextContext(), size = find('fontSize'), family = find('fontFamily');
    if (empty) { clearItem(size); clearItem(family); }
    else {
      const raw = selectedRawFontSize(getEditor?.());
      if (raw != null && size) {
        const points = parseChineseFontSize(raw);
        size.label.value = formatChineseFontSize(raw);
        size.selectedValue.value = size.nestedOptions.value.some(option => option.key === `${points}pt`) ? `${points}pt` : '';
      }
    }
    toolbar.toggleAttribute('data-office-image-selection', imageSelected());
    for (const [selector, item] of [[SIZE_INPUT, size], [FONT_INPUT, family]]) {
      for (const input of toolbar.querySelectorAll(selector)) {
        if (empty || document.activeElement !== input) {
          const value = empty ? '' : String(item?.label?.value ?? input.value);
          if (input.value !== value) input.value = value;
        }
        if (empty) input.placeholder = '';
      }
    }
  }
  function installItems() {
    patchItem(find('fontSize'), 'size'); patchItem(find('fontFamily'), 'family');
    const family = find('fontFamily');
    if (family && !family.nestedOptions.value.some(option => String(option.label).toLowerCase() === 'consolas')) {
      family.nestedOptions.value = [...family.nestedOptions.value, { label: 'Consolas', key: 'Consolas', fontWeight: 400, props: { style: { fontFamily: 'Consolas' }, 'data-item': 'btn-fontFamily-option' } }];
    }
    syncControls();
  }
  function bindNative(next) {
    if (native === next) return;
    restoreToolbar?.(); restoreToolbar = null; native = next;
    if (!native) return;
    const bound = native;
    if (typeof bound.updateToolbarState === 'function') {
      const update = bound.updateToolbarState;
      const wrapped = function(...args) { const result = update.apply(this, args); if (!stopped && native === bound) installItems(); return result; };
      bound.updateToolbarState = wrapped;
      restoreToolbar = () => { if (bound.updateToolbarState === wrapped) bound.updateToolbarState = update; };
    }
  }
  function queueSync() {
    if (queued || stopped) return;
    queued = true;
    queueMicrotask(() => { queued = false; if (!stopped) syncControls(); });
  }
  function refresh() {
    if (stopped) return;
    const next = getEditor?.() ?? null;
    if (editor !== next) {
      for (const event of EVENTS) editor?.off?.(event, refresh);
      editor = next;
      for (const event of EVENTS) editor?.on?.(event, refresh);
    }
    bindNative(getToolbar?.() ?? editor?.toolbar ?? null);
    installItems(); queueSync();
  }
  function submitSize(event) {
    if (event.isComposing || !['Enter', 'Tab'].includes(event.key) || !event.target.matches?.(SIZE_INPUT)) return;
    // Chinese presentation labels cannot pass the upstream numeric parser.
    // Convert the label and retain the native toolbar command and constraints.
    event.preventDefault(); event.stopImmediatePropagation();
    const item = find('fontSize'), points = parseChineseFontSize(event.target.value);
    if (noTextContext() || !item || item.disabled.value || points == null || points < 8 || points > 96) { syncControls(); return; }
    native.emitCommand({ item, argument: `${points}pt` });
    item.activate({ fontSize: `${points}pt` });
    item.expand.value = false;
    event.target.value = formatChineseFontSize(points);
    if (event.key === 'Tab' && event.shiftKey) toolbar.querySelector(FONT_INPUT)?.focus();
    else if (event.key === 'Tab') editor?.focus?.();
  }
  const observer = new document.defaultView.MutationObserver(queueSync);
  observer.observe(toolbar, { subtree: true, childList: true, attributes: true, attributeFilter: ['value'] });
  toolbar.addEventListener('keydown', submitSize, true);
  refresh();
  return { refresh, setEditor: refresh, destroy() {
    if (stopped) return; stopped = true; observer.disconnect(); restoreToolbar?.();
    for (const event of EVENTS) editor?.off?.(event, refresh);
    toolbar.removeEventListener('keydown', submitSize, true);
    for (const [item, state] of patched) {
      item.activate = state.activate; item.deactivate = state.deactivate;
      item.nestedOptions.value = state.options; item.dropdownValueKey.value = state.valueKey;
    }
    patched.clear(); toolbar.removeAttribute('data-office-image-selection');
  } };
}
