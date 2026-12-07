/**
 * SuperDoc 1.47.x paints pages separately from its hidden contenteditable.
 * Windows IME reads the native DOM caret, so align that invisible caret with
 * the painted one. No text, selection or editor history is modified here.
 */
export function attachImeAnchor(editor) {
  const presentation = editor.presentationEditor;
  const dom = editor.view?.dom;
  const host = dom?.closest('.presentation-editor__hidden-host');
  const wrapper = host?.parentElement;
  if (!presentation || !host || !wrapper) return () => {};
  const doc = dom.ownerDocument;
  const win = doc.defaultView;
  const originalWrapper = wrapper.getAttribute('style');
  const originalHost = host.getAttribute('style');
  let frame = 0;
  let disposed = false;
  let composing = false;

  function align() {
    if (disposed || !host.isConnected || !editor.hasFocus()) return;
    try {
      const selection = editor.state.selection;
      // Header/footer/note editors own different input DOMs. Never reposition
      // the body input using a position belonging to a different story.
      if (presentation.getActiveEditor() !== editor) return;
      // During IME preedit the model can already contain composition text,
      // while SuperDoc intentionally defers page layout. That new position
      // may map into another paragraph or have no layout yet. Anchor to the
      // actual painted caret for the duration of composition instead.
      const painted = presentation.element.querySelector('.presentation-editor__selection-caret')?.getBoundingClientRect();
      const target = (composing || editor.view.composing) && painted?.height ? painted : editor.coordsAtPos(selection.head);
      const native = editor.view.coordsAtPos(selection.head);
      if (!target || !native || !Number.isFinite(target.left + target.bottom)) return;
      const hostRect = host.getBoundingClientRect();
      const height = Math.max(1, native.bottom - native.top);
      // Subtract the current transform so repeated updates cannot drift.
      const x = native.left - hostRect.left;
      const y = native.top - hostRect.top;
      wrapper.style.left = `${target.left}px`;
      wrapper.style.top = `${target.bottom - height}px`;
      wrapper.style.height = `${height + 1}px`;
      wrapper.style.width = '2px';
      // overflow:hidden is itself a scroll container. Blink can scroll it by
      // the paragraph padding after alignment, displacing the IME anchor.
      // clip retains visual clipping without that second scroll offset.
      wrapper.style.overflow = 'clip';
      host.style.transform = `translate(${-x}px, ${-y}px)`;
      // Blink may scroll the isolated wrapper while revealing a native caret.
      // Rebase using DOM coordinates above; do not scroll the document itself.
    } catch {
      // During a transaction the old layout can briefly lack this position.
      // layoutUpdated/selectionchange will retry after the paint is complete.
    }
  }
  function schedule() {
    if (disposed || frame) return;
    frame = win.requestAnimationFrame(() => { frame = 0; align(); });
  }
  const events = ['selectionUpdate', 'transaction', 'focus'];
  const layoutEvents = ['layoutUpdated', 'zoomChange', 'activeSurfaceChange'];
  events.forEach(name => editor.on(name, schedule));
  layoutEvents.forEach(name => presentation.on(name, schedule));
  const immediate = event => {
    if (event.type === 'compositionstart') composing = true;
    if (event.type === 'compositionend' || event.type === 'blur') composing = false;
    align(); schedule();
  };
  const domEvents = ['keydown', 'beforeinput', 'compositionstart', 'compositionupdate', 'compositionend', 'input', 'focus', 'blur'];
  domEvents.forEach(name => dom.addEventListener(name, immediate, true));
  doc.addEventListener('selectionchange', schedule);
  win.addEventListener('scroll', schedule, true);
  win.addEventListener('resize', schedule);
  schedule();
  return () => {
    disposed = true;
    if (frame) win.cancelAnimationFrame(frame);
    events.forEach(name => editor.off(name, schedule));
    layoutEvents.forEach(name => presentation.off(name, schedule));
    domEvents.forEach(name => dom.removeEventListener(name, immediate, true));
    doc.removeEventListener('selectionchange', schedule);
    win.removeEventListener('scroll', schedule, true);
    win.removeEventListener('resize', schedule);
    if (originalWrapper === null) wrapper.removeAttribute('style'); else wrapper.setAttribute('style', originalWrapper);
    if (originalHost === null) host.removeAttribute('style'); else host.setAttribute('style', originalHost);
  };
}
