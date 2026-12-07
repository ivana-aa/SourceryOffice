import { helpers } from 'superdoc/super-editor';
import { closeHistory } from '@tiptap/pm/history';

const characterFields = ['fontFamily', 'fontSize', 'bold', 'italic', 'underline'];
const numericBounds = { fontSize: [6, 96], lineSpacing: [0.5, 4], spaceBefore: [0, 144], spaceAfter: [0, 144] };
const fields = new Set([...characterFields, 'alignment', ...Object.keys(numericBounds)]);

/** Accept a patch, never model supplied text, HTML, node attributes or commands. */
export function validateFormat(format) {
  if (!format || Object.getPrototypeOf(format) !== Object.prototype || !Object.keys(format).length) throw new Error('格式建议必须为非空对象');
  const result = {};
  for (const [field, value] of Object.entries(format)) {
    if (!fields.has(field)) throw new Error(`不支持的格式字段：${field}`);
    if (field === 'fontFamily') {
      if (typeof value !== 'string' || !value.trim() || value.length > 100 || /[\x00-\x1f\x7f;{}<>]/.test(value)) throw new Error('字体名称无效');
      result[field] = value.trim();
    } else if (field in numericBounds) {
      const [min, max] = numericBounds[field];
      if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) throw new Error(`${field} 超出支持范围`);
      result[field] = value;
    } else if (field === 'alignment') {
      if (!['left', 'center', 'right', 'justify'].includes(value)) throw new Error('段落对齐方式无效');
      result[field] = value;
    } else {
      if (typeof value !== 'boolean') throw new Error(`${field} 必须为布尔值`);
      result[field] = value;
    }
  }
  return result;
}

function enabled(value) {
  const token = typeof value === 'object' && value !== null ? value['w:val'] ?? value.val : value;
  return token !== undefined && token !== null && ![false, 0, '0', 'false', 'none', 'off'].includes(token);
}

function runFormat(editor, position) {
  const { resolvedRunProperties: properties = {} } = helpers.getFormattingStateAtPos(editor.state, position, editor);
  const props = properties ?? {};
  const family = props.fontFamily;
  const slots = typeof family === 'string' ? [family] : ['ascii', 'hAnsi', 'eastAsia', 'cs'].map(slot => family?.[slot]).filter(Boolean);
  // One global font cannot describe different script slots. Omit that field
  // rather than reporting the Latin slot as the paragraph's Chinese font.
  const fontFamily = slots.length && slots.every(value => value === slots[0]) ? slots[0] : undefined;
  return {
    ...(fontFamily ? { fontFamily } : {}),
    ...(typeof props.fontSize === 'number' ? { fontSize: props.fontSize / 2 } : {}),
    bold: enabled(props.bold), italic: enabled(props.italic), underline: enabled(props.underline),
  };
}

function mergeProperties(base, patch) {
  const next = { ...base, ...patch };
  for (const key of ['spacing', 'runProperties', 'indent']) {
    if (patch?.[key]) next[key] = { ...base?.[key], ...patch[key] };
  }
  return next;
}

// Published converter style definitions retain their OOXML units. Resolve only
// the paragraph fields we expose; never mutate a shared style definition.
export function paragraphProperties(editor, paragraph) {
  const direct = paragraph.attrs.paragraphProperties ?? {};
  const linked = editor.converter?.translatedLinkedStyles;
  if (!linked?.styles) return direct;
  const chain = [], seen = new Set();
  let id = direct.styleId ?? 'Normal';
  while (id && !seen.has(id)) {
    seen.add(id);
    const style = linked.styles[id];
    if (!style) break;
    chain.unshift(style.paragraphProperties ?? {});
    id = style.basedOn;
  }
  return [...chain, direct].reduce(mergeProperties, linked.docDefaults?.paragraphProperties ?? {});
}

