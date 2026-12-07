import { closeHistory } from '@tiptap/pm/history';
import { helpers } from 'superdoc/super-editor';

// Bounds apply to interactive operations, not to the size of a DOCX package.
const MAX_NEEDLE = 10000, MAX_REPLACEMENT = 100000, MAX_MATCHES = 10000, MAX_PASTE = 2 * 1024 * 1024;
const issuedScopes = new WeakSet(), issuedResults = new WeakSet(), issuedTargets = new WeakSet(), issuedReplacements = new WeakSet(), issuedBatchReplacements = new WeakSet();

function stateOf(editor) {
  const state = editor?.state;
  if (!state?.doc || typeof editor.dispatch !== 'function' || editor.isDestroyed) throw new Error('文档编辑内核未就绪');
  return state;
}
const isContentControl = node => ['structuredContent', 'structuredContentBlock'].includes(node.type.name);
function assertWritable(editor, ranges) {
  const state = stateOf(editor);
  // OOXML restrictions can change independently of the current document node.
  // The installed engine only enforces some modes at runtime, so never infer
  // permission from editable=true or editingRestriction.runtimeEnforced=false.
  let protection;
  try { protection = editor.doc.protection.get(); }
  catch { throw new Error('无法确认文档保护状态，已拒绝修改'); }
  if (typeof protection?.editingRestriction?.enforced !== 'boolean' ||
      typeof protection.editingRestriction.formattingRestricted !== 'boolean' ||
      typeof protection?.writeProtection?.enabled !== 'boolean') throw new Error('文档保护状态无效，已拒绝修改');
  if (protection.editingRestriction.enforced || protection.editingRestriction.formattingRestricted || protection.writeProtection.enabled)
    throw new Error('文档存在编辑或格式保护，已拒绝修改');
  if (editor.options?.editable === false || editor.options?.documentMode === 'viewing') throw new Error('当前文档只读，已拒绝修改');
  for (const { from, to } of ranges) {
    let containsControl = false;
    for (const pos of [from, to]) {
      const resolved = state.doc.resolve(pos);
      for (let depth = resolved.depth; depth > 0; depth--) if (isContentControl(resolved.node(depth))) containsControl = true;
    }
    if (from !== to) state.doc.nodesBetween(from, to, node => { if (isContentControl(node)) containsControl = true; });
    if (containsControl) throw new Error('此工具暂不支持内容控件内的修改，请使用内核的内容控件功能');
  }
}
function textSelection(selection) {
  const json = selection?.toJSON?.();
  return json?.type === 'text' && Number.isInteger(json.anchor) && Number.isInteger(json.head) &&
    selection.$from && selection.$to && typeof selection.constructor?.create === 'function';
}

/** A selected range stays frozen while focus moves into the search panel. */
export function captureEditingScope(editor, mode = 'document') {
  const state = stateOf(editor);
  if (!['document', 'selection'].includes(mode)) throw new Error('不支持的查找范围');
  if (mode === 'selection' && (!textSelection(state.selection) || state.selection.empty)) throw new Error('请先选择正文中的文字选区');
  const scope = Object.freeze({ editor, doc: state.doc, mode,
    from: mode === 'document' ? 0 : state.selection.from,
    to: mode === 'document' ? state.doc.content.size : state.selection.to });
  issuedScopes.add(scope);
  return scope;
}
function assertScope(editor, scope) {
  const state = stateOf(editor);
  if (!scope || !issuedScopes.has(scope) || scope.editor !== editor) throw new Error('查找范围无效，请重新选择');
  if (scope.doc !== state.doc) throw new Error('查找范围已过期，请重新查找');
  if (!Number.isInteger(scope.from) || !Number.isInteger(scope.to) || scope.from < 0 || scope.to < scope.from || scope.to > state.doc.content.size) throw new Error('查找范围无效');
  return state;
}

/** Searchable text is joined across runs, but images, fields, breaks and
 * paragraph boundaries terminate a segment. Positions remain native PM positions. */
