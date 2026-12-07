// S07 adapts SuperDoc's image API; pixels are document units, independent of zoom.
// Crop remains DrawingML metadata (a:srcRect), so the original media is retained.
import { closeHistory } from '@tiptap/pm/history';
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_PIXELS = 40 * 1024 * 1024;
const MAX_SIDE = 16384;
const MAX_DISPLAY = 8192;
const cropKeys = ['left', 'top', 'right', 'bottom'];
const fail = message => { throw new Error(message); };
const finite = value => typeof value === 'number' && Number.isFinite(value);
const positive = value => finite(value) && value > 0;
const uint32 = (bytes, index) => (bytes[index] * 0x1000000 + (bytes[index + 1] << 16) + (bytes[index + 2] << 8) + bytes[index + 3]) >>> 0;

function pngDimensions(bytes) {
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  if (bytes.length < 45 || signature.some((value, index) => bytes[index] !== value)) fail('PNG 图片格式损坏');
  let offset = 8, width, height, data = false, end = false;
  while (offset + 12 <= bytes.length) {
    const length = uint32(bytes, offset), name = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    if (offset + 12 + length > bytes.length) fail('PNG 图片数据损坏');
    if (offset === 8) {
      if (name !== 'IHDR' || length !== 13) fail('PNG 图片缺少尺寸头');
      width = uint32(bytes, offset + 8); height = uint32(bytes, offset + 12);
    } else if (name === 'IHDR') fail('PNG 图片含重复尺寸头');
    if (name === 'IDAT' && length > 0) data = true;
    if (name === 'IEND') { if (length !== 0 || offset + 12 !== bytes.length) fail('PNG 图片结束数据损坏'); end = true; break; }
    offset += length + 12;
  }
  if (!data || !end) fail('PNG 图片数据不完整');
  return { width, height };
}

function jpegDimensions(bytes) {
  if (bytes.length < 20 || bytes[0] !== 255 || bytes[1] !== 216 || bytes.at(-2) !== 255 || bytes.at(-1) !== 217) fail('JPEG 图片格式损坏');
  let offset = 2, dimensions;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset++] !== 255) fail('JPEG 图片标记损坏');
    while (bytes[offset] === 255) offset++;
    const marker = bytes[offset++];
    if (marker === 218) return dimensions ?? fail('JPEG 图片缺少尺寸头');
    if (marker === 217) break;
    if (marker === 1 || marker >= 208 && marker <= 215) continue;
    const length = (bytes[offset] << 8) + bytes[offset + 1];
    if (length < 2 || offset + length > bytes.length) fail('JPEG 图片数据损坏');
    if ([192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207].includes(marker)) {
      if (length < 8) fail('JPEG 图片尺寸头损坏');
      dimensions = { width: (bytes[offset + 5] << 8) + bytes[offset + 6], height: (bytes[offset + 3] << 8) + bytes[offset + 4] };
    }
    offset += length;
  }
  fail('JPEG 图片数据不完整');
}

export function validateImageSource(src) {
  if (typeof src !== 'string' || src.length > Math.ceil(MAX_BYTES / 3) * 4 + 64) fail('图片大小上限为 8 MiB');
  const match = /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/]+={0,2})$/.exec(src);
  if (!match || match[2].length % 4 !== 0) fail('仅支持完整的 PNG、JPEG base64 图片格式');
  let raw;
  try { raw = atob(match[2]); } catch { fail('图片 base64 数据损坏'); }
  if (raw.length > MAX_BYTES || btoa(raw) !== match[2]) fail('图片数据损坏或大小超过 8 MiB 上限');
  const bytes = Uint8Array.from(raw, character => character.charCodeAt(0));
  const dimensions = match[1] === 'image/png' ? pngDimensions(bytes) : jpegDimensions(bytes);
  if (!positive(dimensions.width) || !positive(dimensions.height) || dimensions.width > MAX_SIDE || dimensions.height > MAX_SIDE || dimensions.width * dimensions.height > MAX_PIXELS) fail('图片尺寸或像素数超过上限');
  return { src, mime: match[1], byteLength: bytes.length, ...dimensions };
}

