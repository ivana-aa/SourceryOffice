import { closeHistory } from '@tiptap/pm/history';
import { helpers } from 'superdoc/super-editor';
import { describeParagraphFormat, paragraphProperties } from './format-adapter.js';
import { captureEditingScope, findMatches, prepareTextReplacement } from './basic-editing.js';
import { isProtected } from './protection-guard.js';

const issued = new WeakMap();
const plain = value => value && Object.getPrototypeOf(value) === Object.prototype;
const controls = new Set(['structuredContent', 'structuredContentBlock']);
const character = ['fontFamily', 'cjkFont', 'latinFont', 'fontSize', 'bold', 'italic', 'underline', 'color'];
const textStyleFields = ['fontFamily', 'cjkFont', 'latinFont', 'fontSize', 'color'];
const bounds = { fontSize: [6, 96], lineSpacing: [0.5, 4], spaceBefore: [0, 144], spaceAfter: [0, 144], firstLineChars: [0, 10] };
const formatKeys = new Set([...character, 'alignment', ...Object.keys(bounds)]);
function object(value, keys, message, empty = true) {
  if (!plain(value) || !empty && !Object.keys(value).length || Object.keys(value).some(key => !keys.includes(key))) throw new Error(message);
}
function integer(value, min, max, message) {
  if (!Number.isInteger(value) || value < min || value > max) throw new Error(message);
}
function stateOf(editor) {
  if (!editor?.state?.doc || editor.isDestroyed) throw new Error('文档内核尚未准备好');
  return editor.state;
}
function writable(editor, ranges) {
  const state = stateOf(editor);
  if (editor.view?.composing || editor.presentationEditor?.isComposing) throw new Error('请先完成当前输入');
  if (typeof editor.dispatch !== 'function' || editor.options?.editable === false || editor.options?.documentMode === 'viewing' ||
      editor.options?.isHeaderOrFooter || editor.options?.headerFooterType || editor.options?.isChildEditor || editor.options?.parentEditor) throw new Error('当前文档不可编辑');
  if (isProtected(editor)) throw new Error('文档存在编辑或格式保护，已拒绝修改');
  for (const { from, to } of ranges) {
    for (const pos of [from, to]) {
      const resolved = state.doc.resolve(pos);
      for (let depth = resolved.depth; depth > 0; depth--) if (controls.has(resolved.node(depth).type.name)) throw new Error('内容控件暂不支持批量修改');
    }
    state.doc.nodesBetween(from, to, node => { if (controls.has(node.type.name) || node.attrs?.cellSdt) throw new Error('内容控件暂不支持批量修改'); });
  }
}
function inventory(doc) {
  const paragraphs = [], tables = [];
  function walk(parent, from, depth, ancestors) {
    parent.forEach((node, offset) => {
      const pos = from + offset, name = node.type.name;
      if (name === 'paragraph') paragraphs.push({ node, pos, depth, ancestors });
      if (name === 'table') tables.push({ node, pos, depth, ancestors });
      if (!node.isLeaf) walk(node, pos + 1, depth + 1, name === 'table' ? [...ancestors, `t-${pos}`] : ancestors);
    });
  }
  walk(doc, 0, 0, []); return { paragraphs, tables };
}
function shape(table) {
  let nested = 0, merged = false, control = false, maxColumns = 0, minColumns = Infinity;
  table.descendants(node => { if (node.type.name === 'table') nested++; if (controls.has(node.type.name) || node.attrs?.cellSdt) control = true; });
  table.forEach(row => {
    let columns = 0; row.forEach(cell => { columns += cell.attrs.colspan ?? 1; if ((cell.attrs.colspan ?? 1) > 1 || (cell.attrs.rowspan ?? 1) > 1) merged = true; });
    minColumns = Math.min(minColumns, columns); maxColumns = Math.max(maxColumns, columns);
  });
  const structural = nested > 0 || table.childCount < 2 || maxColumns < 2 || table.attrs.tableProperties?.description === 'SourceryOffice:fillable-fields:v1';
  return { rows: table.childCount, columns: maxColumns, minColumns: Number.isFinite(minColumns) ? minColumns : 0, nestedTables: nested,
    mergedCells: merged, hasContentControl: control, classification: structural ? 'structural-frame' : 'data',
    threeLineSupported: !structural && !control && !merged && minColumns === maxColumns };
}
function flags(node) {
  const result = { hasImage: false, hasEquation: false, hasField: false };
  node.descendants(child => {
    const name = child.type.name;
    if (/image|drawing|shape/i.test(name)) result.hasImage = true;
    if (/equation|math/i.test(name)) result.hasEquation = true;
    if (/field/i.test(name)) result.hasField = true;
  }); return result;
}
function literalColor(value) {
  if (plain(value)) {
    // A theme token can override its fallback RGB value. Keep it unresolved
    // here so an explicit RGB request cannot be discarded as a false no-op.
    if (Object.keys(value).some(key => /^(?:w:)?theme(?:Color|Tint|Shade)$/.test(key))) return undefined;
    value = value.val ?? value['w:val'];
  }
  return typeof value === 'string' && /^#?[0-9a-f]{6}$/i.test(value) ? `#${value.replace(/^#/, '').toUpperCase()}` : undefined;
}
function nativeFormat(editor, item) {
  const described = describeParagraphFormat(editor, item.node, item.pos).format;
  const props = paragraphProperties(editor, item.node);
  let firstText, nativeFonts; item.node.descendants((node, offset) => {
    if (node.type.name === 'run' && nativeFonts === undefined && node.attrs.runProperties?.fontFamily) nativeFonts = node.attrs.runProperties.fontFamily;
    if (node.isText && firstText === undefined) firstText = item.pos + offset + 2;
  });
  const resolved = helpers.getFormattingStateAtPos(editor.state, firstText ?? item.pos + 1, editor).resolvedRunProperties ?? {};
  // The native inspector selects an effective font for the character under the
  // caret. Imported mixed-script runs retain their distinct OOXML slots on the
  // run itself, even when that inspector reports the CJK font for ASCII too.
  const fonts = nativeFonts ?? props.runProperties?.fontFamily ?? resolved.fontFamily;
  const expand = family => typeof family === 'string' ? { ascii: family, hAnsi: family, eastAsia: family, cs: family } : family ?? {};
  const slots = expand(fonts), mixed = new Set();
  item.node.descendants(node => {
    if (node.type.name !== 'run') return;
    const runSlots = expand(node.attrs.runProperties?.fontFamily ?? props.runProperties?.fontFamily ?? resolved.fontFamily);
    for (const slot of ['ascii', 'hAnsi', 'eastAsia', 'cs']) if (runSlots[slot] !== slots[slot]) mixed.add(slot);
  });
  const uniformSlots = Object.fromEntries(Object.entries(slots).filter(([slot]) => !mixed.has(slot)));
  const colors = [];
  item.node.descendants((node, offset) => {
    if (node.isText) colors.push(literalColor(helpers.getFormattingStateAtPos(editor.state, item.pos + offset + 2, editor).resolvedRunProperties?.color));
  });
  if (!colors.length) colors.push(literalColor(resolved.color));
  const mixedColor = colors.some(color => color !== colors[0]);
  return { ...described, ...(slots.eastAsia ? { cjkFont: slots.eastAsia } : {}), ...(slots.ascii ?? slots.hAnsi ? { latinFont: slots.ascii ?? slots.hAnsi } : {}),
    ...(!mixedColor && colors[0] ? { color: colors[0] } : {}),
    ...(mixed.has('eastAsia') ? { cjkFont: undefined } : {}), ...(mixed.has('ascii') || mixed.has('hAnsi') ? { latinFont: undefined } : {}),
    ...(props.indent?.firstLineChars != null ? { firstLineChars: Number(props.indent.firstLineChars) / 100 } : {}),
    native: { fontSlots: uniformSlots, paragraphFontSlots: props.runProperties?.fontFamily ?? {}, runFontSlots: nativeFonts ?? {},
      ...(mixed.size ? { mixedFontSlots: [...mixed] } : {}),
      ...(mixedColor ? { mixedColor: true } : {}),
      ...(props.runProperties?.fontFamily && nativeFonts && JSON.stringify(props.runProperties.fontFamily) !== JSON.stringify(nativeFonts) ? { fontSlotConflict: true } : {}),
      ...(props.indent ? { indent: props.indent } : {}), ...(props.spacing ? { spacing: props.spacing } : {}) } };
}

