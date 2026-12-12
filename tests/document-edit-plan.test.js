import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import JSZip from 'jszip';
import { Editor, getStarterExtensions, helpers } from 'superdoc/super-editor';
import { TextSelection } from '@tiptap/pm/state';
import { undoDepth } from '@tiptap/pm/history';
import { applyFormatTemplateToDocument } from '../src/format-library-apply.js';
import { BUILTIN_FORMAT_TEMPLATES } from '../src/format-library.js';

const api = await import('../src/document-edit-plan.js').catch(() => ({}));
const p = text => ({ type: 'paragraph', content: [{ type: 'run', content: text ? [{ type: 'text', text }] : [] }] });
const table = content => ({ type: 'table', content: content.map(row => ({ type: 'tableRow', content: row.map(content => ({ type: 'tableCell', content: Array.isArray(content) ? content : [p(content)] })) })) });
const clean = node => JSON.parse(JSON.stringify(node.toJSON(), (key, value) => key === 'sdBlockRev' ? undefined : value));
function make(t, content) {
  const e = new Editor({ isHeadless: true, extensions: getStarterExtensions(), loadFromSchema: true,
    telemetry: { enabled: false }, content: { type: 'doc', content } });
  t.after(() => e.destroy());
  let first; e.state.doc.descendants((node, pos) => { if (first === undefined && node.isText) first = pos; });
  e.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc, first ?? 2)));
  return e;
}

test('a complete request can replace more than four independent paragraphs atomically',t=>{
  const e=make(t,Array.from({length:12},(_,i)=>p(`原文${i}。`)));
  const prepared=api.prepareDocumentEditPlan(e,{summary:'整批修改',replacements:Array.from({length:12},(_,i)=>({search:`原文${i}。`,replacement:`结果${i}。`}))});
  assert.equal(prepared.stats.replacements,12);assert.match(e.state.doc.textContent,/原文/);
  api.applyDocumentEditPlan(e,prepared);assert.doesNotMatch(e.state.doc.textContent,/原文/);assert.equal(undoDepth(e.state),1);
});

test('format library edits the entire document beyond the model plan limits in one undo group', t => {
  const count = 1025;
  const e = make(t, Array.from({ length: count }, (_, index) => p(`正文段落 ${index}。`)));
  const source = clean(e.state.doc);
  const selection = e.state.selection.toJSON();
  const template = BUILTIN_FORMAT_TEMPLATES.find(item => item.id === 'builtin-academic-thesis');
  const ids = api.captureParagraphFormats(e).map(item => item.id);
  assert.throws(() => api.prepareDocumentEditPlan(e, {
    summary: '模型格式计划', groups: [{ ids, format: { alignment: 'justify' } }],
  }), /1000/);

  const receipt = applyFormatTemplateToDocument(e, template);
  assert.equal(receipt.changed, true);
  assert.equal(receipt.paragraphsTargeted, count);
  e.state.doc.forEach((node, _, index) => {
    assert.equal(node.textContent, `正文段落 ${index}。`);
    assert.equal(node.attrs.paragraphProperties.justification, 'both');
    assert.equal(node.attrs.paragraphProperties.spacing.line, 360);
  });
  assert.deepEqual(e.state.selection.toJSON(), selection);
  assert.equal(applyFormatTemplateToDocument(e, template).changed, false);
  assert.equal(undoDepth(e.state), 1);
  assert.equal(e.commands.undo(), true);
  assert.deepEqual(clean(e.state.doc), source);
});

test('review counts changed locations once and excludes effective no-op targets', t => {
  const e = make(t, [p('甲'), p('乙'), p('丙')]);
  const items = api.captureDocumentItems(e, { kind: 'paragraphs' }).items;
  const prepared = api.prepareDocumentEditPlan(e, { summary: '实际位置', groups: [
    { ids: [items[0].id], format: { bold: true, fontSize: 16, alignment: 'center' } },
    { ids: [items[1].id], format: { alignment: items[1].format.alignment } },
  ], replacements: [{ search: '甲', replacement: '甲修改' }, { search: '丙', replacement: '丙' }] });
  assert.equal(prepared.actualLocations, 1);
  assert.equal(prepared.items.length, 1);
  assert.equal(prepared.items[0].before, '甲');
  assert.match(prepared.items[0].after, /甲修改/);
  assert.equal(e.state.doc.textContent, '甲乙丙');
});

test('partial review applies one mapped location per undo and retains stable remaining item IDs', t => {
  const e = make(t, [p('甲章节'), p('中间'), p('乙章节')]);
  const prepared = api.prepareDocumentEditPlan(e, { summary: '逐项', replacements: [
    { search: '甲章节', replacement: '甲章节\n新增' },
    { search: '乙章节', replacement: '乙章节修改' },
  ] });
  const [first, last] = prepared.items;
  const receipt = api.applyDocumentEditPlan(e, prepared, first.id);
  assert.equal(receipt.stats.replacements,1);
  assert.equal(e.state.doc.textContent, '甲章节新增中间乙章节');
  assert.equal(receipt.remaining.items[0].id, last.id);
  assert.ok(receipt.remaining.items[0].from > last.from);
  assert.equal(undoDepth(e.state), 1);
  api.applyDocumentEditPlan(e, receipt.remaining, last.id);
  assert.equal(e.state.doc.textContent, '甲章节新增中间乙章节修改');
  assert.equal(undoDepth(e.state), 2);
  assert.equal(e.commands.undo(), true);
  assert.equal(e.state.doc.textContent, '甲章节新增中间乙章节');
  assert.throws(() => api.applyDocumentEditPlan(e, prepared, first.id), /过期/);
});

