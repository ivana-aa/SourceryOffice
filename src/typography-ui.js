// Native toolbar keys stay canonical (points / OOXML font families). Chinese names are presentation labels only.
const CHINESE_SIZES = [['初号', 42], ['小初', 36], ['一号', 26], ['小一', 24], ['二号', 22], ['小二', 18], ['三号', 16], ['小三', 15], ['四号', 14], ['小四', 12], ['五号', 10.5], ['小五', 9], ['六号', 7.5], ['小六', 6.5], ['七号', 5.5], ['八号', 5]];
const SIZE_NAMES = new Map(CHINESE_SIZES.map(([name, points]) => [points, name]));
const CHINESE_FONTS = [
  { key: 'SimSun', label: '宋体', aliases: ['SimSun', '宋体'], preview: '"SimSun", "宋体", serif', core: true },
  { key: 'SimHei', label: '黑体', aliases: ['SimHei', '黑体'], preview: '"SimHei", "黑体", sans-serif', core: true },
  { key: 'KaiTi', label: '楷体', aliases: ['KaiTi', '楷体'], preview: '"KaiTi", "楷体", serif', core: true },
  { key: 'FangSong', label: '仿宋', aliases: ['FangSong', '仿宋'], preview: '"FangSong", "仿宋", serif', core: true },
  { key: 'Microsoft YaHei', label: '微软雅黑', aliases: ['Microsoft YaHei', '微软雅黑'], preview: '"Microsoft YaHei", "微软雅黑", sans-serif', core: true },
  { key: 'NSimSun', label: '新宋体', aliases: ['NSimSun', '新宋体'], preview: '"NSimSun", "新宋体", serif', core: false },
  { key: 'DengXian', label: '等线', aliases: ['DengXian', '等线'], preview: '"DengXian", "等线", sans-serif', core: false },
  { key: 'Microsoft YaHei UI', label: '微软雅黑 UI', aliases: ['Microsoft YaHei UI', '微软雅黑 UI'], preview: '"Microsoft YaHei UI", "Microsoft YaHei", sans-serif', core: false },
  { key: 'KaiTi_GB2312', label: '楷体_GB2312', aliases: ['KaiTi_GB2312', '楷体_GB2312'], preview: '"KaiTi_GB2312", "KaiTi", "楷体", serif', core: false },
  { key: 'FangSong_GB2312', label: '仿宋_GB2312', aliases: ['FangSong_GB2312', '仿宋_GB2312'], preview: '"FangSong_GB2312", "FangSong", "仿宋", serif', core: false },
  { key: 'LiSu', label: '隶书', aliases: ['LiSu', '隶书'], preview: '"LiSu", "隶书", serif', core: false },
  { key: 'YouYuan', label: '幼圆', aliases: ['YouYuan', '幼圆'], preview: '"YouYuan", "幼圆", sans-serif', core: false },
  { key: 'STSong', label: '华文宋体', aliases: ['STSong', '华文宋体'], preview: '"STSong", "华文宋体", serif', core: false },
  { key: 'STHeiti', label: '华文黑体', aliases: ['STHeiti', '华文黑体'], preview: '"STHeiti", "华文黑体", sans-serif', core: false },
  { key: 'STKaiti', label: '华文楷体', aliases: ['STKaiti', '华文楷体'], preview: '"STKaiti", "华文楷体", serif', core: false },
  { key: 'STFangsong', label: '华文仿宋', aliases: ['STFangsong', '华文仿宋'], preview: '"STFangsong", "华文仿宋", serif', core: false },
  { key: 'STZhongsong', label: '华文中宋', aliases: ['STZhongsong', '华文中宋'], preview: '"STZhongsong", "华文中宋", serif', core: false },
  { key: 'STXingkai', label: '华文行楷', aliases: ['STXingkai', '华文行楷'], preview: '"STXingkai", "华文行楷", serif', core: false },
  { key: 'STXinwei', label: '华文新魏', aliases: ['STXinwei', '华文新魏'], preview: '"STXinwei", "华文新魏", serif', core: false },
  { key: 'STHupo', label: '华文琥珀', aliases: ['STHupo', '华文琥珀'], preview: '"STHupo", "华文琥珀", sans-serif', core: false },
  { key: 'STCaiyun', label: '华文彩云', aliases: ['STCaiyun', '华文彩云'], preview: '"STCaiyun", "华文彩云", sans-serif', core: false },
  { key: 'STLiti', label: '华文隶书', aliases: ['STLiti', '华文隶书'], preview: '"STLiti", "华文隶书", serif', core: false },
  { key: 'STXihei', label: '华文细黑', aliases: ['STXihei', '华文细黑'], preview: '"STXihei", "华文细黑", sans-serif', core: false },
  { key: 'FZShuTi', label: '方正舒体', aliases: ['FZShuTi', '方正舒体'], preview: '"FZShuTi", "方正舒体", serif', core: false },
  { key: 'FZYaoTi', label: '方正姚体', aliases: ['FZYaoTi', '方正姚体'], preview: '"FZYaoTi", "方正姚体", serif', core: false },
];
const FONT_BY_ALIAS = new Map();
for (const entry of CHINESE_FONTS) {
  for (const alias of entry.aliases) FONT_BY_ALIAS.set(alias.toLowerCase(), entry);
}
const EVENTS = ['selectionUpdate', 'transaction', 'focus', 'fontsChanged'];
const SIZE_INPUT = '[data-item="btn-fontSize"] input,#inlineTextInput-fontSize,.button-text-input--font-size';
const FONT_INPUT = '[data-item="btn-fontFamily"] input,.sd-font-combobox__input';