function textSegments(doc, scope) {
  const segments = [];
  doc.descendants((paragraph, paragraphPos) => {
    if (paragraph.type.name !== 'paragraph') return;
    let segment = null;
    const walk = (node, from) => {
      if (node.isText) {
        const to = from + node.nodeSize;
        const a = Math.max(from, scope.from), b = Math.min(to, scope.to);
        if (a >= b) { segment = null; return; }
        if (!segment) { segment = { text: '', chunks: [] }; segments.push(segment); }
        const value = node.text.slice(a - from, b - from);
        segment.chunks.push({ start: segment.text.length, from: a, length: value.length });
        segment.text += value;
      } else if (node.type.name === 'run') {
        node.forEach((child, offset) => walk(child, from + offset + 1));
      } else if (isContentControl(node)) {
        // Read controlled text while keeping its boundary separate from the
        // surrounding paragraph. Writes are rejected independently below.
        segment = null;
        node.forEach((child, offset) => walk(child, from + offset + 1));
        segment = null;
      } else {
        segment = null;
      }
    };
    paragraph.forEach((node, offset) => walk(node, paragraphPos + offset + 1));
    return false;
  });
  return segments;
}
function positionAt(segment, offset, end = false) {
  for (const chunk of segment.chunks) {
    if (offset >= chunk.start && (offset < chunk.start + chunk.length || end && offset === chunk.start + chunk.length))
      return chunk.from + offset - chunk.start;
  }
  throw new Error('无法定位匹配文字');
}
export function findMatches(editor, needle, scope = captureEditingScope(editor), { overlapping = false } = {}) {
  assertScope(editor, scope);
  if (typeof needle !== 'string' || !needle.length || needle.length > MAX_NEEDLE || /[\r\n]/.test(needle)) throw new Error('查找文字需要为 1–10000 个字符，暂不跨段查找');
  const matches = [];
  for (const segment of textSegments(scope.doc, scope)) {
    let offset = 0;
    while ((offset = segment.text.indexOf(needle, offset)) !== -1) {
      if (matches.length === MAX_MATCHES) throw new Error('匹配超过 10000 处，请缩小查找范围');
      matches.push(Object.freeze({ from: positionAt(segment, offset), to: positionAt(segment, offset + needle.length, true) }));
      offset += overlapping ? 1 : needle.length;
    }
  }
  const result = Object.freeze({ scope, doc: scope.doc, needle, matches: Object.freeze(matches) });
  issuedResults.add(result);
  return result;
}
function assertResult(editor, result, index) {
  if (!result || !issuedResults.has(result)) throw new Error('匹配结果无效');
  const state = assertScope(editor, result.scope);
  if (index !== null && (!Number.isInteger(index) || index < 0 || index >= result.matches.length)) throw new Error('匹配序号无效');
  return state;
}
export function navigateMatch(editor, result, index) {
  const state = assertResult(editor, result, index), match = result.matches[index];
  if (!textSelection(state.selection)) throw new Error('请先把光标放入正文，再定位匹配');
  const selection = state.selection.constructor.create(state.doc, match.from, match.to);
  editor.dispatch(state.tr.setSelection(selection).scrollIntoView().setMeta('addToHistory', false));
  return match;
}
/** index=null replaces every non-overlapping literal match; all validation and
 * candidate construction happen before the single public kernel dispatch. */
export function prepareReplaceMatches(editor, result, replacement, index = null) {
  const state = assertResult(editor, result, index);
  if (typeof replacement !== 'string' || replacement.length > MAX_REPLACEMENT || /[\r\n]/.test(replacement)) throw new Error('替换文字过长或包含换行，暂不支持跨段替换');
  const matches = index === null ? result.matches : [result.matches[index]];
  assertWritable(editor, matches);
  const tr = state.tr;
  for (let i = replacement === result.needle ? -1 : matches.length - 1; i >= 0; i--) {
    const { from, to } = matches[i];
    const marks = state.doc.resolve(from).marks();
    if (replacement) tr.replaceWith(from, to, state.schema.text(replacement, marks));
    else tr.delete(from, to);
  }
  tr.setSelection(state.selection.map(tr.doc, tr.mapping));
  const prepared=Object.freeze({editor,doc:state.doc,selection:state.selection,result,index,replacement,transaction:closeHistory(tr),count:replacement===result.needle?0:matches.length});
  issuedBatchReplacements.add(prepared);return prepared;
}
export function applyReplaceMatches(editor,prepared){
  const state=stateOf(editor);
  if(!issuedBatchReplacements.has(prepared)||prepared.editor!==editor||prepared.doc!==state.doc||prepared.selection!==state.selection)throw new Error('替换预览已过期或已经使用');
  const matches=prepared.index===null?prepared.result.matches:[prepared.result.matches[prepared.index]];
  assertResult(editor,prepared.result,prepared.index);assertWritable(editor,matches);issuedBatchReplacements.delete(prepared);
  if(!prepared.count)return 0;
  editor.dispatch(prepared.transaction);
  if(editor.state.doc===state.doc)throw new Error('内核拒绝了替换事务');
  return prepared.count;
}
export function replaceMatches(editor,result,replacement,index=null){
  return applyReplaceMatches(editor,prepareReplaceMatches(editor,result,replacement,index));
}