function requireEditor(editor) {
  if (!editor?.state?.doc || !editor.doc?.images || editor.isDestroyed || editor.options?.editable === false || editor.options?.documentMode === 'viewing') fail('当前文档只读或无法编辑图片');
  if (editor.options?.isHeaderOrFooter || editor.options?.isChildEditor || editor.options?.parentEditor || editor.options?.headerFooterType) fail('当前图片工具仅编辑正文图片');
  // Protection is document metadata and may change without replacing doc.
  // Re-read it for EVERY write, rather than trusting a previously captured
  // image or the editor's editable flag (v1 enforces only readOnly at runtime).
  let protection;
  try { protection = editor.doc.protection.get(); }
  catch { fail('无法确认文档保护状态，已拒绝图片修改'); }
  if (protection.editingRestriction?.enforced || protection.editingRestriction?.formattingRestricted || protection.writeProtection?.enabled) fail('文档存在编辑或格式保护，图片工具暂不支持修改受保护文档');
}

function requirePlainContent(editor, pos) {
  const target = editor.state.doc.resolve(pos);
  for (let depth = target.depth; depth > 0; depth--) {
    const type = target.node(depth).type.name;
    if (type === 'structuredContent' || type === 'structuredContentBlock') fail('图片工具暂不支持内容控件内的修改，请使用编辑内核的内容控件功能');
  }
}

function summary(item) {
  const properties = item.properties;
  const factor = properties.size?.unit === 'pt' ? 96 / 72 : properties.size?.unit === 'twip' ? 1 / 15 : 1;
  return { id: item.sdImageId, width: properties.size?.width * factor || null, height: properties.size?.height * factor || null,
    inline: properties.placement === 'inline', crop: properties.crop ? { left: properties.crop.left ?? 0, top: properties.crop.top ?? 0,
      right: properties.crop.right ?? 0, bottom: properties.crop.bottom ?? 0 } : null,
    alt: properties.alt ?? '', lockAspectRatio: properties.lockAspectRatio === true };
}

export function listImages(editor) {
  if (!editor?.state?.doc || !editor.doc?.images) return [];
  return editor.doc.images.list({ limit: 1000 }).items.map(summary);
}

function findImage(editor, id) {
  if (typeof id !== 'string' || !id) fail('图片定位不存在');
  let result, count = 0;
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === 'image' && node.attrs.sdImageId === id) { result = { node, pos }; count++; }
  });
  if (count !== 1) fail('图片定位不存在或不唯一');
  return result;
}

function capture(editor, id) {
  const { node, pos } = findImage(editor, id);
  return { ...summary(editor.doc.images.get({ imageId: id })), doc: editor.state.doc, pos, node, _editor: editor };
}

export function captureSelectedImage(editor) {
  try {
    requireEditor(editor);
    const selection = editor.state.selection;
    if (selection.toJSON().type !== 'node') return null;
    const node = editor.state.doc.nodeAt(selection.from);
    if (node?.type.name !== 'image') return null;
    return capture(editor, node.attrs.sdImageId);
  } catch { return null; }
}

export function selectImage(editor, id) {
  requireEditor(editor);
  const target = findImage(editor, id);
  // Use the current kernel's Selection registry. A separately bundled
  // @tiptap/pm NodeSelection can have a different class identity in Electron.
  const Selection = Object.getPrototypeOf(editor.state.selection.constructor);
  const selection = Selection.fromJSON(editor.state.doc, { type: 'node', anchor: target.pos });
  editor.dispatch(closeHistory(editor.state.tr.setSelection(selection).setMeta('addToHistory', false)));
  if (editor.state.selection.from !== target.pos || editor.state.selection.toJSON().type !== 'node') fail('内核无法选中图片');
  return capture(editor, id);
}