function primaryFontFamily(value) {
  let result = String(value ?? '').split(',')[0].trim();
  while (result.length >= 2 && ((result.startsWith('"') && result.endsWith('"')) || (result.startsWith("'") && result.endsWith("'")))) {
    result = result.slice(1, -1).trim();
  }
  return result.replace(/\s+/g, ' ');
}

function fontMeta(value) {
  const primary = primaryFontFamily(value);
  return primary ? (FONT_BY_ALIAS.get(primary.toLowerCase()) ?? null) : null;
}

export function formatFontFamilyLabel(value) {
  const primary = primaryFontFamily(value);
  if (!primary) return '';
  return FONT_BY_ALIAS.get(primary.toLowerCase())?.label ?? primary;
}

export function resolveFontFamilyValue(value) {
  const primary = primaryFontFamily(value);
  if (!primary) return '';
  return FONT_BY_ALIAS.get(primary.toLowerCase())?.key ?? primary;
}

function canonicalFontKey(value) {
  const primary = primaryFontFamily(value);
  if (!primary) return '';
  return (FONT_BY_ALIAS.get(primary.toLowerCase())?.key ?? primary).toLowerCase();
}

function buildChineseFontOption(entry, existing) {
  return {
    ...(existing ?? {}),
    label: entry.label,
    key: entry.key,
    fontWeight: existing?.fontWeight ?? 400,
    props: {
      ...(existing?.props ?? {}),
      style: { ...(existing?.props?.style ?? {}), fontFamily: entry.preview },
      'data-item': 'btn-fontFamily-option',
    },
  };
}