/** Preflight the exact native operation shown by the agent's accept button.
 * Multiline text has a deliberately narrower range contract than ordinary
 * inline replacement: one complete text-only paragraph. This never rebuilds a
 * table/cell or serializes the rest of the document through text or HTML. */
export function prepareTextReplacement(editor, result, replacement) {
  const state = assertResult(editor, result, null);
  if (result.matches.length !== 1) throw new Error('原文必须唯一匹配，请扩大定位范围');
  if (typeof replacement !== 'string' || replacement.length > MAX_REPLACEMENT) throw new Error('替换文字过长或无效');
  const match = result.matches[0];
  assertWritable(editor, [match]);
  const tr = state.tr, { from, to } = match;
  if (/[\r\n]/.test(replacement)) {
    const start = state.doc.resolve(from), end = state.doc.resolve(to);
    let depth = start.depth;
    while (depth > 0 && start.node(depth).type.name !== 'paragraph') depth--;
    const paragraph = depth ? start.node(depth) : null;
    let textOnly = Boolean(paragraph);
    paragraph?.descendants(node => { if (!['run', 'text'].includes(node.type.name)) textOnly = false; });
    if (!paragraph || end.depth < depth || end.node(depth) !== paragraph || !textOnly || paragraph.textContent !== result.needle)
      throw new Error('多段文字需要唯一定位一个完整段落；含图片、字段或其他对象的段落请缩小修改范围');
    const Paragraph = state.schema.nodes.paragraph, Run = state.schema.nodes.run;
    if (!Paragraph || !Run) throw new Error('内核不支持多段文字替换');
    const lines = replacement.replace(/\r\n?/g, '\n').split('\n');
    // The leading paragraph retains all native attributes and marks. In
    // particular, a "heading\nbody" proposal leaves the heading node intact.
    if (lines[0] !== result.needle) {
      if (lines[0]) tr.replaceWith(from, to, state.schema.text(lines[0], start.marks()));
      else tr.delete(from, to);
    }
    // OOXML's next style describes the paragraph created after this heading.
    // Copy neither the heading's direct marks nor a neighboring blank's direct
    // formatting (templates may use colored/italic instructions there). With
    // no valid next style, native paragraph defaults supply ordinary body text.
    const styles = editor.converter?.translatedLinkedStyles?.styles;
    const next = styles?.[paragraph.attrs.paragraphProperties?.styleId]?.next;
    const paragraphProperties = typeof next === 'string' && styles?.[next]?.type === 'paragraph' ? { styleId: next } : null;
    const paragraphs = lines.slice(1).map(line => Paragraph.create({ paragraphProperties },
      Run.create(null, line ? state.schema.text(line) : null)));
    tr.insert(tr.mapping.map(start.after(depth)), paragraphs);
    tr.doc.check();
  } else if (replacement !== result.needle) {
    if (replacement) {
      // Keep unchanged labels and run properties; inherit from the value area.
      const original=result.needle;let prefix=0,suffix=0;
      while(prefix<original.length&&prefix<replacement.length&&original[prefix]===replacement[prefix])prefix++;
      while(suffix<original.length-prefix&&suffix<replacement.length-prefix&&original[original.length-1-suffix]===replacement[replacement.length-1-suffix])suffix++;
      const spans=[];let offset=0;
      state.doc.nodesBetween(from,to,(node,pos)=>{if(!node.isText)return;const a=Math.max(pos,from),b=Math.min(pos+node.nodeSize,to);if(b>a){spans.push({from:a,to:b,start:offset,end:offset+b-a,node});offset+=b-a;}});
      const position=(index,end=false)=>{const span=spans.find(item=>end?index>item.start&&index<=item.end:index>=item.start&&index<item.end);return span?span.from+index-span.start:index===offset?spans.at(-1)?.to:from;};
      const start=position(prefix),end=position(original.length-suffix,true),insert=replacement.slice(prefix,replacement.length-suffix);
      const target=spans.find(item=>prefix>=item.start&&prefix<item.end)??spans.at(-1);
      let marks=target?.node.marks??state.doc.resolve(start).marks();
      if(insert&&/^[_＿]+/.test(original.slice(prefix))&&state.schema.marks.underline&&!state.schema.marks.underline.isInSet(marks))marks=state.schema.marks.underline.create({underlineType:'single'}).addToSet(marks);
      if(insert)tr.replaceWith(start,end,state.schema.text(insert,marks));else if(start<end)tr.delete(start,end);
    }
    else tr.delete(from, to);
  }
  tr.setSelection(state.selection.map(tr.doc, tr.mapping));
  const prepared = Object.freeze({ editor, doc: state.doc, selection: state.selection, result, transaction: closeHistory(tr) });
  issuedReplacements.add(prepared);
  return prepared;
}

