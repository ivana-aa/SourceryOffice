import { TextSelection, Plugin, PluginKey } from '@tiptap/pm/state';
import { closeHistory } from '@tiptap/pm/history';
import { isProtected } from './protection-guard.js';
import { prepareNativeDocumentEditPlan } from './document-edit-plan.js';

const MAX_PARAGRAPHS = 16, MAX_TEXT = 12000, MAX_PARAGRAPH_TEXT = 3000, MAX_FIELDS = 4;
const MARKER = 'SourceryOffice:fillable-fields:v1';
const snapshots = new WeakMap();
const clone = value => value == null ? value : JSON.parse(JSON.stringify(value));
const plain = value => value && Object.getPrototypeOf(value) === Object.prototype;
const fail = message => { throw new Error(message); };
const exactKeys = (value, required, optional = []) => {
  if (!plain(value) || required.some(key => !Object.hasOwn(value, key)) ||
      Object.keys(value).some(key => !required.includes(key) && !optional.includes(key))) fail('字段计划结构无效或含不支持的字段');
};
const sourceText = node => node.isText ? node.text : node.type.name === 'tab' ? '\t' : node.content.content.map(sourceText).join('');
const scalarBoundary = (text, at) => !(at > 0 && at < text.length && /[\uD800-\uDBFF]/.test(text[at - 1]) && /[\uDC00-\uDFFF]/.test(text[at]));

/** The model chooses semantics and geometry; it never sends HTML or replacement document text. */
export const fieldLayoutIntentSchema = {
  type: 'object', additionalProperties: false, required: ['version', 'rows'],
  properties: {
    version: { type: 'integer', const: 1 },
    rows: { type: 'array', minItems: 1, maxItems: MAX_PARAGRAPHS, items: {
      type: 'object', additionalProperties: false, required: ['paragraphId', 'fields'],
      properties: {
        paragraphId: { type: 'string', minLength: 1, maxLength: 100 },
        fields: { type: 'array', minItems: 1, maxItems: MAX_FIELDS, items: {
          type: 'object', additionalProperties: false,
          required: ['label', 'value', 'startTwips', 'endTwips', 'labelAlignment'],
          properties: {
            label: { type: 'string', minLength: 1, maxLength: 80, description: 'Exact label copied from the source paragraph, including its colon. Never invent or reword it.' },
            value: { type: 'string', maxLength: MAX_PARAGRAPH_TEXT, description: 'Exact existing user value; use empty string for an unfilled field. Preserve underscores attached to an ASCII value unless it is a purely numeric value followed by at least four placeholder underscores. Do not put confirmed placeholder underscores here.' },
            startTwips: { type: 'integer', minimum: 120, maximum: 24000, description: 'Value underline start, relative to the body left edge; 1440 twips = 1 inch.' },
            endTwips: { type: 'integer', minimum: 360, maximum: 24000, description: 'Value underline end, bounded by payload.layout.bodyWidthTwips.' },
            labelAlignment: { type: 'string', enum: ['left', 'distribute'] },
          },
        } },
      },
    } },
  },
};

function writable(editor, throwOnFailure = false) {
  let message = '';
  if (!editor?.state?.doc || editor.isDestroyed || editor.options?.editable === false || editor.options?.documentMode === 'viewing' ||
      editor.options?.isHeaderOrFooter || editor.options?.headerFooterType || editor.options?.isChildEditor || editor.options?.parentEditor ||
      editor.options?.documentMode === 'suggesting' || (editor.isEditable === false && !editor.options?.isHeadless)) message = '请选中可编辑的正文区域';
  else if (editor.view?.composing || editor.presentationEditor?.isComposing) message = '请先完成当前输入';
  else {
    try { if (isProtected(editor)) message = '文档存在编辑或格式保护，无法生成填写字段'; }
    catch { message = '无法确认文档保护状态，已拒绝填写字段操作'; }
  }
  if (message && throwOnFailure) fail(message);
  return !message;
}

