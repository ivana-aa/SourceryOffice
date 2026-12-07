import test from 'node:test';
import assert from 'node:assert/strict';
import { Editor, getStarterExtensions } from 'superdoc/super-editor';
import { TextSelection } from '@tiptap/pm/state';
import { undoDepth } from '@tiptap/pm/history';
import fs from 'node:fs/promises';
import JSZip from 'jszip';
import { JSDOM } from 'jsdom';

// The first red run names the missing public behavior without an import error.
const api = await import('../src/field-layout.js').catch(error => {
  if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
  return {};
});
const p = (text, attrs = {}) => ({ type: 'paragraph', attrs,
  content: text ? [{ type: 'run', attrs: { runProperties: { fontFamily: { ascii: 'Consolas', eastAsia: '宋体' }, fontSize: 24 } },
    content: [{ type: 'text', text, marks: [{ type: 'bold' }, { type: 'textStyle', attrs: {
      fontSize: '12pt', fontFamily: 'Consolas', eastAsiaFontFamily: '宋体' } }] }] }] : [] });
const clean = json => JSON.parse(JSON.stringify(json, (key, value) => key === 'sdBlockRev' ? undefined : value));
function open(t, content) {
  const e = new Editor({ isHeadless: true, extensions: getStarterExtensions(), loadFromSchema: true,
    content: { type: 'doc', content }, telemetry: { enabled: false } });
  t.after(() => e.destroy()); return e;
}
function select(e, first = 0, last = first) {
  let from = 0, to = 0; e.state.doc.forEach((node, pos, index) => { if (index === first) from = pos + 1; if (index === last) to = pos + node.nodeSize - 1; });
  e.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc, from, to)));
}
function courseIntent(snapshot) {
  return { version: 1, rows: [{ paragraphId: snapshot.payload.paragraphs[0].paragraphId,
    fields: [{ label: '课程名称：', value: '数据库', startTwips: 1600, endTwips: 7000, labelAlignment: 'distribute' }] }] };
}
function assertAPI() { assert.equal(typeof api.captureFieldRegion, 'function', 'captureFieldRegion must capture a bounded native paragraph region'); }

test('captures selected paragraphs, neighboring styles and page bounds without exposing editor identities', t => {
  assertAPI();
  const e = open(t, [p('前文'), p('课程名称：数据库____'), p('班级：____'), p('后文')]); select(e, 1, 2);
  const s = api.captureFieldRegion(e);
  assert.equal(s.doc, e.state.doc); assert.equal(s._editor, e);
  assert.deepEqual(s.payload.paragraphs.map(item => item.text), ['课程名称：数据库____', '班级：____']);
  assert.ok(s.payload.paragraphs.every(item => item.paragraphId && item.runs[0].style.runProperties.fontSize === 24));
  assert.equal(s.payload.context.before.at(-1).text, '前文'); assert.equal(s.payload.context.after[0].text, '后文');
  assert.ok(s.payload.layout.bodyWidthTwips >= 7000);
  const serialized = JSON.stringify(s.payload);
  assert.ok(serialized.length < 50000); assert.ok(!serialized.includes('"_editor"'));
});

test('model intent becomes native fixed fields, preserves actual values and all outside nodes, and undoes once', t => {
  assertAPI();
  const e = open(t, [p('前文'), p('课程名称：数据库____'), p('后文')]); select(e, 1);
  const before = clean(e.state.doc.toJSON()), s = api.captureFieldRegion(e);
  const plan = api.fieldLayoutPlanFromIntent(s, courseIntent(s));
  const preview = api.prepareFieldLayout(e, s, plan);
  assert.equal(e.state.doc, s.doc, 'preparation never dispatches');
  assert.equal(preview.rows[0].fields[0].value, '数据库');
  assert.equal(api.applyFieldLayout(e, s, plan), true);
  const table = e.state.doc.child(1), row = table.firstChild;
  assert.equal(table.type.name, 'table'); assert.equal(table.attrs.tableProperties.tableLayout, 'fixed');
  assert.deepEqual(table.attrs.grid, [{ col: 1600 }, { col: 5400 }]);
  assert.equal(row.child(0).textContent, '课程名称：'); assert.equal(row.child(1).textContent, '数据库');
  assert.equal(row.child(0).firstChild.attrs.paragraphProperties.justification, 'distribute');
  assert.equal(row.child(1).attrs.tableCellProperties.borders.bottom.val, 'single');
  assert.equal(row.child(1).attrs.tableCellProperties.cellWidth.value, 5400);
  assert.equal(row.child(1).firstChild.firstChild.attrs.runProperties.fontSize, 24);
  assert.equal(row.child(1).firstChild.firstChild.firstChild.marks[0].type.name, 'bold');
  assert.deepEqual(clean(e.state.doc.child(0).toJSON()), before.content[0]);
  assert.deepEqual(clean(e.state.doc.child(2).toJSON()), before.content[2]);
  assert.equal(e.state.doc.textContent, '前文课程名称：数据库后文');
  assert.equal(undoDepth(e.state), 1); assert.equal(e.commands.undo(), true); assert.deepEqual(clean(e.state.doc.toJSON()), before);
});