/** Only the trusted UI receives a prepared operation. Recheck native scope,
 * protection and selection immediately before its single document dispatch. */
export function applyTextReplacement(editor, prepared) {
  const state = stateOf(editor);
  if (!prepared || !issuedReplacements.has(prepared) || prepared.editor !== editor || prepared.doc !== state.doc || prepared.selection !== state.selection)
    throw new Error('修改预览已过期，请重新生成');
  assertResult(editor, prepared.result, null);
  assertWritable(editor, prepared.result.matches);
  issuedReplacements.delete(prepared);
  if (!prepared.transaction.docChanged) return false;
  editor.dispatch(prepared.transaction);
  if (editor.state.doc === state.doc) throw new Error('内核拒绝了替换事务');
  // A following native keystroke is a different user action in undo history.
  editor.dispatch(closeHistory(editor.state.tr));
  return true;
}

/** Exact body text is a locator, independent of the browser caret/focus. */
export function prepareMatchedTextFormat(editor,{searches,format}={}){
 const state=stateOf(editor);
 if(!Array.isArray(searches)||!searches.length||searches.length>40||new Set(searches).size!==searches.length||!format||Object.keys(format).length===0||Object.keys(format).some(key=>!['underline','bold','italic'].includes(key)||typeof format[key]!=='boolean'))throw new Error('精确文字格式需要 1–40 个不同原文和下划线/粗体/斜体布尔格式');
 const matches=searches.map(search=>{const result=findMatches(editor,search,captureEditingScope(editor));if(result.matches.length!==1)throw new Error('每个填写值必须唯一匹配，请提供更精确的原文');return result.matches[0];}).sort((a,b)=>a.from-b.from);
 if(matches.some((item,index)=>index&&item.from<matches[index-1].to))throw new Error('文字格式目标不可重叠');
 assertWritable(editor,matches);const tr=state.tr;
 for(const match of matches)for(const [name,enabled]of Object.entries(format)){const type=state.schema.marks[name];if(!type)throw new Error('当前内核不支持此文字格式');tr.addMark(match.from,match.to,type.create(name==='underline'?{underlineType:enabled?'single':'none'}:{value:enabled?null:'0'}));}
 tr.doc.check();tr.setSelection(state.selection.map(tr.doc,tr.mapping));
 return{transaction:closeHistory(tr),count:matches.length};
}

export function applyMatchedTextFormat(editor,input){const prepared=prepareMatchedTextFormat(editor,input),before=editor.state.doc;if(prepared.transaction.doc.eq(before))return{changed:false,count:0};editor.dispatch(prepared.transaction);editor.dispatch(closeHistory(editor.state.tr));return{changed:!editor.state.doc.eq(before),count:prepared.count};}

