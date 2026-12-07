import { closeHistory } from '@tiptap/pm/history';
import { suspendReadingAppearance } from './reading-appearance.js';

const CM_PER_INCH = 2.54, TWIPS_PER_INCH = 1440;
const papers = { A4: [11906, 16838], Letter: [12240, 15840] };
const sides = ['top', 'right', 'bottom', 'left'];
const pageBaselines = new WeakMap();
const copy = value => value == null ? value : JSON.parse(JSON.stringify(value));
const isSect = value => value?.name === 'w:sectPr' && Array.isArray(value.elements);
const child = (sect, name) => sect?.elements?.find(node => node.name === name);
const attributeNumber = (node, name) => {
  const value = node?.attributes?.[`w:${name}`];
  return value != null && Number.isFinite(Number(value)) ? Number(value) : undefined;
};

// Section properties belong to the LAST paragraph of a section. The final
// section is stored on the document root, rather than on its first paragraph.
function sectionAtCaret(editor) {
  if (!editor?.state?.doc || editor.isDestroyed || editor.options?.isHeaderOrFooter) return null;
  const { doc, selection } = editor.state;
  let start = 0;
  const sections = [];
  doc.descendants((node, pos) => {
    if (node.type.name !== 'paragraph') return;
    const sect = node.attrs.paragraphProperties?.sectPr;
    if (isSect(sect)) {
      sections.push({ start, end: pos + node.nodeSize, pos, node, sect });
      start = pos + node.nodeSize;
    }
  });
  const body = isSect(doc.attrs.bodySectPr) ? doc.attrs.bodySectPr : editor.converter?.bodySectPr;
  if (start < doc.content.size || !sections.length || isSect(body)) {
    sections.push({ start, end: doc.content.size + 1, sect: isSect(body) ? body : { type: 'element', name: 'w:sectPr', elements: [] } });
  }
  const index = sections.findIndex(section => selection.from >= section.start && selection.from < section.end);
  if (index < 0 || selection.to >= sections[index].end) return null;
  return { ...sections[index], index, count: sections.length };
}

function geometry(editor, section) {
  const size = child(section.sect, 'w:pgSz'), margins = child(section.sect, 'w:pgMar');
  const defaults = editor.converter?.pageStyles;
  const width = attributeNumber(size, 'w') ?? Math.round((defaults?.pageSize?.width ?? 8.5) * TWIPS_PER_INCH);
  const height = attributeNumber(size, 'h') ?? Math.round((defaults?.pageSize?.height ?? 11) * TWIPS_PER_INCH);
  return { width, height, margins: Object.fromEntries(sides.map(side => [side,
    attributeNumber(margins, side) ?? Math.round((defaults?.pageMargins?.[side] ?? 1) * TWIPS_PER_INCH)])) };
}

export function readPageSettings(editor) {
  const section = sectionAtCaret(editor);
  if (!section) return null;
  const { width, height, margins } = geometry(editor, section);
  const sorted = [width, height].sort((a, b) => a - b);
  const paper = Object.entries(papers).find(([, dims]) => dims.every((n, i) => Math.abs(n - sorted[i]) <= 2))?.[0] ?? 'Custom';
  return { sectionIndex: section.index, sectionCount: section.count, paper,
    orientation: width > height ? 'landscape' : 'portrait', widthCm: width / TWIPS_PER_INCH * CM_PER_INCH,
    heightCm: height / TWIPS_PER_INCH * CM_PER_INCH,
    marginsCm: Object.fromEntries(sides.map(side => [side, margins[side] / TWIPS_PER_INCH * CM_PER_INCH])) };
}

function ensureChild(sect, name) {
  let node = child(sect, name);
  if (!node) { node = { type: 'element', name, attributes: {} }; sect.elements.push(node); }
  node.attributes ??= {};
  return node;
}

function requirePageWritePermission(editor, section) {
  // Protection metadata can change without replacing the PM document node.
  // Read it at execution time, including for apparent no-op requests.
  let protection;
  try { protection = editor.doc.protection.get(); }
  catch { throw new Error('无法确认文档保护状态，已拒绝页面设置'); }
  if (!protection || typeof protection !== 'object') throw new Error('无法确认文档保护状态，已拒绝页面设置');
  if (protection.editingRestriction?.enforced || protection.editingRestriction?.formattingRestricted || protection.writeProtection?.enabled) {
    throw new Error('文档存在编辑或格式保护，页面工具暂不支持修改受保护文档');
  }
  const { doc, selection } = editor.state;
  const positions = [selection.from, selection.to, ...(section.node ? [section.pos + 1] : [])];
  for (const position of positions) {
    const resolved = doc.resolve(position);
    for (let depth = resolved.depth; depth > 0; depth--) {
      if (['structuredContent', 'structuredContentBlock'].includes(resolved.node(depth).type.name)) {
        throw new Error('页面工具暂不支持内容控件内的节设置');
      }
    }
  }
}