test('a table and its paragraph changes share one card and repeating its final format is a no-op',t=>{
  const e=make(t,[table([['甲','乙'],['丙','丁']])]);
  const paragraph=api.captureDocumentItems(e,{kind:'paragraphs'}).items[0],tab=api.captureDocumentItems(e,{kind:'tables'}).items[0];
  const args={summary:'表格规范',groups:[{ids:[paragraph.id],format:{bold:true}}],tables:[{id:tab.id,borders:'three-line',headerRows:1}]};
  const prepared=api.prepareDocumentEditPlan(e,args);assert.equal(prepared.actualLocations,1);assert.equal(prepared.items[0].kind,'table');
  api.applyDocumentEditPlan(e,prepared);
  const repeated=api.prepareDocumentEditPlan(e,args);assert.equal(repeated.actualLocations,0);
  assert.equal(api.applyDocumentEditPlan(e,repeated).changed,false);
});

test('deep reading reaches every paragraph inside an outer frame and provides literal continuation without moving selection', t => {
  assert.equal(typeof api.captureDocumentItems, 'function');
  const long = '中文 ABC '.repeat(700), e = make(t, [table([[[p(long), table([['列一', '列二'], ['值一', '值二']]), p('框内末尾')]]]), p('框外')]);
  const doc = e.state.doc, selection = e.state.selection;
  const read = api.captureDocumentItems(e, { kind: 'paragraphs', count: 30, limit: 1000 });
  assert.equal(read.total, 7); assert.equal(read.items.at(-1).text, '框外');
  const first = read.items[0]; assert.equal(first.text, long.slice(0, 1000)); assert.equal(first.nextOffset, 1000);
  const next = api.captureDocumentItems(e, { kind: 'paragraphs', count: 1, offset: 1000, limit: 1000 });
  assert.equal(next.items[0].text, long.slice(1000, 2000)); assert.equal(next.items[0].id, first.id);
  assert.equal(read.items[1].ancestorTableIds.length, 2);
  assert.equal(read.nextStart, null); assert.equal(e.state.doc, doc); assert.equal(e.state.selection, selection);
  const tables = api.captureDocumentItems(e, { kind: 'tables' });
  assert.equal(tables.items[0].shape.classification, 'structural-frame');
  assert.equal(tables.items[1].shape.classification, 'data');
});

test('typed batch preserves unrelated content and heading color, uses native font slots and layout in one undo', t => {
  assert.equal(typeof api.prepareDocumentEditPlan, 'function');
  const e = make(t, [{ ...p('标题 Heading'), attrs: { paragraphProperties: { styleId: 'Heading1', outlineLvl: 0, keepNext: true } },
    content: [{ type: 'run', content: [{ type: 'text', text: '标题 Heading', marks: [{ type: 'textStyle', attrs: { color: '#123456', fontFamily: 'Arial' } }] }] }] },
  p('正文 body'), { type: 'paragraph', content: [{ type: 'run', content: [{ type: 'image', attrs: { src: 'data:image/png;base64,AA==', alt: 'KEEP' } }] }] }, p('KEEP')]);
  const before = clean(e.state.doc), source = e.state.doc, selection = e.state.selection;
  const items = api.captureDocumentItems(e, { kind: 'paragraphs' }).items;
  const prepared = api.prepareDocumentEditPlan(e, { summary: '规范标题和正文', groups: [
    { ids: [items[0].id], format: { cjkFont: '黑体', latinFont: 'Times New Roman', fontSize: 18 } },
    { ids: [items[1].id], format: { cjkFont: '宋体', latinFont: 'Times New Roman', fontSize: 12, alignment: 'justify', lineSpacing: 1.5, spaceBefore: 0, spaceAfter: 6, firstLineChars: 2 } },
  ] });
  assert.equal(e.state.doc, source); assert.equal(e.state.selection, selection);
  assert.equal(typeof prepared.before, 'string'); assert.equal(typeof prepared.after, 'string');
  assert.equal(api.applyDocumentEditPlan(e, prepared).changed, true);
  assert.equal(undoDepth(e.state), 1);
  const heading = e.state.doc.child(0); assert.equal(heading.attrs.paragraphProperties.styleId, 'Heading1');
  assert.equal(heading.attrs.paragraphProperties.keepNext, true);
  let mark; heading.descendants(node => { if (node.isText) mark = node.marks.find(m => m.type.name === 'textStyle'); });
  assert.equal(mark.attrs.color, '#123456'); assert.equal(mark.attrs.eastAsiaFontFamily, '黑体'); assert.equal(mark.attrs.fontFamily, 'Times New Roman');
  const props = e.state.doc.child(1).attrs.paragraphProperties;
  assert.equal(props.justification, 'both'); assert.equal(props.spacing.line, 360); assert.equal(props.spacing.after, 120); assert.equal(props.indent.firstLineChars, 200);
  assert.deepEqual(clean(e.state.doc.child(2)), before.content[2]); assert.deepEqual(clean(e.state.doc.child(3)), before.content[3]);
  assert.throws(() => api.applyDocumentEditPlan(e, prepared), /过期|使用/);
  e.commands.insertContent('X'); assert.equal(undoDepth(e.state), 2); e.commands.undo();
  assert.equal(e.commands.undo(), true); assert.deepEqual(clean(e.state.doc), before);
});