function simpleParagraph(node) {
  if (node.type.name !== 'paragraph') return false;
  const attrs = node.attrs, props = attrs.paragraphProperties ?? {};
  if (attrs.markTrackChange || attrs.sectionMargins || attrs.listRendering || attrs.pageBreakSource || attrs.tocSourceId ||
      props.sectPr || props.numberingProperties || props.numPr || props.numbering || props.borders || props.framePr || props.frame ||
      props.pageBreakBefore || props.rightToLeft) return false;
  let safe = true, count = 0;
  node.descendants(child => {
    count++;
    if (!['run', 'text', 'tab'].includes(child.type.name)) safe = false;
    if (child.marks.some(mark => /track|change|comment|annotation|deletion|insertion/i.test(mark.type.name))) safe = false;
    if (child.attrs.runProperties?.vanish || child.attrs.runProperties?.specVanish || child.attrs.rsidDel) safe = false;
  });
  return safe && count <= 256 && sourceText(node).length <= MAX_PARAGRAPH_TEXT;
}

function bodyLayout(editor, from, to) {
  const sections = [];
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === 'paragraph' && node.attrs.paragraphProperties?.sectPr) {
      sections.push({ end: pos + node.nodeSize, properties: node.attrs.paragraphProperties.sectPr });
    }
  });
  const final = editor.state.doc.attrs.bodySectPr ?? editor.converter?.bodySectPr;
  sections.push({ end: editor.state.doc.content.size + 1, properties: final });
  let start = 0, found;
  for (let index = 0; index < sections.length; index++) {
    const section = sections[index];
    if (from >= start && to <= section.end) { found = { ...section, index, start }; break; }
    start = section.end;
  }
  if (!found) return null;
  const elements = found.properties?.elements ?? [];
  const sectionChild = name => elements.find(node => node.name === name);
  const columns = sectionChild('w:cols');
  if (Number(columns?.attributes?.['w:num'] ?? 1) > 1 || columns?.elements?.some(node => node.name === 'w:col') ||
      sectionChild('w:textDirection')?.attributes?.['w:val'] && sectionChild('w:textDirection').attributes['w:val'] !== 'lrTb' ||
      elements.some(node => ['w:bidi', 'w:rtlGutter'].includes(node.name))) return null;
  const size = sectionChild('w:pgSz')?.attributes, margins = sectionChild('w:pgMar')?.attributes;
  const defaults = editor.converter?.pageStyles;
  const number = (raw, fallback) => raw != null && Number.isFinite(Number(raw)) ? Number(raw) : fallback;
  const pageWidthTwips = number(size?.['w:w'], Math.round((defaults?.pageSize?.width ?? 8.5) * 1440));
  const left = number(margins?.['w:left'], Math.round((defaults?.pageMargins?.left ?? 1) * 1440));
  const right = number(margins?.['w:right'], Math.round((defaults?.pageMargins?.right ?? 1) * 1440));
  const gutter = number(margins?.['w:gutter'], 0);
  const bodyWidthTwips = Math.floor(pageWidthTwips - left - right - gutter);
  if (bodyWidthTwips < 720 || bodyWidthTwips > 24000) return null;
  return { units: 'twips', bodyWidthTwips, pageWidthTwips, leftMarginTwips: left, rightMarginTwips: right,
    sectionIndex: found.index, coordinateOrigin: 'body-left', measurement: 'section-properties' };
}

function paragraphPayload(record, index) {
  const runs = []; let at = 0;
  record.node.descendants(node => {
    if (node.type.name === 'run') return;
    if (!node.isText && node.type.name !== 'tab') return;
    const text = sourceText(node), style = { marks: node.marks.map(mark => ({ type: mark.type.name, attrs: clone(mark.attrs) })) };
    // Native run properties (OOXML units, including independent CJK/Latin font slots).
    let parentRun;
    record.node.descendants(parent => { if (parent.type.name === 'run' && parent.content.content.includes(node)) parentRun = parent; });
    if (parentRun?.attrs.runProperties) style.runProperties = clone(parentRun.attrs.runProperties);
    runs.push({ start: at, end: at + text.length, text, style }); at += text.length;
  });
  return { paragraphId: record.id, index, text: record.text, style: clone(record.node.attrs.paragraphProperties ?? {}), runs };
}

