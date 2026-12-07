import test from 'node:test';
import assert from 'node:assert/strict';
import { Editor, getStarterExtensions } from 'superdoc/super-editor';
import { Jr as toFlowBlocks } from '../node_modules/superdoc/dist/chunks/SuperConverter-CotMBjxb.es.js';

test('native flow retains the East Asian fallback before the generic family without changing model slots or PM spans', t => {
  const text = '中文 Latin 123', slots = { ascii: 'Times New Roman', hAnsi: 'Times New Roman', eastAsia: '黑体', cs: 'Times New Roman' };
  const e = new Editor({ isHeadless: true, extensions: getStarterExtensions(), loadFromSchema: true, telemetry: { enabled: false },
    content: { type: 'doc', content: [{ type: 'paragraph', attrs: { paragraphProperties: { runProperties: { fontFamily: slots } } },
      content: [{ type: 'run', attrs: { runProperties: { fontFamily: slots }, runPropertiesInlineKeys: ['fontFamily'] },
        content: [{ type: 'text', text, marks: [{ type: 'textStyle', attrs: { fontFamily: 'Times New Roman', eastAsiaFontFamily: '黑体' } }] }] }] }] } });
  t.after(() => e.destroy());
  const before = e.state.doc.toJSON(), converter = e.converter;
  const { blocks } = toFlowBlocks(before, { converterContext: { docx: converter.convertedXml,
    translatedLinkedStyles: converter.translatedLinkedStyles, translatedNumbering: converter.translatedNumbering } });
  const runs = blocks.filter(block => block.kind === 'paragraph').flatMap(block => block.runs);
  assert.equal(runs.map(run => run.text).join(''), text);
  assert.deepEqual(runs.map(({ pmStart, pmEnd }) => [pmStart, pmEnd]), [[2, 2 + text.length]]);
  assert.deepEqual(e.state.doc.toJSON(), before);
  assert.deepEqual(e.state.doc.firstChild.firstChild.attrs.runProperties.fontFamily, slots);
  assert.deepEqual(runs[0].fontFamily.split(',').map(part => part.trim()), ['Times New Roman', '黑体', 'serif']);
});