test('one source row supports multiple model-identified fields and retains real underscore values', t => {
  assertAPI(); const e = open(t, [p('报告人：张_三____  学号：20260001____')]); select(e);
  const s = api.captureFieldRegion(e), intent = { version: 1, rows: [{ paragraphId: s.payload.paragraphs[0].paragraphId, fields: [
    { label: '报告人：', value: '张_三', startTwips: 1200, endTwips: 3600, labelAlignment: 'distribute' },
    { label: '学号：', value: '20260001', startTwips: 4700, endTwips: 7200, labelAlignment: 'distribute' },
  ] }] };
  api.applyFieldLayout(e, s, api.fieldLayoutPlanFromIntent(s, intent));
  const row = e.state.doc.firstChild.firstChild;
  assert.equal(row.childCount, 4); assert.equal(row.child(1).textContent, '张_三');
  assert.equal(row.child(2).textContent, '  学号：'); assert.equal(row.child(3).textContent, '20260001');
  assert.deepEqual(e.state.doc.firstChild.attrs.grid.map(item => item.col), [1200, 2400, 1100, 2500]);
});

test('native empty value consumes input as text while border and column width stay fixed', t => {
  assertAPI(); const e = open(t, [p('班级：________')]); select(e);
  const s = api.captureFieldRegion(e), intent = { version: 1, rows: [{ paragraphId: s.payload.paragraphs[0].paragraphId,
    fields: [{ label: '班级：', value: '', startTwips: 1600, endTwips: 7000, labelAlignment: 'distribute' }] }] };
  api.applyFieldLayout(e, s, api.fieldLayoutPlanFromIntent(s, intent));
  let pos; e.state.doc.descendants((node, at) => { if (node.type.name === 'tableCell' && node.attrs.tableCellProperties?.borders?.bottom?.val === 'single') pos = at + 2; });
  e.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc, pos)).insertText('计算机2201'));
  const table = e.state.doc.firstChild, value = table.firstChild.child(1);
  assert.equal(value.textContent, '计算机2201'); assert.ok(!e.state.doc.textContent.includes('_'));
  assert.equal(value.attrs.tableCellProperties.cellWidth.value, 5400); assert.equal(table.attrs.tableProperties.tableLayout, 'fixed');
  assert.equal(value.attrs.tableCellProperties.borders.bottom.val, 'single');
});

test('rejects stale selection, stale text, composing, protected and image-bearing regions before dispatch', t => {
  assertAPI();
  for (const mode of ['selection', 'text', 'composing', 'protected']) {
    const e = open(t, [p('课程名称：数据库____'), p('后文')]); select(e);
    const s = api.captureFieldRegion(e), plan = api.fieldLayoutPlanFromIntent(s, courseIntent(s));
    if (mode === 'selection') e.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc, 2)));
    if (mode === 'text') e.dispatch(e.state.tr.insertText('新', 2));
    if (mode === 'composing') e.presentationEditor = { isComposing: true };
    if (mode === 'protected') e.doc.protection.get = () => ({ editingRestriction: { enforced: true, formattingRestricted: false }, writeProtection: { enabled: false } });
    const before = e.state.doc;
    assert.throws(() => api.applyFieldLayout(e, s, plan), /过期|输入|保护/); assert.equal(e.state.doc, before);
  }
  const image = { type: 'paragraph', content: [{ type: 'run', content: [{ type: 'text', text: '课程：____' },
    { type: 'image', attrs: { src: 'data:image/png;base64,iVBORw0KGgo=' } }] }] };
  const e = open(t, [image]); select(e); assert.equal(api.captureFieldRegion(e), null);
});