export function verifyImageSnapshot(editor, snapshot) {
  requireEditor(editor);
  if (!snapshot || snapshot._editor !== editor || snapshot.doc !== editor.state.doc || editor.state.doc.nodeAt(snapshot.pos) !== snapshot.node) fail('图片修改依据已经过期，请重新选择图片');
  requirePlainContent(editor, snapshot.pos);
  return snapshot.id;
}
const verify = verifyImageSnapshot;

const localName = node => node?.name?.split(':').at(-1);
function child(node, name) { return node?.elements?.find(item => localName(item) === name); }
function ensureChild(node, name) {
  node.elements ??= [];
  let result = node.elements.find(item => item.name === name);
  if (!result) { result = { name, elements: [] }; node.elements.push(result); }
  return result;
}

// The 1.47.2 exporter keeps the imported DrawingML subtree verbatim, except
// wp:extent. Its image API updates live attrs but leaves that subtree stale.
// Synchronize just supported properties in the preserved subtree in the SAME
// transaction. Unknown picture effects, relationships and metadata survive.
function synchronizeDrawing(attrs, patch) {
  if (!Array.isArray(attrs.originalDrawingChildren)) return attrs;
  const entries = structuredClone(attrs.originalDrawingChildren);
  if (patch.marginOffset && attrs.isAnchor) {
    const order = [...attrs.drawingChildOrder ?? entries.map(entry => entry.xml.name)];
    for (const [name, relativeFrom] of [['wp:positionH', attrs.anchorData?.hRelativeFrom ?? 'column'], ['wp:positionV', attrs.anchorData?.vRelativeFrom ?? 'paragraph']]) {
      if (entries.some(entry => entry.xml.name === name)) continue;
      if (!order.includes(name)) {
        const extent = order.indexOf('wp:extent');
        order.splice(extent < 0 ? Math.max(0, order.indexOf('wp:simplePos') + 1) : extent, 0, name);
      }
      entries.push({ xml: { name, attributes: { relativeFrom } } });
    }
    attrs.drawingChildOrder = order;
    for (const entry of entries) entry.index = order.indexOf(entry.xml.name);
    entries.sort((a, b) => a.index - b.index);
  }
  for (const entry of entries) {
    const xml = entry.xml;
    const picture = child(child(xml, 'graphicData'), 'pic');
    if (picture) {
      if ('rawSrcRect' in patch) {
        const fill = child(picture, 'blipFill');
        if (fill) {
          fill.elements = (fill.elements ?? []).filter(item => localName(item) !== 'srcRect');
          if (patch.rawSrcRect) {
            const blipIndex = fill.elements.findIndex(item => localName(item) === 'blip');
            fill.elements.splice(blipIndex + 1, 0, structuredClone(patch.rawSrcRect));
          }
        }
      }
      if (patch.size) {
        const ext = child(child(child(picture, 'spPr'), 'xfrm'), 'ext');
        if (ext) ext.attributes = { ...ext.attributes, cx: Math.round(patch.size.width * 9525), cy: Math.round(patch.size.height * 9525) };
      }
      if ('transformData' in patch) {
        const properties = child(picture, 'spPr');
        if (properties) {
          let transform = child(properties, 'xfrm');
          if (!transform) { transform = { name: 'a:xfrm', elements: [] }; properties.elements ??= []; properties.elements.unshift(transform); }
          transform.attributes = { ...transform.attributes, rot: String(Math.round((patch.transformData?.rotation ?? 0) * 60000)) };
        }
      }
      if ('lockAspectRatio' in patch) {
        const nonVisual = child(picture, 'nvPicPr');
        if (nonVisual) {
          const locks = ensureChild(ensureChild(nonVisual, 'pic:cNvPicPr'), 'a:picLocks');
          locks.attributes = { ...locks.attributes, noChangeAspect: patch.lockAspectRatio ? '1' : '0' };
        }
      }
    }
    if ('lockAspectRatio' in patch && localName(xml) === 'cNvGraphicFramePr') {
      const locks = ensureChild(xml, 'a:graphicFrameLocks');
      locks.attributes = { ...locks.attributes, noChangeAspect: patch.lockAspectRatio ? '1' : '0' };
    }
    if (patch.marginOffset && ['positionH', 'positionV'].includes(localName(xml))) {
      const horizontal = localName(xml) === 'positionH';
      xml.elements = [{ name: 'wp:posOffset', elements: [{ type: 'text', text: String(Math.round((horizontal ? patch.marginOffset.horizontal : patch.marginOffset.top) * 9525)) }] }];
    }
  }
  attrs.originalDrawingChildren = entries;
  return attrs;
}