/** Capture internal identities separately from the bounded serializable model payload. */
export function captureFieldRegion(editor) {
  if (!writable(editor)) return null;
  const { doc, selection } = editor.state;
  let serialized;
  try { serialized = selection.toJSON(); } catch { return null; }
  if (serialized.type !== 'text' || !Number.isInteger(selection.from) || !Number.isInteger(selection.to) ||
      selection.$from.depth !== 1 && selection.$from.depth !== 2 || selection.$to.depth !== 1 && selection.$to.depth !== 2 ||
      selection.$from.node(1)?.type.name !== 'paragraph' || selection.$to.node(1)?.type.name !== 'paragraph') return null;
  const all = [];
  doc.forEach((node, pos, index) => { all.push({ node, pos, index, id: `p${index}:${pos}`, text: sourceText(node) }); });
  const from = selection.$from.before(1), to = selection.$to.after(1);
  const selected = all.filter(item => item.pos >= from && item.pos < to);
  if (!selected.length || selected.length > MAX_PARAGRAPHS || selected.some(item => !simpleParagraph(item.node)) ||
      selected.reduce((length, item) => length + item.text.length, 0) > MAX_TEXT) return null;
  const layout = bodyLayout(editor, from, to);
  if (!layout) return null;
  const first = selected[0].index, last = selected.at(-1).index;
  const context = list => list.map(item => ({ paragraphId: item.id, index: item.index, type: item.node.type.name,
    text: item.text.slice(0, 500), style: item.node.type.name === 'paragraph' ? clone(item.node.attrs.paragraphProperties ?? {}) : {} }));
  const payload = { version: 1, paragraphs: selected.map(item => paragraphPayload(item, item.index)),
    selection: { fromParagraph: first, toParagraph: last, collapsed: selection.empty }, layout,
    context: { before: context(all.slice(Math.max(0, first - 2), first)), after: context(all.slice(last + 1, last + 3)) },
    constraints: { maxFieldsPerRow: MAX_FIELDS, preserveValuesExactly: true, localParagraphsOnly: true,
      labelStart: 'previous-field-end-or-body-left', placeholderPolicy: 'only-unassigned-runs-of-at-least-two-ASCII-underscores' } };
  if (JSON.stringify(payload).length > 64000) return null;
  const snapshot = { _editor: editor, doc, from, to, selection: clone(serialized), key: crypto.randomUUID(), payload };
  snapshots.set(snapshot, { editor, doc, selection, from, to, selected, layout, layoutKey: JSON.stringify(layout) });
  return snapshot;
}

function internal(snapshot) {
  const saved = snapshot && snapshots.get(snapshot);
  if (!saved) fail('填写字段快照无效或已过期');
  return saved;
}
function live(editor, snapshot) {
  writable(editor, true);
  const saved = internal(snapshot);
  if (saved.editor !== editor || editor.state.doc !== saved.doc || editor.state.selection !== saved.selection ||
      JSON.stringify(bodyLayout(editor, saved.from, saved.to)) !== saved.layoutKey) fail('填写字段建议已过期，请重新选择区域');
  return saved;
}
function uniqueMatch(text, needle, start = 0, end = text.length) {
  const first = text.indexOf(needle, start);
  if (first < start || first + needle.length > end) fail('模型提供的标签或填写内容与原文不匹配');
  const next = text.indexOf(needle, first + 1);
  if (next >= 0 && next + needle.length <= end) fail('原文字段存在歧义，无法唯一定位');
  return { start: first, end: first + needle.length, text: needle };
}
function geometry(fields, layout) {
  let previous = 0;
  for (const field of fields) {
    if (!Number.isInteger(field.startTwips) || !Number.isInteger(field.endTwips) || field.startTwips - previous < 120 ||
        field.endTwips - field.startTwips < 240 || field.endTwips > layout.bodyWidthTwips ||
        !['left', 'distribute'].includes(field.labelAlignment)) fail('填写字段布局超出正文边界或字段宽度无效');
    previous = field.endTwips;
  }
}