export function capturePasteTarget(editor) {
  const state = stateOf(editor), selection = state.selection;
  if (!textSelection(selection)) throw new Error('请把光标或文字选区放在正文中');
  let paragraph = null, run = null;
  for (let depth = selection.$from.depth; depth > 0; depth--) {
    const node = selection.$from.node(depth);
    if (node.type.name === 'run' && !run) run = node;
    if (node.type.name === 'paragraph') { paragraph = node; break; }
  }
  if (!paragraph) throw new Error('粘贴位置必须在段落内');
  const target = Object.freeze({ editor, doc: state.doc, selection, from: selection.from, to: selection.to,
    paragraph, run, marks: state.storedMarks ?? selection.$from.marks(),
    resolved: helpers.getFormattingStateAtPos(state, selection.from, editor).resolvedRunProperties ?? {} });
  issuedTargets.add(target); return target;
}
function assertTarget(editor, target) {
  const state = stateOf(editor);
  if (!target || !issuedTargets.has(target) || target.editor !== editor || target.doc !== state.doc || !state.selection.eq(target.selection)) throw new Error('粘贴目标已过期，请重新选择');
  return state;
}

/** Keep semantic emphasis, links and inline objects. Remove source typeface,
 * size and paragraph layout; native slice payloads must not bypass this edit. */
export function prepareMatchHtml(html, document = globalThis.document) {
  if (typeof html !== 'string' || html.length > MAX_PASTE) throw new Error('剪贴板 HTML 过大或无效');
  if (!document?.createElement) throw new Error('匹配格式粘贴需要原生编辑界面');
  const container = document.createElement('div'); container.innerHTML = html;
  container.querySelectorAll('meta,style,script,link').forEach(el => el.remove());
  // Payload attributes can be attached either to hidden metadata spans or to
  // a visible wrapper. Delete only hidden carriers, never their visible peers.
  for (const element of container.querySelectorAll('[data-superdoc-slice],[data-superdoc-body-sect-pr],[data-superdoc-media],[data-sd-body-sect-pr],[data-sd-superdoc-media]')) {
    if (element.hidden || element.style?.display === 'none') element.remove();
  }
  for (const element of container.querySelectorAll('*')) {
    for (const attribute of [...element.attributes]) {
      if (/^on/i.test(attribute.name) || /^(?:class|id|align|face|size|data-pm-slice|data-sd-|data-superdoc-|data-style)/i.test(attribute.name)) element.removeAttribute(attribute.name);
    }
    if (!element.style) continue;
    const semantic = {};
    for (const property of ['font-weight', 'font-style', 'text-decoration', 'text-decoration-line', 'color', 'background-color', 'vertical-align']) {
      if (element.style.getPropertyValue(property)) semantic[property] = element.style.getPropertyValue(property);
    }
    element.removeAttribute('style');
    for (const [property, value] of Object.entries(semantic)) element.style.setProperty(property, value);
  }
  return container.innerHTML;
}
function matchDestination(tr, target) {
  const from = tr.mapping.map(target.from, -1), to = tr.mapping.map(target.to, 1), schema = tr.doc.type.schema;
  const family = target.resolved.fontFamily;
  const fontAttrs = { fontFamily: typeof family === 'string' ? family : family?.ascii ?? family?.hAnsi ?? null,
    eastAsiaFontFamily: typeof family === 'string' ? null : family?.eastAsia ?? null,
    csFontFamily: typeof family === 'string' ? null : family?.cs ?? null,
    fontSize: typeof target.resolved.fontSize === 'number' ? `${target.resolved.fontSize / 2}pt` : null };
  const nodes = [];
  tr.doc.nodesBetween(from, to, (node, pos) => { nodes.push({ node, pos }); });
  for (const { node, pos } of nodes) {
    if (node.type.name === 'paragraph') tr.setNodeMarkup(pos, undefined, { ...node.attrs, paragraphProperties: target.paragraph.attrs.paragraphProperties });
    if (node.type.name === 'run') {
      const props = { ...node.attrs.runProperties };
      delete props.styleId; delete props.fontFamily; delete props.fontSize; delete props.fontSizeCs;
      tr.setNodeMarkup(pos, undefined, { ...node.attrs, runProperties: props });
    }
    if (node.isText && schema.marks.textStyle) {
      const a = Math.max(pos, from), b = Math.min(pos + node.nodeSize, to), type = schema.marks.textStyle;
      const existing = type.isInSet(node.marks);
      if (existing) tr.removeMark(a, b, existing);
      const next = type.create({ ...existing?.attrs, ...fontAttrs });
      // addMark() also scans enclosing run marks. Apply only its AddMark steps
      // so an empty run-level textStyle does not create an undo inverse that
      // overwrites the original text's font (same boundary as format-adapter).
      const probe = new tr.constructor({ doc: tr.doc, selection: tr.selection, storedMarks: tr.storedMarks }).addMark(a, b, next);
      for (const step of probe.steps) if (step.toJSON().stepType === 'addMark') tr.step(step);
    }
  }
}
function sameProperty(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a), other = Object.keys(b);
  return keys.length === other.length && keys.every(key => Object.hasOwn(b, key) && sameProperty(a[key], b[key]));
}
// Audited against the pinned SuperDoc 1.47.2 normalizer: these properties are
// re-derived from marks. Companion complex-script flags and transient style IDs
// can also be cleared. Every OTHER run property is copied through that core's
// existing-property branch, including lang and unknown metadata. Re-audit this
// boundary when upgrading the editor; real DOCX/metadata regressions cover it.
const nativeDerivedProperties = new Set(['strike', 'italic', 'bold', 'underline', 'highlight', 'textTransform', 'color',
  'fontSize', 'fontSizeCs', 'letterSpacing', 'fontFamily', 'vertAlign', 'position', 'styleId', 'boldCs', 'italicCs']);