export function normalizeFontFamilyOptions(options = []) {
  const normalized = [];
  const indexByKey = new Map();
  for (const option of options ?? []) {
    if (!option) continue;
    const raw = primaryFontFamily(option.label ?? option.key);
    if (!raw) continue;
    const meta = fontMeta(raw) ?? fontMeta(option.key);
    const dedupeKey = (meta?.key ?? raw).toLowerCase();
    const nextOption = meta ? buildChineseFontOption(meta, option) : option;
    if (indexByKey.has(dedupeKey)) {
      if (meta) normalized[indexByKey.get(dedupeKey)] = buildChineseFontOption(meta, normalized[indexByKey.get(dedupeKey)]);
      continue;
    }
    indexByKey.set(dedupeKey, normalized.length);
    normalized.push(nextOption);
  }
  for (const entry of CHINESE_FONTS) {
    if (!entry.core) continue;
    const dedupeKey = entry.key.toLowerCase();
    if (indexByKey.has(dedupeKey)) continue;
    indexByKey.set(dedupeKey, normalized.length);
    normalized.push(buildChineseFontOption(entry));
  }
  if (!indexByKey.has('consolas')) {
    indexByKey.set('consolas', normalized.length);
    normalized.push({ label: 'Consolas', key: 'Consolas', fontWeight: 400, props: { style: { fontFamily: 'Consolas' }, 'data-item': 'btn-fontFamily-option' } });
  }
  return normalized;
}

function findFontOption(options, value) {
  const target = canonicalFontKey(value);
  if (!target) return null;
  return (options ?? []).find(option => canonicalFontKey(option?.key) === target || canonicalFontKey(option?.label) === target) ?? null;
}

export function matchFontFamilyOption(options = [], query = '') {
  const trimmed = primaryFontFamily(query);
  if (!trimmed) return null;
  const exact = findFontOption(options, trimmed);
  if (exact) return exact;
  const lowered = trimmed.toLowerCase();
  for (const option of options ?? []) {
    if (String(option?.label ?? '').trim().toLowerCase().startsWith(lowered)) return option;
    const meta = fontMeta(option?.key) ?? fontMeta(option?.label);
    if (meta?.aliases.some(alias => alias.toLowerCase().startsWith(lowered))) return option;
    if (primaryFontFamily(option?.key).toLowerCase().startsWith(lowered)) return option;
  }
  return null;
}

function sameFontOptions(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i]?.key !== b[i]?.key || a[i]?.label !== b[i]?.label || a[i]?.props?.style?.fontFamily !== b[i]?.props?.style?.fontFamily) return false;
  }
  return true;
}

function selectedRawFontAttr(editor, attr) {
  const state = editor?.state, selection = state?.selection;
  if (!selection || selection.node) return null;
  if (selection.empty) {
    const marks = state.storedMarks ?? selection.$from.marks();
    return marks.find(mark => mark.type.name === 'textStyle')?.attrs?.[attr] ?? null;
  }
  const values = new Set(); let inherited = false;
  state.doc.nodesBetween(selection.from, selection.to, node => {
    if (!node.isText) return;
    const value = node.marks.find(mark => mark.type.name === 'textStyle')?.attrs?.[attr];
    if (value == null) inherited = true; else values.add(value);
  });
  return !inherited && values.size === 1 ? [...values][0] : null;
}

function selectedRawFontSize(editor) {
  return selectedRawFontAttr(editor, 'fontSize');
}