/** Match exact existing labels and values; ambiguity or unaccounted content fails closed. */
export function fieldLayoutPlanFromIntent(snapshot, intent) {
  const saved = internal(snapshot);
  exactKeys(intent, ['version', 'rows']);
  if (intent.version !== 1 || !Array.isArray(intent.rows) || !intent.rows.length || intent.rows.length > MAX_PARAGRAPHS) fail('字段计划版本或行数无效');
  let previous = -1;
  const rows = intent.rows.map(row => {
    exactKeys(row, ['paragraphId', 'fields']);
    const sourceIndex = saved.selected.findIndex(item => item.id === row.paragraphId);
    if (sourceIndex < 0 || sourceIndex <= previous || !Array.isArray(row.fields) || !row.fields.length || row.fields.length > MAX_FIELDS) fail('字段行必须按原文顺序引用当前区域的唯一段落');
    previous = sourceIndex;
    const source = saved.selected[sourceIndex], labels = [];
    let after = 0;
    for (const field of row.fields) {
      exactKeys(field, ['label', 'value', 'startTwips', 'endTwips'], ['labelAlignment']);
      if (typeof field.label !== 'string' || !field.label.trim() || field.label.length > 80 || /[\x00-\x1f\x7f]/.test(field.label) ||
          typeof field.value !== 'string' || field.value.length > MAX_PARAGRAPH_TEXT || /[\x00-\x08\x0a-\x1f\x7f]/.test(field.value)) fail('字段标签或填写内容无效');
      const label = uniqueMatch(source.text, field.label, after);
      labels.push(label); after = label.end;
    }
    const fields = row.fields.map((field, index) => {
      const label = labels[index], end = labels[index + 1]?.start ?? source.text.length;
      const value = field.value ? uniqueMatch(source.text, field.value, label.end, end) : { start: label.end, end: label.end, text: '' };
      const placeholderRanges = [];
      for (const [start, stop] of [[label.end, value.start], [value.end, end]]) {
        const rest = source.text.slice(start, stop);
        if (!/^[ \t\u00a0\u3000_]*$/.test(rest)) fail('模型遗漏了原文填写内容，已拒绝转换');
        for (const match of rest.matchAll(/_+/g)) {
          if (match[0].length < 2) fail('单个下划线不能确认为占位，已保留原文并拒绝转换');
          const range = { start: start + match.index, end: start + match.index + match[0].length, text: match[0] };
          const attached = range.start === value.end && /[\x21-\x7e]/.test(value.text.at(-1) ?? '') ||
            range.end === value.start && /[\x21-\x7e]/.test(value.text[0] ?? '');
          // ASCII identifiers can legitimately contain leading/trailing
          // underscores. Require the model to preserve their complete value.
          // Retain the explicit legacy convention for student-number blanks;
          // a numeric value followed by four or more underscores is a blank.
          const legacyNumericSuffix = range.start === value.end && /^\d+$/.test(value.text) && range.text.length >= 4;
          if (attached && /^[\x09\x20-\x7e]+$/.test(value.text) && !legacyNumericSuffix) fail('下划线可能属于原填写内容，请提供包含下划线的完整原值');
          placeholderRanges.push(range);
        }
      }
      return { label, value, placeholderRanges, startTwips: field.startTwips, endTwips: field.endTwips, labelAlignment: field.labelAlignment ?? 'distribute' };
    });
    geometry(fields, saved.layout);
    if (!/^[ \t\u00a0\u3000]*$/.test(source.text.slice(0, labels[0].start))) fail('模型遗漏了字段前的原文内容');
    return { paragraphId: source.id, originalText: source.text, fields };
  });
  return { version: 1, kind: 'field-layout', rows };
}