function assertNativePasteFormatting(editor, state, target) {
  const paragraphs = new Map();
  for (const position of [target.from, target.to]) {
    const resolved = state.doc.resolve(position);
    for (let depth = resolved.depth; depth > 0; depth--) if (resolved.node(depth).type.name === 'paragraph') paragraphs.set(resolved.node(depth), resolved.before(depth));
  }
  if (target.from !== target.to) state.doc.nodesBetween(target.from, target.to, (node, pos) => { if (node.type.name === 'paragraph') paragraphs.set(node, pos); });
  for (const [paragraph, paragraphPos] of paragraphs) paragraph.descendants((node, offset) => {
    if (!node.isText) return;
    const position = paragraphPos + offset + 2, resolved = state.doc.resolve(position);
    // Use the core's PUBLIC formatting inspector to decode marks into run
    // properties instead of implementing a second XML/format decoder.
    const fromMarks = helpers.getFormattingStateAtPos(state, position, editor).directMarkRunProperties;
    if (!fromMarks || typeof fromMarks !== 'object') throw new Error('无法确认直接格式的保留方式，请使用“仅文本”粘贴');
    for (let depth = resolved.depth; depth > 0; depth--) {
      const run = resolved.node(depth);
      if (run.type.name === 'paragraph') break;
      if (run.type.name !== 'run') continue;
      const properties = run.attrs.runProperties ?? {};
      // Unrepresented or inconsistent derived values can be cleared on the
      // unchanged fragments, so reject them before parsing/converter work.
      if (Object.keys(properties).some(key => nativeDerivedProperties.has(key) && !sameProperty(properties[key], fromMarks[key])))
        throw new Error('当前位置的直接文字格式暂不能安全粘贴来源格式，请使用“仅文本”粘贴');
    }
  });
}
/** Build a guarded native candidate without dispatching its document steps.
 * deferLinkRelationships is for bounded basic-HTML replay: it keeps href marks
 * but defers DOCX relationship allocation until export. It does not make
 * resource-bearing Word/SuperDoc/list/image payloads transactional. */
