import test from 'node:test';
import assert from 'node:assert/strict';
import { Editor, getStarterExtensions } from 'superdoc/super-editor';
import { Jr as toFlowBlocks } from '../node_modules/superdoc/dist/chunks/SuperConverter-CotMBjxb.es.js';
import typography from '../scripts/superdoc-east-asian-layout.cjs';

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

test('theme East Asian script selection honors the run language before the document theme language', () => {
  const docx = {
    'word/theme/theme1.xml': { elements: [{ name: 'a:theme', elements: [{
      name: 'a:themeElements', elements: [{ name: 'a:fontScheme', elements: [{ name: 'a:minorFont', elements: [
        { name: 'a:ea', attributes: { typeface: '' } },
        { name: 'a:font', attributes: { script: 'Hans', typeface: 'SimSun' } },
        { name: 'a:font', attributes: { script: 'Hant', typeface: 'PMingLiU' } },
      ] }] }],
    }] }] },
    'word/settings.xml': { elements: [{ name: 'w:settings', elements: [
      { name: 'w:themeFontLang', attributes: { 'w:eastAsia': 'zh-CN' } },
    ] }] },
  };
  const slots = { ascii: 'Calibri', eastAsia: 'Explicit Face', eastAsiaTheme: 'minorEastAsia' };
  assert.equal(typography.displayedEastAsianFont(slots, undefined, docx), 'SimSun');
  assert.equal(typography.displayedEastAsianFont(slots, 'zh-Hant-TW', docx), 'PMingLiU');
  assert.equal(typography.displayedEastAsianFont(slots, 'ko-KR', docx), 'Explicit Face');
  assert.equal(typography.displayedEastAsianFont({ eastAsia: 'Explicit Face' }, 'zh-TW', docx), 'Explicit Face');
});

test('East Asian space projection changes neither logical characters nor positions across styled runs', () => {
  const first = { text: '甲 ', pmStart: 3, pmEnd: 5, fontFamily: 'Calibri', officeLabEastAsianFont: 'SimSun' };
  const second = { text: 'A B 乙', pmStart: 7, pmEnd: 12, fontFamily: 'Calibri', officeLabEastAsianFont: 'SimSun', bold: true };
  const actual = typography.projectEastAsianSpaces([first, second]);
  assert.deepEqual(actual.map(({ text, fontFamily, pmStart, pmEnd, bold }) => [text, fontFamily, pmStart, pmEnd, bold]), [
    ['甲', 'Calibri', 3, 4, undefined], [' ', 'SimSun', 4, 5, undefined],
    ['A B', 'Calibri', 7, 10, true], [' ', 'SimSun', 10, 11, true], ['乙', 'Calibri', 11, 12, true],
  ]);
  assert.deepEqual([first.text, second.text], ['甲 ', 'A B 乙']);
});

test('mixed-script punctuation compression is opt-in and leaves logical text intact', () => {
  const source = [{ text: 'A甲，乙。', fontSize: 16, fontFamily: 'SimSun', pmStart: 4, pmEnd: 9 }];
  const projected = typography.projectEastAsianSpaces(source, { compressPunctuation: true });
  assert.deepEqual(projected.map(run => [run.text, run.pmStart, run.pmEnd, run.officeLabPunctuationCompression]), [
    ['A甲', 4, 6, undefined], ['，', 6, 7, 1.92], ['乙。', 7, 9, undefined],
  ]);
  assert.deepEqual(typography.projectEastAsianSpaces(source), source);
});