function paragraphFormat(editor, paragraph, runs, position) {
  const format = runs.length ? { ...runs[0].format } : runFormat(editor, position);
  for (const field of characterFields) {
    if (runs.some(run => run.format[field] !== format[field])) delete format[field];
  }
  const props = paragraphProperties(editor, paragraph), spacing = props.spacing ?? {};
  const rtl = props.rightToLeft === true;
  const alignment = { both: 'justify', start: rtl ? 'right' : 'left', end: rtl ? 'left' : 'right',
    ...(rtl ? { left: 'right', right: 'left' } : {}) }[props.justification] ?? props.justification ?? (rtl ? 'right' : 'left');
  return { ...format, alignment,
    ...((!spacing.lineRule || spacing.lineRule === 'auto') && spacing.line != null ? { lineSpacing: Number(spacing.line) / 240 } : {}),
    ...(!spacing.beforeAutospacing && spacing.beforeLines == null ? { spaceBefore: Number(spacing.before ?? 0) / 20 } : {}),
    ...(!spacing.afterAutospacing && spacing.afterLines == null ? { spaceAfter: Number(spacing.after ?? 0) / 20 } : {}),
  };
}

/** Read neighboring paragraph styles without moving the user's selection. */
export function describeParagraphFormat(editor, paragraph, from) {
  const runs=[];
  paragraph.descendants((node,offset)=>{
    if(!node.isText||runs.length>=32)return;
    runs.push({text:node.text.slice(0,200),format:runFormat(editor,from+offset+2)});
  });
  return {format:paragraphFormat(editor,paragraph,runs,from+1),runs};
}