function validatePlan(saved, plan) {
  exactKeys(plan, ['version', 'kind', 'rows']);
  if (plan.version !== 1 || plan.kind !== 'field-layout' || !Array.isArray(plan.rows) || !plan.rows.length || plan.rows.length > MAX_PARAGRAPHS) fail('字段计划版本或结构无效');
  const intent = { version: 1, rows: plan.rows.map(row => {
    exactKeys(row, ['paragraphId', 'originalText', 'fields']);
    const source = saved.selected.find(item => item.id === row.paragraphId);
    if (!source || source.text !== row.originalText || !Array.isArray(row.fields)) fail('字段计划与原文内容不匹配');
    return { paragraphId: row.paragraphId, fields: row.fields.map(field => {
      exactKeys(field, ['label', 'value', 'placeholderRanges', 'startTwips', 'endTwips', 'labelAlignment']);
      for (const range of [field.label, field.value, ...Array.isArray(field.placeholderRanges) ? field.placeholderRanges : []]) {
        exactKeys(range, ['start', 'end', 'text']);
        if (!Number.isInteger(range.start) || !Number.isInteger(range.end) || range.start < 0 || range.end < range.start ||
            range.end > source.text.length || typeof range.text !== 'string' || source.text.slice(range.start, range.end) !== range.text ||
            !scalarBoundary(source.text, range.start) || !scalarBoundary(source.text, range.end)) fail('字段范围与原文内容不匹配');
      }
      if (!Array.isArray(field.placeholderRanges)) fail('字段占位范围无效');
      return { label: field.label.text, value: field.value.text, startTwips: field.startTwips,
        endTwips: field.endTwips, labelAlignment: field.labelAlignment };
    }) };
  }) };
  // Re-derive the canonical spans from the actual snapshot, so a caller cannot
  // mark genuine values as placeholders or move a range to a duplicate label.
  const fakeSnapshot = {}; snapshots.set(fakeSnapshot, saved);
  const canonical = fieldLayoutPlanFromIntent(fakeSnapshot, intent); snapshots.delete(fakeSnapshot);
  if (JSON.stringify(canonical) !== JSON.stringify(plan)) fail('字段计划范围与原文内容不匹配');
  return canonical;
}

function keptSlices(node, start, end, removed) {
  let offset = 0;
  const visit = item => {
    if (item.isText || item.type.name === 'tab') {
      const text = sourceText(item), base = offset; offset += text.length;
      let result = '';
      for (let index = Math.max(start, base); index < Math.min(end, offset); index++) {
        if (!removed.some(range => index >= range.start && index < range.end)) result += text[index - base];
      }
      if (!result) return null;
      return item.isText ? item.type.schema.text(result, item.marks) : item;
    }
    const children = item.content.content.map(visit).filter(Boolean);
    return children.length ? item.type.create(item.attrs, children, item.marks) : null;
  };
  return node.content.content.map(visit).filter(Boolean);
}

function runSample(source, position) {
  let offset = 0, found, last;
  const visit = (node, run) => {
    if (node.type.name === 'run') run = node;
    if (node.isText || node.type.name === 'tab') {
      const end = offset + sourceText(node).length, sample = { run, marks: node.marks };
      if (!found && position >= offset && position < end) found = sample;
      offset = end; last = sample;
    } else node.forEach(child => visit(child, run));
  };
  visit(source, null);
  return found ?? last;
}

const sides = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'];
const noBorders = () => Object.fromEntries(sides.map(side => [side, { val: 'nil', size: 0, color: '000000' }]));
const margins = () => Object.fromEntries(['Top', 'Left', 'Bottom', 'Right'].map(side => [`margin${side}`, { value: 0, type: 'dxa' }]));