export function applyPageSettings(editor, input) {
  const section = sectionAtCaret(editor);
  if (!section || editor.options?.editable === false || editor.options?.documentMode === 'viewing' ||
    editor.options?.isChildEditor || editor.options?.parentEditor || editor.options?.headerFooterType ||
    (editor.isEditable === false && !editor.options?.isHeadless)) throw new Error('请将光标放在可编辑的单一正文节内');
  requirePageWritePermission(editor, section);
  if (!input || typeof input !== 'object' || Array.isArray(input) || !Object.keys(input).length ||
    Object.keys(input).some(key => !['paper', 'orientation', 'marginsCm'].includes(key))) throw new Error('页面设置参数无效');
  if (Object.hasOwn(input, 'paper') && !Object.hasOwn(papers, input.paper)) throw new Error('仅支持 A4 或 Letter 纸张');
  if (Object.hasOwn(input, 'orientation') && !['portrait', 'landscape'].includes(input.orientation)) throw new Error('方向无效');
  const marginsInput = input.marginsCm;
  if (Object.hasOwn(input, 'marginsCm') && (!marginsInput || typeof marginsInput !== 'object' || Array.isArray(marginsInput) ||
    !Object.keys(marginsInput).length || Object.keys(marginsInput).some(side => !sides.includes(side)) ||
    Object.values(marginsInput).some(value => typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 15))) throw new Error('页边距必须为 0–15 厘米的数字');
  const existing = geometry(editor, section);
  let [width, height] = input.paper ? papers[input.paper] : [existing.width, existing.height].sort((a, b) => a - b);
  const orientation = input.orientation ?? (existing.width > existing.height ? 'landscape' : 'portrait');
  if (orientation === 'landscape') [width, height] = [height, width];
  const margins = { ...existing.margins, ...Object.fromEntries(Object.entries(marginsInput ?? {}).map(([key, value]) => [key, Math.round(value / CM_PER_INCH * TWIPS_PER_INCH)])) };
  if (width - margins.left - margins.right < 567 || height - margins.top - margins.bottom < 567) throw new Error('页边距过大，正文宽高至少需要 1 厘米');
  if (width === existing.width && height === existing.height && sides.every(side => margins[side] === existing.margins[side])) return false;

  // Build a candidate XML object; unrelated references, columns and properties
  // remain untouched. Only this validated geometry reaches the editor's model.
  const sect = copy(section.sect), sizeNode = ensureChild(sect, 'w:pgSz'), marginNode = ensureChild(sect, 'w:pgMar');
  Object.assign(sizeNode.attributes, { 'w:w': String(width), 'w:h': String(height), 'w:orient': orientation });
  if (input.paper) delete sizeNode.attributes['w:code'];
  for (const side of sides) marginNode.attributes[`w:${side}`] = String(margins[side]);
  const before = editor.state.doc, tr = closeHistory(editor.state.tr);
  if (section.node) {
    tr.setNodeMarkup(section.pos, undefined, { ...section.node.attrs,
      paragraphProperties: { ...section.node.attrs.paragraphProperties, sectPr: sect }, pageBreakSource: 'sectPr',
      sectionMargins: Object.fromEntries(sides.map(side => [side, margins[side] / TWIPS_PER_INCH])) }, section.node.marks);
  } else tr.setDocAttribute('bodySectPr', sect);
  tr.setMeta('inputType', 'programmatic').setMeta('skipTrackChanges', true).setMeta('forceUpdatePagination', true);
  editor.dispatch(tr);
  if (editor.state.doc === before || editor.state.doc.eq(before)) throw new Error('内核拒绝了页面设置');
  syncBodySection(editor);
  editor.dispatch(closeHistory(editor.state.tr).setMeta('addToHistory', false));
  return true;
}

