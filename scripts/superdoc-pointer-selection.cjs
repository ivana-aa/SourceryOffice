// Pointer selections already identify visible content. Revealing their PM
// endpoint again applies the keyboard navigation's 20px margin and jumps the
// entire document, even for a simple click at the top of the viewport.
const patches = [
  {
    before: 'if (!this.#editorInputManager?.isDragging) this.#shouldScrollSelectionIntoView = true;\n\t\t\tthis.#scheduleSelectionUpdate({ immediate: !transaction?.docChanged });',
    marker: '/* OfficeLab: pointer selections retain the visible viewport. */',
    after: '/* OfficeLab: pointer selections retain the visible viewport. */\n' +
      '\t\t\tthis.#shouldScrollSelectionIntoView = !this.#editorInputManager?.isDragging && transaction?.getMeta?.("uiEvent") !== "click";\n\t\t\tthis.#scheduleSelectionUpdate({ immediate: !transaction?.docChanged });',
  },
  {
    before: 'NodeSelection.create(doc$1, clampedImgPos));',
    marker: '/* OfficeLab: inline image selection records its pointer origin. */',
    after: 'NodeSelection.create(doc$1, clampedImgPos)).setMeta("uiEvent", "click"); /* OfficeLab: inline image selection records its pointer origin. */',
  },
  {
    before: 'NodeSelection.create(doc$1, hit.pos));',
    marker: '/* OfficeLab: floating image selection records its pointer origin. */',
    after: 'NodeSelection.create(doc$1, hit.pos)).setMeta("uiEvent", "click"); /* OfficeLab: floating image selection records its pointer origin. */',
  },
  {
    before: '#focusEditorAfterImageSelection() {\n\t\tthis.#shouldScrollSelectionIntoView = true;',
    marker: '/* OfficeLab: pointer image focus does not request keyboard reveal. */',
    after: '#focusEditorAfterImageSelection() {\n\t\t/* OfficeLab: pointer image focus does not request keyboard reveal. */\n\t\tthis.#shouldScrollSelectionIntoView = false;',
  },
  {
    before: 'this.#callbacks.notifyDragSelectionEnded?.();',
    marker: '/* OfficeLab: distinguish a selection click from a completed drag. */',
    after: '/* OfficeLab: distinguish a selection click from a completed drag. */\n\t\t\tthis.#callbacks.notifyDragSelectionEnded?.({ moved: this.#dragThresholdExceeded });',
  },
  {
    before: 'notifyDragSelectionEnded: () => {\n\t\t\t\tthis.#shouldScrollSelectionIntoView = true;',
    marker: '/* OfficeLab: only an actual drag may reveal its active endpoint. */',
    after: 'notifyDragSelectionEnded: ({ moved = true } = {}) => {\n\t\t\t\t/* OfficeLab: only an actual drag may reveal its active endpoint. */\n\t\t\t\tthis.#shouldScrollSelectionIntoView = moved;',
  },
];
module.exports = { patches };