/** Stable positions refer to this exact document snapshot. Text continuation
 * never substitutes an outer table's truncated text for its leaf paragraphs. */
export function captureDocumentItems(editor, args = {}) {
  object(args, ['kind', 'start', 'count', 'find', 'offset', 'limit'], '读取参数无效');
  const { kind = 'paragraphs', start = 0, count = 20, offset = 0, limit = 1800, find } = args;
  if (!['paragraphs', 'tables'].includes(kind)) throw new Error('读取类型无效');
  integer(start, 0, 1000000, '读取起点无效'); integer(count, 1, 30, '每次读取 1～30 项');
  integer(offset, 0, 10000000, '文字偏移无效'); integer(limit, 1, 4000, '每项文字限制为 1～4000 字符');
  if (find !== undefined && (typeof find !== 'string' || find.length > 200)) throw new Error('查找条件无效');
  const all = inventory(stateOf(editor).doc), source = all[kind], matching = find ? source.filter(item => item.node.textContent.includes(find)) : source;
  const items = []; let textBudget = 18000, jsonBudget = 48000;
  for (const item of matching.slice(start, start + count)) {
    const text = item.node.textContent, fragment = text.slice(offset, offset + Math.min(limit, textBudget));
    if (!textBudget && text.length > offset) break;
    const nextOffset = offset + fragment.length < text.length ? offset + fragment.length : null;
    const result = { id: `${kind === 'paragraphs' ? 'p' : 't'}-${item.pos}`, index: source.indexOf(item), position: item.pos, text: fragment,
      textLength: text.length, offset, nextOffset, truncated: nextOffset !== null, ancestorTableIds: item.ancestors, depth: item.depth, ...flags(item.node),
      ...(kind === 'paragraphs' ? { styleId: item.node.attrs.paragraphProperties?.styleId ?? '', format: nativeFormat(editor, item) } : { shape: shape(item.node) }) };
    const size = JSON.stringify(result).length;
    if (items.length && size > jsonBudget) break;
    items.push(result); textBudget -= fragment.length; jsonBudget -= size;
  }
  return { kind, items, total: matching.length, totalParagraphs: all.paragraphs.length, totalTables: all.tables.length, start,
    nextStart: start + items.length < matching.length ? start + items.length : null };
}