function updateImage(editor, snapshot, patch) {
  if (Object.entries(patch).every(([key, value]) => JSON.stringify(snapshot.node.attrs[key]) === JSON.stringify(value))) return false;
  const attrs = synchronizeDrawing({ ...snapshot.node.attrs, ...patch }, patch);
  const tr = closeHistory(editor.state.tr.setNodeMarkup(snapshot.pos, undefined, attrs));
  editor.dispatch(tr);
  if (editor.state.doc === snapshot.doc) fail('内核拒绝了图片修改');
  selectImage(editor, snapshot.id);
  return true;
}

function displaySize(value) {
  if (!positive(value) || value > MAX_DISPLAY) fail('图片宽高尺寸必须大于 0 且不超过 8192 像素');
  const rounded = Math.round(value * 1000) / 1000;
  if (rounded <= 0) fail('图片宽高尺寸过小');
  return rounded;
}

export function insertImage(editor, src, options = {}) {
  requireEditor(editor);
  const image = validateImageSource(src), selection = editor.state.selection;
  requirePlainContent(editor, selection.from);
  const json = selection.toJSON();
  if (!selection.empty || json.type !== 'text' || json.anchor !== json.head) fail('请先在正文中放置单个插入光标，图片不会覆盖选中文字');
  let paragraph = false;
  for (let depth = selection.$from.depth; depth > 0; depth--) if (selection.$from.node(depth).type.name === 'paragraph') paragraph = true;
  if (!paragraph) fail('请在正文段落内插入图片');
  if (options.alt !== undefined && (typeof options.alt !== 'string' || options.alt.length > 500)) fail('图片说明最多 500 字符');
  const width = displaySize(options.width ?? (options.height ? options.height * image.width / image.height : Math.min(600, image.width)));
  const height = displaySize(options.height ?? width * image.height / image.width);
  let maxId = 0;
  editor.state.doc.descendants(node => { const id = Number(node.attrs?.id); if (Number.isSafeInteger(id)) maxId = Math.max(maxId, id); });
  const id = crypto.randomUUID();
  // A data URI with an assigned relationship ID is an explicitly supported
  // native image form. The exporter creates that relationship/media from src.
  // This avoids the 1.47.2 registration plugin's stale-position bug when a
  // run-normalization transaction precedes registration at an interior caret.
  const node = editor.schema.nodes.image.create({ src, alt: options.alt ?? '本地图片', size: { width, height },
    sdImageId: id, id: String(maxId + 1), rId: `rIdOfficeLab${id.replaceAll('-', '')}`,
    isAnchor: false, wrap: { type: 'Inline' }, lockAspectRatio: true });
  const before = editor.state.doc, tr = closeHistory(editor.state.tr.insert(selection.from, node));
  editor.dispatch(tr);
  if (editor.state.doc === before) fail('内核拒绝了图片插入');
  return selectImage(editor, id);
}

export function resizeImage(editor, snapshot, options) {
  verify(editor, snapshot);
  if (!options || typeof options !== 'object') fail('请输入图片宽高尺寸');
  const locked = options.keepAspectRatio ?? snapshot.lockAspectRatio;
  if (typeof locked !== 'boolean') fail('保持比例必须为开关');
  let { width, height } = options;
  if (width === undefined && height === undefined) fail('请输入图片宽或高');
  if (locked) {
    if (!positive(snapshot.width) || !positive(snapshot.height)) fail('当前图片尺寸未知，无法保持比例');
    if (width !== undefined && height !== undefined) fail('保持比例时只能修改宽或高其中一项');
    if (width !== undefined) { width = displaySize(width); height = width * snapshot.height / snapshot.width; }
    else { height = displaySize(height); width = height * snapshot.width / snapshot.height; }
  }
  width = displaySize(width ?? snapshot.width); height = displaySize(height ?? snapshot.height);
  if (width === snapshot.width && height === snapshot.height) return false;
  return updateImage(editor, snapshot, { size: { width, height } });
}