test('replacement body formatting and original ID formatting are combined atomically', t => {
  const e = make(t, [p('章节'), p('后文 target')]), before = clean(e.state.doc);
  const items = api.captureDocumentItems(e, { kind: 'paragraphs' }).items;
  const prepared = api.prepareDocumentEditPlan(e, { summary: '补全并规范', replacements: [
    { search: '章节', replacement: '章节\n正文一 body\n正文二', bodyFormat: { cjkFont: '宋体', latinFont: 'Times New Roman', fontSize: 12, lineSpacing: 1.5, firstLineChars: 2 } },
  ], groups: [{ ids: [items[1].id], format: { fontSize: 14 } }] });
  let changes = 0; e.on('transaction', ({ transaction }) => { if (transaction.docChanged) changes++; });
  api.applyDocumentEditPlan(e, prepared); assert.equal(changes, 1); assert.equal(undoDepth(e.state), 1);
  assert.deepEqual(Array.from({ length: e.state.doc.childCount }, (_, i) => e.state.doc.child(i).textContent), ['章节', '正文一 body', '正文二', '后文 target']);
  for (const i of [1, 2]) { assert.equal(e.state.doc.child(i).attrs.paragraphProperties.spacing.line, 360); assert.equal(e.state.doc.child(i).attrs.paragraphProperties.indent.firstLineChars, 200); }
  assert.equal(helpers.getFormattingStateAtPos(e.state, e.state.doc.content.size - 4, e).resolvedRunProperties.fontSize, 28);
  assert.equal(e.commands.undo(), true); assert.deepEqual(clean(e.state.doc), before);
});

test('multiple native replacements at different positions retain mapped formatting and one undo', t => {
  const e = make(t, [p('甲章节'), p('中间'), p('乙章节'), p('末尾')]), before = clean(e.state.doc);
  const items = api.captureDocumentItems(e, { kind: 'paragraphs' }).items;
  const prepared = api.prepareDocumentEditPlan(e, { summary: '两处补全', replacements: [
    { search: '甲章节', replacement: '甲章节\n甲正文', bodyFormat: { firstLineChars: 2, fontSize: 12 } },
    { search: '乙章节', replacement: '乙章节\n乙正文一\n乙正文二', bodyFormat: { alignment: 'justify', fontSize: 10.5 } },
  ], groups: [{ ids: [items[1].id, items[3].id], format: { bold: true } }] });
  api.applyDocumentEditPlan(e, prepared);
  assert.deepEqual(Array.from({ length: e.state.doc.childCount }, (_, i) => e.state.doc.child(i).textContent), ['甲章节', '甲正文', '中间', '乙章节', '乙正文一', '乙正文二', '末尾']);
  assert.equal(e.state.doc.child(1).attrs.paragraphProperties.indent.firstLineChars, 200);
  assert.equal(e.state.doc.child(4).attrs.paragraphProperties.justification, 'both');
  for (const index of [2, 6]) e.state.doc.child(index).descendants(node => { if (node.isText) assert.ok(node.marks.some(mark => mark.type.name === 'bold')); });
  assert.equal(undoDepth(e.state), 1); assert.equal(e.commands.undo(), true); assert.deepEqual(clean(e.state.doc), before);
});

test('explicit font slots remove competing font theme references while retaining unrequested run metadata', t => {
  const fonts = { ascii: 'Calibri', hAnsi: 'Calibri', eastAsia: '等线', asciiTheme: 'minorHAnsi', hAnsiTheme: 'minorHAnsi', eastAsiaTheme: 'minorEastAsia' };
  const e = make(t, [{ type: 'paragraph', attrs: { paragraphProperties: { runProperties: { fontFamily: fonts } } }, content: [
    { type: 'run', attrs: { runProperties: { fontFamily: fonts, lang: { val: 'en-US', eastAsia: 'zh-CN' } } }, content: [
      { type: 'text', text: '主题字 Theme', marks: [{ type: 'textStyle', attrs: { fontFamily: 'Calibri', eastAsiaFontFamily: '等线' } }] },
    ] },
  ] }]);
  const item = api.captureDocumentItems(e, { kind: 'paragraphs' }).items[0];
  const prepared = api.prepareDocumentEditPlan(e, { summary: '字体', groups: [{ ids: [item.id], format: { latinFont: 'Times New Roman', cjkFont: '宋体' } }] });
  api.applyDocumentEditPlan(e, prepared);
  const properties = e.state.doc.firstChild.attrs.paragraphProperties.runProperties;
  assert.equal(properties.fontFamily.asciiTheme, undefined); assert.equal(properties.fontFamily.hAnsiTheme, undefined); assert.equal(properties.fontFamily.eastAsiaTheme, undefined);
  assert.equal(properties.fontFamily.ascii, 'Times New Roman'); assert.equal(properties.fontFamily.eastAsia, '宋体');
  assert.deepEqual(e.state.doc.firstChild.firstChild.attrs.runProperties.lang, { val: 'en-US', eastAsia: 'zh-CN' });
});