function selectedRawFontFamily(editor) {
  return selectedRawFontAttr(editor, 'fontFamily');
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
  function applyFamilyDisplay(item, rawFamily) {
    const display = formatFontFamilyLabel(rawFamily);
    item.label.value = display;
    const option = findFontOption(item.nestedOptions.value, rawFamily);
    item.selectedValue.value = option ? option.key : '';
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
        state.raw = attrs.fontFamily;
        applyFamilyDisplay(item, attrs.fontFamily);
      }
      syncControls(); return result;
    };
    item.deactivate = function(...args) {
      const result = deactivate.apply(this, args);
      if (noTextContext()) clearItem(item);
      else if (kind === 'size') { state.raw = item.defaultLabel.value; item.label.value = formatChineseFontSize(state.raw); }
      else if (kind === 'family') { state.raw = item.defaultLabel.value; applyFamilyDisplay(item, state.raw); }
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
    if (kind === 'family') {
      const nextOptions = normalizeFontFamilyOptions(item.nestedOptions.value);
      if (!sameFontOptions(item.nestedOptions.value, nextOptions)) item.nestedOptions.value = nextOptions;
      if (state.raw) applyFamilyDisplay(item, state.raw);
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
      const rawFamily = selectedRawFontFamily(getEditor?.());
      if (rawFamily != null && family) {
        applyFamilyDisplay(family, rawFamily);
      } else if (family?.label?.value) {
        const formatted = formatFontFamilyLabel(family.label.value);
        if (formatted && family.label.value !== formatted) applyFamilyDisplay(family, family.label.value);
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
    if (family) {
      const nextOptions = normalizeFontFamilyOptions(family.nestedOptions.value);
      if (!sameFontOptions(family.nestedOptions.value, nextOptions)) family.nestedOptions.value = nextOptions;
    }
    syncControls();
  }
  function bindNative(next) {
    if (native === next) return;
    restoreToolbar?.(); restoreToolbar = null; native = next;
    if (!native) return;
    const bound = native;
    const cleanups = [];
    if (typeof bound.updateToolbarState === 'function') {
      const update = bound.updateToolbarState;
      const wrapped = function(...args) { const result = update.apply(this, args); if (!stopped && native === bound) installItems(); return result; };
      bound.updateToolbarState = wrapped;
      cleanups.push(() => { if (bound.updateToolbarState === wrapped) bound.updateToolbarState = update; });
    }
    if (typeof bound.emitCommand === 'function') {
      const emit = bound.emitCommand;
      const wrappedEmit = function(payload, ...rest) {
        if (!stopped && native === bound && payload?.item?.name?.value === 'fontFamily' && typeof payload.argument === 'string') {
          const resolved = resolveFontFamilyValue(payload.option?.key || payload.argument);
          if (resolved && resolved !== payload.argument) {
            return emit.call(this, { ...payload, argument: resolved }, ...rest);
          }
        }
        return emit.call(this, payload, ...rest);
      };
      bound.emitCommand = wrappedEmit;
      cleanups.push(() => { if (bound.emitCommand === wrappedEmit) bound.emitCommand = emit; });
    }
    restoreToolbar = () => { for (const cleanup of cleanups) cleanup(); };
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
  function submitFont(event) {
    if (event.isComposing || event.keyCode === 229 || !['Enter', 'Tab'].includes(event.key) || !event.target.matches?.(FONT_INPUT)) return;
    if (event.target.getAttribute('aria-activedescendant')) return;
    const item = find('fontFamily');
    if (noTextContext() || !item || item.disabled.value) return;
    const option = matchFontFamilyOption(item.nestedOptions.value, event.target.value);
    if (!option) return;
    event.preventDefault(); event.stopImmediatePropagation();
    const canonical = resolveFontFamilyValue(option.key || option.label);
    native.emitCommand({ item, argument: canonical, option });
    item.activate({ fontFamily: canonical });
    item.expand.value = false;
    event.target.value = formatFontFamilyLabel(canonical);
    event.target.blur();
    if (event.key === 'Tab' && !event.shiftKey) toolbar.querySelector(SIZE_INPUT)?.focus();
    else if (event.key === 'Enter') editor?.focus?.();
  }
  const observer = new document.defaultView.MutationObserver(queueSync);
  observer.observe(toolbar, { subtree: true, childList: true, attributes: true, attributeFilter: ['value'] });
  toolbar.addEventListener('keydown', submitSize, true);
  toolbar.addEventListener('keydown', submitFont, true);
  refresh();
  return { refresh, setEditor: refresh, destroy() {
    if (stopped) return; stopped = true; observer.disconnect(); restoreToolbar?.();
    for (const event of EVENTS) editor?.off?.(event, refresh);
    toolbar.removeEventListener('keydown', submitSize, true);
    toolbar.removeEventListener('keydown', submitFont, true);
    for (const [item, state] of patched) {
      item.activate = state.activate; item.deactivate = state.deactivate;
      item.nestedOptions.value = state.options; item.dropdownValueKey.value = state.valueKey;
    }
    patched.clear(); toolbar.removeAttribute('data-office-image-selection');
  } };
}