/** Local format-library classification needs the complete document, not the
 * paginated, size-limited projection exposed to document-reading tools. */
export function captureParagraphFormats(editor) {
  return inventory(stateOf(editor).doc).paragraphs.map(item => ({
    id: `p-${item.pos}`,
    position: item.pos,
    text: item.node.textContent,
    ancestorTableIds: item.ancestors,
    styleId: item.node.attrs.paragraphProperties?.styleId ?? '',
    format: nativeFormat(editor, item),
  }));
}
function validateFormat(value) {
  object(value, [...formatKeys], '格式字段无效或不支持', false);
  const format = {};
  for (const [key, item] of Object.entries(value)) {
    if (['fontFamily', 'cjkFont', 'latinFont'].includes(key)) {
      if (typeof item !== 'string' || !item.trim() || item.length > 100 || /[\x00-\x1f\x7f;{}<>]/.test(item)) throw new Error('字体名称无效');
      format[key] = item.trim();
    } else if (key in bounds) {
      const [min, max] = bounds[key]; if (typeof item !== 'number' || !Number.isFinite(item) || item < min || item > max) throw new Error(`${key} 超出支持范围`);
      format[key] = item;
    } else if (key === 'alignment') {
      if (!['left', 'center', 'right', 'justify'].includes(item)) throw new Error('段落对齐方式无效'); format[key] = item;
    } else if (key === 'color') {
      if (typeof item !== 'string' || !/^#[0-9a-f]{6}$/i.test(item)) throw new Error('文字颜色必须为 #RRGGBB');
      format[key] = item.toUpperCase();
    } else { if (typeof item !== 'boolean') throw new Error(`${key} 必须为布尔值`); format[key] = item; }
  }
  return format;
}
function patchProperties(base, format) {
  const next = { ...base };
  if ('fontFamily' in format || 'latinFont' in format || 'cjkFont' in format) {
    const family = base?.fontFamily, fonts = typeof family === 'string' ? { ascii: family, hAnsi: family, eastAsia: family, cs: family } : { ...family };
    if ('fontFamily' in format) for (const slot of ['ascii', 'hAnsi', 'eastAsia', 'cs']) { fonts[slot] = format.fontFamily; delete fonts[`${slot}Theme`]; }
    if ('latinFont' in format) { fonts.ascii = fonts.hAnsi = format.latinFont; delete fonts.asciiTheme; delete fonts.hAnsiTheme; }
    if ('cjkFont' in format) { fonts.eastAsia = format.cjkFont; delete fonts.eastAsiaTheme; }
    next.fontFamily = fonts;
  }
  if ('fontSize' in format) next.fontSize = next.fontSizeCs = format.fontSize * 2;
  for (const key of ['bold', 'italic']) if (key in format) next[key] = format[key];
  if ('underline' in format) next.underline = { 'w:val': format.underline ? 'single' : 'none' };
  if ('color' in format) next.color = { val: format.color.slice(1) };
  return next;
}
function patchMarks(schema, marks, format) {
  let next = marks;
  const replace = (name, attrs) => { const type = schema.marks[name]; if (!type) throw new Error(`内核不支持 ${name}`); next = type.create(attrs).addToSet(type.removeFromSet(next)); };
  if (textStyleFields.some(key => key in format)) {
    const attrs = { ...schema.marks.textStyle?.isInSet(next)?.attrs };
    if ('fontFamily' in format) Object.assign(attrs, { fontFamily: format.fontFamily, eastAsiaFontFamily: format.fontFamily, csFontFamily: format.fontFamily });
    if ('latinFont' in format) attrs.fontFamily = format.latinFont;
    if ('cjkFont' in format) attrs.eastAsiaFontFamily = format.cjkFont;
    if ('fontSize' in format) attrs.fontSize = `${format.fontSize}pt`;
    if ('color' in format) attrs.color = format.color;
    replace('textStyle', attrs);
  }
  for (const key of ['bold', 'italic', 'underline']) if (key in format) {
    const attrs = { ...schema.marks[key]?.isInSet(next)?.attrs };
    if (key === 'underline') attrs.underlineType = format[key] ? 'single' : 'none'; else attrs.value = format[key] ? null : '0';
    replace(key, attrs);
  }
  return next;
}
function formatParagraph(editor, tr, pos, format) {
  const node = tr.doc.nodeAt(pos); if (node?.type.name !== 'paragraph') throw new Error('段落定位已过期');
  const props = { ...node.attrs.paragraphProperties }, resolved = paragraphProperties(editor, node);
  if ('alignment' in format) props.justification = format.alignment === 'justify' ? 'both' : resolved.rightToLeft ? ({ left: 'right', right: 'left' }[format.alignment] ?? format.alignment) : format.alignment;
  for (const [key, property, scale] of [['lineSpacing', 'line', 240], ['spaceBefore', 'before', 20], ['spaceAfter', 'after', 20]]) if (key in format) {
    props.spacing = { ...props.spacing, [property]: Math.round(format[key] * scale) };
    if (key === 'lineSpacing') props.spacing.lineRule = 'auto';
    else {
      if (resolved.spacing?.[`${property}Lines`] != null) throw new Error('段落使用行数段距，无法安全覆盖为点数段距');
      props.spacing[`${property}Autospacing`] = false;
      delete props.spacing[`${property}Lines`];
    }
  }
  if ('firstLineChars' in format) {
    // Deleting a direct hanging indent can reveal one inherited from a style;
    // writing zero alongside firstLineChars has conflicting OOXML precedence.
    // Keep this case explicit until a style-independent override is available.
    if (resolved.indent && ('hanging' in resolved.indent || 'hangingChars' in resolved.indent)) throw new Error('段落包含悬挂缩进设置，不能直接批量覆盖为首行缩进');
    props.indent = { ...props.indent, firstLineChars: Math.round(format.firstLineChars * 100), firstLine: 0 };
    delete props.indent.hanging; delete props.indent.hangingChars;
  }
  const patch = Object.fromEntries(character.filter(key => key in format).map(key => [key, format[key]]));
  if (Object.keys(patch).length) props.runProperties = patchProperties(props.runProperties, patch);
  tr.setNodeMarkup(pos, undefined, { ...node.attrs, paragraphProperties: props });
  if (!Object.keys(patch).length) return;
  const runs = [], texts = [];
  node.descendants((child, offset) => {
    if (child.type.name === 'run') runs.push({ node: child, pos: pos + offset + 1 });
    if (child.isText) texts.push({ node: child, pos: pos + offset + 1 });
  });
  for (const run of runs) {
    const properties = patchProperties(run.node.attrs.runProperties, patch), keys = Object.keys(properties).filter(key => JSON.stringify(properties[key]) !== JSON.stringify(run.node.attrs.runProperties?.[key]));
    tr.setNodeMarkup(run.pos, undefined, { ...run.node.attrs, runProperties: properties,
      runPropertiesInlineKeys: [...new Set([...(run.node.attrs.runPropertiesInlineKeys ?? []), ...keys])] });
  }
  const schema = tr.doc.type.schema;
  const names = [...new Set(Object.keys(patch).map(key => textStyleFields.includes(key) ? 'textStyle' : key))];
  for (const text of texts) {
    const marks = patchMarks(schema, text.node.marks, patch);
    for (const name of names) {
      const type = schema.marks[name], original = type.isInSet(text.node.marks), replacement = type.isInSet(marks);
      if (original) tr.removeMark(text.pos, text.pos + text.node.nodeSize, original);
      const probe = new tr.constructor({ doc: tr.doc, selection: tr.selection, storedMarks: tr.storedMarks }).addMark(text.pos, text.pos + text.node.nodeSize, replacement);
      for (const step of probe.steps) if (step.toJSON().stepType === 'addMark') tr.step(step);
    }
  }
}
function threeLine(editor, tr, pos, config) {
  const table = tr.doc.nodeAt(pos), summary = shape(table);
  if (!summary.threeLineSupported) throw new Error('框架、嵌套或合并表格不支持三线表批量设置');
  if (config.headerRows >= table.childCount) throw new Error('表头行数必须小于表格总行数');
  const nil = { val: 'nil', size: 0, color: 'auto' }, edge = pt => ({ val: 'single', size: Math.round(pt * 8), color: '000000' });
  const edges = Object.fromEntries(['top', 'bottom', 'left', 'right', 'insideH', 'insideV', 'start', 'end', 'tl2br', 'tr2bl'].map(key => [key, { ...nil }]));
  const properties = { ...table.attrs.tableProperties, tableStyleId: null, borders: edges, shading: { val: 'clear', fill: 'auto', color: 'auto' } };
  tr.setNodeMarkup(pos, undefined, { ...table.attrs, tableStyleId: null, needsTableStyleNormalization: false, borders: {}, tableProperties: properties });
  table.forEach((row, rowOffset, r) => {
    if (config.repeatHeader !== undefined) tr.setNodeMarkup(pos + 1 + rowOffset, undefined, { ...row.attrs,
      tableRowProperties: { ...row.attrs.tableRowProperties, repeatHeader: config.repeatHeader && r < config.headerRows } });
    row.forEach((cell, cellOffset) => {
    const borders = { ...edges };
    if (r === 0) borders.top = edge(config.topBottomPt ?? 1.5);
    if (r === config.headerRows - 1) borders.bottom = edge(config.headerPt ?? 0.75);
    if (r === table.childCount - 1) borders.bottom = edge(config.topBottomPt ?? 1.5);
    const cellProperties = { ...cell.attrs.tableCellProperties, borders, shading: { val: 'clear', fill: 'auto', color: 'auto' },
      ...(config.verticalAlignment !== undefined ? { vAlign: config.verticalAlignment } : {}) };
    const cellPos = pos + 2 + rowOffset + cellOffset;
    tr.setNodeMarkup(cellPos, undefined, { ...cell.attrs, background: null, borders: null,
      ...(config.verticalAlignment !== undefined ? { verticalAlign: config.verticalAlignment } : {}),
      tableCellProperties: cellProperties, tableCellPropertiesInlineKeys: [...new Set([...(cell.attrs.tableCellPropertiesInlineKeys ?? []), 'borders', 'shading', ...(config.verticalAlignment !== undefined ? ['vAlign'] : [])])] });
    const format = { ...config.format, ...(r < config.headerRows && config.headerBold !== undefined ? { bold: config.headerBold } : {}) };
    if (Object.keys(format).length) cell.descendants((paragraph, offset) => {
      if (paragraph.type.name === 'paragraph') formatParagraph(editor, tr, cellPos + 1 + offset, format);
    });
    });
  });
}
function readable(format) {
  const labels = { fontFamily: '字体', cjkFont: '中文', latinFont: '西文', fontSize: '字号(pt)', bold: '加粗', italic: '斜体', underline: '下划线', color: '颜色', alignment: '对齐', lineSpacing: '行距(倍)', spaceBefore: '段前(pt)', spaceAfter: '段后(pt)', firstLineChars: '首行(字)' };
  return Object.entries(format).map(([key, value]) => `${labels[key]} ${value}`).join('，');
}
function changedFormat(editor, item, format) {
  const current = nativeFormat(editor, item);
  return Object.fromEntries(Object.entries(format).filter(([key, value]) => current[key] !== value));
}
function compose(editor, state, formatted, tableConfigs, textPlans, units = []) {
  const tr = state.tr;
  const native = units.filter(unit => unit.native).sort((a, b) => b.pos - a.pos);
  for (const unit of native) {
    const next = units.find(item => item.pos === unit.pos + unit.node.nodeSize);
    const candidate = unit.native(state, unit.pos, next?.pos);
    if (candidate.before !== state.doc) throw new Error('原生修改目标已过期');
    for (const step of candidate.steps) tr.step(step);
  }
  for (const plan of [...textPlans].sort((a, b) => b.pos - a.pos)) for (const step of plan.prepared.transaction.steps) tr.step(step);
  for (const plan of textPlans) if (plan.format) {
    let pos = tr.mapping.map(plan.pos, -1), paragraph = tr.doc.nodeAt(pos); pos += paragraph.nodeSize;
    for (let index = 1; index < plan.lines.length; index++) { formatParagraph(editor, tr, pos, plan.format); pos += tr.doc.nodeAt(pos).nodeSize; }
  }
  for (const item of formatted) formatParagraph(editor, tr, tr.mapping.map(item.pos, 1), item.format);
  for (const item of tableConfigs) threeLine(editor, tr, tr.mapping.map(item.pos, 1), item.config);
  return finishTransaction(tr, state);
}
function finishTransaction(tr, state) {
  tr.doc.check(); tr.setSelection(state.selection.map(tr.doc, tr.mapping));
  if (state.storedMarks !== null) tr.setStoredMarks(state.storedMarks);
  return closeHistory(tr);
}
function statsOf(units) {
  return Object.freeze({ paragraphs: units.reduce((n, unit) => n + unit.formatted.length, 0), tables: units.reduce((n, unit) => n + unit.tables.length + (unit.native && unit.kind === 'table' ? 1 : 0), 0),
    replacements: units.reduce((n, unit) => n + unit.texts.length, 0), insertedParagraphs: units.flatMap(unit => unit.texts).reduce((n, plan) => n + plan.lines.length - 1, 0), actualLocations: units.length });
}
function changeTypesOf(unit) {
  const types = new Set();
  const addFormat = format => {
    for (const key of Object.keys(format ?? {})) types.add(key === 'color' ? 'color' :
      ['fontFamily', 'cjkFont', 'latinFont', 'fontSize'].includes(key) ? 'font' :
        ['bold', 'italic', 'underline'].includes(key) ? 'character' : 'paragraph');
  };
  for (const item of unit.texts) { types.add('text'); addFormat(item.format); }
  for (const item of unit.formatted) addFormat(item.format);
  for (const item of unit.tables) {
    types.add('table'); addFormat(item.config.format);
    if (item.config.headerBold !== undefined) types.add('character');
  }
  if (unit.native) for (const type of unit.changeTypes ?? ['native']) types.add(type);
  return Object.freeze([...types]);
}
function reviewPlan(editor, state, summary, units) {
  const transaction = compose(editor, state, units.flatMap(unit => unit.formatted), units.flatMap(unit => unit.tables), units.flatMap(unit => unit.texts), units);
  const items = units.map(unit => Object.freeze({ id: unit.id, kind: unit.kind, label: unit.label, from: unit.pos, to: unit.pos + unit.node.nodeSize,
    before: unit.node.textContent.slice(0, 4000), after: unit.after, changeTypes: changeTypesOf(unit), status: 'pending' }));
  const stats = statsOf(units);
  const prepared = Object.freeze({ summary, before: items.map(item => `${item.label}：${item.before}`).join('\n'), after: items.map(item => item.after).join('\n'), stats,
    actualLocations: items.length, items: Object.freeze(items) });
  issued.set(prepared, { editor, doc: state.doc, selection: state.selection, units, transaction,
    ranges: items.map(item => ({ from: item.from, to: item.to })) });
  return prepared;
}

/** Prepare a bounded native transaction. Nothing here dispatches, moves the
 * caret, executes model code or changes shared style definitions. */
export function prepareDocumentEditPlan(editor, args) {
  object(args, ['summary', 'groups', 'tables', 'replacements'], '文档修改计划字段无效');
  if (typeof args.summary !== 'string' || !args.summary.trim() || args.summary.length > 500) throw new Error('需要 1～500 字符的修改说明');
  const state = stateOf(editor), all = inventory(state.doc), groups = args.groups ?? [], tables = args.tables ?? [], replacements = args.replacements ?? [];
  for (const [name,list,max] of [['groups',groups,40],['tables',tables,40],['replacements',replacements,40]]) if (!Array.isArray(list) || list.length > max) throw new Error(`修改计划 ${name} 每批最多 ${max} 项；请按段落分批继续，不能只提交部分任务后宣布完成`);
  if(replacements.reduce((n,item)=>n+(typeof item?.replacement==='string'?item.replacement.length:0),0)>100000)throw new Error('替换正文合计超过 100000 字符，请按章节分批继续');
  if (!groups.length && !tables.length && !replacements.length) throw new Error('修改计划不能为空');
  const paragraphMap = new Map(all.paragraphs.map(item => [`p-${item.pos}`, item])), tableMap = new Map(all.tables.map(item => [`t-${item.pos}`, item]));
  const ranges = [], seen = new Set(), formatted = [];
  for (const group of groups) {
    object(group, ['ids', 'format'], '段落分组字段无效');
    if (!Array.isArray(group.ids) || !group.ids.length) throw new Error('段落分组需要明确 ID');
    const format = validateFormat(group.format);
    for (const id of group.ids) {
      if (typeof id !== 'string' || !paragraphMap.has(id) || seen.has(id)) throw new Error('段落 ID 无效或重复');
      seen.add(id); if (seen.size > 1000) throw new Error('一次最多修改 1000 个段落');
      const item = paragraphMap.get(id), patch = changedFormat(editor, item, format);
      if (Object.keys(patch).length) formatted.push({ ...item, format: patch });
      ranges.push({ from: item.pos, to: item.pos + item.node.nodeSize });
    }
  }
  const tableConfigs = [], tableSeen = new Set();
  for (const config of tables) {
    object(config, ['id', 'borders', 'headerRows', 'topBottomPt', 'headerPt', 'format', 'verticalAlignment', 'headerBold', 'repeatHeader'], '表格修改字段无效');
    if (typeof config.id !== 'string' || !tableMap.has(config.id) || tableSeen.has(config.id) || config.borders !== 'three-line') throw new Error('表格 ID 无效、重复或边框类型无效');
    integer(config.headerRows, 1, 100, '表头行数无效');
    if (config.format !== undefined) validateFormat(config.format);
    if (config.verticalAlignment !== undefined && !['top', 'center', 'bottom'].includes(config.verticalAlignment)) throw new Error('单元格垂直对齐无效');
    for (const key of ['headerBold', 'repeatHeader']) if (config[key] !== undefined && typeof config[key] !== 'boolean') throw new Error(`${key} 必须为布尔值`);
    for (const key of ['topBottomPt', 'headerPt']) if (config[key] !== undefined && (typeof config[key] !== 'number' || !Number.isFinite(config[key]) || config[key] < 0.25 || config[key] > 6)) throw new Error('表格边框粗细无效');
    const item = tableMap.get(config.id); if (!shape(item.node).threeLineSupported) throw new Error('框架、嵌套或合并表格不支持三线表批量设置');
    if (config.headerRows >= item.node.childCount) throw new Error('表头行数必须小于表格总行数');
    tableSeen.add(config.id); tableConfigs.push({ ...item, config: { ...config, ...(config.format ? { format: validateFormat(config.format) } : {}) } }); ranges.push({ from: item.pos, to: item.pos + item.node.nodeSize });
  }
  writable(editor, ranges);
  const textPlans = [], replacementParagraphs = new Set(), affectedParagraphs = new Set(formatted.map(item => item.pos));
  for (const item of tableConfigs) if (item.config.format || item.config.headerBold !== undefined) item.node.descendants((node, offset) => {
    if (node.type.name === 'paragraph') affectedParagraphs.add(item.pos + 1 + offset);
  });
  if (affectedParagraphs.size > 1000) throw new Error('一次最多修改 1000 个段落');
  let insertedCount = 0;
  for (const replacement of replacements) {
    object(replacement, ['search', 'replacement', 'bodyFormat'], '文字替换字段无效');
    const format = replacement.bodyFormat === undefined ? null : validateFormat(replacement.bodyFormat);
    if (typeof replacement.replacement !== 'string' || replacement.replacement.length > 100000) throw new Error('替换文字过长或无效');
    const lines = replacement.replacement.replace(/\r\n?/g, '\n').split('\n');
    insertedCount += lines.length - 1;
    if (affectedParagraphs.size + insertedCount > 1000) throw new Error('一次最多修改或新增 1000 个段落');
    const result = findMatches(editor, replacement.search, captureEditingScope(editor));
    const prepared = prepareTextReplacement(editor, result, replacement.replacement), match = result.matches[0];
    const item = all.paragraphs.find(item => match.from > item.pos && match.to < item.pos + item.node.nodeSize);
    if (!item || replacementParagraphs.has(item.pos)) throw new Error('同一段落不可重复替换'); replacementParagraphs.add(item.pos);
    if (format && lines.length < 2) throw new Error('正文格式仅用于新增的正文段落');
    ranges.push(match);
    if (!prepared.transaction.doc.eq(state.doc)) textPlans.push({ ...item, match, prepared, format, lines });
  }
  writable(editor, ranges);
  const units = new Map();
  function unitFor(item, kind) {
    // A table operation and its descendant text/format changes are one target.
    const outer = tableConfigs.find(table => item.pos >= table.pos && item.pos < table.pos + table.node.nodeSize), target = outer ?? item;
    const id = `${outer || kind === 'table' ? 't' : 'p'}-${target.pos}`;
    if (!units.has(id)) units.set(id, { id, kind: outer || kind === 'table' ? 'table' : 'paragraph', pos: target.pos, node: target.node,
      label: outer || kind === 'table' ? `表格 ${all.tables.findIndex(table => table.pos === target.pos) + 1}` : `段落 ${all.paragraphs.findIndex(paragraph => paragraph.pos === target.pos) + 1}`, formatted: [], tables: [], texts: [] });
    return units.get(id);
  }
  for (const item of formatted) unitFor(item, 'paragraph').formatted.push(item);
  for (const item of textPlans) unitFor(item, 'paragraph').texts.push(item);
  for (const item of tableConfigs) unitFor(item, 'table').tables.push(item);
  const changed = [...units.values()].sort((a, b) => a.pos - b.pos).filter(unit => {
    const probe = compose(editor, state, unit.formatted, unit.tables, unit.texts);
    unit.after = [...unit.texts.map(plan => `替换：${plan.lines.join('\n')}${plan.format ? `\n新增正文：${readable(plan.format)}` : ''}`),
      ...unit.formatted.map(item => readable(item.format)), ...unit.tables.map(item => `三线表：${item.config.headerRows} 行表头，保留内容和尺寸`)].join('\n');
    return !probe.doc.eq(state.doc);
  });
  return reviewPlan(editor, state, `文档修改预览（${changed.length} 处）`, changed);
}

/** Trusted human acceptance only: one document dispatch and one undo group. */
export function applyDocumentEditPlan(editor, prepared, itemId) {
  const state = stateOf(editor), binding = issued.get(prepared);
  if (!binding || binding.editor !== editor || binding.doc !== state.doc || binding.selection !== state.selection) throw new Error('修改预览已过期或已经使用，请重新生成');
  const ids=itemId===undefined?null:Array.isArray(itemId)?itemId:[itemId];
  if(ids&&(!ids.length||ids.length>1000||new Set(ids).size!==ids.length||ids.some(id=>typeof id!=='string'||!binding.units.some(unit=>unit.id===id))))throw new Error('修改项目已过期');
  const selected = ids===null ? binding.units : binding.units.filter(unit => ids.includes(unit.id));
  writable(editor, binding.ranges); issued.delete(prepared);
  const transaction = itemId === undefined ? binding.transaction : compose(editor, state, selected.flatMap(unit => unit.formatted), selected.flatMap(unit => unit.tables), selected.flatMap(unit => unit.texts), selected);
  if (!dispatchDocumentEdit(editor, state, transaction)) return { changed: false, stats: prepared.stats, remaining: null };
  const remainingUnits = binding.units.filter(unit => !selected.includes(unit)), stale = [];
  const rebound = remainingUnits.flatMap(unit => {
    const pos = transaction.mapping.map(unit.pos, 1), node = editor.state.doc.nodeAt(pos);
    if (!node?.eq(unit.node)) { stale.push({ id: unit.id, status: 'stale', reason: '目标已变化，需重新生成' }); return []; }
    try {
      const formatted = unit.formatted.map(item => ({ ...item, pos: transaction.mapping.map(item.pos, 1), node: editor.state.doc.nodeAt(transaction.mapping.map(item.pos, 1)) }));
      const tables = unit.tables.map(item => ({ ...item, pos: transaction.mapping.map(item.pos, 1), node: editor.state.doc.nodeAt(transaction.mapping.map(item.pos, 1)) }));
      const texts = unit.texts.map(item => {
        const result = findMatches(editor, item.prepared.result.needle, captureEditingScope(editor));
        const prepared = prepareTextReplacement(editor, result, item.lines.join('\n'));
        const expected = transaction.mapping.map(item.match.from, 1);
        if (result.matches[0].from !== expected) throw new Error('目标定位已变化');
        return { ...item, pos, node, match: result.matches[0], prepared };
      });
      const rebound = { ...unit, pos, node, formatted, tables, texts };
      if (rebound.native) rebound.native(editor.state, pos);
      return [rebound];
    } catch (error) { stale.push({ id: unit.id, status: 'stale', reason: error.message }); return []; }
  });
  const remaining = rebound.length ? reviewPlan(editor, editor.state, prepared.summary, rebound) : null;
  return { changed: true, stats: statsOf(selected), remaining, stale, mapping: transaction.mapping };
}

function dispatchDocumentEdit(editor, state, transaction) {
  if (!transaction.docChanged || transaction.doc.eq(state.doc)) return false;
  editor.dispatch(transaction);
  if (editor.state.doc.eq(state.doc)) throw new Error('内核拒绝了文档修改事务');
  editor.dispatch(closeHistory(editor.state.tr));
  return true;
}

/** Apply local format-library patches as one edit. These patches preserve node
 * sizes, so subsequent targets keep their original document positions. */
export function applyParagraphFormatting(editor, targets) {
  const state = stateOf(editor);
  const ranges = targets.map(({ position }) => {
    const node = state.doc.nodeAt(position);
    if (node?.type.name !== 'paragraph') throw new Error('段落定位已过期');
    return { from: position, to: position + node.nodeSize };
  });
  writable(editor, ranges);
  const transaction = state.tr;
  for (const { position, format } of targets) {
    if (Object.keys(format).length) formatParagraph(editor, transaction, position, validateFormat(format));
  }
  return dispatchDocumentEdit(editor, state, finishTransaction(transaction, state));
}

/** Native adapters can supply bounded pure transaction builders. Model-facing
 * tool arguments never accept these executable values. */
export function prepareNativeDocumentEditPlan(editor, { summary, targets }) {
  const state = stateOf(editor);
  const units = targets.map(target => {
    const node = state.doc.nodeAt(target.from);
    if (!node || target.to !== target.from + node.nodeSize || typeof target.build !== 'function') throw new Error('原生修改范围无效');
    return { id: target.id, kind: target.kind ?? 'paragraph', label: target.label, pos: target.from, node, after: target.after,
      native: target.build, ...(target.changeTypes ? { changeTypes: target.changeTypes } : {}), formatted: [], tables: [], texts: [] };
  });
  writable(editor, targets.map(target => ({ from: target.from, to: target.to })));
  return reviewPlan(editor, state, summary, units.filter(unit => !unit.native(state, unit.pos).doc.eq(state.doc)));
}

/** Only controlled review navigation may rebind a selection-only change. */
export function rebindDocumentEditPlanSelection(editor, prepared) {
  const binding = issued.get(prepared);
  if (!binding || binding.editor !== editor || binding.doc !== stateOf(editor).doc) throw new Error('修改预览已过期');
  binding.selection = editor.state.selection;
  binding.transaction.setSelection(editor.state.selection.map(binding.transaction.doc, binding.transaction.mapping));
}

export function dismissDocumentEditPlanItem(editor, prepared, itemId) {
  const binding = issued.get(prepared);
  if (!binding || binding.editor !== editor || binding.doc !== stateOf(editor).doc || binding.selection !== editor.state.selection) throw new Error('修改预览已过期');
  const units = binding.units.filter(unit => unit.id !== itemId);
  if (units.length === binding.units.length) throw new Error('修改项目已过期');
  issued.delete(prepared);
  return units.length ? reviewPlan(editor, editor.state, prepared.summary, units) : null;
}