/** Read an actual user formatting operation, including text selections and future typing marks. */
export function captureManualFormat(editor,reference=null){
  const state=editor?.state,selection=state?.selection;
  if(!state||editor.isDestroyed||editor.options?.documentMode==='viewing'||selection?.toJSON?.().type!=='text'||selection.$from.depth<1||selection.$to.depth<1)return null;
  const index=reference?.index??selection.$from.index(0),paragraph=state.doc.child(index);
  if(paragraph.type.name!=='paragraph'||(!reference&&paragraph!==selection.$to.node(1))||reference&&paragraph.textContent!==reference.text)return null;
  let from=0;for(let i=0;i<index;i++)from+=state.doc.child(i).nodeSize;
  const runs=[];let offsetText=0,start=reference?.start,end=reference?.end,position=selection.head;
  paragraph.descendants((node,offset)=>{
    const pos=from+offset+1;
    if(!node.isText)return;
    if(!reference){
      if(start===undefined&&selection.from<=pos+node.nodeSize)start=offsetText+Math.max(0,selection.from-pos);
      if(end===undefined&&selection.to<=pos+node.nodeSize)end=offsetText+Math.max(0,selection.to-pos);
    }
    const a=start??0,b=end??paragraph.textContent.length;
    if(reference?offsetText<b&&offsetText+node.nodeSize>a:pos<selection.to&&pos+node.nodeSize>selection.from)runs.push({format:runFormat(editor,pos+Math.max(0,a-offsetText)+1)});
    if(reference&&a>=offsetText&&a<=offsetText+node.nodeSize)position=pos+(a-offsetText)+1;
    offsetText+=node.nodeSize;
  });
  start??=paragraph.textContent.length;end??=paragraph.textContent.length;
  const format=paragraphFormat(editor,paragraph,runs,position);
  if(start===end&&state.storedMarks!==null){
    for(const key of ['bold','italic','underline']){
      const mark=state.storedMarks.find(item=>item.type.name===key);
      format[key]=Boolean(mark&&(key==='underline'?mark.attrs.underlineType!=='none':enabled(mark.attrs.value??true)));
    }
    const attrs=state.storedMarks.find(item=>item.type.name==='textStyle')?.attrs;
    if(attrs?.fontFamily){
      const names=[attrs.fontFamily,attrs.eastAsiaFontFamily,attrs.csFontFamily].filter(Boolean).map(name=>name.split(',')[0].trim().replace(/^['"]|['"]$/g,''));
      if(names.every(name=>name===names[0]))format.fontFamily=names[0];else delete format.fontFamily;
    }
    if(attrs?.fontSize&&Number.isFinite(parseFloat(attrs.fontSize)))format.fontSize=parseFloat(attrs.fontSize);
  }
  if(format.fontFamily)format.fontFamily=format.fontFamily.split(',')[0].trim().replace(/^['"]|['"]$/g,'');
  return{index,start,end,selection:JSON.stringify([index,start,end]),text:paragraph.textContent,styleId:paragraph.attrs.paragraphProperties?.styleId??'',format};
}

/** Snapshot internal identities separately from the minimal serializable payload. */
export function captureParagraph(editor) {
  const state = editor?.state, options = editor?.options;
  if (!state || editor.isDestroyed || options?.isHeaderOrFooter || options?.headerFooterType || options?.isChildEditor ||
      options?.parentEditor || options?.documentMode === 'viewing' || options?.editable === false) return null;
  const selection = state.selection;
  // The published browser bundle contains a separate PM class identity. Its
  // public selection contract is stable across those package boundaries.
  let serialized;
  try { serialized = selection?.toJSON?.(); } catch { return null; }
  if (serialized?.type !== 'text' || selection.empty !== true || !Number.isInteger(serialized.anchor) ||
      !Number.isInteger(serialized.head) || serialized.anchor !== serialized.head || selection.anchor !== serialized.anchor ||
      selection.head !== serialized.head || selection.from !== serialized.head || selection.to !== serialized.head ||
      selection.$head?.pos !== serialized.head || selection.$anchor?.pos !== serialized.anchor || !(selection.$head.depth >= 1)) return null;
  const paragraph = selection.$head.node(1);
  if (paragraph.type.name !== 'paragraph') return null;
  if (paragraph.textContent.length > 4000) return null;
  const from = selection.$head.before(1), to = from + paragraph.nodeSize;
  const runs = [];
  paragraph.descendants((node, offset) => {
    if (!node.isText) return;
    const format = runFormat(editor, from + offset + 2), previous = runs.at(-1);
    if (previous && JSON.stringify(previous.format) === JSON.stringify(format)) previous.text += node.text;
    else runs.push({ text: node.text, format });
  });
  if (runs.length > 128) return null;
  const payload = { text: paragraph.textContent, format: paragraphFormat(editor, paragraph, runs, selection.head), runs };
  const key = JSON.stringify([from, selection.head, paragraph.toJSON(), payload]);
  return { doc: state.doc, paragraph, from, to, selection: selection.head, key, payload, _editor: editor };
}

function patchMarks(schema, marks, format) {
  let next = marks;
  const replace = (type, attrs) => { next = type.create(attrs).addToSet(type.removeFromSet(next)); };
  if ('fontFamily' in format || 'fontSize' in format) {
    const type = schema.marks.textStyle;
    const attrs = { ...type.isInSet(next)?.attrs };
    if ('fontFamily' in format) Object.assign(attrs, { fontFamily: format.fontFamily, eastAsiaFontFamily: null, csFontFamily: null });
    // setFontSize() in 1.47.2 clamps to 8pt. The schema and DOCX exporter support
    // 6pt, so construct that same supported mark without the toolbar clamp.
    if ('fontSize' in format) attrs.fontSize = `${format.fontSize}pt`;
    replace(type, attrs);
  }
  for (const field of ['bold', 'italic', 'underline']) {
    if (!(field in format)) continue;
    const type = schema.marks[field], attrs = { ...type.isInSet(next)?.attrs };
    if (field === 'underline') attrs.underlineType = format[field] ? (attrs.underlineType && attrs.underlineType !== 'none' ? attrs.underlineType : 'single') : 'none';
    else attrs.value = format[field] ? null : '0';
    replace(type, attrs);
  }
  return next;
}

function patchRunProperties(properties, format) {
  const next = { ...properties };
  if ('fontFamily' in format) next.fontFamily = { ascii: format.fontFamily, hAnsi: format.fontFamily, eastAsia: format.fontFamily, cs: format.fontFamily };
  if ('fontSize' in format) next.fontSize = next.fontSizeCs = format.fontSize * 2;
  for (const field of ['bold', 'italic']) if (field in format) next[field] = format[field];
  if ('underline' in format) next.underline = { 'w:val': format.underline ? 'single' : 'none' };
  return next;
}

/** All guards and construction run before the single public editor dispatch. */
export function applyParagraphFormat(editor, snapshot, patch) {
  const format = validateFormat(patch), current = captureParagraph(editor);
  if (!current || snapshot?._editor !== editor || current.doc !== snapshot.doc || current.paragraph !== snapshot.paragraph ||
      current.key !== snapshot.key || current.selection !== snapshot.selection) throw new Error('格式建议已过期，请重新获取');
  const state = editor.state, schema = state.schema;
  if (typeof editor.dispatch !== 'function') throw new Error('内核不支持格式事务');
  for (const field of characterFields) {
    const type = field === 'fontSize' || field === 'fontFamily' ? 'textStyle' : field;
    if (field in format && !schema.marks[type]) throw new Error(`内核不支持格式字段：${field}`);
  }
  const tr = state.tr, attrs = current.paragraph.attrs;
  let properties = { ...attrs.paragraphProperties }, paragraphChanged = false;
  const existing = current.payload.format;
  if ('alignment' in format && format.alignment !== existing.alignment) {
    const rtl = paragraphProperties(editor, current.paragraph).rightToLeft === true;
    properties.justification = format.alignment === 'justify' ? 'both' : rtl ? ({ left: 'right', right: 'left' }[format.alignment] ?? format.alignment) : format.alignment;
    paragraphChanged = true;
  }
  for (const [field, property, scale] of [['lineSpacing', 'line', 240], ['spaceBefore', 'before', 20], ['spaceAfter', 'after', 20]]) {
    if (!(field in format) || format[field] === existing[field]) continue;
    properties.spacing = { ...properties.spacing, [property]: format[field] * scale };
    if (field === 'lineSpacing') properties.spacing.lineRule = 'auto';
    else {
      const resolvedSpacing = paragraphProperties(editor, current.paragraph).spacing ?? {};
      if (resolvedSpacing[`${property}Lines`] != null) throw new Error('当前段落使用行数段距，内核不能保证点数段距覆盖，已拒绝');
      if (resolvedSpacing[`${property}Autospacing`]) properties.spacing[`${property}Autospacing`] = false;
    }
    paragraphChanged = true;
  }
  const characterPatch = Object.fromEntries(characterFields.filter(field => field in format).map(field => [field, format[field]]));
  const textNodes = [];
  current.paragraph.descendants((node, offset) => {
    if (node.isText) textNodes.push({ node, pos: current.from + offset + 1 });
  });
  if (!textNodes.length && Object.keys(characterPatch).some(field => characterPatch[field] !== existing[field])) {
    properties.runProperties = patchRunProperties(properties.runProperties, characterPatch);
    paragraphChanged = true;
  }
  if (paragraphChanged) tr.setNodeMarkup(current.from, undefined, { ...attrs, paragraphProperties: properties });
  for (const { node, pos } of textNodes) {
    const actual = runFormat(editor, pos + 1);
    const changes = Object.fromEntries(Object.entries(characterPatch).filter(([field, value]) => actual[field] !== value));
    if (!Object.keys(changes).length) continue;
    const marks = patchMarks(schema, node.marks, changes);
    // Change only requested mark types on text. Inline objects, links, other
    // character properties and run boundaries stay in the original structure.
    const markNames = new Set(Object.keys(changes).map(field => field === 'fontFamily' || field === 'fontSize' ? 'textStyle' : field));
    for (const name of markNames) {
      const type = schema.marks[name];
      const original = type.isInSet(node.marks), replacement = type.isInSet(marks);
      if (original) tr.removeMark(pos, pos + node.nodeSize, original);
      // The high-level addMark scans enclosing inline run marks too. Imported
      // runs can have an empty textStyle wrapper; removing it creates an undo
      // inverse which overwrites the restored text's original font. Keep only
      // the native AddMarkSteps, with an exact removal of this text's old mark.
      const probe = state.tr.addMark(pos, pos + node.nodeSize, replacement);
      for (const step of probe.steps) if (step.toJSON().stepType === 'addMark') tr.step(step);
    }
  }
  if (!tr.docChanged) return false;
  // map() constructs the selection using the editor's own PM bundle.
  tr.setSelection(state.selection.map(tr.doc, tr.mapping));
  if (Object.keys(characterPatch).length) tr.setStoredMarks(patchMarks(schema, state.storedMarks ?? state.selection.$head.marks(), characterPatch));
  else if (state.storedMarks !== null) tr.setStoredMarks(state.storedMarks);
  closeHistory(tr);
  editor.dispatch(tr);
  if (editor.state.doc === state.doc || editor.state.doc.eq(state.doc)) throw new Error('内核拒绝了格式事务');
  return true;
}