function fieldTable(schema, record, rowPlan) {
  const source = record.node, removed = rowPlan.fields.flatMap(field => field.placeholderRanges), grid = [], cells = [];
  let previousWidth = 0;
  const makeCell = (width, start, end, isValue, alignment, samplePosition = start, emptyValue = false) => {
    const borders = noBorders();
    if (isValue) borders.bottom = { val: 'single', size: 6, color: '000000' };
    const contents = keptSlices(source, start, end, removed);
    const sample = runSample(source, samplePosition), originalRun = sample?.run;
    // An empty native run inherits exactly the original script font slots when
    // typing starts; no textual placeholder and no input interception is needed.
    if (!contents.length && originalRun) contents.push(originalRun.type.create(originalRun.attrs, null, originalRun.marks));
    const paragraph = schema.nodes.paragraph.create({ ...source.attrs, sdBlockId: crypto.randomUUID(), paraId: null, textId: null,
      paragraphProperties: { ...source.attrs.paragraphProperties,
        ...((emptyValue || !contents.map(sourceText).join('')) && originalRun?.attrs.runProperties ?
          { runProperties: clone(originalRun.attrs.runProperties) } : {}), justification: alignment,
        indent: { left: 0, right: 0, firstLine: 0, hanging: 0 }, tabStops: [] } }, contents, source.marks);
    grid.push({ col: width });
    return schema.nodes.tableCell.create({ sdBlockId: crypto.randomUUID(), colspan: 1, rowspan: 1,
      colwidth: [width / 15], cellMargins: { top: 0, left: 0, bottom: 0, right: 0 },
      borders: Object.fromEntries(Object.entries(borders).map(([side, border]) => [side, { ...border, size: border.size / 6 }])),
      widthType: 'dxa', widthUnit: 'px', verticalAlign: 'bottom',
      tableCellProperties: { cellWidth: { value: width, type: 'dxa' }, borders, cellMargins: margins(), vAlign: 'bottom' },
      tableCellPropertiesInlineKeys: ['cellWidth', 'borders', 'cellMargins', 'vAlign'],
    }, paragraph);
  };
  rowPlan.fields.forEach((field, index) => {
    const previousText = rowPlan.fields[index - 1]?.value.end ?? 0;
    // Separator whitespace belongs before the following label. Underscore
    // placeholders are removed only from the separately validated ranges.
    cells.push(makeCell(field.startTwips - previousWidth, previousText, field.label.end, false, field.labelAlignment));
    const valueEnd = index === rowPlan.fields.length - 1 ? record.text.length : field.value.end;
    const samplePosition = field.value.text ? field.value.start : field.placeholderRanges[0]?.start ?? field.label.end;
    cells.push(makeCell(field.endTwips - field.startTwips, field.label.end, valueEnd, true, 'left', samplePosition, field.value.text === ''));
    previousWidth = field.endTwips;
  });
  const table = schema.nodes.table.create({ sdBlockId: crypto.randomUUID(), grid, tableLayout: 'fixed', tableStyleId: null,
    justification: 'left', borders: noBorders(),
    tableProperties: { tableWidth: { value: previousWidth, type: 'dxa' }, tableLayout: 'fixed', borders: noBorders(),
      tableIndent: { value: 0, type: 'dxa' }, cellMargins: margins(), tableCellSpacing: { value: 0, type: 'dxa' }, description: MARKER },
  }, schema.nodes.tableRow.create({ sdBlockId: crypto.randomUUID(), cantSplit: true, tableRowProperties: { cantSplit: true } }, cells));
  table.check();
  const expected = [...record.text].join('');
  let expectedText = '';
  for (let i = 0; i < expected.length; i++) if (!removed.some(range => i >= range.start && i < range.end)) expectedText += expected[i];
  if (sourceText(table) !== expectedText) fail('转换前后原文内容核验失败，未写入文档');
  return table;
}

function fieldTableSeparator(schema) {
  // Word merges directly adjacent w:tbl siblings even when the XML contains
  // separate fixed grids. A real empty paragraph keeps those grids independent.
  // One twip is the smallest native line spacing; there are no visible glyphs.
  return schema.nodes.paragraph.create({ sdBlockId: crypto.randomUUID(), paraId: null, textId: null,
    paragraphProperties: {
      spacing: { before: 0, after: 0, line: 1, lineRule: 'exact', beforeAutospacing: false, afterAutospacing: false },
      runProperties: { fontSize: 2, fontSizeCs: 2 },
      borders: Object.fromEntries(['top', 'left', 'bottom', 'right', 'between', 'bar'].map(side => [side, { val: 'nil', size: 0, color: '000000' }])),
      indent: { left: 0, right: 0, firstLine: 0, hanging: 0 },
      keepNext: false, keepLines: false, contextualSpacing: false,
    },
  });
}

