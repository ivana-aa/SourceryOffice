import { Plugin, PluginKey } from '@tiptap/pm/state';
import { closeHistory } from '@tiptap/pm/history';
import { DOMSerializer } from '@tiptap/pm/model';
import { capturePasteTarget, preparePasteTransaction } from './basic-editing.js';

const modes = [
  ['source', 'K', '保留来源格式'],
  ['match', 'M', '匹配目标格式'],
  ['text', 'T', '仅粘贴文本'],
];
const basicTags = new Set(['P', 'DIV', 'SPAN', 'MARK', 'B', 'STRONG', 'I', 'EM', 'U', 'S', 'STRIKE', 'SUB', 'SUP', 'BR', 'A', 'CODE', 'PRE', 'FONT', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6']);
const basicMarks = new Set(['bold', 'italic', 'underline', 'strike', 'textStyle', 'link', 'highlight']);
const visualCss = /^(?:font(?:-family|-size|-weight|-style|-variant)?|text-decoration(?:-line)?|color|background-color|text-align|text-indent|margin(?:-left|-right|-top|-bottom)?|line-height|white-space|letter-spacing|vertical-align)$/;
const characterCss = ['font-family', 'font-size', 'font-weight', 'font-style', 'text-decoration', 'text-decoration-line', 'color', 'background-color', 'letter-spacing', 'vertical-align'];
function inlineSimpleStyles(root, document) {
  const elements = [...root.querySelectorAll('*')], original = new WeakMap(), assigned = new WeakMap();
  for (const element of elements) {
    const values = new Set(); for (let index = 0; index < element.style.length; index++) values.add(element.style.item(index));
    original.set(element, values); assigned.set(element, new Map());
  }
  for (const style of root.querySelectorAll('style')) {
    const css = style.textContent.replace(/\/\*[\s\S]*?\*\//g, '');
    if (/@|url\s*\(|!important|\bcontent\s*:/i.test(css)) return false;
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)];
    if (css.replace(/([^{}]+)\{([^{}]*)\}/g, '').trim()) return false;
    for (const [, selectors, body] of rules) {
      const scratch = document.createElement('span'); scratch.style.cssText = body;
      const properties = [];
      for (let index = 0; index < scratch.style.length; index++) { const name = scratch.style.item(index); if (visualCss.test(name)) properties.push([name, scratch.style.getPropertyValue(name)]); }
      if (!properties.length) continue;
      for (const selector of selectors.split(',').map(value => value.trim())) {
        // Support the tag/class rules used by ordinary Office clipboard text.
        // More complex cascade/conditional CSS keeps the original native path.
        if (!/^(?:[a-z][\w-]*)?(?:\.[\w-]+)*$/i.test(selector) || !selector) return false;
        const rank = (selector.match(/\./g)?.length ?? 0) * 100 + (/^[a-z]/i.test(selector) ? 1 : 0);
        for (const element of elements) if (element.matches(selector)) for (const [name, value] of properties) {
          if (original.get(element).has(name) || (assigned.get(element).get(name) ?? -1) > rank) continue;
          element.style.setProperty(name, value); assigned.get(element).set(name, rank);
        }
      }
    }
  }
  return true;
}
function simpleNativeSlice(json) {
  if (!Array.isArray(json?.content) || !json.content.length) return false;
  const queue = json.content.map(node => [node, 0]); let count = 0;
  while (queue.length) {
    const [node, depth] = queue.pop();
    if (++count > 50000 || depth > 40 || !node || !['text', 'run', 'paragraph'].includes(node.type)) return false;
    if (node.marks && (!Array.isArray(node.marks) || node.marks.some(mark => !basicMarks.has(mark.type)))) return false;
    if (node.type === 'text' && (typeof node.text !== 'string' || node.content)) return false;
    // Copied paragraph IDs and font properties are inert. Numbering, fields,
    // section boundaries and review metadata need the native resource path.
    const properties = [node.attrs ?? {}];
    while (properties.length) for (const [key, value] of Object.entries(properties.pop())) {
      if (value == null) continue;
      if (/^(?:numberingProperties|listRendering|sectPr|sectionProperties|markTrackChange|numId)$/i.test(key)) return false;
      if (typeof value === 'object') properties.push(value);
    }
    if (node.content) { if (!Array.isArray(node.content)) return false; for (const child of node.content) queue.push([child, depth + 1]); }
  }
  return true;
}
function nativeTextFonts(fragment) {
  let text = ''; const spans = [];
  fragment.nodesBetween(0, fragment.size, node => {
    if (!node.isText) return;
    const from = text.length; text += node.text;
    const style = node.marks.find(mark => mark.type.name === 'textStyle');
    if (!style) return;
    const fonts = {};
    for (const key of ['fontFamily', 'eastAsiaFontFamily', 'csFontFamily']) {
      const value = style.attrs[key];
      if (value == null || value === '') continue;
      if (typeof value !== 'string' || value.length > 512 || /[\u0000-\u001f]/.test(value)) throw new Error('来源字体无效');
      fonts[key] = value;
    }
    if (Object.keys(fonts).length) spans.push({ from, to: text.length, fonts });
  });
  return { text, spans };
}
function restoreNativeSourceFonts(tr, target, source) {
  const readInserted = () => {
    const from = tr.mapping.map(target.from, -1), to = tr.mapping.map(target.to, 1);
    let text = '', safe = from >= 0 && to >= from && to <= tr.doc.content.size; const chunks = [];
    if (safe) tr.doc.nodesBetween(from, to, (node, pos) => {
      if (!['paragraph', 'run', 'text'].includes(node.type.name)) safe = false;
      if (!node.isText) return;
      const a = Math.max(from, pos), b = Math.min(to, pos + node.nodeSize);
      if (a >= b) return;
      chunks.push({ from: a, to: b, offset: text.length, node });
      text += node.text.slice(a - pos, b - pos);
    });
    return { from, to, text, safe, chunks };
  };
  let inserted = readInserted();
  // Font slots are restored only after the actual native candidate proves an
  // exact text correspondence. Wrappers/paragraph boundaries do not count as
  // characters; neither neighbouring text nor a partial match is accepted.
  if (!inserted.safe || inserted.text !== source.text) return false;
  // The HTML paste parser can insert run-inside-run wrappers. In pinned
  // 1.47.2 the exporter takes the outer run's empty properties and loses the
  // inner run's fonts. Flatten only runs wholly owned by this insertion;
  // normalization then creates sibling runs from the retained text marks.
  const wrappers = []; let safeRuns = true;
  const textContent = run => {
    if (run.marks.length) { safeRuns = false; return []; }
    const content = [];
    run.forEach(child => {
      if (child.isText) content.push(child);
      else if (child.type.name === 'run') content.push(...textContent(child));
      else safeRuns = false;
    });
    return content;
  };
  tr.doc.nodesBetween(inserted.from, inserted.to, (node, pos) => {
    if (node.type.name !== 'run' || pos < inserted.from || pos + node.nodeSize > inserted.to) return;
    wrappers.push({ pos, size: node.nodeSize, content: textContent(node) }); return false;
  });
  if (!safeRuns) return false;
  for (let index = wrappers.length - 1; index >= 0; index--) {
    const wrapper = wrappers[index]; tr.replaceWith(wrapper.pos, wrapper.pos + wrapper.size, wrapper.content);
  }
  inserted = readInserted();
  if (!inserted.safe || inserted.text !== source.text) return false;
  const type = tr.doc.type.schema.marks.textStyle;
  if (!type && source.spans.length) return false;
  for (const span of source.spans) for (const chunk of inserted.chunks) {
    const a = Math.max(span.from, chunk.offset), b = Math.min(span.to, chunk.offset + chunk.to - chunk.from);
    if (a >= b) continue;
    const start = chunk.from + a - chunk.offset, end = chunk.from + b - chunk.offset;
    const existing = type.isInSet(chunk.node.marks);
    if (existing) tr.removeMark(start, end, existing);
    const mark = type.create({ ...existing?.attrs, ...span.fonts });
    // Like the formatting adapter, do not let addMark remove an enclosing
    // run-level style and create an inverse that changes untouched neighbours.
    const probe = new tr.constructor({ doc: tr.doc, selection: tr.selection, storedMarks: tr.storedMarks }).addMark(start, end, mark);
    for (const step of probe.steps) if (step.toJSON().stepType === 'addMark') tr.step(step);
  }
  return true;
}
function replayClipboard(clipboard, nativeJson, editor, document) {
  let html = clipboard.html, text = clipboard.text, sourceFonts;
  if (!html && !nativeJson) return { text, html };
  if (html.length > 2 * 1024 * 1024 || nativeJson.length > 2 * 1024 * 1024) return null;
  // Template contents are inert: inspecting an image clipboard must not start
  // an image request or register resources before native paste owns the event.
  const template = document.createElement('template'); template.innerHTML = html;
  // Resources inside Word conditional comments must also stay native; deleting
  // their comment before inspecting tags would silently drop a picture/object.
  if (/<(?:v:(?:shape|imagedata|group|rect)|o:OLEObject|w:(?:fldChar|instrText|object|sdt))\b|mso-element\s*:\s*(?:field|comment)|supportFields|mso-list\s*:|\bMsoList|data-(?:(?:sd|superdoc)-)?(?:num-id|list-numbering-type|field|comment|track)/i.test(html)) return null;
  for (const element of template.content.querySelectorAll('*')) {
    if (!basicTags.has(element.tagName) && !['HTML', 'BODY', 'HEAD', 'META', 'STYLE', 'TITLE', 'LINK', 'SCRIPT', 'O:P'].includes(element.tagName)) return null;
  }
  const carrier = template.content.querySelector('[data-superdoc-slice]');
  if (carrier || nativeJson) {
    try {
      if (!nativeJson) {
        const value = carrier.getAttribute('data-superdoc-slice') || carrier.textContent.trim();
        nativeJson = new TextDecoder().decode(Uint8Array.from(document.defaultView.atob(value), char => char.charCodeAt(0)));
      }
      const json = JSON.parse(nativeJson);
      if (!simpleNativeSlice(json)) return null;
      const Slice = editor.state.doc.slice(0, 0).constructor, slice = Slice.fromJSON(editor.state.schema, json);
      sourceFonts = nativeTextFonts(slice.content);
      const holder = document.createElement('div');
      holder.append(DOMSerializer.fromSchema(editor.state.schema).serializeFragment(slice.content, { document }));
      html = holder.innerHTML;
      if (!text) text = slice.content.textBetween(0, slice.content.size, '\n');
      template.innerHTML = html;
    } catch { return null; }
  }
  // Word/WPS class names and transport metadata alone do not make ordinary
  // text complex. Keep inline fonts/semantic tags and remove the markers that
  // would route the native parser through a resource-mutating Word importer.
  if (!inlineSimpleStyles(template.content, document)) return null;
  template.content.querySelectorAll('head,meta,style,script,link,title').forEach(element => element.remove());
  const comments = document.createTreeWalker(template.content, 128), remove = [];
  while (comments.nextNode()) remove.push(comments.currentNode);
  remove.forEach(node => node.remove());
  for (const element of [...template.content.querySelectorAll('*')]) {
    if (['HTML', 'BODY', 'O:P'].includes(element.tagName)) { element.replaceWith(...element.childNodes); continue; }
    if (element.hidden || element.style?.display === 'none') { element.remove(); continue; }
    if (!basicTags.has(element.tagName)) return null;
    if (/url\s*\(/i.test(element.getAttribute('style') ?? '')) return null;
    for (const attr of [...element.attributes]) if (/^(?:data-|xmlns|.*:|class$|id$|on)/i.test(attr.name)) element.removeAttribute(attr.name);
    // Unknown mso properties are usually discarded by CSSStyleDeclaration;
    // explicitly rebuild style so their raw source string cannot survive.
    if (element.hasAttribute('style')) {
      const retained = [];
      for (let index = 0; index < element.style.length; index++) { const name = element.style.item(index); if (!/^mso-/i.test(name)) retained.push([name, element.style.getPropertyValue(name)]); }
      element.removeAttribute('style'); for (const [name, value] of retained) element.style.setProperty(name, value);
    }
  }
  // The pinned HTML parser does not consistently inherit character CSS from
  // paragraphs. Materialize the cascade on text spans before removing classes.
  const textWalker = document.createTreeWalker(template.content, 4), textNodes = [];
  while (textWalker.nextNode()) textNodes.push(textWalker.currentNode);
  for (const textNode of textNodes) {
    const ancestors = []; for (let node = textNode.parentElement; node; node = node.parentElement) ancestors.unshift(node);
    const values = new Map();
    for (const ancestor of ancestors) for (const name of characterCss) { const value = ancestor.style?.getPropertyValue(name); if (value) values.set(name, value); }
    if (!values.size) continue;
    const span = document.createElement('span'); for (const [name, value] of values) span.style.setProperty(name, value);
    textNode.replaceWith(span); span.append(textNode);
  }
  html = template.innerHTML;
  for (const element of template.content.querySelectorAll('*')) {
    if (!basicTags.has(element.tagName)) return null;
  }
  return { text, html, sourceFonts };
}

/** The native paste event supplies its own clipboard. No host clipboard read,
 * global undo, temporary document restore, or asynchronous target race occurs. */
export function attachPasteOptions({ getEditor, container = globalThis.document, notify = () => {}, isBusy = () => false }) {
  const document = container.ownerDocument ?? container, window = document.defaultView;
  const panel = document.createElement('div'); panel.className = 'paste-options';
  panel.innerHTML = '<button type="button" class="paste-options-trigger" data-paste-options-trigger aria-label="粘贴选项（单按 Ctrl）" aria-haspopup="menu" aria-expanded="false" title="粘贴选项（单按 Ctrl）" hidden>▣<span aria-hidden="true">⌄</span></button><div class="paste-options-menu" data-paste-options-menu role="menu" aria-label="粘贴方式" hidden></div>';
  const trigger = panel.querySelector('button'), menu = panel.querySelector('[role="menu"]');
  for (const [mode, key, label] of modes) {
    const button = document.createElement('button'); button.type = 'button'; button.dataset.pasteMode = mode;
    button.setAttribute('role', 'menuitemradio'); button.setAttribute('aria-label', `${label}（${key}）`);
    button.innerHTML = `<span>${label}</span><kbd>${key}</kbd>`; menu.append(button);
  }
  const buttons = [...menu.querySelectorAll('button')]; document.body.append(panel);
  let editor = null, session = null, committing = false, applied = null, boundaryPending = false, ctrlOnly = false, plainRequested = false, destroyed = false;
  const historyKey = new PluginKey('officePasteOptionsBoundary');
  // A paste-mode choice remains in the original paste's history event even
  // after a long pause. The NEXT unrelated mutation always starts a new event.
  const historyBoundary = new Plugin({ key: historyKey, filterTransaction(tr, state) {
    // A later plugin may reject this candidate. Retain the boundary until an
    // accepted external change is observed rather than consuming it here.
    if (!committing && boundaryPending && tr.docChanged && (!session || state.doc === session.doc)) closeHistory(tr);
    return true;
  }, appendTransaction(transactions) {
    // The installed normalizer appends run-splitting and block-revision steps.
    // Observe the real chain rather than assuming the public candidate is the
    // entire insertion. Each transaction retains its immutable before-docs.
    if (committing && applied) for (const tr of transactions) if (!applied.includes(tr)) applied.push(tr);
    return null;
  } });
  function dispatchOwn(tr) {
    committing = true; applied = [];
    try {
      editor.dispatch(tr);
      const chain = applied;
      if (chain[0] !== tr || !chain.at(-1)?.doc.eq(editor.state.doc)) return null;
      let before = tr.before;
      for (const transaction of chain) { if (!transaction.before.eq(before)) return null; before = transaction.doc; }
      return chain;
    } finally { committing = false; applied = null; }
  }

  function closeMenu() { menu.hidden = true; trigger.setAttribute('aria-expanded', 'false'); ctrlOnly = false; }
  function invalidate() {
    session = null; trigger.hidden = true; closeMenu();
    if (boundaryPending && editor && !editor.isDestroyed) {
      boundaryPending = false;
      editor.dispatch(closeHistory(editor.state.tr).setMeta('addToHistory', false));
    }
  }
  function valid() {
    if (!session || editor !== getEditor() || editor?.isDestroyed || editor.state.doc !== session.doc || !editor.state.selection.eq(session.selection) || editor.state.storedMarks !== session.storedMarks || isBusy()) {
      if (session) invalidate();
      return false;
    }
    return true;
  }
  const contains = (root, target) => root?.nodeType && (root === target || root.contains?.(target));
  function inEditor(target) {
    if (!editor || !target) return false;
    if ([editor.view?.dom, editor.element, editor.options?.element, editor.presentationEditor?.element].some(root => contains(root, target))) return true;
    const stage = editor.view?.dom?.closest?.('.engine-stage');
    return contains(stage, target);
  }
  function position() {
    if (!session) return;
    let rect;
    // Public editor coordinates route to the painter in paginated mode; the
    // kernel view itself may be hidden far outside the visible viewport.
    try { rect = editor.coordsAtPos(editor.state.selection.head); } catch {}
    if (!rect || !Number.isFinite(rect.left)) rect = editor.view?.dom?.getBoundingClientRect?.() ?? { left: 16, bottom: 80 };
    panel.style.left = `${Math.max(8, Math.min(rect.left, (window.innerWidth || 1024) - 256))}px`;
    panel.style.top = `${Math.max(8, Math.min(rect.bottom + 4, (window.innerHeight || 768) - 184))}px`;
  }
  function focusEditor() {
    if (editor.presentationEditor?.focus) editor.presentationEditor.focus();
    else editor.view?.focus();
  }
  function openMenu() {
    if (!valid()) return;
    position(); menu.hidden = false; trigger.setAttribute('aria-expanded', 'true');
    buttons.find(button => !button.disabled)?.focus({ preventScroll: true });
  }
  function renderModes() {
    for (const button of buttons) {
      const mode = button.dataset.pasteMode, error = session.errors[mode];
      button.disabled = !session.candidates[mode];
      button.title = error?.message ?? '';
      button.setAttribute('aria-checked', String(session.mode === mode));
    }
  }
  function choose(mode) {
    if (!valid()) return;
    closeMenu();
    const next = session.candidates[mode];
    if (!next) { notify(session.errors[mode]?.message ?? '本次粘贴无法安全使用此方式', true); return; }
    if (mode === session.mode) { focusEditor(); return; }
    try {
      // Recheck protection at choice time, even if the visible document node
      // did not change. This plain candidate is never committed.
      const guardTarget = capturePasteTarget(editor);
      preparePasteTransaction(editor, { text: '\u200b' }, 'text', guardTarget);
      const previous = session.current, tr = editor.state.tr;
      if (!tr.doc.eq(previous.at(-1).doc)) throw new Error('本次粘贴已变化，选项已过期');
      for (let i = previous.length - 1; i >= 0; i--) for (let index = previous[i].steps.length - 1; index >= 0; index--)
        tr.step(previous[i].steps[index].invert(previous[i].docs[index]));
      if (!tr.doc.eq(session.originalDoc)) throw new Error('无法安全还原本次粘贴范围');
      for (const step of next.steps) tr.step(step);
      tr.setSelection(next.selection.getBookmark().resolve(tr.doc)).setStoredMarks(next.storedMarks);
      // Public PM history metadata groups these inverse+candidate steps with
      // our actual initial paste; it never undoes another user transaction.
      tr.setMeta('appendedTransaction', session.initial).setMeta('uiEvent', 'paste');
      const chain = dispatchOwn(tr);
      if (!chain) {
        invalidate(); notify('内核已调整本次粘贴，继续编辑前选项已收起'); return;
      }
      // Only retain the new candidate plus its real normalization appendices.
      // The replay root also contains inverse steps for the previous mode;
      // treating that root as a fresh insertion would restore the previous
      // mode on the next choice instead of the immutable original target.
      session.current = [next, ...chain.slice(1)]; session.mode = mode; session.doc = editor.state.doc; session.selection = editor.state.selection; session.storedMarks = editor.state.storedMarks;
      boundaryPending = true; renderModes(); position(); focusEditor();
    } catch (error) { invalidate(); notify(error.message, true); }
  }
  function onPaste(event) {
    if (!inEditor(event.target) || event.defaultPrevented) return;
    invalidate();
    const consume = () => { event.preventDefault(); event.stopImmediatePropagation(); };
    try {
      if (isBusy()) throw new Error('请等待当前操作完成');
      if (editor !== getEditor()) throw new Error('粘贴目标已过期');
      if (event.isComposing || editor.view?.composing) throw new Error('请先完成输入法组合，再粘贴');
      if (!event.clipboardData) throw new Error('无法读取本次粘贴内容');
      let clipboard = { text: event.clipboardData.getData('text/plain'), html: event.clipboardData.getData('text/html') };
      const nativeJson = event.clipboardData.getData('application/x-superdoc-slice');
      if ([clipboard.text, clipboard.html, nativeJson].some(value => typeof value !== 'string' || value.length > 2 * 1024 * 1024)) throw new Error('剪贴板内容过大或无效');
      if (plainRequested || event.shiftKey) clipboard.html = '';
      plainRequested = false;
      const original = editor.state, target = capturePasteTarget(editor);
      // Check protection before delegating complex payloads to native paste.
      // This inert text candidate is never dispatched and touches no resources.
      preparePasteTransaction(editor, { text: '\u200b' }, 'text', target);
      const prepared = replayClipboard(clipboard, clipboard.html ? nativeJson : '', editor, document);
      if (!prepared || event.clipboardData.files?.length) {
        notify('本次复杂内容保留来源格式，暂不支持切换粘贴方式');
        return;
      }
      clipboard = prepared;
      if (!clipboard.text && !clipboard.html) {
        consume();
        return;
      }
      const candidates = {}, errors = {};
      for (const [mode] of modes) {
        try { candidates[mode] = preparePasteTransaction(editor, clipboard, mode, target, { deferLinkRelationships: true }); }
        catch (error) { errors[mode] = error; }
      }
      if (candidates.source && clipboard.sourceFonts && !restoreNativeSourceFonts(candidates.source, target, clipboard.sourceFonts)) {
        notify('本次来源字体保留原生粘贴，暂不支持切换粘贴方式');
        return;
      }
      const mode = candidates.source ? 'source' : candidates.text ? 'text' : null;
      if (!mode) throw errors.source ?? errors.text ?? new Error('剪贴板没有可粘贴内容');
      if (editor !== getEditor() || editor.state !== original) throw new Error('粘贴目标已过期');
      consume();
      const initial = candidates[mode];
      const chain = dispatchOwn(initial);
      if (editor.state.doc === original.doc) throw new Error('内核拒绝了粘贴事务');
      boundaryPending = true;
      if (!chain) {
        invalidate(); notify('已粘贴；内核调整后的内容暂不支持切换粘贴方式'); return;
      }
      session = { candidates, errors, mode, initial, current: chain, originalDoc: original.doc, doc: editor.state.doc, selection: editor.state.selection, storedMarks: editor.state.storedMarks };
      renderModes(); trigger.hidden = false; position();
      if (mode === 'text' && clipboard.html) notify('来源格式暂不能安全保留，已仅粘贴文本；可撤销');
    } catch (error) { consume(); plainRequested = false; notify(error.message, true); }
  }
  function onTransaction({ transaction }) {
    if (committing || !session) return;
    const changed = editor.state.doc !== session.doc;
    if (changed) boundaryPending = false;
    if (changed || !editor.state.selection.eq(session.selection) || editor.state.storedMarks !== session.storedMarks || Object.keys(transaction.meta).some(key => /^(?:closeHistory|history)\$/.test(key))) invalidate();
  }
  function onKeyDown(event) {
    if (event.isComposing || event.keyCode === 229 || event.key === 'Process') { invalidate(); return; }
    if (event.key === 'Control') {
      ctrlOnly = !event.repeat && !event.altKey && !event.shiftKey && !event.metaKey && valid() && (inEditor(event.target) || contains(panel, event.target) || event.target === document || event.target === document.body);
      return;
    }
    if (event.key.toLowerCase() === 'v' && event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey && inEditor(event.target)) plainRequested = true;
    ctrlOnly = false;
    if (menu.hidden || !valid() || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
    if (!contains(panel, event.target) && !inEditor(event.target) && event.target !== document && event.target !== document.body) return;
    const mode = modes.find(([, key]) => key.toLowerCase() === event.key.toLowerCase());
    if (mode) { event.preventDefault(); event.stopPropagation(); choose(mode[0]); return; }
    if (event.key === 'Escape') { event.preventDefault(); closeMenu(); focusEditor(); return; }
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault(); const available = buttons.filter(button => !button.disabled);
      const index = available.indexOf(document.activeElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? available.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + available.length) % available.length;
      available[next]?.focus();
    }
  }
  function onKeyUp(event) {
    if (event.key.toLowerCase() === 'v') plainRequested = false;
    if (event.key !== 'Control') return;
    const show = ctrlOnly && !event.isComposing; ctrlOnly = false;
    if (show) openMenu();
  }
  function outside(event) { if (!contains(panel, event.target)) { ctrlOnly = false; closeMenu(); } }
  const onComposition = () => invalidate();
  const onBlur = () => { ctrlOnly = false; closeMenu(); };
  trigger.addEventListener('mousedown', event => event.preventDefault());
  trigger.onclick = () => { if (menu.hidden) openMenu(); else closeMenu(); };
  for (const button of buttons) { button.addEventListener('mousedown', event => event.preventDefault()); button.onclick = () => choose(button.dataset.pasteMode); }
  container.addEventListener('paste', onPaste, true);
  document.addEventListener('keydown', onKeyDown, true); document.addEventListener('keyup', onKeyUp, true);
  document.addEventListener('pointerdown', outside, true); document.addEventListener('compositionstart', onComposition, true);
  window.addEventListener('blur', onBlur); window.addEventListener('resize', position); document.addEventListener('scroll', position, true);
  function setEditor(next) {
    if (destroyed) return;
    if (next === editor) { invalidate(); return; }
    invalidate();
    if (editor) {
      editor.off?.('transaction', onTransaction);
      // SuperDoc 1.47.2 unregisterPlugin reads plugin.key.key, but standard PM
      // plugins expose a string key. Remove this exact instance using its
      // public reconfiguration callback instead of relying on that mismatch.
      if (!editor.isDestroyed) editor.registerPlugin?.(historyBoundary, (_plugin, plugins) => plugins.filter(plugin => plugin !== historyBoundary));
    }
    editor = next ?? null;
    if (editor) { editor.registerPlugin?.(historyBoundary); editor.on?.('transaction', onTransaction); }
  }
  function destroy() {
    if (destroyed) return;
    setEditor(null); destroyed = true; panel.remove();
    container.removeEventListener('paste', onPaste, true);
    document.removeEventListener('keydown', onKeyDown, true); document.removeEventListener('keyup', onKeyUp, true);
    document.removeEventListener('pointerdown', outside, true); document.removeEventListener('compositionstart', onComposition, true);
    window.removeEventListener('blur', onBlur); window.removeEventListener('resize', position); document.removeEventListener('scroll', position, true);
  }
  setEditor(getEditor());
  return { setEditor, destroy };
}
