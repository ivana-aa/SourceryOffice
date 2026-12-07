import test from 'node:test';
import assert from 'node:assert/strict';
import { Editor, getStarterExtensions, helpers } from 'superdoc/super-editor';
import { TextSelection, NodeSelection, Plugin, PluginKey } from '@tiptap/pm/state';
import { undoDepth } from '@tiptap/pm/history';
import { captureParagraph, applyParagraphFormat, validateFormat } from '../src/format-adapter.js';

const text = (value, marks = []) => ({ type: 'text', text: value, marks });
const run = (...content) => ({ type: 'run', content });
const paragraph = (value, attrs) => ({ type: 'paragraph', attrs, content: [run(text(value))] });
function editor(content = [paragraph('正文 Text'), paragraph('KEEP')], options = {}) {
  return new Editor({ isHeadless: true, extensions: getStarterExtensions(), loadFromSchema: true,
    content: { type: 'doc', content }, telemetry: { enabled: false }, ...options });
}
function select(e, from, to = from) { e.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc, from, to))); }
function resolved(e, pos = 3) { return helpers.getFormattingStateAtPos(e.state, pos, e).resolvedRunProperties; }
function contents(e) {
  const result = [];
  e.state.doc.descendants(node => { if (node.isText) result.push(node.text); else if (node.isLeaf) result.push(node.toJSON()); });
  return result;
}
function contentAndFormat(json) {
  // SuperDoc deliberately advances sdBlockRev during undo; user content,
  // formatting and identities must still be restored exactly.
  return JSON.parse(JSON.stringify(json, (key, value) => key === 'sdBlockRev' ? undefined : value));
}

test('validates every accepted field and rejects unknown, malformed and dangerous values', () => {
  assert.deepEqual(validateFormat({ fontFamily: ' 宋体 ', fontSize: 6, bold: false, italic: true, underline: false,
    alignment: 'justify', lineSpacing: 0.5, spaceBefore: 0, spaceAfter: 144 }),
  { fontFamily: '宋体', fontSize: 6, bold: false, italic: true, underline: false,
    alignment: 'justify', lineSpacing: 0.5, spaceBefore: 0, spaceAfter: 144 });
  for (const input of [null, [], 'bold', {}, { text: 'changed' }, { bold: 'false' }, { italic: 0 }, { underline: null },
    { fontSize: '12pt' }, { fontSize: NaN }, { fontSize: 5.9 }, { fontSize: 96.1 }, { lineSpacing: 0.49 },
    { lineSpacing: 4.01 }, { spaceBefore: -1 }, { spaceAfter: 144.1 }, { alignment: 'start' },
    { fontFamily: ' ' }, { fontFamily: 'x'.repeat(101) }, { fontFamily: 'Arial\nBad' }, { fontFamily: 'Arial; color:red' }]) {
    assert.throws(() => validateFormat(input), Error, JSON.stringify(input));
  }
});

test('capture contains only this paragraph, resolved mixed runs and a caret-bound key', () => {
  const e = editor([{ type: 'paragraph', attrs: { paragraphProperties: { justification: 'both', spacing: { before: 120, after: 240, line: 360, lineRule: 'auto' } } },
    content: [run(text('中文', [{ type: 'bold' }, { type: 'textStyle', attrs: { fontSize: '12pt', fontFamily: '宋体' } }])),
      run(text(' English', [{ type: 'italic' }, { type: 'textStyle', attrs: { fontSize: '10pt', fontFamily: 'Arial' } }]))] }, paragraph('PRIVATE NEXT')]);
  try {
    select(e, 3);
    const snapshot = captureParagraph(e);
    assert.equal(snapshot.doc, e.state.doc);
    assert.equal(snapshot.paragraph, e.state.doc.child(0));
    assert.equal(snapshot.from, 0);
    assert.equal(snapshot.to, e.state.doc.child(0).nodeSize);
    assert.equal(snapshot.selection, 3);
    assert.equal(snapshot.payload.text, '中文 English');
    assert.equal(Object.hasOwn(snapshot.payload.format, 'fontSize'), false);
    assert.equal(Object.hasOwn(snapshot.payload.format, 'bold'), false);
    assert.equal(snapshot.payload.format.alignment, 'justify');
    assert.equal(snapshot.payload.format.lineSpacing, 1.5);
    assert.equal(snapshot.payload.format.spaceBefore, 6);
    assert.equal(snapshot.payload.format.spaceAfter, 12);
    assert.deepEqual(snapshot.payload.runs.map(item => [item.text, item.format.fontSize, item.format.bold, item.format.italic]),
      [['中文', 12, true, false], [' English', 10, false, true]]);
    assert.doesNotMatch(JSON.stringify(snapshot.payload), /PRIVATE NEXT/);
    assert.equal(captureParagraph(e).key, snapshot.key);
    select(e, 4);
    assert.notEqual(captureParagraph(e).key, snapshot.key);
  } finally { e.destroy(); }
});

