// Viewing mode disables the pinned PresentationInputBridge's window fallback.
// Capture first: the native viewing transition can collapse control selections.
export function parkDocument(engine) {
  const state = engine.activeEditor.state;
  const snapshot = { mode: engine.config.documentMode, doc: state.doc,
    bookmark: state.selection.getBookmark(), marks: state.storedMarks };
  engine.setDocumentMode('viewing');
  return snapshot;
}

export function resumeDocument(engine, snapshot) {
  engine.setDocumentMode(snapshot?.mode ?? engine.config.documentMode);
  const editor = engine.activeEditor;
  // Protection guards may synchronously force a requested editing mode back to
  // viewing. Check the resulting mode, rather than trusting the saved request.
  if (!snapshot || engine.config.documentMode === 'viewing' ||
      editor.options.documentMode === 'viewing' || !editor.isEditable ||
      editor.state.doc !== snapshot.doc) return false;
  editor.dispatch(editor.state.tr
    .setSelection(snapshot.bookmark.resolve(editor.state.doc))
    .setStoredMarks(snapshot.marks).setMeta('addToHistory', false));
  return true;
}