test('reading paginates by returned count under the aggregate transport budget', t => {
  const e = make(t, Array.from({ length: 63 }, (_, index) => p(`${index} ${'中'.repeat(4000)}`)));
  const first = api.captureDocumentItems(e, { kind: 'paragraphs', count: 30, limit: 100 });
  assert.equal(first.items.length, 30); assert.equal(first.nextStart, 30);
  const next = api.captureDocumentItems(e, { kind: 'paragraphs', start: 30, count: 30, limit: 100 });
  assert.equal(next.items[0].text.slice(0, 3), '30 '); assert.equal(next.nextStart, 60);
  const huge = api.captureDocumentItems(e, { kind: 'paragraphs', count: 30, limit: 4000 });
  assert.ok(huge.items.length < 30); assert.equal(huge.nextStart, huge.items.length);
  assert.ok(Buffer.byteLength(JSON.stringify(huge), 'utf8') < 200000);
  assert.ok(huge.items.at(-1).nextOffset !== null);
  assert.equal(huge.items.reduce((sum, item) => sum + item.text.length, 0), 18000);
});

test('paragraph format summaries identify mixed script slots instead of reporting the first run as uniform', t => {
  const e = make(t, [{ type: 'paragraph', content: [
    { type: 'run', content: [{ type: 'text', text: '甲 A', marks: [{ type: 'textStyle', attrs: { fontFamily: 'Times New Roman', eastAsiaFontFamily: '宋体' } }] }] },
    { type: 'run', content: [{ type: 'text', text: '乙 B', marks: [{ type: 'textStyle', attrs: { fontFamily: 'Arial', eastAsiaFontFamily: '黑体' } }] }] },
  ] }]);
  const item = api.captureDocumentItems(e, { kind: 'paragraphs' }).items[0];
  assert.equal(item.format.cjkFont, undefined); assert.equal(item.format.latinFont, undefined);
  assert.ok(item.format.native.mixedFontSlots.includes('eastAsia')); assert.ok(item.format.native.mixedFontSlots.includes('ascii'));
});

test('strict plans reject unknown fields, invalid IDs, layout frames, duplicate targets and stale or protected acceptance without mutation', t => {
  const e = make(t, [p('段落'), table([[[p('框架')]]])]), source = e.state.doc;
  const id = api.captureDocumentItems(e, { kind: 'paragraphs' }).items[0].id;
  for (const plan of [
    { summary: '空' }, { summary: 'x', script: 'bad' }, { summary: 'x', groups: [{ ids: [id], format: { color: 'red' } }] },
    { summary: 'x', groups: [{ ids: ['p-99999'], format: { bold: true } }] },
    { summary: 'x', groups: [{ ids: [id, id], format: { bold: true } }] },
    { summary: 'x', tables: [{ id: api.captureDocumentItems(e, { kind: 'tables' }).items[0].id, borders: 'three-line', headerRows: 1 }] },
    { summary: 'x', replacements: [{ search: '段落', replacement: `段落\n${'新增\n'.repeat(1000)}` }] },
  ]) assert.throws(() => api.prepareDocumentEditPlan(e, plan));
  assert.equal(e.state.doc, source); assert.equal(undoDepth(e.state), 0);
  let prepared = api.prepareDocumentEditPlan(e, { summary: 'x', groups: [{ ids: [id], format: { bold: true } }] });
  e.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc, 3)));
  assert.throws(() => api.applyDocumentEditPlan(e, prepared), /过期/); assert.equal(e.state.doc, source);
  prepared = api.prepareDocumentEditPlan(e, { summary: 'x', groups: [{ ids: [id], format: { bold: true } }] });
  e.doc.protection.get = () => ({ editingRestriction: { enforced: false, formattingRestricted: true }, writeProtection: { enabled: false } });
  assert.throws(() => api.applyDocumentEditPlan(e, prepared), /保护/); assert.equal(e.state.doc, source);
});

test('editability, document mutation and content controls cannot bypass acceptance guards', t => {
  for (const mode of ['readonly', 'document', 'composition']) {
    const e = make(t, [p('文字')]), item = api.captureDocumentItems(e, { kind: 'paragraphs' }).items[0];
    const prepared = api.prepareDocumentEditPlan(e, { summary: '修改', groups: [{ ids: [item.id], format: { bold: true } }] });
    if (mode === 'readonly') e.options.editable = false;
    if (mode === 'document') e.dispatch(e.state.tr.insertText('x', 3));
    if (mode === 'composition') e.presentationEditor = { isComposing: true };
    const current = e.state.doc;
    assert.throws(() => api.applyDocumentEditPlan(e, prepared), /不可编辑|过期|输入/); assert.equal(e.state.doc, current);
    if (mode === 'composition') delete e.presentationEditor;
  }
  const e = make(t, [{ type: 'structuredContentBlock', content: [p('受控文字')] }]);
  const item = api.captureDocumentItems(e, { kind: 'paragraphs' }).items[0], before = e.state.doc;
  assert.throws(() => api.prepareDocumentEditPlan(e, { summary: '受控', groups: [{ ids: [item.id], format: { bold: true } }] }), /内容控件/);
  assert.equal(e.state.doc, before); assert.equal(undoDepth(e.state), 0);
});

