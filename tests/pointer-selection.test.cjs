const test = require('node:test'), assert = require('node:assert/strict');
const { Schema } = require('@tiptap/pm/model');
const { EditorState } = require('@tiptap/pm/state');
const { patches } = require('../scripts/superdoc-pointer-selection.cjs');
const schema = new Schema({ nodes: { doc: { content: 'paragraph+' }, paragraph: { content: 'text*' }, text: {} } });
const state = EditorState.create({ schema, doc: schema.node('doc', null, [schema.node('paragraph', null, schema.text('visible text'))]) });

// Execute the shipped dependency patch with real PM transaction metadata.
// The wrapper supplies only the surrounding private fields and scheduler.
const SelectionHandler = new Function(`return class {
  #editorInputManager; #shouldScrollSelectionIntoView = false;
  constructor(isDragging) { this.#editorInputManager = { isDragging }; }
  #scheduleSelectionUpdate(options) { this.scheduled = options; }
  handle(transaction) { ${patches[0].after} return this.#shouldScrollSelectionIntoView; }
}`)();

test('pointer text/image selection does not request a keyboard reveal margin', () => {
  const handler = new SelectionHandler(false);
  assert.equal(handler.handle(state.tr.setMeta('uiEvent', 'click')), false);
  assert.deepEqual(handler.scheduled, { immediate: true });
});

test('keyboard and programmatic navigation retain automatic reveal while active drags do not', () => {
  assert.equal(new SelectionHandler(false).handle(state.tr), true);
  assert.equal(new SelectionHandler(false).handle(state.tr.setMeta('uiEvent', 'keydown')), true);
  assert.equal(new SelectionHandler(true).handle(state.tr), false);
});

const DragEndHandler = new Function(`return class {
  #shouldScrollSelectionIntoView = true;
  handle(payload) { const callbacks = { ${patches[5].after} } }; callbacks.notifyDragSelectionEnded(payload); return this.#shouldScrollSelectionIntoView; }
}`)();
test('releasing a click preserves the viewport and releasing an actual drag can reveal its endpoint', () => {
  assert.equal(new DragEndHandler().handle({ moved: false }), false);
  assert.equal(new DragEndHandler().handle({ moved: true }), true);
  assert.equal(new DragEndHandler().handle(), true);
});