export function setImageAspectLock(editor, snapshot, locked) {
  verify(editor, snapshot);
  if (typeof locked !== 'boolean') fail('图片比例锁定必须为开关');
  return updateImage(editor, snapshot, { lockAspectRatio: locked });
}

// Called only after the drag adapter has finished a transient preview. One
// transaction owns the size and floating offset, including preserved OOXML.
// Inline images keep their text anchor; Word/layout reflows them after drop.
export function resizeImageFromDrag(editor, snapshot, { width, height, deltaX = 0, deltaY = 0 } = {}) {
  verify(editor, snapshot);
  width = displaySize(width); height = displaySize(height);
  if (![deltaX, deltaY].every(finite) || Math.abs(deltaX) > MAX_DISPLAY || Math.abs(deltaY) > MAX_DISPLAY) fail('图片拖动坐标无效');
  const attrs = snapshot.node.attrs;
  if (attrs.isPict || attrs.vmlWatermark || (attrs.transformData?.rotation ?? 0) % 360 !== 0) fail('该图片姿态暂不支持拖角缩放，请使用图片尺寸工具');
  const patch = { size: { width, height } };
  if (attrs.isAnchor && (deltaX || deltaY)) {
    if (attrs.anchorData?.alignH || attrs.anchorData?.alignV || ['1','true'].includes(String(attrs.originalAttributes?.simplePos ?? '0').toLowerCase())) fail('该浮动图片使用对齐或绝对定位，请使用图片尺寸工具');
    const horizontal = (attrs.marginOffset?.horizontal ?? 0) + deltaX, top = (attrs.marginOffset?.top ?? 0) + deltaY;
    if (![horizontal, top].every(finite)) fail('无法确认浮动图片位置');
    patch.marginOffset = { ...attrs.marginOffset, horizontal, top };
    if ('left' in (attrs.marginOffset ?? {})) patch.marginOffset.left = horizontal;
  }
  return updateImage(editor, snapshot, patch);
}

// Floating movement writes native DrawingML offsets and, for another page,
// relocates the same image atom to its new host paragraph in one transaction.
// The adapter passes document pixels after its transient preview has ended.
export function moveImageFromDrag(editor, snapshot, { horizontal, top, targetPos = snapshot?.pos } = {}) {
  verify(editor, snapshot);
  const attrs = snapshot.node.attrs;
  if (!attrs.isAnchor || snapshot.inline || attrs.isPict || attrs.vmlWatermark) fail('仅支持正文浮动图片移动');
  if (![horizontal, top].every(finite) || Math.abs(horizontal) > MAX_DISPLAY || Math.abs(top) > MAX_DISPLAY) fail('图片移动坐标无效');
  if (attrs.anchorData?.alignH || attrs.anchorData?.alignV || ['1','true'].includes(String(attrs.originalAttributes?.simplePos ?? '0').toLowerCase())) fail('该浮动图片使用对齐或绝对定位，暂不能可靠移动');
  if (!Number.isInteger(targetPos) || targetPos < 0 || targetPos > editor.state.doc.content.size) fail('图片目标位置无效');
  requirePlainContent(editor, targetPos);
  const resolved = editor.state.doc.resolve(targetPos);
  let paragraph = false;
  for (let depth = resolved.depth; depth > 0; depth--) if (resolved.node(depth).type.name === 'paragraph') paragraph = true;
  if (!paragraph || !resolved.parent.canReplaceWith(resolved.index(), resolved.index(), snapshot.node.type)) fail('请将图片移动到正文段落');
  const marginOffset = { ...attrs.marginOffset, horizontal, top };
  if ('left' in (attrs.marginOffset ?? {})) marginOffset.left = horizontal;
  const relocate = targetPos < snapshot.pos || targetPos > snapshot.pos + snapshot.node.nodeSize;
  if (!relocate) return updateImage(editor, snapshot, { marginOffset });
  const nextAttrs = synchronizeDrawing({ ...attrs, marginOffset }, { marginOffset });
  const tr = editor.state.tr.delete(snapshot.pos, snapshot.pos + snapshot.node.nodeSize);
  const destination = tr.mapping.map(targetPos);
  tr.insert(destination, snapshot.node.type.create(nextAttrs, snapshot.node.content, snapshot.node.marks));
  const Selection = Object.getPrototypeOf(editor.state.selection.constructor);
  tr.setSelection(Selection.fromJSON(tr.doc, { type: 'node', anchor: destination }));
  editor.dispatch(closeHistory(tr));
  if (editor.state.doc === snapshot.doc) fail('内核拒绝了图片移动');
  selectImage(editor, snapshot.id);
  return true;
}