async function imported(t, indentXml='', headingAlignment='', headingColor='<w:color w:val="123456"/>') {
  const zip = await JSZip.loadAsync(await fs.readFile(new URL('../public/samples/basic.docx', import.meta.url)));
  zip.file('word/styles.xml', `<?xml version="1.0" encoding="UTF-8"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
    <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/>${indentXml?`<w:pPr>${indentXml}</w:pPr>`:''}<w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:eastAsia="等线"/><w:sz w:val="22"/></w:rPr></w:style>
    <w:style w:type="paragraph" w:styleId="H1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:outlineLvl w:val="0"/><w:keepNext/>${headingAlignment ? `<w:jc w:val="${headingAlignment}"/>` : ''}</w:pPr><w:rPr><w:b/>${headingColor}</w:rPr></w:style>
    <w:style w:type="table" w:styleId="Fancy"><w:name w:val="Fancy"/><w:tblPr><w:shd w:val="clear" w:fill="FF0000"/><w:tblBorders><w:insideV w:val="single" w:sz="24"/></w:tblBorders></w:tblPr><w:tcPr><w:shd w:val="clear" w:fill="FFFF00"/></w:tcPr></w:style></w:styles>`.replace(/>\s+</g, '><'));
  const cell = (text, c) => `<w:tc><w:tcPr><w:tcW w:w="${c ? 3500 : 2500}" w:type="dxa"/><w:shd w:val="clear" w:fill="00FF00"/><w:tcBorders><w:left w:val="double" w:sz="16" w:color="FF0000"/><w:tl2br w:val="single" w:sz="8"/></w:tcBorders></w:tcPr><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
    <w:p><w:pPr><w:pStyle w:val="H1"/></w:pPr><w:r><w:t>章节 Heading</w:t></w:r></w:p>
    <w:p><w:pPr><w:ind w:firstLine="440"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="等线"/><w:lang w:val="en-US" w:eastAsia="zh-CN"/></w:rPr><w:t>原正文 Body</w:t></w:r></w:p>
    <w:tbl><w:tblPr><w:tblStyle w:val="Fancy"/><w:tblW w:w="6000" w:type="dxa"/><w:tblLayout w:type="fixed"/><w:tblBorders><w:insideV w:val="single" w:sz="24"/></w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="2500"/><w:gridCol w:w="3500"/></w:tblGrid>
    ${[['名称', '数值'], ['甲', '一'], ['乙', '二']].map(row => `<w:tr>${row.map(cell).join('')}</w:tr>`).join('')}</w:tbl>
    <w:p><w:r><w:rPr><w:i/></w:rPr><w:t>KEEP</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>`.replace(/>\s+</g, '><'));
  const e = await Editor.open(await zip.generateAsync({ type: 'nodebuffer' }), { telemetry: { enabled: false } });
  t.after(() => e.destroy()); return e;
}

test('inherited hanging indentation cannot silently conflict with requested first-line characters',async t=>{
  const e=await imported(t,'<w:ind w:left="440" w:hanging="440"/>'),before=e.state.doc;
  const item=api.captureDocumentItems(e,{kind:'paragraphs'}).items[1];
  assert.throws(()=>api.prepareDocumentEditPlan(e,{summary:'首行缩进',groups:[{ids:[item.id],format:{firstLineChars:2}}]}),/悬挂/);
  assert.equal(e.state.doc,before);
});