test('malicious or ambiguous model plans cannot remove source values, alter content or escape page bounds', t => {
  assertAPI(); const e = open(t, [p('课程名称：数据库____')]); select(e);
  const s = api.captureFieldRegion(e), base = courseIntent(s), before = e.state.doc;
  for (const changed of [
    { ...base, html: '<img onerror=evil()>' },
    { ...base, version: 2 },
    { ...base, rows: [{ ...base.rows[0], fields: [{ ...base.rows[0].fields[0], value: '' }] }] },
    { ...base, rows: [{ ...base.rows[0], fields: [{ ...base.rows[0].fields[0], value: '数据库删改' }] }] },
    { ...base, rows: [{ ...base.rows[0], fields: [{ ...base.rows[0].fields[0], endTwips: 99999 }] }] },
    { ...base, rows: [{ ...base.rows[0], fields: [{ ...base.rows[0].fields[0], startTwips: 7001 }] }] },
  ]) { assert.throws(() => api.fieldLayoutPlanFromIntent(s, changed), Error); assert.equal(e.state.doc, before); }
  const repeated = open(t, [p('姓名：姓名：____')]); select(repeated);
  const rs = api.captureFieldRegion(repeated);
  assert.throws(() => api.fieldLayoutPlanFromIntent(rs, { version: 1, rows: [{ paragraphId: rs.payload.paragraphs[0].paragraphId,
    fields: [{ label: '姓名：', value: '', startTwips: 1600, endTwips: 7000, labelAlignment: 'distribute' }] }] }), /歧义|唯一/);
  const plan = api.fieldLayoutPlanFromIntent(s, base); plan.rows[0].fields[0].value.text = '被改写';
  assert.throws(() => api.applyFieldLayout(e, s, plan), /原文|内容|匹配/); assert.equal(e.state.doc, before);
});