export function cropImage(editor, snapshot, crop) {
  verify(editor, snapshot);
  if (!crop || typeof crop !== 'object' || Array.isArray(crop) || Object.keys(crop).some(key => !cropKeys.includes(key))) fail('裁剪仅支持上下左右百分比');
  const normalized = Object.fromEntries(cropKeys.map(key => {
    const value = crop[key] === undefined ? 0 : crop[key];
    if (!finite(value) || value < 0 || value >= 100) fail('裁剪百分比必须在 0～100 之间');
    return [key, Math.round(value * 1000) / 1000];
  }));
  if (normalized.left + normalized.right >= 100 || normalized.top + normalized.bottom >= 100) fail('裁剪范围必须保留可见图片');
  return updateImage(editor, snapshot, { clipPath: `inset(${normalized.top}% ${normalized.right}% ${normalized.bottom}% ${normalized.left}%)`,
    rawSrcRect: { name: 'a:srcRect', attributes: { l: String(Math.round(normalized.left * 1000)), t: String(Math.round(normalized.top * 1000)),
      r: String(Math.round(normalized.right * 1000)), b: String(Math.round(normalized.bottom * 1000)) } }, objectFit: 'fill' });
}

export function resetImageCrop(editor, snapshot) {
  verify(editor, snapshot);
  if (!snapshot.node.attrs.clipPath && !snapshot.node.attrs.rawSrcRect) return false;
  return updateImage(editor, snapshot, { clipPath: null, rawSrcRect: null, objectFit: null });
}

export function setImageInline(editor, snapshot) {
  verify(editor, snapshot);
  if (snapshot.inline) return false;
  const anchorOnly = new Set(['simplePos', 'positionH', 'positionV', 'wrapNone', 'wrapSquare', 'wrapTight', 'wrapThrough', 'wrapTopAndBottom']);
  const originalDrawingChildren = snapshot.node.attrs.originalDrawingChildren?.filter(entry => !anchorOnly.has(localName(entry.xml)));
  const drawingChildOrder = snapshot.node.attrs.drawingChildOrder?.filter(name => !anchorOnly.has(name.split(':').at(-1)));
  // Stored indexes refer to drawingChildOrder; reindex survivors consistently.
  const entries = originalDrawingChildren?.map(entry => ({ ...entry, index: drawingChildOrder ? drawingChildOrder.indexOf(entry.xml.name) : entry.index }));
  const originalAttributes = { ...snapshot.node.attrs.originalAttributes };
  for (const key of ['behindDoc', 'allowOverlap', 'layoutInCell', 'locked', 'relativeHeight', 'simplePos']) delete originalAttributes[key];
  return updateImage(editor, snapshot, { isAnchor: false, wrap: { type: 'Inline' }, anchorData: null, marginOffset: null, relativeHeight: null,
    originalDrawingChildren: entries, drawingChildOrder, originalAttributes });
}