test('foreign-bundle text selection is accepted by public shape and retains its native selection on apply', () => {
  const e = editor();
  try {
    select(e, 3);
    const originalState = e.state, originalSelection = originalState.selection;
    // SuperDoc's browser bundle embeds its own PM classes. Keep real selection
    // methods and resolved positions, but remove this package's class identity.
    const foreignSelection = new Proxy(originalSelection, { getPrototypeOf: () => Object.prototype });
    assert.equal(foreignSelection instanceof TextSelection, false);
    assert.deepEqual(foreignSelection.toJSON(), { type: 'text', anchor: 3, head: 3 });
    e.setState(new Proxy(originalState, { get: (target, key, receiver) => key === 'selection' ? foreignSelection : Reflect.get(target, key, receiver) }));
    const snapshot = captureParagraph(e);
    assert.ok(snapshot);
    assert.equal(snapshot.payload.text, '正文 Text');
    assert.equal(snapshot.selection, 3);
    assert.equal(applyParagraphFormat(e, snapshot, { bold: true }), true);
    assert.deepEqual(e.state.selection.toJSON(), { type: 'text', anchor: 3, head: 3 });
    assert.equal(e.state.selection.constructor, originalSelection.constructor);
    assert.equal(resolved(e).bold, true);
  } finally { e.destroy(); }
});

test('serialized node, all, range and malformed selections do not pass the text-selection boundary', () => {
  const e = editor();
  try {
    select(e, 3);
    const originalState = e.state, selection = originalState.selection;
    for (const json of [{ type: 'node', anchor: 3 }, { type: 'all' }, { type: 'text', anchor: 3, head: 4 },
      { type: 'text', anchor: 4, head: 4 }, { type: 'text', anchor: '3', head: '3' }]) {
      const other = new Proxy(selection, { getPrototypeOf: () => Object.prototype,
        get: (target, key, receiver) => key === 'toJSON' ? () => json : Reflect.get(target, key, receiver) });
      e.setState(new Proxy(originalState, { get: (target, key, receiver) => key === 'selection' ? other : Reflect.get(target, key, receiver) }));
      assert.equal(captureParagraph(e), null);
    }
  } finally { e.destroy(); }
});

test('all fields affect only this paragraph, preserve content and caret, and undo as one edit', () => {
  const e = editor([{ type: 'paragraph', attrs: { paragraphProperties: { styleId: 'BodyText', keepNext: true, indent: { left: 360 } } },
    content: [run(text('中文', [{ type: 'textStyle', attrs: { color: '#FF0000' } }])),
      run({ type: 'image', attrs: { src: 'data:image/png;base64,iVBORw0KGgo=', alt: 'KEEP IMAGE' } }),
      run(text(' link', [{ type: 'link', attrs: { href: 'https://example.com', title: 'Keep' } }]), { type: 'lineBreak' }, text('end'))] },
  paragraph('OTHER', { paragraphProperties: { styleId: 'Heading1', spacing: { before: 600 } } })]);
  try {
    select(e, 3);
    const before = e.state.doc.toJSON(), originalContent = contents(e), next = e.state.doc.child(1).toJSON();
    let transactions = 0;
    e.on('transaction', () => transactions++);
    assert.equal(applyParagraphFormat(e, captureParagraph(e), { fontFamily: '宋体', fontSize: 6, bold: true, italic: true,
      underline: true, alignment: 'center', lineSpacing: 1.75, spaceBefore: 6, spaceAfter: 12 }), true);
    assert.equal(transactions, 1);
    assert.equal(undoDepth(e.state), 1);
    assert.equal(e.state.selection.head, 3);
    assert.deepEqual(contents(e), originalContent);
    assert.deepEqual(e.state.doc.child(1).toJSON(), next);
    const properties = e.state.doc.child(0).attrs.paragraphProperties;
    assert.equal(properties.justification, 'center');
    assert.deepEqual(properties.spacing, { line: 420, lineRule: 'auto', before: 120, after: 240 });
    assert.equal(properties.styleId, 'BodyText');
    assert.equal(properties.keepNext, true);
    assert.deepEqual(properties.indent, { left: 360 });
    const values = resolved(e);
    assert.equal(values.fontSize, 12);
    assert.equal(values.fontFamily.ascii, '宋体');
    assert.equal(values.bold, true);
    assert.equal(values.italic, true);
    assert.equal(values.underline['w:val'], 'single');
    assert.equal(values.color.val, 'FF0000');
    let links = 0; e.state.doc.child(0).descendants(node => { if (node.marks.some(mark => mark.type.name === 'link')) links++; });
    assert.equal(links, 1);
    assert.equal(e.commands.undo(), true);
    assert.deepEqual(contentAndFormat(e.state.doc.toJSON()), contentAndFormat(before));
  } finally { e.destroy(); }
});