export function preparePasteTransaction(editor, clipboard, mode = 'source', target = capturePasteTarget(editor), { deferLinkRelationships = false } = {}) {
  const state = assertTarget(editor, target);
  assertWritable(editor, [target]);
  if (!['text', 'match', 'source'].includes(mode)) throw new Error('不支持的粘贴模式');
  const text = clipboard?.text ?? '', html = clipboard?.html ?? '';
  if (typeof text !== 'string' || typeof html !== 'string' || text.length > MAX_PASTE || html.length > MAX_PASTE) throw new Error('剪贴板内容过大或无效');
  if (!text && !html) return false;
  // No source markup exists: all three modes share the same destination text
  // insertion semantics, without claiming that plain text has rich formatting.
  if (mode === 'text' || !html) {
    if (!text) return false;
    const schema = state.schema, Paragraph = schema.nodes.paragraph, Run = schema.nodes.run;
    if (!Paragraph || !Run) throw new Error('内核不支持段落粘贴');
    const lines = text.replace(/\r\n?/g, '\n').split('\n');
    const attrs = { paragraphProperties: target.paragraph.attrs.paragraphProperties };
    const content = lines.map(line => Paragraph.create(attrs, Run.create(target.run?.attrs, line ? schema.text(line, target.marks) : null)));
    const Fragment = state.doc.content.constructor, Slice = state.doc.slice(0, 0).constructor;
    const tr = state.tr.replaceSelection(new Slice(Fragment.fromArray(content), 2, 2));
    return closeHistory(tr);
  }
  assertNativePasteFormatting(editor, state, target);
  const view = editor.view;
  if (!view || typeof view.pasteHTML !== 'function' || typeof view.dispatch !== 'function') throw new Error('HTML 粘贴需要原生编辑界面');
  const value = mode === 'match' ? prepareMatchHtml(html, view.dom?.ownerDocument ?? editor.options?.document) : html;
  // Let the installed core parse its own HTML/Word clipboard protocol, but hold
  // its one candidate transaction until destination normalization succeeds.
  const dispatch = view.dispatch, candidates = [], child = editor.options.isChildEditor;
  const hadChild = Object.hasOwn(editor.options, 'isChildEditor');
  let accepted;
  try {
    view.dispatch = tr => { candidates.push(tr); };
    // Pinned 1.47.2 canAllocateRels explicitly skips child editors. Scope this
    // parser-only flag synchronously; no editor option event or state change is
    // emitted. Export can create relationships from href with a null rId.
    if (deferLinkRelationships) editor.options.isChildEditor = true;
    // SuperDoc's native paste plugin reads event.clipboardData even for the
    // programmatic view.pasteHTML entry point. Supply exactly this clipboard.
    const event = { type: 'paste', shiftKey: false, defaultPrevented: false,
      clipboardData: { types: ['text/html', 'text/plain'], getData: type => type === 'text/html' ? value : type === 'text/plain' ? text : '' },
      preventDefault() { this.defaultPrevented = true; }, stopPropagation() {} };
    accepted = view.pasteHTML(value, event);
  } finally {
    view.dispatch = dispatch;
    if (deferLinkRelationships) { if (hadChild) editor.options.isChildEditor = child; else delete editor.options.isChildEditor; }
  }
  // The installed clipboard normalizer first emits a metadata-only history
  // boundary. Fold that boundary into its one document-changing candidate.
  const changes = candidates.filter(tr => tr.docChanged);
  const otherChanges = candidates.some(tr => !tr.docChanged && (tr.selectionSet || tr.storedMarksSet || Object.keys(tr.meta).some(key => !/^closeHistory\$\d*$/.test(key))));
  if (accepted === false || changes.length !== 1 || otherChanges) throw new Error('内核未生成可提交的原生粘贴事务');
  if (editor.state.doc !== state.doc) throw new Error('粘贴目标已过期');
  const tr = changes[0];
  for (const candidate of candidates) if (!candidate.docChanged) for (const key of Object.keys(candidate.meta)) tr.setMeta(key, candidate.meta[key]);
  if (mode === 'match') matchDestination(tr, target);
  assertWritable(editor, [target]);
  return closeHistory(tr);
}
export function pasteContent(editor, clipboard, mode = 'source', target = capturePasteTarget(editor)) {
  const tr = preparePasteTransaction(editor, clipboard, mode, target);
  if (!tr) return false;
  const before = editor.state.doc;
  editor.dispatch(tr);
  if (editor.state.doc === before) throw new Error('内核拒绝了粘贴事务');
  return true;
}
