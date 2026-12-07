const FORM_CONTROL = 'input,textarea,select,button,[data-editor-ui-surface]';

function activeEditor(editor) {
  return editor?.presentationEditor?.getActiveEditor?.() ?? editor?.getActiveEditor?.() ?? editor;
}

function editableDocx(editor) {
  return Boolean(editor && editor.options?.mode === 'docx' && editor.isEditable !== false && editor.options?.editable !== false && editor.options?.documentMode !== 'viewing');
}

function composing(editor, source) {
  return Boolean(editor?.view?.composing || source?.presentationEditor?.isComposing || source?.isComposing);
}

function documentTarget(target, source, editor) {
  const dom = editor?.view?.dom;
  const surface = source?.presentationEditor?.element ?? (typeof source?.getActiveEditor === 'function' ? source.element : null);
  if (!target || !(dom?.contains(target) || surface?.contains(target))) return false;
  const element = target.nodeType === 1 ? target : target.parentElement;
  if (element?.closest?.(FORM_CONTROL)) return false;
  // A document may contain its own widgets and editable controls. Only the
  // active ProseMirror input surface participates in document shortcuts.
  const independentInput = element?.closest?.('[contenteditable="true"],[role="textbox"]');
  return !independentInput || independentInput === dom;
}

/** Insert the editor's native DOCX tab node, including inside a table/list.
 * This intentionally bypasses cell navigation and list indentation for the
 * explicit Edit-menu action. Native command validation and history still run.
 */
export function insertLiteralTab(source) {
  const editor = activeEditor(source);
  if (!editableDocx(editor) || composing(editor, source)) return false;
  return editor.commands?.insertTabNode?.() === true;
}

/** Own only the application's document Tab override.
 * acceptSuggestion must validate visibility, document/selection identity and
 * freshness itself; false still consumes plain Tab. Escape is claimed only
 * when dismissSuggestion explicitly returns true.
 */
export function attachDocumentShortcuts({ document = globalThis.document, getEditor, acceptSuggestion, dismissSuggestion, isBusy = () => false } = {}) {
  const win = document.defaultView;
  let stopped = false, compositionOwner = null;
  const consume = event => { event.preventDefault(); event.stopImmediatePropagation(); };
  const keydown = event => {
    if (event.defaultPrevented || !['Tab', 'Escape'].includes(event.key)) return;
    const source = getEditor?.(), editor = activeEditor(source);
    if (!editableDocx(editor) || !documentTarget(event.target, source, editor)) return;
    if (event.isComposing || event.keyCode === 229 || compositionOwner === source || composing(editor, source)) return;
    if (event.key === 'Escape') {
      if (!isBusy() && dismissSuggestion?.() === true) consume(event);
      return;
    }
    if (event.altKey || event.metaKey || (!event.ctrlKey && event.shiftKey)) return;
    consume(event);
    if (isBusy()) return;
    if (!event.ctrlKey) { acceptSuggestion?.(); return; }

    // Pinned SuperDoc 1.47: PresentationInputBridge normally forwards visible
    // surface keys to getActiveEditor().view.dom, where ProseMirror invokes
    // this ordered handleKeyDown chain. Calling that chain directly keeps
    // table/list/base Tab priority and avoids recursive DOM redispatch through
    // this interceptor or SuperDoc's presentation bridge.
    const view = editor.view;
    if (typeof view?.someProp !== 'function') return;
    const tab = new win.KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', keyCode: 9, which: 9, shiftKey: event.shiftKey, repeat: event.repeat, location: event.location, bubbles: true, cancelable: true });
    view.someProp('handleKeyDown', handler => handler(view, tab));
  };
  const composition = event => {
    const source = getEditor?.(), editor = activeEditor(source);
    if (!documentTarget(event.target, source, editor)) return;
    compositionOwner = event.type === 'compositionstart' ? source : null;
  };
  const blur = () => { compositionOwner = null; };
  win.addEventListener('keydown', keydown, true);
  win.addEventListener('compositionstart', composition, true);
  win.addEventListener('compositionend', composition, true);
  win.addEventListener('blur', blur);
  return { destroy() {
    if (stopped) return;
    stopped = true; compositionOwner = null;
    win.removeEventListener('keydown', keydown, true);
    win.removeEventListener('compositionstart', composition, true);
    win.removeEventListener('compositionend', composition, true);
    win.removeEventListener('blur', blur);
  } };
}