test('imported DOCX roundtrip and second export retain effective mixed font slots, units, heading color and table geometry', async t => {
  const e = await imported(t), before = clean(e.state.doc), doc = e.state.doc;
  const priorColor = helpers.getFormattingStateAtPos(e.state, 3, e).resolvedRunProperties.color;
  const items = api.captureDocumentItems(e, { kind: 'paragraphs' }).items, tab = api.captureDocumentItems(e, { kind: 'tables' }).items[0];
  const prepared = api.prepareDocumentEditPlan(e, { summary: '规范文档', groups: [
    { ids: [items[0].id], format: { cjkFont: '黑体', latinFont: 'Times New Roman', fontSize: 18 } },
    { ids: [items[1].id], format: { cjkFont: '宋体', latinFont: 'Times New Roman', fontSize: 12, alignment: 'justify', lineSpacing: 1.5, firstLineChars: 2, spaceBefore: 6, spaceAfter: 8 } },
  ], tables: [{ id: tab.id, borders: 'three-line', headerRows: 1, topBottomPt: 1.5, headerPt: 0.75,
    format: { cjkFont: '宋体', latinFont: 'Times New Roman', fontSize: 10.5, alignment: 'center' }, verticalAlignment: 'center', headerBold: true, repeatHeader: true }] });
  assert.equal(e.state.doc, doc); api.applyDocumentEditPlan(e, prepared);
  assert.equal(undoDepth(e.state), 1); const changed = clean(e.state.doc), currentTable = e.state.doc.child(2);
  assert.deepEqual(currentTable.attrs.grid, before.content[2].attrs.grid); assert.equal(currentTable.textContent, '名称数值甲一乙二');
  assert.equal(currentTable.attrs.tableStyleId, null);
  assert.equal(currentTable.child(0).child(0).attrs.tableCellProperties.borders.top.size, 12);
  assert.equal(currentTable.child(0).child(0).attrs.tableCellProperties.borders.bottom.size, 6);
  assert.equal(currentTable.child(1).child(0).attrs.tableCellProperties.borders.bottom.val, 'nil');
  assert.equal(currentTable.child(2).child(0).attrs.tableCellProperties.borders.bottom.size, 12);
  assert.equal(currentTable.child(0).child(0).attrs.tableCellProperties.borders.tl2br.val, 'nil');
  assert.equal(currentTable.child(0).attrs.tableRowProperties.repeatHeader, true);
  assert.equal(currentTable.child(0).child(0).attrs.verticalAlign, 'center');
  assert.equal(currentTable.child(0).child(0).firstChild.attrs.paragraphProperties.justification, 'center');
  assert.equal(e.commands.undo(), true); assert.deepEqual(clean(e.state.doc), before);
  assert.equal(e.commands.redo(), true); assert.deepEqual(clean(e.state.doc), changed);
  const bytes = await e.exportDocx({ triggerDownload: false }), zip = await JSZip.loadAsync(bytes), xml = await zip.file('word/document.xml').async('string');
  assert.match(xml, /w:firstLineChars="200"/); assert.match(xml, /w:line="360"/); assert.match(xml, /w:before="120"/); assert.match(xml, /w:after="160"/);
  assert.doesNotMatch(xml, /w:tblStyle w:val="Fancy"/); assert.doesNotMatch(xml, /w:fill="(?:00FF00|FFFF00|FF0000)"/);
  assert.match(xml, /<w:tblHeader\b/); assert.match(xml, /<w:vAlign w:val="center"/);
  const reopened = await Editor.open(bytes, { telemetry: { enabled: false } });
  try {
    const saved = api.captureDocumentItems(reopened, { kind: 'paragraphs' }).items;
    assert.equal(saved[0].format.cjkFont, '黑体'); assert.equal(saved[0].format.native.paragraphFontSlots.ascii, 'Times New Roman'); assert.equal(saved[0].format.fontSize, 18);
    assert.equal(saved[1].format.cjkFont, '宋体'); assert.equal(saved[1].format.native.paragraphFontSlots.ascii, 'Times New Roman'); assert.equal(saved[1].format.fontSize, 12);
    assert.equal(saved[0].format.latinFont, 'Times New Roman'); assert.equal(saved[1].format.latinFont, 'Times New Roman');
    assert.equal(saved[0].format.native.runFontSlots.ascii, 'Times New Roman'); assert.equal(saved[0].format.native.runFontSlots.eastAsia, '黑体');
    assert.equal(saved[1].format.native.runFontSlots.ascii, 'Times New Roman'); assert.equal(saved[1].format.native.runFontSlots.eastAsia, '宋体');
    for (const [index, cjkFont] of [[0, '黑体'], [1, '宋体']]) reopened.state.doc.child(index).descendants(node => {
      if (!node.isText) return;
      const mark = node.marks.find(mark => mark.type.name === 'textStyle');
      assert.equal(mark.attrs.fontFamily.split(',')[0].trim(), 'Times New Roman'); assert.equal(mark.attrs.eastAsiaFontFamily.split(',')[0].trim(), cjkFont);
    });
    const effectiveHeading = helpers.getFormattingStateAtPos(reopened.state, 3, reopened).resolvedRunProperties.fontFamily;
    assert.equal(effectiveHeading.ascii, 'Times New Roman'); assert.equal(effectiveHeading.eastAsia, '黑体');
    assert.match(xml, /<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="宋体" w:cs="Times New Roman"/);
    assert.equal(saved[1].format.spaceBefore, 6); assert.equal(saved[1].format.spaceAfter, 8); assert.equal(saved[1].format.firstLineChars, 2);
    let color; reopened.state.doc.child(0).descendants(node => { if (node.isText) color = helpers.getFormattingStateAtPos(reopened.state, 3, reopened).resolvedRunProperties.color; });
    assert.deepEqual(color, priorColor); assert.deepEqual(reopened.state.doc.child(2).attrs.grid, currentTable.attrs.grid);
    assert.equal(reopened.state.doc.child(2).child(0).child(0).attrs.tableCellProperties.borders.bottom.size, 6);
    assert.equal(reopened.state.doc.child(2).child(2).child(0).attrs.tableCellProperties.borders.bottom.size, 12);
    const second = await JSZip.loadAsync(await reopened.exportDocx({ triggerDownload: false }));
    const secondXml = await second.file('word/document.xml').async('string');
    assert.match(secondXml, /<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="宋体" w:cs="Times New Roman"/);
    assert.match(secondXml, /w:eastAsia="黑体"/); assert.doesNotMatch(secondXml, /w:(?:ascii|hAnsi)="(?:黑体|宋体)"/);
  } finally { reopened.destroy(); }
});