test('rejects merged tables, section breaks, numbering and overlarge regions instead of flattening objects', t => {
  assertAPI();
  const section = { name: 'w:sectPr', elements: [] };
  for (const attrs of [{ paragraphProperties: { sectPr: section } }, { paragraphProperties: { numPr: { numId: 1, ilvl: 0 } } }]) {
    const e = open(t, [p('课程名称：数据库____', attrs)]); select(e); assert.equal(api.captureFieldRegion(e), null);
  }
  const e = open(t, Array.from({ length: 17 }, () => p('字段：____'))); select(e, 0, 16);
  assert.equal(api.captureFieldRegion(e), null);
  const table = open(t, [{ type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableCell', attrs: { colspan: 2 }, content: [p('字段：____')] }] }] }]);
  table.dispatch(table.state.tr.setSelection(TextSelection.create(table.state.doc, 4))); assert.equal(api.captureFieldRegion(table), null);
});

test('keeps separator whitespace exactly once even when it precedes placeholders in a multi-field row', t => {
  assertAPI(); const e = open(t, [p('报告人： 张三  ____  学号： 20260001 ____  ')]); select(e);
  const s = api.captureFieldRegion(e), plan = api.fieldLayoutPlanFromIntent(s, { version: 1, rows: [{ paragraphId: s.payload.paragraphs[0].paragraphId,
    fields: [{ label: '报告人：', value: '张三', startTwips: 1200, endTwips: 3600, labelAlignment: 'distribute' },
      { label: '学号：', value: '20260001', startTwips: 4700, endTwips: 7200, labelAlignment: 'distribute' }] }] });
  api.applyFieldLayout(e, s, plan);
  assert.equal(e.state.doc.textContent, '报告人： 张三    学号： 20260001   ');
});

test('whole replacement refuses a forged placeholder range instead of deleting real value characters', t => {
  assertAPI(); const e = open(t, [p('课程名称：数据库____')]); select(e);
  const s = api.captureFieldRegion(e), plan = api.fieldLayoutPlanFromIntent(s, courseIntent(s)), before = e.state.doc;
  plan.rows[0].fields[0].placeholderRanges.unshift({ start: 5, end: 8, text: '数据库' });
  assert.throws(() => api.applyFieldLayout(e, s, plan), /原文|内容|匹配/); assert.equal(e.state.doc, before);
});

test('empty field input inherits native script font properties and keeps inline marks on paste', t => {
  assertAPI(); const e = open(t, [p('班级：________')]); select(e);
  const s = api.captureFieldRegion(e), plan = api.fieldLayoutPlanFromIntent(s, { version: 1, rows: [{ paragraphId: s.payload.paragraphs[0].paragraphId,
    fields: [{ label: '班级：', value: '', startTwips: 1600, endTwips: 7000, labelAlignment: 'distribute' }] }] });
  api.applyFieldLayout(e, s, plan);
  e.commands.insertContent('中文ABC');
  const value = e.state.doc.firstChild.firstChild.child(1), paragraph = value.firstChild;
  assert.equal(value.textContent, '中文ABC');
  assert.equal(paragraph.attrs.paragraphProperties.runProperties?.fontFamily?.eastAsia, '宋体');
  assert.equal(paragraph.attrs.paragraphProperties.runProperties?.fontFamily?.ascii, 'Consolas');
  assert.equal(paragraph.attrs.paragraphProperties.runProperties?.fontSize, 24);
});

test('field table uses fixed DOCX grid and bottom borders that survive actual exporter/importer with unrelated media', async t => {
  assertAPI();
  const bytes = await fs.readFile(new URL('../public/samples/basic.docx', import.meta.url));
  const e = await Editor.open(bytes, { telemetry: { enabled: false } }); t.after(() => e.destroy());
  e.dispatch(e.state.tr.replaceWith(0, e.state.doc.firstChild.nodeSize, e.schema.nodeFromJSON(p('课程名称：数据库____')))); select(e);
  const s = api.captureFieldRegion(e); assert.ok(s);
  api.applyFieldLayout(e, s, api.fieldLayoutPlanFromIntent(s, courseIntent(s)));
  const result = await e.exportDocx({ triggerDownload: false });
  const output = await JSZip.loadAsync(result), original = await JSZip.loadAsync(bytes), xml = await output.file('word/document.xml').async('string');
  assert.match(xml, /w:tblLayout[^>]*w:type="fixed"/);
  assert.match(xml, /w:jc[^>]*w:val="distribute"/);
  assert.match(xml, /w:gridCol[^>]*w:w="1600"/); assert.match(xml, /w:gridCol[^>]*w:w="5400"/);
  assert.match(xml, /w:bottom[^>]*w:val="single"/); assert.ok(!xml.includes('数据库____'));
  for (const name of Object.keys(original.files).filter(name => name.startsWith('word/media/') && !original.files[name].dir)) {
    assert.deepEqual(await output.file(name).async('nodebuffer'), await original.file(name).async('nodebuffer'));
  }
  const reopened = await Editor.open(result, { telemetry: { enabled: false } }); t.after(() => reopened.destroy());
  const table = reopened.state.doc.firstChild;
  assert.equal(table.type.name, 'table'); assert.equal(table.attrs.tableProperties.tableLayout, 'fixed');
  assert.deepEqual(table.attrs.grid.map(item => Number(item.col)), [1600, 5400]);
  assert.equal(table.firstChild.child(1).attrs.tableCellProperties.borders.bottom.val, 'single');
  assert.equal(table.firstChild.child(1).textContent, '数据库');
  assert.equal(reopened.state.doc.textContent, e.state.doc.textContent);
});

test('two source rows convert in one undo step and unrequested paragraphs remain identical', t => {
  assertAPI(); const e = open(t, [p('课程名称：数据库____'), p('班级：____'), p('保留内容')]); select(e, 0, 1);
  const before = clean(e.state.doc.toJSON()), s = api.captureFieldRegion(e), intent = courseIntent(s);
  intent.rows.push({ paragraphId: s.payload.paragraphs[1].paragraphId,
    fields: [{ label: '班级：', value: '', startTwips: 1600, endTwips: 7000, labelAlignment: 'distribute' }] });
  api.applyFieldLayout(e, s, api.fieldLayoutPlanFromIntent(s, intent));
  assert.deepEqual(e.state.doc.content.content.map(node => node.type.name), ['table', 'paragraph', 'table', 'paragraph']);
  assert.deepEqual(clean(e.state.doc.lastChild.toJSON()), before.content[2]);
  assert.equal(e.state.selection.$from.node(1), e.state.doc.firstChild, 'caret stays in the first generated table');
  const cell = Array.from({ length: e.state.selection.$from.depth }, (_, index) => e.state.selection.$from.node(index + 1)).find(node => node.type.name === 'tableCell');
  assert.equal(cell.attrs.tableCellProperties.borders.bottom.val, 'single', 'caret stays in the first value cell');
  assert.equal(undoDepth(e.state), 1); e.commands.undo(); assert.deepEqual(clean(e.state.doc.toJSON()), before);
});

test('input attachment annotates actual paginated line markers while leaving native editable text alone', t => {
  assertAPI(); const e = open(t, [p('课程名称：数据库____')]); select(e);
  const s = api.captureFieldRegion(e); api.applyFieldLayout(e, s, api.fieldLayoutPlanFromIntent(s, courseIntent(s)));
  const dom = new JSDOM('<div class="presentation-editor"><div class="superdoc-table-fragment"><div class="superdoc-line"></div><div class="superdoc-line"></div></div><div class="superdoc-line" id="outside">未改变</div></div>');
  t.after(() => dom.window.close());
  const root = dom.window.document.querySelector('.presentation-editor'), lines = [...root.querySelectorAll('.superdoc-table-fragment .superdoc-line')];
  const positions = [];
  e.state.doc.descendants((node, pos) => { if (node.type.name === 'paragraph') positions.push(pos + 1); });
  lines[0].dataset.pmStart = String(positions[0]); lines[0].textContent = '课程名称：';
  lines[1].dataset.pmStart = String(positions[1]); lines[1].textContent = '数据库';
  e.presentationEditor = { element: root, on() {}, off() {} };
  const detach = api.attachFieldLayoutInput(e); t.after(detach);
  assert.equal(lines[0].dataset.soFieldCell, 'label'); assert.equal(lines[0].dataset.soFieldAlignment, 'distribute');
  assert.equal(lines[1].dataset.soFieldCell, 'value'); assert.equal(lines[1].textContent, '数据库');
  assert.equal(dom.window.document.querySelector('#outside').dataset.soFieldCell, undefined);
  assert.equal(e.state.doc.textContent, '课程名称：数据库');
});

test('empty value inherits the placeholder run font instead of the differently styled label', t => {
  assertAPI();
  const run = (text, family, size) => ({ type: 'run', content: [{ type: 'text', text, marks: [{ type: 'textStyle',
    attrs: { fontFamily: family, eastAsiaFontFamily: family, fontSize: size } }] }] });
  const e = open(t, [{ type: 'paragraph', content: [run('指导教师：', '黑体', '14pt'), run('________', '宋体', '12pt')] }]); select(e);
  const s = api.captureFieldRegion(e), intent = { version: 1, rows: [{ paragraphId: s.payload.paragraphs[0].paragraphId,
    fields: [{ label: '指导教师：', value: '', startTwips: 1600, endTwips: 7000, labelAlignment: 'distribute' }] }] };
  api.applyFieldLayout(e, s, api.fieldLayoutPlanFromIntent(s, intent));
  const value = e.state.doc.firstChild.firstChild.child(1).firstChild;
  assert.equal(value.attrs.paragraphProperties.runProperties.fontFamily.eastAsia, '宋体');
  assert.equal(value.attrs.paragraphProperties.runProperties.fontSize, 24);
});

test('a field table becoming ordinary clears its retained line annotations', t => {
  const e = open(t, [p('课程名称：数据库____')]); select(e);
  const snapshot = api.captureFieldRegion(e);
  api.applyFieldLayout(e, snapshot, api.fieldLayoutPlanFromIntent(snapshot, courseIntent(snapshot)));
  const dom = new JSDOM('<div class="presentation-editor"><div class="superdoc-table-fragment"><div class="superdoc-line"></div><div class="superdoc-line"></div></div></div>');
  t.after(() => dom.window.close());
  const root = dom.window.document.querySelector('.presentation-editor'), fragment = root.firstChild;
  const lines = [...fragment.querySelectorAll('.superdoc-line')], positions = [];
  e.state.doc.descendants((node, pos) => { if (node.type.name === 'paragraph') positions.push(pos + 1); });
  lines.forEach((line, index) => { line.dataset.pmStart = String(positions[index]); });
  e.presentationEditor = { element: root, on() {}, off() {} };
  const detach = api.attachFieldLayoutInput(e); t.after(detach);
  assert.equal(lines[0].dataset.soFieldAlignment, 'distribute');
  const table = e.state.doc.firstChild;
  e.dispatch(e.state.tr.setNodeMarkup(0, undefined, { ...table.attrs, tableProperties: { ...table.attrs.tableProperties, description: 'Ordinary user table' } }));
  assert.equal(fragment.dataset.soFieldLayout, undefined);
  for (const line of lines) { assert.equal(line.dataset.soFieldCell, undefined); assert.equal(line.dataset.soFieldAlignment, undefined); }
});

test('field CSS cannot justify stale annotations without a current field-table ancestor', async t => {
  const css = await fs.readFile(new URL('../src/field-layout.css', import.meta.url), 'utf8');
  const dom = new JSDOM('<!doctype html><head></head><body><div id="table" data-so-field-layout="true"><div class="superdoc-line" data-so-field-cell="label" data-so-field-alignment="distribute">普通文字</div></div></body>');
  t.after(() => dom.window.close());
  const style = dom.window.document.createElement('style'); style.textContent = css; dom.window.document.head.append(style);
  const line = dom.window.document.querySelector('.superdoc-line');
  assert.equal(dom.window.getComputedStyle(line).textAlign, 'justify');
  dom.window.document.querySelector('#table').removeAttribute('data-so-field-layout');
  assert.notEqual(dom.window.getComputedStyle(line).textAlign, 'justify');
});

test('an empty value preceded by a retained label-space inherits the placeholder font and keeps that space once', t => {
  const run = (text, family, size) => ({ type: 'run', content: [{ type: 'text', text, marks: [{ type: 'textStyle',
    attrs: { fontFamily: family, eastAsiaFontFamily: family, fontSize: size } }] }] });
  const e = open(t, [{ type: 'paragraph', content: [run('指导教师： ', '黑体', '14pt'), run('________', '宋体', '12pt')] }]); select(e);
  const snapshot = api.captureFieldRegion(e), intent = { version: 1, rows: [{ paragraphId: snapshot.payload.paragraphs[0].paragraphId,
    fields: [{ label: '指导教师：', value: '', startTwips: 1600, endTwips: 7000, labelAlignment: 'distribute' }] }] };
  api.applyFieldLayout(e, snapshot, api.fieldLayoutPlanFromIntent(snapshot, intent));
  const paragraph = e.state.doc.firstChild.firstChild.child(1).firstChild;
  assert.equal(paragraph.textContent, ' ');
  assert.equal(paragraph.attrs.paragraphProperties.runProperties?.fontFamily?.eastAsia, '宋体');
  assert.equal(paragraph.attrs.paragraphProperties.runProperties?.fontSize, 24);
  e.commands.insertContent('张三');
  const value = e.state.doc.firstChild.firstChild.child(1);
  assert.equal(value.textContent, '张三 ');
  assert.equal(e.state.doc.textContent, '指导教师：张三 ');
  assert.equal(value.firstChild.attrs.paragraphProperties.runProperties.fontFamily.eastAsia, '宋体');
});

test('attached underscores on an ASCII value require the full original value instead of being silently removed', t => {
  for (const [source, value] of [['user__', 'user'], ['user____', 'user'], ['__user', 'user'], ['A123____', 'A123'], ['123__', '123'], ['user.__', 'user.'], ['user name__', 'user name']]) {
    const e = open(t, [p(`账号：${source}`)]); select(e);
    const snapshot = api.captureFieldRegion(e), before = e.state.doc;
    const intent = { version: 1, rows: [{ paragraphId: snapshot.payload.paragraphs[0].paragraphId,
      fields: [{ label: '账号：', value, startTwips: 1600, endTwips: 7000, labelAlignment: 'left' }] }] };
    assert.throws(() => api.fieldLayoutPlanFromIntent(snapshot, intent), /下划线|原值|歧义/);
    assert.equal(e.state.doc, before);
    intent.rows[0].fields[0].value = source;
    api.applyFieldLayout(e, snapshot, api.fieldLayoutPlanFromIntent(snapshot, intent));
    assert.equal(e.state.doc.textContent, `账号：${source}`);
  }
});

test('unambiguous blanks, Chinese suffix blanks, spaced ASCII blanks and the legacy four-line numeric blank remain supported', t => {
  for (const [source, value, expected] of [['____', '', ''], ['数据库____', '数据库', '数据库'], ['user ____', 'user', 'user '], ['20260001____', '20260001', '20260001']]) {
    const e = open(t, [p(`字段：${source}`)]); select(e);
    const snapshot = api.captureFieldRegion(e), intent = { version: 1, rows: [{ paragraphId: snapshot.payload.paragraphs[0].paragraphId,
      fields: [{ label: '字段：', value, startTwips: 1600, endTwips: 7000, labelAlignment: 'left' }] }] };
    api.applyFieldLayout(e, snapshot, api.fieldLayoutPlanFromIntent(snapshot, intent));
    assert.equal(e.state.doc.textContent, `字段：${expected}`);
  }
});

test('exported adjacent field tables have an empty native exact-height separator paragraph between each table', async t => {
  const { createFieldLayoutFixture } = await import('../scripts/field-layout-fixture.cjs');
  const { bytes, report } = await createFieldLayoutFixture();
  const zip = await JSZip.loadAsync(bytes), xml = await zip.file('word/document.xml').async('string');
  const dom = new JSDOM(xml, { contentType: 'application/xml' }); t.after(() => dom.window.close());
  const blocks = [...dom.window.document.getElementsByTagName('w:body')[0].children].slice(0, 7);
  assert.deepEqual(blocks.map(node => node.tagName), ['w:tbl', 'w:p', 'w:tbl', 'w:p', 'w:tbl', 'w:p', 'w:tbl']);
  for (const index of [1, 3, 5]) {
    const separator = blocks[index], spacing = separator.getElementsByTagName('w:spacing')[0];
    assert.equal(separator.getElementsByTagName('w:t').length, 0, 'separator contains no placeholder characters');
    assert.ok(spacing, 'separator has an explicit native paragraph spacing property');
    assert.equal(spacing.getAttribute('w:before'), '0'); assert.equal(spacing.getAttribute('w:after'), '0');
    assert.equal(spacing.getAttribute('w:line'), '1'); assert.equal(spacing.getAttribute('w:lineRule'), 'exact');
    for (const border of separator.getElementsByTagName('w:pBdr')[0]?.children ?? []) assert.equal(border.getAttribute('w:val'), 'nil');
  }
  const expectedGrids = [[1600, 5400], [1600, 5400], [1600, 5400], [1200, 2400, 1100, 2500]];
  assert.equal(report.separatorParagraphCount, 3);
  assert.deepEqual(report.columnGridsTwips, expectedGrids);
  for (const [index, table] of blocks.filter(node => node.tagName === 'w:tbl').entries()) {
    assert.deepEqual([...table.getElementsByTagName('w:gridCol')].map(column => Number(column.getAttribute('w:w'))), expectedGrids[index]);
  }
});

test('nonadjacent requested fields preserve all existing separator and outside paragraphs without adding empty ones', t => {
  const e = open(t, [p('前文'), p('课程名称：数据库____'), p('保留原段'), p('班级：____'), p('后文')]); select(e, 1, 3);
  const before = clean(e.state.doc.toJSON()), snapshot = api.captureFieldRegion(e), intent = courseIntent(snapshot);
  intent.rows.push({ paragraphId: snapshot.payload.paragraphs[2].paragraphId,
    fields: [{ label: '班级：', value: '', startTwips: 1600, endTwips: 7000, labelAlignment: 'distribute' }] });
  api.applyFieldLayout(e, snapshot, api.fieldLayoutPlanFromIntent(snapshot, intent));
  assert.deepEqual(e.state.doc.content.content.map(node => node.type.name), ['paragraph', 'table', 'paragraph', 'table', 'paragraph']);
  for (const index of [0, 2, 4]) assert.deepEqual(clean(e.state.doc.child(index).toJSON()), before.content[index]);
  assert.equal(undoDepth(e.state), 1); e.commands.undo(); assert.deepEqual(clean(e.state.doc.toJSON()), before);
});

test('a generated field is isolated from existing tables on both boundaries without editing either table', async t => {
  const originalBytes = await fs.readFile(new URL('../public/samples/basic.docx', import.meta.url));
  const e = await Editor.open(originalBytes, { telemetry: { enabled: false } }); t.after(() => e.destroy());
  const ordinaryTable = (text, width) => e.schema.nodeFromJSON({ type: 'table', attrs: {
    grid: [{ col: width }], tableProperties: { description: text, tableWidth: { value: width, type: 'dxa' }, tableLayout: 'fixed', justification: 'right' },
  }, content: [{ type: 'tableRow', content: [{ type: 'tableCell', attrs: { colwidth: [width / 15],
    tableCellProperties: { cellWidth: { value: width, type: 'dxa' }, borders: { bottom: { val: 'double', size: 12, color: 'AA0000' } } } }, content: [p(text)] }] }] });
  e.dispatch(e.state.tr.replaceWith(0, e.state.doc.content.size, [e.schema.nodeFromJSON(p('前文')), ordinaryTable('原有前表', 8100),
    e.schema.nodeFromJSON(p('课程名称：数据库____')), ordinaryTable('原有后表', 9200), e.schema.nodeFromJSON(p('后文'))]));
  select(e, 2);
  const before = clean(e.state.doc.toJSON()), oldLeft = e.state.doc.child(1), oldRight = e.state.doc.child(3), depth = undoDepth(e.state);
  const snapshot = api.captureFieldRegion(e); assert.ok(snapshot);
  api.applyFieldLayout(e, snapshot, api.fieldLayoutPlanFromIntent(snapshot, courseIntent(snapshot)));
  assert.deepEqual(e.state.doc.content.content.map(node => node.type.name), ['paragraph', 'table', 'paragraph', 'table', 'paragraph', 'table', 'paragraph']);
  assert.equal(e.state.doc.child(1), oldLeft); assert.equal(e.state.doc.child(5), oldRight);
  assert.deepEqual(clean(e.state.doc.firstChild.toJSON()), before.content[0]); assert.deepEqual(clean(e.state.doc.lastChild.toJSON()), before.content[4]);
  assert.equal(e.state.selection.$from.node(1), e.state.doc.child(3), 'leading separator shifts the first generated table caret');
  const selectedCell = Array.from({ length: e.state.selection.$from.depth }, (_, index) => e.state.selection.$from.node(index + 1)).find(node => node.type.name === 'tableCell');
  assert.equal(selectedCell.attrs.tableCellProperties.borders.bottom.val, 'single');
  assert.equal(undoDepth(e.state), depth + 1);
  // Check transaction recovery before the native exporter normalizes shared
  // section XML objects (adding empty elements arrays on the locked engine).
  assert.equal(e.commands.undo(), true); assert.deepEqual(clean(e.state.doc.toJSON()), before);
  assert.equal(e.commands.redo(), true);
  const exported = await e.exportDocx({ triggerDownload: false }), zip = await JSZip.loadAsync(exported);
  const xml = await zip.file('word/document.xml').async('string'), dom = new JSDOM(xml, { contentType: 'application/xml' }); t.after(() => dom.window.close());
  const blocks = [...dom.window.document.getElementsByTagName('w:body')[0].children];
  for (let index = 1; index < blocks.length; index++) assert.ok(blocks[index].tagName !== 'w:tbl' || blocks[index - 1].tagName !== 'w:tbl', 'export has no adjacent table siblings');
  for (const index of [2, 4]) {
    assert.equal(blocks[index].tagName, 'w:p'); assert.equal(blocks[index].getElementsByTagName('w:t').length, 0);
    const spacing = blocks[index].getElementsByTagName('w:spacing')[0];
    assert.equal(spacing.getAttribute('w:before'), '0'); assert.equal(spacing.getAttribute('w:after'), '0');
    assert.equal(spacing.getAttribute('w:line'), '1'); assert.equal(spacing.getAttribute('w:lineRule'), 'exact');
  }
});