function candidate(editor, snapshot, input) {
  const saved = live(editor, snapshot), plan = validatePlan(saved, input), schema = editor.state.schema;
  if (!['table', 'tableRow', 'tableCell', 'paragraph'].every(type => schema.nodes[type])) fail('当前内核缺少原生表格结构');
  const replacements = plan.rows.map(row => {
    const record = saved.selected.find(item => item.id === row.paragraphId);
    return { record, table: fieldTable(schema, record, row) };
  });
  return { saved, plan, replacements };
}

/** Reviewable, serializable summary; constructing a candidate does not mutate editor state. */
export function prepareFieldLayout(editor, snapshot, plan) {
  const result = candidate(editor, snapshot, plan);
  return { kind: 'field-layout', rows: result.plan.rows.map(row => ({ paragraphId: row.paragraphId,
    before: row.originalText, fields: row.fields.map(field => ({ label: field.label.text, value: field.value.text,
      startTwips: field.startTwips, endTwips: field.endTwips, labelAlignment: field.labelAlignment })),
    after: sourceText(result.replacements.find(item => item.record.id === row.paragraphId).table) })),
    structure: 'native-fixed-table-bottom-border', unsaved: true };
}

/** Each original field paragraph is one independently reviewable structural
 * change. Rebuilding uses the current neighboring tables to retain separators. */
export function prepareFieldLayoutReview(editor, snapshot, plan) {
  const { saved, replacements } = candidate(editor, snapshot, plan);
  return prepareNativeDocumentEditPlan(editor, { summary: `填写区域修改预览（${replacements.length} 处）`,
    targets: replacements.map(({ record, table }) => ({ id: record.id, kind: 'table', label: `填写区域 ${record.index + 1}`,
      from: record.pos, to: record.pos + record.node.nodeSize, after: `${sourceText(table)}\n原生固定列宽表格和下边框`,
      build(state, pos, nextPosition) {
        const current = state.doc.nodeAt(pos);
        if (!current?.eq(record.node)) fail('填写区域原文已变化，请重新生成');
        if (JSON.stringify(bodyLayout(editor, pos, pos + current.nodeSize)) !== saved.layoutKey) fail('页面布局已变化，请重新生成填写区域建议');
        const before = state.doc.resolve(pos).nodeBefore, after = state.doc.nodeAt(pos + current.nodeSize);
        const nodes = before?.type.name === 'table' ? [fieldTableSeparator(state.schema), table] : [table];
        if (after?.type.name === 'table' || nextPosition === pos + current.nodeSize) nodes.push(fieldTableSeparator(state.schema));
        return state.tr.replaceWith(pos, pos + current.nodeSize, nodes);
      } })) });
}

/** One real document transaction; acceptance must be controlled by the trusted GUI caller. */
export function applyFieldLayout(editor, snapshot, plan) {
  const { saved, replacements } = candidate(editor, snapshot, plan);
  if (typeof editor.dispatch !== 'function') fail('当前内核不支持字段结构事务');
  let tr = closeHistory(editor.state.tr);
  let firstTablePos = replacements[0].record.pos;
  for (let index = replacements.length - 1; index >= 0; index--) {
    const { record, table } = replacements[index], next = replacements[index + 1];
    // Keep both newly generated and existing neighboring tables independent.
    // Separators belong to this replacement; existing table nodes and any
    // intervening source paragraphs remain unchanged.
    const adjacent = next?.record.pos === record.pos + record.node.nodeSize;
    const before = saved.doc.maybeChild(record.index - 1), after = saved.doc.maybeChild(record.index + 1);
    const leading = before?.type.name === 'table' ? fieldTableSeparator(editor.state.schema) : null;
    const nodes = leading ? [leading, table] : [table];
    if (adjacent || after?.type.name === 'table') nodes.push(fieldTableSeparator(editor.state.schema));
    if (index === 0) firstTablePos += leading?.nodeSize ?? 0;
    tr.replaceWith(record.pos, record.pos + record.node.nodeSize, nodes);
  }
  // Put the caret into the first value cell; subsequent native input occupies
  // that cell while its fixed DOCX width and bottom border remain unchanged.
  const first = replacements[0];
  const valuePos = firstTablePos + 1 + 1 + first.table.firstChild.firstChild.nodeSize + 1 + 1;
  tr.setSelection(TextSelection.near(tr.doc.resolve(valuePos)));
  // Also verify the unaffected document prefix/suffix against the candidate.
  tr.doc.check();
  editor.dispatch(tr);
  if (editor.state.doc === saved.doc) fail('文档保护规则拒绝了填写字段修改');
  editor.dispatch(closeHistory(editor.state.tr));
  return true;
}