test('false booleans override inherited styles and remain a no-op when requested twice', () => {
  const e = editor([paragraph('ABC', { paragraphProperties: { styleId: 'Strong' } }), paragraph('KEEP')]);
  try {
    e.converter.translatedLinkedStyles = { styles: { Strong: { runProperties: { bold: true, italic: true, underline: { 'w:val': 'single' } } } } };
    select(e, 3);
    assert.equal(captureParagraph(e).payload.format.bold, true);
    assert.equal(applyParagraphFormat(e, captureParagraph(e), { bold: false, italic: false, underline: false }), true);
    const values = resolved(e);
    assert.equal(values.bold, false);
    assert.equal(values.italic, false);
    assert.equal(values.underline['w:val'], 'none');
    const doc = e.state.doc, depth = undoDepth(e.state);
    assert.equal(applyParagraphFormat(e, captureParagraph(e), { bold: false, italic: false, underline: false }), false);
    assert.equal(e.state.doc, doc);
    assert.equal(undoDepth(e.state), depth);
    assert.equal(e.state.doc.child(0).attrs.paragraphProperties.styleId, 'Strong');
    assert.equal(e.converter.translatedLinkedStyles.styles.Strong.runProperties.bold, true);
  } finally { e.destroy(); }
});

test('already matching inherited and direct formatting does not dispatch a transaction', () => {
  const e = editor([paragraph('ABC', { paragraphProperties: { styleId: 'Body', spacing: { line: 360, lineRule: 'auto', before: 120, after: 0 }, justification: 'both' } })]);
  try {
    e.converter.translatedLinkedStyles = { styles: { Body: { runProperties: { bold: true, fontSize: 24, fontFamily: { ascii: 'Arial', hAnsi: 'Arial' } } } } };
    select(e, 3);
    const doc = e.state.doc;
    let updates = 0; e.on('transaction', () => updates++);
    assert.equal(applyParagraphFormat(e, captureParagraph(e), { fontFamily: 'Arial', fontSize: 12, bold: true, italic: false,
      underline: false, alignment: 'justify', lineSpacing: 1.5, spaceBefore: 6, spaceAfter: 0 }), false);
    assert.equal(e.state.doc, doc);
    assert.equal(updates, 0);
  } finally { e.destroy(); }
});

test('empty paragraph receives character formatting without inserting text or losing caret', () => {
  const e = editor([{ type: 'paragraph' }, paragraph('KEEP')]);
  try {
    select(e, 1);
    assert.equal(applyParagraphFormat(e, captureParagraph(e), { fontSize: 9, bold: true, alignment: 'right' }), true);
    assert.equal(e.state.doc.child(0).textContent, '');
    assert.equal(e.state.selection.head, 1);
    assert.equal(captureParagraph(e).payload.format.fontSize, 9);
    assert.equal(captureParagraph(e).payload.format.bold, true);
    assert.equal(e.state.doc.child(0).attrs.paragraphProperties.justification, 'right');
  } finally { e.destroy(); }
});