// These are native SuperDoc wrap names, not CSS approximations. In particular
// Tight/Through use editable rectangular wrap polygons until a user supplies a
// contour in a fuller Office editor; they never rewrite the image resource.
const wraps = { square: 'Square', tight: 'Tight', through: 'Through', topBottom: 'TopAndBottom', behind: 'None', inFront: 'None' };
const wrapNodes = new Set(['wrapNone', 'wrapSquare', 'wrapTight', 'wrapThrough', 'wrapTopAndBottom']);
// The locked kernel represents OOXML polygon units divided by 96.
const rectanglePolygon = [[0, 0], [225, 0], [225, 225], [0, 225]];

function floatingDrawing(attrs, wrap) {
  // SuperDoc 1.47.2 uses preserved children instead of generated anchor/wrap
  // children whenever imported DrawingML exists. Update just these known
  // fields and reindex them together, leaving picture effects/extensions intact.
  if (!Array.isArray(attrs.originalDrawingChildren) || !attrs.originalDrawingChildren.length) return {};
  const byName = new Map(attrs.originalDrawingChildren.map(entry => [entry.xml.name, structuredClone(entry.xml)]));
  const oldOrder = attrs.drawingChildOrder ?? attrs.originalDrawingChildren.map(entry => entry.xml.name);
  for (const name of byName.keys()) if (wrapNodes.has(localName({ name }))) byName.delete(name);
  byName.set('wp:simplePos', byName.get('wp:simplePos') ?? { name: 'wp:simplePos', attributes: { x: '0', y: '0' } });
  byName.set('wp:positionH', byName.get('wp:positionH') ?? { name: 'wp:positionH', attributes: { relativeFrom: attrs.anchorData?.hRelativeFrom ?? 'column' }, elements: [{ name: 'wp:posOffset', elements: [{ type: 'text', text: '0' }] }] });
  byName.set('wp:positionV', byName.get('wp:positionV') ?? { name: 'wp:positionV', attributes: { relativeFrom: attrs.anchorData?.vRelativeFrom ?? 'paragraph' }, elements: [{ name: 'wp:posOffset', elements: [{ type: 'text', text: '0' }] }] });
  byName.set('wp:effectExtent', byName.get('wp:effectExtent') ?? { name: 'wp:effectExtent', attributes: { l: '0', t: '0', r: '0', b: '0' } });
  const wrapName = `wp:wrap${wrap.type}`, xml = { name: wrapName };
  if (['Square', 'Tight', 'Through'].includes(wrap.type)) xml.attributes = { wrapText: wrap.attrs.wrapText ?? 'bothSides' };
  const distances = wrap.type === 'Tight' ? [['distLeft', 'distL'], ['distRight', 'distR']] : wrap.type === 'TopAndBottom' ? [['distTop', 'distT'], ['distBottom', 'distB']] : wrap.type === 'None' ? [] : [['distTop', 'distT'], ['distBottom', 'distB'], ['distLeft', 'distL'], ['distRight', 'distR']];
  for (const [key, name] of distances) if (finite(wrap.attrs[key])) (xml.attributes ??= {})[name] = String(Math.round(wrap.attrs[key] * 9525));
  if (['Tight', 'Through'].includes(wrap.type)) {
    // Preserve an imported contour when available; otherwise use the native
    // rectangle in DrawingML's 21600-unit picture coordinate space.
    const polygon = wrap.attrs.polygon ?? rectanglePolygon;
    const points = [...polygon, polygon[0]];
    xml.elements = [{ name: 'wp:wrapPolygon', attributes: { edited: String(wrap.attrs.polygonEdited ?? '0') }, elements: [
      ...points.map(([x, y], index) => ({ name: index === 0 ? 'wp:start' : 'wp:lineTo', attributes: { x: String(Math.round(x * 96)), y: String(Math.round(y * 96)) } })),
    ] }];
  }
  byName.set(wrapName, xml);
  const known = ['wp:simplePos', 'wp:positionH', 'wp:positionV', 'wp:extent', 'wp:effectExtent', wrapName, 'wp:docPr', 'wp:cNvGraphicFramePr', 'a:graphic'];
  const order = [...known.filter(name => byName.has(name)), ...oldOrder.filter(name => byName.has(name) && !known.includes(name))];
  return { drawingChildOrder: order, originalDrawingChildren: order.map((name, index) => ({ index, xml: byName.get(name) })) };
}