/** Native input is deliberately untouched; this hook supplies scoped layout annotations only. */
export function attachFieldLayoutInput(editor) {
  const key = new PluginKey('sourceryFieldLayout');
  const rootElement = () => editor.presentationEditor?.element ?? editor.view?.dom;
  const annotate = () => {
    const root = rootElement();
    if (!root?.querySelectorAll || editor.isDestroyed) return;
    // The painter may retain a line DOM node when a table loses its field
    // identity or positions change. Recompute these scoped hints from scratch.
    for (const line of root.querySelectorAll('[data-so-field-cell], [data-so-field-alignment]')) {
      line.removeAttribute('data-so-field-cell'); line.removeAttribute('data-so-field-alignment');
    }
    const tables = [];
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === 'table' && node.attrs.tableProperties?.description === MARKER) tables.push({ node, pos });
    });
    for (const element of root.querySelectorAll('.superdoc-table-fragment, table')) {
      const marker = element.hasAttribute('data-pm-start') ? element : element.querySelector('[data-pm-start]');
      const pos = Number(marker?.dataset.pmStart);
      const table = Number.isInteger(pos) && tables.find(item => pos > item.pos && pos < item.pos + item.node.nodeSize);
      if (!table) { element.removeAttribute('data-so-field-layout'); continue; }
      element.dataset.soFieldLayout = 'true';
      // 1.47.2's paginated cell divs have no cell class/data identity. Its
      // .superdoc-line elements do carry PM source positions. Resolve those
      // positions through the real model, instead of guessing DOM cell order.
      for (const line of element.querySelectorAll('.superdoc-line')) {
        const source = line.hasAttribute('data-pm-start') ? line : line.querySelector('[data-pm-start]');
        const at = Number(source?.dataset.pmStart);
        if (!Number.isInteger(at) || at <= table.pos || at >= table.pos + table.node.nodeSize) continue;
        const resolved = editor.state.doc.resolve(at);
        let cell;
        for (let depth = resolved.depth; depth > 0; depth--) if (resolved.node(depth).type.name === 'tableCell') { cell = resolved.node(depth); break; }
        const index = table.node.firstChild.content.content.indexOf(cell);
        if (index < 0) continue;
        line.dataset.soFieldCell = index % 2 ? 'value' : 'label';
        line.dataset.soFieldAlignment = cell.firstChild?.attrs.paragraphProperties?.justification ?? 'left';
      }
    }
  };
  const plugin = new Plugin({ key, view() { annotate(); return { update: annotate }; } });
  editor.registerPlugin(plugin);
  editor.on('transaction', annotate); editor.presentationEditor?.on('layoutUpdated', annotate); annotate();
  return () => {
    editor.off('transaction', annotate); editor.presentationEditor?.off('layoutUpdated', annotate); editor.unregisterPlugin(key);
    for (const element of rootElement()?.querySelectorAll?.('[data-so-field-layout], [data-so-field-cell]') ?? []) {
      element.removeAttribute('data-so-field-layout'); element.removeAttribute('data-so-field-cell'); element.removeAttribute('data-so-field-alignment');
    }
  };
}