test('stale document, content, paragraph, caret and selection reject before any mutation', () => {
  const mutations = [
    e => select(e, 4),
    e => select(e, 3, 4),
    e => e.dispatch(e.state.tr.insertText('!', 3)),
    e => e.dispatch(e.state.tr.setNodeMarkup(e.state.doc.child(0).nodeSize, undefined, { ...e.state.doc.child(1).attrs, paragraphProperties: { justification: 'right' } })),
  ];
  for (const mutate of mutations) {
    const e = editor();
    try {
      select(e, 3); const snapshot = captureParagraph(e); mutate(e);
      const doc = e.state.doc, depth = undoDepth(e.state);
      assert.throws(() => applyParagraphFormat(e, snapshot, { bold: true }), /过期|失效|stale/i);
      assert.equal(e.state.doc, doc); assert.equal(undoDepth(e.state), depth);
    } finally { e.destroy(); }
  }
  const a = editor(), b = editor();
  try {
    select(a, 3); select(b, 3); const doc = b.state.doc;
    assert.throws(() => applyParagraphFormat(b, captureParagraph(a), { bold: true }), /过期|失效|stale/i);
    assert.equal(b.state.doc, doc);
  } finally { a.destroy(); b.destroy(); }
});

test('capture excludes table ranges, node selections, headers, footnotes and viewing mode', () => {
  const cell = { type: 'tableCell', content: [paragraph('CELL')] };
  const e = editor([{ type: 'table', content: [{ type: 'tableRow', content: [cell] }] }, paragraph('BODY')]);
  try {
    let cellText; e.state.doc.descendants((node, pos) => { if (node.isText && node.text === 'CELL') cellText = pos; });
    select(e, cellText + 1); assert.equal(captureParagraph(e), null);
    e.dispatch(e.state.tr.setSelection(NodeSelection.create(e.state.doc, 0))); assert.equal(captureParagraph(e), null);
    const start = e.state.doc.child(0).nodeSize + 2;
    select(e, start, start + 1); assert.equal(captureParagraph(e), null);
  } finally { e.destroy(); }
  for (const options of [{ isHeaderOrFooter: true }, { headerFooterType: 'footer' }, { isChildEditor: true }, { parentEditor: {} }, { documentMode: 'viewing' }, { editable: false }]) {
    const other = editor(undefined, options);
    try {
      // documentMode editing normalizes the constructor's editable flag.
      if (options.editable === false) other.setEditable(false, false);
      assert.equal(Boolean(captureParagraph(other)), false);
    } finally { other.destroy(); }
  }
});

test('format undo is isolated from immediately preceding and following typing', () => {
  const e = editor();
  try {
    select(e, 3); e.dispatch(e.state.tr.insertText('A'));
    applyParagraphFormat(e, captureParagraph(e), { bold: true, alignment: 'center' });
    const formatted = e.state.doc.toJSON();
    e.dispatch(e.state.tr.insertText('B'));
    assert.equal(e.commands.undo(), true);
    assert.deepEqual(contentAndFormat(e.state.doc.toJSON()), contentAndFormat(formatted));
    assert.equal(e.commands.undo(), true);
    assert.equal(e.state.doc.child(0).textContent, '正A文 Text');
    assert.equal(captureParagraph(e).payload.format.bold, false);
    assert.equal(e.commands.undo(), true);
    assert.equal(e.state.doc.child(0).textContent, '正文 Text');
  } finally { e.destroy(); }
});

test('model payload omits unresolved fields, merges equivalent adjacent runs and bounds requests', () => {
  const e = editor([{ type: 'paragraph', content: [run(text('AB')), run(text('CD'))] }]);
  try {
    select(e, 3); const payload = captureParagraph(e).payload;
    assert.equal(Object.hasOwn(payload.format, 'fontFamily'), false);
    assert.equal(Object.hasOwn(payload.format, 'fontSize'), false);
    assert.equal(Object.hasOwn(payload.format, 'lineSpacing'), false);
    assert.deepEqual(payload.runs, [{ text: 'ABCD', format: { bold: false, italic: false, underline: false } }]);
    assert.equal(payload.runs.map(run => run.text).join(''), payload.text);
  } finally { e.destroy(); }
  for (const content of [
    [paragraph('x'.repeat(4001))],
    [{ type: 'paragraph', content: Array.from({ length: 129 }, (_, index) => run(text('x', index % 2 ? [{ type: 'bold' }] : []))) }],
  ]) {
    const large = editor(content);
    try { select(large, 3); assert.equal(captureParagraph(large), null); } finally { large.destroy(); }
  }
});

