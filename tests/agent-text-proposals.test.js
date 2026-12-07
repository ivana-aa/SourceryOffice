import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import JSZip from 'jszip';
import { Editor, getStarterExtensions } from 'superdoc/super-editor';
import { TextSelection } from '@tiptap/pm/state';
import { undoDepth } from '@tiptap/pm/history';
import { createDocumentTools } from '../src/agent-document-tools.js';

const heading = '二、实验原理';
const body = ['分词确定中文词语的边界。', 'BMES 标签表示词首、词中、词尾和单字词。',
  'BiLSTM 编码双向上下文。', '交叉熵忽略填充位置。', 'TF-IDF 结合词频与逆文档频率。', 'TextRank 迭代计算关键词权重。'];
const clean = node => JSON.parse(JSON.stringify(node.toJSON(), (key, value) => key === 'sdBlockRev' ? undefined : value));
const p = text => ({ type: 'paragraph', content: [{ type: 'run', content: [{ type: 'text', text }] }] });
function toolsFor(e) {
  let identity = { documentId: 'report-A', revision: 1, epoch: 0 };
  const tools = createDocumentTools({ getEditor: () => e, getIdentity: () => identity });
  return { tools, setIdentity: value => { identity = value; } };
}
function simple(t, content = [p(heading), p('KEEP')]) {
  const e = new Editor({ isHeadless: true, extensions: getStarterExtensions(), loadFromSchema: true,
    telemetry: { enabled: false }, content: { type: 'doc', content } });
  t.after(() => e.destroy());
  e.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc, 3)));
  return { e, ...toolsFor(e) };
}
async function importedReport(t) {
  const zip = await JSZip.loadAsync(await fs.readFile(new URL('../public/samples/basic.docx', import.meta.url)));
  zip.file('word/styles.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
    <w:style w:type="paragraph" w:default="1" w:styleId="1"><w:name w:val="Normal"/><w:rPr><w:sz w:val="24"/></w:rPr></w:style>
    <w:style w:type="paragraph" w:styleId="3"><w:name w:val="heading 3"/><w:basedOn w:val="1"/><w:next w:val="1"/>
      <w:pPr><w:outlineLvl w:val="2"/></w:pPr><w:rPr><w:b/><w:color w:val="0F4761"/><w:sz w:val="32"/></w:rPr></w:style></w:styles>`);
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
    <w:p><w:r><w:rPr><w:i/></w:rPr><w:t>BEFORE</w:t></w:r></w:p>
    <w:tbl><w:tblPr><w:tblW w:w="8323" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid><w:gridCol w:w="8323"/></w:tblGrid>
      <w:tr><w:tc><w:tcPr><w:tcW w:w="8323" w:type="dxa"/></w:tcPr>
        <w:p><w:pPr><w:pStyle w:val="3"/></w:pPr><w:r><w:rPr><w:lang w:eastAsia="zh-CN"/></w:rPr><w:t>${heading}</w:t></w:r></w:p>
        <w:p><w:pPr><w:rPr><w:i/><w:color w:val="0000FF"/></w:rPr></w:pPr></w:p>
        <w:p><w:pPr><w:pStyle w:val="3"/></w:pPr><w:r><w:t>三、实验仪器与编程环境</w:t></w:r></w:p>
      </w:tc></w:tr></w:tbl><w:p><w:r><w:t>AFTER</w:t></w:r></w:p>
      <w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800"/></w:sectPr></w:body></w:document>`);
  for (const path of ['word/styles.xml', 'word/document.xml']) zip.file(path, (await zip.file(path).async('string')).replace(/>\s+</g, '><'));
  const e = await Editor.open(await zip.generateAsync({ type: 'nodebuffer' }), { telemetry: { enabled: false } });
  t.after(() => e.destroy());
  assert.ok(e.state.doc.textContent.includes(heading), JSON.stringify(e.state.doc.toJSON()));
  return { e, ...toolsFor(e) };
}