// SuperDoc 1.47.2's section API writes a converter cache outside PM history.
// Synchronize from the authoritative model after apply/undo/redo, so exports
// and section-aware layout never observe a page size from a discarded edit.
function syncBodySection(editor) {
  const converter = editor?.converter, sect = editor?.state?.doc?.attrs?.bodySectPr;
  if (!converter) return;
  if (!isSect(sect)) {
    const baseline = pageBaselines.get(editor);
    if (!baseline) return;
    converter.bodySectPr = copy(baseline.bodySectPr);
    converter.pageStyles = copy(baseline.pageStyles);
    const saved = converter.savedTagsToRestore?.find(node => node.name === 'w:body');
    if (saved?.elements) saved.elements = [...saved.elements.filter(node => node.name !== 'w:sectPr'), ...(isSect(baseline.bodySectPr) ? [copy(baseline.bodySectPr)] : [])];
    return;
  }
  converter.bodySectPr = copy(sect);
  const savedBody = converter.savedTagsToRestore?.find(node => node.name === 'w:body');
  if (savedBody?.elements) savedBody.elements = [...savedBody.elements.filter(node => node.name !== 'w:sectPr'), copy(sect)];
  const size = child(sect, 'w:pgSz'), margins = child(sect, 'w:pgMar');
  converter.pageStyles ??= {};
  converter.pageStyles.pageSize ??= {};
  for (const [property, attribute] of [['width', 'w'], ['height', 'h']]) {
    const value = attributeNumber(size, attribute);
    if (value != null) converter.pageStyles.pageSize[property] = value / TWIPS_PER_INCH;
  }
  converter.pageStyles.pageMargins ??= {};
  for (const side of [...sides, 'header', 'footer', 'gutter']) {
    const value = attributeNumber(margins, side);
    if (value != null) converter.pageStyles.pageMargins[side] = value / TWIPS_PER_INCH;
  }
}

export function attachPageSettings(editor) {
  if (!editor?.state) return () => {};
  pageBaselines.set(editor, { bodySectPr: copy(editor.converter?.bodySectPr), pageStyles: copy(editor.converter?.pageStyles) });
  const sync = () => syncBodySection(editor);
  sync();
  editor?.on('transaction', sync);
  return () => { editor?.off('transaction', sync); pageBaselines.delete(editor); };
}
const printStyleProperties = `display position top right bottom left width height min-width max-width min-height max-height box-sizing
margin-top margin-right margin-bottom margin-left padding-top padding-right padding-bottom padding-left
border-top-width border-right-width border-bottom-width border-left-width border-top-style border-right-style border-bottom-style border-left-style
border-top-color border-right-color border-bottom-color border-left-color border-collapse border-spacing border-radius
font-family font-size font-style font-weight font-variant font-stretch line-height color background-color opacity
text-align text-align-last text-decoration-line text-decoration-style text-decoration-color text-decoration-thickness text-underline-offset
text-transform text-indent text-shadow text-overflow vertical-align letter-spacing word-spacing white-space word-break overflow-wrap
direction unicode-bidi writing-mode text-orientation overflow overflow-x overflow-y visibility float clear
flex flex-basis flex-direction flex-grow flex-shrink flex-wrap align-items align-self align-content justify-content justify-items justify-self
gap row-gap column-gap grid-template-columns grid-template-rows grid-column grid-row
list-style-type list-style-position object-fit object-position transform transform-origin clip clip-path
fill stroke stroke-width stroke-linecap stroke-linejoin -webkit-text-fill-color -webkit-text-stroke-color -webkit-text-stroke-width`.trim().split(/\s+/);
const printTags = new Set('div span p br b strong em i u s small sub sup table tbody thead tfoot tr td th colgroup col caption hr img svg g path line polyline polygon rect circle ellipse text tspan defs clipPath use math mrow mi mn mo mfrac msqrt mroot msub msup msubsup mtext mspace mtable mtr mtd munder mover munderover'.split(' '));
const printAttributes = 'alt width height colspan rowspan viewBox preserveAspectRatio d points x y x1 x2 y1 y2 cx cy r rx ry fill stroke stroke-width stroke-linecap stroke-linejoin transform id href'.split(' ');