test('captures inherited paragraph spacing and alignment without duplicating matching direct formatting', () => {
  const e = editor([paragraph('ABC', { paragraphProperties: { styleId: 'Child' } })]);
  try {
    e.converter.translatedLinkedStyles = { docDefaults: { paragraphProperties: { spacing: { after: 160 } } }, styles: {
      Base: { paragraphProperties: { spacing: { before: 120, line: 480, lineRule: 'auto' }, justification: 'right' } },
      Child: { basedOn: 'Base', paragraphProperties: { keepNext: true } },
    } };
    select(e, 3);
    assert.equal(captureParagraph(e).payload.format.lineSpacing, 2);
    assert.equal(captureParagraph(e).payload.format.alignment, 'right');
    assert.equal(captureParagraph(e).payload.format.spaceBefore, 6);
    assert.equal(captureParagraph(e).payload.format.spaceAfter, 8);
    const doc = e.state.doc;
    assert.equal(applyParagraphFormat(e, captureParagraph(e), { lineSpacing: 2, alignment: 'right', spaceBefore: 6, spaceAfter: 8 }), false);
    assert.equal(e.state.doc, doc);
  } finally { e.destroy(); }
});

test('changing a boolean preserves underline color and unrelated character properties', () => {
  const e = editor([{ type: 'paragraph', content: [run(text('ABC', [
    { type: 'underline', attrs: { underlineType: 'double', underlineColor: '#008800', underlineThemeColor: 'accent1' } },
    { type: 'textStyle', attrs: { color: '#AA0000', fontSize: '11pt', letterSpacing: '2pt' } },
    { type: 'strike' },
  ]))] }]);
  try {
    select(e, 3);
    applyParagraphFormat(e, captureParagraph(e), { underline: false, fontSize: 12 });
    const marks = e.state.doc.child(0).child(0).child(0).marks;
    const underline = marks.find(mark => mark.type.name === 'underline').attrs;
    assert.equal(underline.underlineType, 'none');
    assert.equal(underline.underlineColor, '#008800');
    assert.equal(underline.underlineThemeColor, 'accent1');
    const style = marks.find(mark => mark.type.name === 'textStyle').attrs;
    assert.equal(style.fontSize, '12pt');
    assert.equal(style.letterSpacing, '2pt');
    assert.equal(style.color, '#AA0000');
    assert.ok(marks.some(mark => mark.type.name === 'strike'));
  } finally { e.destroy(); }
});

test('point spacing disables automatic spacing for only the requested side', () => {
  const e = editor([paragraph('ABC', { paragraphProperties: { spacing: { before: 120, beforeAutospacing: true, after: 240, afterAutospacing: true } } })]);
  try {
    select(e, 3);
    assert.equal(Object.hasOwn(captureParagraph(e).payload.format, 'spaceBefore'), false);
    applyParagraphFormat(e, captureParagraph(e), { spaceBefore: 6 });
    assert.deepEqual(e.state.doc.child(0).attrs.paragraphProperties.spacing,
      { before: 120, beforeAutospacing: false, after: 240, afterAutospacing: true });
    assert.equal(captureParagraph(e).payload.format.spaceBefore, 6);
  } finally { e.destroy(); }
});

test('unsupported line-count spacing rejects a whole mixed patch before dispatch', () => {
  const e = editor([paragraph('ABC', { paragraphProperties: { spacing: { beforeLines: 100, after: 120 } } })]);
  try {
    select(e, 3); const doc = e.state.doc;
    assert.throws(() => applyParagraphFormat(e, captureParagraph(e), { bold: true, alignment: 'center', spaceBefore: 6 }), /行数段距/);
    assert.equal(e.state.doc, doc);
    assert.equal(undoDepth(e.state), 0);
  } finally { e.destroy(); }
});

test('a real kernel transaction filter cannot be reported as an accepted edit', () => {
  const e = editor();
  try {
    select(e, 3);
    e.setState(e.state.reconfigure({ plugins: [...e.state.plugins, new Plugin({ key: new PluginKey('adapter_reject_format'), filterTransaction: tr => !tr.docChanged })] }));
    const doc = e.state.doc;
    assert.throws(() => applyParagraphFormat(e, captureParagraph(e), { bold: true }), /拒绝/);
    assert.equal(e.state.doc, doc);
    assert.equal(undoDepth(e.state), 0);
  } finally { e.destroy(); }
});