test('accepting six paragraphs fills an imported table-cell section, retains the heading and uses its native next body style', async t => {
  const { e, tools } = await importedReport(t), before = clean(e.state.doc), source = e.state.doc;
  const proposal = await tools.call('so_preview_text', { search: heading, replacement: [heading, ...body].join('\n') });
  assert.equal(e.state.doc, source, 'a model preview must not dispatch or mutate the document');
  assert.equal(proposal.requiresUserAcceptance, true);
  await assert.rejects(tools.call('so_apply_edit', { proposalId: proposal.proposalId }), /未开放/);
  let documentTransactions = 0;
  e.on('transaction', ({ transaction }) => { if (transaction.docChanged) documentTransactions++; });
  assert.equal(tools.accept(proposal.proposalId).changed, true);
  assert.equal(documentTransactions, 1);
  const cell = e.state.doc.child(1).firstChild.firstChild;
  assert.deepEqual(Array.from({ length: cell.childCount }, (_, i) => cell.child(i).textContent),
    [heading, ...body, '', '三、实验仪器与编程环境']);
  assert.deepEqual(clean(cell.child(0)), before.content[1].content[0].content[0].content[0]);
  for (let index = 1; index <= body.length; index++) {
    const paragraph = cell.child(index);
    assert.equal(paragraph.attrs.paragraphProperties.styleId, '1');
    paragraph.descendants(node => {
      if (node.isText) assert.ok(!node.marks.some(mark => mark.type.name === 'bold' || mark.type.name === 'italic' || mark.attrs.color));
    });
  }
  const after = clean(e.state.doc);
  after.content[1].content[0].content[0].content.splice(1, body.length);
  assert.deepEqual(after, before, 'every unrelated paragraph, mark and table property survives');
  assert.equal(undoDepth(e.state), 1);
  assert.equal(e.commands.undo(), true);
  assert.deepEqual(clean(e.state.doc), before);
  assert.equal(e.commands.redo(), true);
  const exported = await e.exportDocx({ triggerDownload: false });
  const reopened = await Editor.open(exported, { telemetry: { enabled: false } });
  try {
    const savedCell = reopened.state.doc.child(1).firstChild.firstChild;
    assert.deepEqual(Array.from({ length: savedCell.childCount }, (_, i) => savedCell.child(i).textContent),
      [heading, ...body, '', '三、实验仪器与编程环境']);
    assert.equal(savedCell.child(1).attrs.paragraphProperties.styleId, '1');
  } finally { reopened.destroy(); }
  assert.throws(() => tools.accept(proposal.proposalId), /过期/);
});

test('multiline preflight rejects partial paragraphs before publishing a proposal', async t => {
  const { e, tools } = simple(t, [p(`前缀 ${heading} 后缀`), p('KEEP')]), before = e.state.doc;
  await assert.rejects(tools.call('so_preview_text', { search: heading, replacement: `${heading}\n正文` }), /完整段落/);
  assert.equal(e.state.doc, before);
  assert.equal(undoDepth(e.state), 0);
});

test('multiline replacement preserves media outside the paragraph, literal punctuation and blank/trailing lines in one undo', async t => {
  const media = { type: 'paragraph', content: [{ type: 'run', content: [{ type: 'image', attrs: { src: 'data:image/png;base64,AA==', alt: 'KEEP IMAGE' } }] }] };
  const { e, tools } = simple(t, [p(heading), media, p('KEEP')]), before = clean(e.state.doc);
  const replacement = `${heading}\r\n$& <AI>\r\n\r\n尾段\n`;
  const proposal = await tools.call('so_preview_text', { search: heading, replacement });
  tools.accept(proposal.proposalId);
  assert.deepEqual(Array.from({ length: 5 }, (_, i) => e.state.doc.child(i).textContent), [heading, '$& <AI>', '', '尾段', '']);
  assert.deepEqual(clean(e.state.doc.child(5)), before.content[1]);
  assert.deepEqual(clean(e.state.doc.lastChild), before.content[2]);
  assert.equal(e.commands.undo(), true);
  assert.deepEqual(clean(e.state.doc), before);
});

test('multiline proposals recheck protection, native selection, document identity and revision at human acceptance', async t => {
  for (const change of ['protection', 'selection', 'document', 'revision', 'epoch']) {
    const { e, tools, setIdentity } = simple(t), before = e.state.doc;
    const proposal = await tools.call('so_preview_text', { search: heading, replacement: `${heading}\n正文` });
    if (change === 'protection') e.doc.protection.get = () => ({ editingRestriction: { enforced: true, formattingRestricted: false }, writeProtection: { enabled: false } });
    if (change === 'selection') e.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc, 4)));
    if (change === 'document') setIdentity({ documentId: 'report-B', revision: 1, epoch: 0 });
    if (change === 'revision') setIdentity({ documentId: 'report-A', revision: 2, epoch: 0 });
    if (change === 'epoch') setIdentity({ documentId: 'report-A', revision: 1, epoch: 2 });
    assert.throws(() => tools.accept(proposal.proposalId), /过期|保护/, change);
    assert.equal(e.state.doc, before, change);
    assert.equal(undoDepth(e.state), 0, change);
  }
});

test('multiline proposal acceptance and subsequent native typing have separate undo groups', async t => {
  const { e, tools } = simple(t), before = clean(e.state.doc);
  const proposal = await tools.call('so_preview_text', { search: heading, replacement: `${heading}\n正文` });
  tools.accept(proposal.proposalId);
  const accepted = clean(e.state.doc);
  e.commands.insertContent('X');
  assert.equal(undoDepth(e.state), 2);
  assert.equal(e.commands.undo(), true);
  assert.deepEqual(clean(e.state.doc), accepted);
  assert.equal(e.commands.undo(), true);
  assert.deepEqual(clean(e.state.doc), before);
});

test('agent exact text preflight rejects overlapping targets as ambiguous', async t => {
  const { e, tools } = simple(t, [p('aaa'), p('KEEP')]), before = e.state.doc;
  await assert.rejects(tools.call('so_preview_text', { search: 'aa', replacement: 'X' }), /唯一/);
  assert.equal(e.state.doc, before);
  assert.equal(undoDepth(e.state), 0);
});
