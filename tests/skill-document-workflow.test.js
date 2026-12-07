import test from 'node:test';
import assert from 'node:assert/strict';
import { Editor, getStarterExtensions } from 'superdoc/super-editor';
import { undoDepth } from '@tiptap/pm/history';
import { createDocumentTools } from '../src/agent-document-tools.js';

const p = text => ({ type: 'paragraph', content: text ? [{ type: 'run', content: [{ type: 'text', text }] }] : [] });
const cell = content => ({ type: 'tableCell', content });
const table = rows => ({ type: 'table', content: rows.map(content => ({ type: 'tableRow', content: content.map(cell) })) });
const clean = node => JSON.parse(JSON.stringify(node.toJSON(), (key, value) => key === 'sdBlockRev' ? undefined : value));
function fixture(t, body) {
  const editor = new Editor({ isHeadless: true, extensions: getStarterExtensions(), loadFromSchema: true, telemetry: { enabled: false }, content: { type: 'doc', content: [p('COVER KEEP'), table([[body]])] } });
  t.after(() => editor.destroy());
  const proposals = [];
  const tools = createDocumentTools({ getEditor: () => editor, getIdentity: () => ({ documentId: 'report', revision: 0, epoch: 0 }), onProposal: value => proposals.push(value) });
  return { editor, tools, proposals };
}

test('model can paginate real paragraphs within a large outer document table instead of rereading a truncated root block', async t => {
  const paragraphs = Array.from({ length: 62 }, (_, i) => p(`段落${i}：` + '文'.repeat(100)));
  const { editor, tools } = fixture(t, paragraphs), before = editor.state.doc;
  const first = await tools.call('so_read_document', { view: 'paragraphs', start: 0, count: 30 });
  assert.equal(first.items.length, 30);
  assert.equal(first.total, 63);
  assert.equal(first.nextStart, 30);
  assert.ok(first.items.some(item => item.text.includes('段落28')));
  const last = await tools.call('so_read_document', { view: 'paragraphs', start: 60, count: 30 });
  assert.ok(last.items.some(item => item.text.includes('段落61')));
  assert.equal(last.nextStart, null);
  const found = await tools.call('so_read_document', { view: 'paragraphs', find: '段落61', count: 1 });
  assert.equal(found.items[0].id, last.items.at(-1).id);
  assert.equal(editor.state.doc, before);
  const legacy = await tools.call('so_read_document', { count: 2 });
  assert.equal(legacy.blocks.length, 2, 'existing field/read clients keep the root-block contract');
});

test('skill proposal combines inserted body and explicit batch formatting without changing cover, native tables or unselected text', async t => {
  const heading = '二、实验原理', keep = '三、实验仪器与编程环境';
  const { editor, tools, proposals } = fixture(t, [p(heading), p(''), p(keep)]);
  const source = clean(editor.state.doc), sourceRef = editor.state.doc;
  const items = (await tools.call('so_read_document', { view: 'paragraphs', count: 30 })).items;
  const headingId = items.find(item => item.text === heading).id;
  const bodyFormat = { cjkFont: '宋体', latinFont: 'Times New Roman', fontSize: 12, alignment: 'justify', lineSpacing: 1.5, firstLineChars: 2, spaceBefore: 0, spaceAfter: 0 };
  const result = await tools.call('so_preview_document', { summary: '补充实验原理并应用技能中的正文与标题格式',
    replacements: [{ search: heading, replacement: `${heading}\n中文 English 实验原理。\n第二段。`, bodyFormat }],
    groups: [{ ids: [headingId], format: { cjkFont: '黑体', latinFont: 'Times New Roman', fontSize: 18, bold: true } }],
  });
  assert.equal(result.kind, 'document');
  assert.equal(result.requiresUserAcceptance, true);
  assert.equal(editor.state.doc, sourceRef, 'skill preparation cannot change the document');
  assert.equal(undoDepth(editor.state), 0);
  assert.ok(proposals.at(-1).after.length > 0);
  await assert.rejects(tools.call('so_apply_document', { proposalId: result.proposalId }), /未开放/);
  const receipt = tools.accept(result.proposalId);
  assert.equal(receipt.kind, 'document'); assert.equal(receipt.changed, true);
  assert.deepEqual(clean(editor.state.doc.firstChild), source.content[0]);
  const outerCell = editor.state.doc.child(1).firstChild.firstChild;
  assert.deepEqual(Array.from({ length: outerCell.childCount }, (_, i) => outerCell.child(i).textContent), [heading, '中文 English 实验原理。', '第二段。', '', keep]);
  const inserted = outerCell.child(1), props = inserted.attrs.paragraphProperties;
  assert.equal(props.justification, 'both'); assert.equal(Number(props.spacing.line), 360);
  assert.equal(Number(props.indent.firstLineChars), 200);
  assert.equal(undoDepth(editor.state), 1);
  assert.equal(editor.commands.undo(), true); assert.deepEqual(clean(editor.state.doc), source);
  assert.throws(() => tools.accept(result.proposalId), /过期/);
});

test('local skill preview retains the entire inserted text instead of silently clipping the proposed body', async t => {
  const heading='实验原理',tail='完整预览末尾标记',body='正文内容。'.repeat(1200)+tail;
  const {editor,tools,proposals}=fixture(t,[p(heading),p('KEEP')]),before=editor.state.doc;
  const result=await tools.call('so_preview_document',{summary:'完整预览',replacements:[{search:heading,replacement:heading+'\n'+body,bodyFormat:{fontSize:12}}]});
  assert.ok(proposals.at(-1).after.includes(tail),'the actual GUI preview must contain the end of the proposed replacement');
  assert.equal(editor.state.doc,before);
  assert.equal(result.requiresUserAcceptance,true);
});

test('a failed replacement plan cannot leave a prior partial text preview acceptable', async t => {
  const {editor,tools,proposals}=fixture(t,[p('TOKEN'),p('KEEP')]),before=editor.state.doc;
  const old=await tools.call('so_preview_text',{search:'TOKEN',replacement:'PARTIAL'});
  await tools.call('so_read_document',{view:'paragraphs'});
  assert.equal(proposals.at(-1).id,old.proposalId,'read-only inspection may retain a valid preview');
  await assert.rejects(tools.call('so_preview_document',{summary:'失效的完整技能计划',groups:[{ids:['p-99999'],format:{fontSize:12}}]}));
  assert.equal(proposals.at(-1),null);
  assert.throws(()=>tools.accept(old.proposalId),/过期/);
  assert.equal(editor.state.doc,before);
});