export function rotateImage(editor, snapshot, degrees = 90) {
  verify(editor, snapshot);
  if (!finite(degrees) || Math.abs(degrees) > 360) fail('旋转角度必须在 -360～360 度之间');
  if (snapshot.node.attrs.isPict || snapshot.node.attrs.vmlWatermark) fail('该旧式图片暂不支持可编辑旋转');
  const current = snapshot.node.attrs.transformData ?? {};
  const rotation = Math.round((((current.rotation ?? 0) + degrees) % 360 + 360) % 360 * 1000) / 1000;
  if ((current.rotation ?? 0) === rotation) return false;
  return updateImage(editor, snapshot, { transformData: { ...current, rotation } });
}

export function setImageWrap(editor, snapshot, mode) {
  verify(editor, snapshot);
  if (mode === 'inline') return setImageInline(editor, snapshot);
  const type = wraps[mode];
  if (!type) fail('不支持的图片文字环绕方式');
  if (snapshot.node.attrs.isPict || snapshot.node.attrs.vmlWatermark) fail('该旧式图片暂不支持文字环绕');
  const attrs = snapshot.node.attrs, behindDoc = mode === 'behind';
  if (attrs.isAnchor && attrs.wrap?.type === type && (type !== 'None' || Boolean(attrs.wrap.attrs?.behindDoc) === behindDoc)) return false;
  const previous = attrs.wrap?.attrs ?? {};
  const wrap = { type, attrs: type === 'None' ? { behindDoc } : ['Square', 'Tight', 'Through'].includes(type) ? { wrapText: previous.wrapText ?? 'bothSides' } : {} };
  if (type !== 'None') for (const key of ['distTop', 'distBottom', ...type === 'TopAndBottom' ? [] : ['distLeft', 'distRight']]) if (finite(previous[key])) wrap.attrs[key] = previous[key];
  if (['Tight', 'Through'].includes(type)) {
    wrap.attrs.polygon = previous.polygon ?? structuredClone(rectanglePolygon);
    if (previous.polygonEdited !== undefined) wrap.attrs.polygonEdited = previous.polygonEdited;
  }
  return updateImage(editor, snapshot, { isAnchor: true, wrap,
    anchorData: { hRelativeFrom: 'column', vRelativeFrom: 'paragraph', ...attrs.anchorData, behindDoc },
    marginOffset: { horizontal: 0, top: 0, ...attrs.marginOffset },
    simplePos: attrs.simplePos ?? { x: 0, y: 0 }, relativeHeight: attrs.relativeHeight ?? 1,
    originalAttributes: { ...attrs.originalAttributes, simplePos: attrs.originalAttributes?.simplePos ?? '0',
      behindDoc: behindDoc ? '1' : '0', allowOverlap: attrs.originalAttributes?.allowOverlap ?? '1',
      layoutInCell: attrs.originalAttributes?.layoutInCell ?? '1', locked: attrs.originalAttributes?.locked ?? '0' },
    ...floatingDrawing(attrs, wrap) });
}

export function deleteImage(editor, snapshot) {
  verify(editor, snapshot);
  const before = editor.state.doc;
  editor.dispatch(closeHistory(editor.state.tr.delete(snapshot.pos, snapshot.pos + snapshot.node.nodeSize)));
  if (editor.state.doc === before) fail('内核拒绝了图片删除');
  return true;
}

export function imageClipboardPayload(editor, snapshot) {
  verify(editor, snapshot);
  const attrs = snapshot.node.attrs;
  const src = editor.storage?.image?.media?.[attrs.src] ?? attrs.src;
  const image = validateImageSource(src);
  return { dataUrl: image.src, width: displaySize(snapshot.width ?? image.width), height: displaySize(snapshot.height ?? image.height), alt: snapshot.alt };
}