test('different Latin and East Asian font slots are mixed and cannot yield a false font no-op', () => {
  const e = editor([{ type: 'paragraph', content: [run(text('中文 Latin', [{ type: 'textStyle', attrs: {
    fontFamily: '宋体', eastAsiaFontFamily: '黑体', csFontFamily: 'Arial', fontSize: '15pt',
  } }]))] }]);
  try {
    select(e, 3);
    const snapshot = captureParagraph(e);
    assert.equal(Object.hasOwn(snapshot.payload.format, 'fontFamily'), false);
    assert.equal(Object.hasOwn(snapshot.payload.runs[0].format, 'fontFamily'), false);
    assert.equal(applyParagraphFormat(e, snapshot, { fontFamily: '宋体' }), true);
    const props = resolved(e);
    assert.deepEqual(props.fontFamily, { ascii: '宋体', hAnsi: '宋体', eastAsia: '宋体', cs: '宋体' });
    assert.equal(captureParagraph(e).payload.format.fontFamily, '宋体');
    assert.equal(applyParagraphFormat(e, captureParagraph(e), { fontFamily: '宋体' }), false);
  } finally { e.destroy(); }
});

test('undo restores imported font marks and run properties between adjacent typing edits', () => {
  const properties = { fontFamily: { ascii: '黑体', hAnsi: '黑体', eastAsia: '黑体', cs: '黑体' }, fontSize: 30, fontSizeCs: 30,
    lang: { val: 'en-US', eastAsia: 'en-US', bidi: 'ar-SA' } };
  const e = editor([{ type: 'paragraph', content: [{ type: 'run', marks: [{ type: 'textStyle' }], attrs: { runProperties: properties,
    runPropertiesInlineKeys: ['fontFamily', 'fontSize', 'fontSizeCs', 'lang'] }, content: [text('中文ABC', [
    { type: 'textStyle', attrs: { fontFamily: '黑体, sans-serif', fontSize: '15pt' } },
  ])] }] }, paragraph('KEEP')]);
  try {
    select(e, 3); e.dispatch(e.state.tr.insertText('A'));
    const beforeFormat = contentAndFormat(e.state.doc.toJSON());
    assert.equal(resolved(e).fontSize, 30);
    applyParagraphFormat(e, captureParagraph(e), { fontSize: 20, bold: true });
    const formatted = contentAndFormat(e.state.doc.toJSON());
    e.dispatch(e.state.tr.insertText('B'));
    assert.equal(e.commands.undo(), true);
    assert.deepEqual(contentAndFormat(e.state.doc.toJSON()), formatted);
    assert.equal(e.commands.undo(), true);
    assert.equal(resolved(e).fontSize, 30);
    assert.deepEqual(contentAndFormat(e.state.doc.toJSON()), beforeFormat);
  } finally { e.destroy(); }
});

test('RTL physical alignment matches the kernel left/right storage mapping', () => {
  const e = editor([paragraph('עברית ABC', { paragraphProperties: { rightToLeft: true, justification: 'right' } })]);
  try {
    select(e, 3);
    assert.equal(captureParagraph(e).payload.format.alignment, 'left');
    assert.equal(applyParagraphFormat(e, captureParagraph(e), { alignment: 'right' }), true);
    assert.equal(e.state.doc.child(0).attrs.paragraphProperties.justification, 'left');
    assert.equal(e.state.doc.child(0).attrs.paragraphProperties.rightToLeft, true);
    assert.equal(captureParagraph(e).payload.format.alignment, 'right');
    assert.equal(applyParagraphFormat(e, captureParagraph(e), { alignment: 'right' }), false);
    assert.equal(applyParagraphFormat(e, captureParagraph(e), { alignment: 'left' }), true);
    assert.equal(e.state.doc.child(0).attrs.paragraphProperties.justification, 'right');
    assert.equal(applyParagraphFormat(e, captureParagraph(e), { alignment: 'center' }), true);
    assert.equal(e.state.doc.child(0).attrs.paragraphProperties.justification, 'center');
    assert.equal(applyParagraphFormat(e, captureParagraph(e), { alignment: 'justify' }), true);
    assert.equal(e.state.doc.child(0).attrs.paragraphProperties.justification, 'both');
  } finally { e.destroy(); }
});