export async function capturePrintSnapshot(root, { title = 'document.docx',pageIndices } = {}) {
  const view = root?.ownerDocument?.defaultView;
  if (!view || typeof title !== 'string' || !title.length || title.length > 200) throw new Error('打印文档信息无效');
  const available = [...root.querySelectorAll('.superdoc-page')];
  if(pageIndices!==undefined&&(!Array.isArray(pageIndices)||!pageIndices.length||pageIndices.length>2||pageIndices.some(i=>!Number.isInteger(i)||i<0)||new Set(pageIndices).size!==pageIndices.length))throw new Error('页面范围无效');
  const pages=pageIndices? pageIndices.map(index=>available.find(page=>Number(page.dataset.pageIndex)===index)):available;
  if(pages.some(page=>!page))throw new Error('请求页面尚未完成排版');
  if (!pages.length || pages.length > 500) throw new Error('文档页面尚未完成排版，或超过 500 页');
  if (root.ownerDocument.fonts) await root.ownerDocument.fonts.ready;
  const restoreReadingAppearance = suspendReadingAppearance(root.ownerDocument);
  try {
  let nodeCount = 0;
  function styleOf(computed) {
    const result = {};
    for (const property of printStyleProperties) {
      const value = computed.getPropertyValue(property).trim();
      if (value && !/[<>;{}\u0000-\u001f]/.test(value) && !/(?:url\s*\(|expression\s*\(|@import|javascript:|behavior\s*:)/i.test(value)) result[property] = value;
    }
    return result;
  }
  async function imageData(element) {
    const src = element.currentSrc || element.getAttribute('src') || '';
    if (/^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/=\r\n]+$/.test(src)) return src;
    if (!src.startsWith('blob:')) throw new Error('打印只允许文档内嵌图片，外部图片请先嵌入文档');
    const response = await (view.fetch ?? globalThis.fetch)(src);
    if (!response.ok) throw new Error('读取文档图片失败');
    const blob = await response.blob();
    if (!/^image\/(?:png|jpeg|gif|webp)$/.test(blob.type) || blob.size > 30 * 1024 * 1024) throw new Error('文档图片格式不支持打印或过大');
    return new Promise((resolve, reject) => {
      const reader = new view.FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('读取文档图片失败'));
      reader.readAsDataURL(blob);
    });
  }
  async function paint(node, depth = 0) {
    if (++nodeCount > 150000 || depth > 100) throw new Error('打印页面结构过大');
    if (node.nodeType === 3) return { text: node.nodeValue };
    if (node.nodeType !== 1 || node.matches('script,style,link,iframe,object,embed,button,input,textarea,select,[data-office-ui],.superdoc-caret,.superdoc-selection-overlay,.selection-overlay,.resize-handle')) return null;
    const computed = view.getComputedStyle(node);
    if (computed.display === 'none' || computed.visibility === 'hidden') return null;
    if (node.localName === 'canvas') {
      let src;
      try { src = node.toDataURL('image/png'); } catch { throw new Error('无法读取文档画布，打印已停止'); }
      return { tag: 'img', attrs: { src, width: String(node.width), height: String(node.height) }, style: styleOf(computed) };
    }
    if (node.localName === 'image' || node.localName === 'foreignObject') throw new Error('文档含暂不支持的 SVG 图像结构，不能保证打印完整');
    const tag = printTags.has(node.localName) ? node.localName : 'div';
    const result = { tag, style: styleOf(computed), children: [] };
    const attrs = {};
    for (const name of printAttributes) {
      const value = node.getAttribute(name);
      if (value != null && value.length <= 100000 && !/[<>\u0000-\u0008]/.test(value) &&
        !/(?:url\s*\(|javascript:|https?:|file:|data:)/i.test(value) && (name !== 'href' || /^#[\w.-]{1,100}$/.test(value))) attrs[name] = value;
    }
    if (tag === 'img') attrs.src = await imageData(node);
    if (tag === 'svg') attrs.xmlns = 'http://www.w3.org/2000/svg';
    if (Object.keys(attrs).length) result.attrs = attrs;
    // The painter's lists and equation paths are real nodes. Also retain
    // simple CSS pseudo-elements such as a user-inserted diagonal cell rule.
    async function pseudo(which) {
      if (/jsdom/i.test(view.navigator.userAgent)) return null;
      const css = view.getComputedStyle(node, which), content = css.content;
      if (!content || content === 'none' || content === 'normal' || css.display === 'none') return null;
      if (!/^"(?:[^"\\]|\\.)*"$/.test(content)) throw new Error('当前生成内容暂不能保证打印完整');
      let text;
      try { text = JSON.parse(content); } catch { text = content.slice(1, -1); }
      return { tag: 'span', style: styleOf(css), children: text ? [{ text }] : [] };
    }
    const before = await pseudo('::before');
    if (before) result.children.push(before);
    for (const item of node.childNodes) { const output = await paint(item, depth + 1); if (output) result.children.push(output); }
    const after = await pseudo('::after');
    if (after) result.children.push(after);
    return result;
  }
  const result = [];
  for (const page of pages) {
    const computed = view.getComputedStyle(page), widthPx = parseFloat(computed.width), heightPx = parseFloat(computed.height);
    if (![widthPx, heightPx].every(value => Number.isFinite(value) && value >= 96 && value <= 3200)) throw new Error('页面尺寸不可用，请等待排版完成');
    const node = await paint(page);
    if (!node) throw new Error('文档页面不可见，打印已停止');
    Object.assign(node.style, { width: widthPx + 'px', height: heightPx + 'px', transform: 'none', position: 'relative', top: '0px', left: '0px',
      'margin-top': '0px', 'margin-right': '0px', 'margin-bottom': '0px', 'margin-left': '0px' });
    result.push({ widthPx, heightPx, node });
  }
  const snapshot = { title, pages: result };
  if (JSON.stringify(snapshot).length > 48 * 1024 * 1024) throw new Error('打印快照过大，请拆分文档');
  return snapshot;
  } finally { restoreReadingAppearance(); }
}