test('one native undo restores imported theme references, font hints and complex-script flags exactly', async t => {
  const zip = await JSZip.loadAsync(await fs.readFile(new URL('../public/samples/basic.docx', import.meta.url)));
  zip.file('word/styles.xml', `<?xml version="1.0" encoding="UTF-8"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
    <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:eastAsia="宋体" w:cs="Arial"/><w:sz w:val="24"/></w:rPr></w:style>
    <w:style w:type="paragraph" w:styleId="Heading"><w:name w:val="Custom Heading"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsiaTheme="majorEastAsia" w:cstheme="majorBidi"/><w:color w:val="123456"/></w:rPr></w:style>
    </w:styles>`.replace(/>\s+</g, '><'));
  const heading = '<w:p><w:pPr><w:pStyle w:val="Heading"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsiaTheme="majorEastAsia" w:cstheme="majorBidi" w:hint="eastAsia"/></w:rPr><w:t>标题</w:t></w:r></w:p>';
  const body = '<w:p><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:eastAsia="宋体" w:cs="Arial" w:hint="default"/><w:bCs/><w:iCs/><w:lang w:val="en-US" w:eastAsia="zh-CN" w:bidi="ar-SA"/></w:rPr><w:t>正文 Theme</w:t></w:r></w:p>';
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${heading}${body}<w:p><w:r><w:t>KEEP</w:t></w:r></w:p></w:body></w:document>`);
  const e = await Editor.open(await zip.generateAsync({ type: 'nodebuffer' }), { telemetry: { enabled: false } });
  t.after(() => e.destroy());
  const before = clean(e.state.doc), oldState = e.state;
  const read = api.captureDocumentItems(e, { kind: 'paragraphs' });
  const prepared = api.prepareDocumentEditPlan(e, { summary: '规范字体并补全', groups: [
    { ids: [read.items[0].id], format: { cjkFont: '黑体', latinFont: 'Times New Roman', fontSize: 18 } },
    { ids: [read.items[1].id], format: { cjkFont: '宋体', latinFont: 'Times New Roman', fontSize: 12, bold: false, italic: false } },
  ], replacements: [{ search: '标题', replacement: '标题\n新增正文', bodyFormat: { cjkFont: '宋体', latinFont: 'Times New Roman', fontSize: 12 } }] });
  api.applyDocumentEditPlan(e, prepared); const accepted = clean(e.state.doc);
  assert.equal(undoDepth(e.state), 1); assert.equal(e.commands.undo(), true);
  assert.deepEqual(clean(e.state.doc), before);
  oldState.doc.descendants((node, pos) => {
    if (node.isText) assert.deepEqual(helpers.getFormattingStateAtPos(e.state, pos + 1, e).resolvedRunProperties,
      helpers.getFormattingStateAtPos(oldState, pos + 1, e).resolvedRunProperties);
  });
  assert.equal(e.commands.redo(), true); assert.deepEqual(clean(e.state.doc), accepted);
});

test('one combined plan normalizes heading, body and table colors with inserted text and one undo', async t => {
  const e = await imported(t, '', 'center'), before = clean(e.state.doc), original = e.state.doc;
  const paragraphs = api.captureDocumentItems(e, { kind: 'paragraphs' }).items, tab = api.captureDocumentItems(e, { kind: 'tables' }).items[0];
  const fonts = { cjkFont: '宋体', latinFont: 'Times New Roman', fontSize: 12, color: '#000000' };
  const prepared = api.prepareDocumentEditPlan(e, { summary: '完整规范化', groups: [
    { ids: [paragraphs[0].id], format: { ...fonts, cjkFont: '黑体', fontSize: 18, alignment: 'left' } },
    { ids: [paragraphs[1].id, paragraphs.at(-1).id], format: { ...fonts, alignment: 'justify' } },
  ], tables: [{ id: tab.id, borders: 'three-line', headerRows: 1, format: { ...fonts, fontSize: 10.5 }, headerBold: true }],
  replacements: [{ search: '章节 Heading', replacement: '章节 Heading\n新增正文 New body', bodyFormat: { ...fonts, firstLineChars: 2 } }] });
  assert.equal(e.state.doc, original);
  assert.match(prepared.items[0].after, /颜色 #000000/);
  assert.deepEqual(new Set(prepared.items[0].changeTypes), new Set(['text', 'color', 'font', 'paragraph']));
  assert.deepEqual(new Set(prepared.items.find(item => item.kind === 'table').changeTypes), new Set(['table', 'color', 'font', 'character']));
  api.applyDocumentEditPlan(e, prepared);
  assert.equal(e.state.doc.firstChild.attrs.paragraphProperties.justification, 'left');
  assert.match(e.state.doc.textContent, /新增正文 New body/);
  for (const item of api.captureDocumentItems(e, { kind: 'paragraphs', count: 30 }).items) assert.equal(item.format.color, '#000000', item.text);
  assert.equal(undoDepth(e.state), 1);
  assert.equal(e.commands.undo(), true); assert.deepEqual(clean(e.state.doc), before);
  assert.equal(e.commands.redo(), true);
  const bytes = await e.exportDocx({ triggerDownload: false }), zip = await JSZip.loadAsync(bytes);
  const xml = await zip.file('word/document.xml').async('string'), styles = await zip.file('word/styles.xml').async('string');
  assert.match(xml, /<w:color w:val="000000"\s*\/>/);
  assert.doesNotMatch(xml, /<w:color[^>]*w:(?:themeColor|themeTint|themeShade)=/);
  assert.match(styles, /<w:color w:val="123456"\s*\/>/);
  const reopened = await Editor.open(bytes, { telemetry: { enabled: false } });
  try {
    for (const item of api.captureDocumentItems(reopened, { kind: 'paragraphs', count: 30 }).items) assert.equal(item.format.color, '#000000', item.text);
    assert.equal(reopened.state.doc.firstChild.attrs.paragraphProperties.justification, 'left');
  } finally { reopened.destroy(); }
});

test('color reads detect mixed text and repeat plans skip only uniform effective colors', t => {
  const colored = (text, color) => ({ type: 'run', content: [{ type: 'text', text, marks: [{ type: 'textStyle', attrs: { color } }] }] });
  const e = make(t, [{ type: 'paragraph', content: [colored('黑色', '#000000'), colored('红色', '#FF0000')] },
    { type: 'paragraph', content: [colored('相同', '#AABBCC'), colored('颜色', '#AABBCC')] }]);
  const items = api.captureDocumentItems(e, { kind: 'paragraphs' }).items;
  assert.equal(items[0].format.color, undefined); assert.equal(items[0].format.native.mixedColor, true);
  assert.equal(items[1].format.color, '#AABBCC');
  const args = { summary: '全部黑色', groups: [{ ids: items.map(item => item.id), format: { color: '#000000' } }] };
  const prepared = api.prepareDocumentEditPlan(e, args);
  assert.equal(prepared.actualLocations, 2); assert.deepEqual(prepared.items[0].changeTypes, ['color']);
  api.applyDocumentEditPlan(e, prepared);
  for (const item of api.captureDocumentItems(e, { kind: 'paragraphs' }).items) assert.equal(item.format.color, '#000000');
  assert.equal(api.prepareDocumentEditPlan(e, args).actualLocations, 0);
  const lower = api.prepareDocumentEditPlan(e, { summary: '颜色', groups: [{ ids: [items[1].id], format: { color: '#aabbcc' } }] });
  api.applyDocumentEditPlan(e, lower); assert.equal(api.captureDocumentItems(e, { kind: 'paragraphs' }).items[1].format.color, '#AABBCC');
});

test('color patches reject nonliteral values and retain existing formatting protection guards', t => {
  const e = make(t, [p('颜色')]), before = e.state.doc;
  const id = api.captureDocumentItems(e, { kind: 'paragraphs' }).items[0].id;
  for (const color of ['red', '000000', '#000', '#00000000', 'auto', null, {}, '#000000;']) {
    assert.throws(() => api.prepareDocumentEditPlan(e, { summary: '颜色', groups: [{ ids: [id], format: { color } }] }));
    assert.equal(e.state.doc, before);
  }
  const prepared = api.prepareDocumentEditPlan(e, { summary: '颜色', groups: [{ ids: [id], format: { color: '#112233' } }] });
  e.doc.protection.get = () => ({ editingRestriction: { enforced: false, formattingRestricted: true }, writeProtection: { enabled: false } });
  assert.throws(() => api.applyDocumentEditPlan(e, prepared), /保护/); assert.equal(e.state.doc, before);
});

test('explicit black overrides inherited theme color rather than trusting its black fallback', async t => {
  const e = await imported(t, '', '', '<w:color w:val="000000" w:themeColor="accent1" w:themeTint="20"/>');
  const before = clean(e.state.doc), item = api.captureDocumentItems(e, { kind: 'paragraphs' }).items[0];
  const prepared = api.prepareDocumentEditPlan(e, { summary: '主题文字改黑色', groups: [{ ids: [item.id], format: { color: '#000000' } }] });
  assert.equal(prepared.actualLocations, 1);
  api.applyDocumentEditPlan(e, prepared);
  assert.equal(api.captureDocumentItems(e, { kind: 'paragraphs' }).items[0].format.color, '#000000');
  assert.deepEqual(e.state.doc.firstChild.attrs.paragraphProperties.runProperties.color, { val: '000000' });
  e.state.doc.firstChild.descendants(node => {
    if (node.type.name === 'run') assert.deepEqual(node.attrs.runProperties.color, { val: '000000' });
    if (node.isText) assert.equal(node.marks.find(mark => mark.type.name === 'textStyle')?.attrs.color, '#000000');
  });
  assert.equal(e.commands.undo(), true); assert.deepEqual(clean(e.state.doc), before);
});
