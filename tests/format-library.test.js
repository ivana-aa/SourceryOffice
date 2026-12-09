import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import {
  BUILTIN_FORMAT_TEMPLATES,
  resolveFontFallback,
  validateFormatTemplate,
  parseAiFormatResponse,
  createFormatLibraryStore,
} from '../src/format-library.js';
import { classifyParagraphRoles } from '../src/format-library-apply.js';
import { attachFormatLibraryUi, REPLACED_TOOLBAR_ITEMS } from '../src/format-library-ui.js';

function sampleTemplate(name = '我的项目规范') {
  return {
    name,
    description: '测试自定义中文排版模板',
    styles: {
      title: {
        cjkFont: 'SimHei', latinFont: 'Arial', fontSize: 18, bold: true, italic: false, underline: false,
        alignment: 'center', lineSpacing: 1.5, spaceBefore: 12, spaceAfter: 12, firstLineChars: 0, color: '#000000',
      },
      heading1: {
        cjkFont: 'SimHei', latinFont: 'Arial', fontSize: 15, bold: true, italic: false, underline: false,
        alignment: 'left', lineSpacing: 1.5, spaceBefore: 10, spaceAfter: 6, firstLineChars: 0, color: '#1A1A1A',
      },
      body: {
        cjkFont: 'SimSun', latinFont: 'Times New Roman', fontSize: 12, bold: false, italic: false, underline: false,
        alignment: 'justify', lineSpacing: 1.5, spaceBefore: 0, spaceAfter: 0, firstLineChars: 2, color: '#000000',
      },
    },
  };
}

test('three built-in Chinese format templates are valid, complete and cite public standards', () => {
  assert.equal(BUILTIN_FORMAT_TEMPLATES.length, 3);
  for (const item of BUILTIN_FORMAT_TEMPLATES) {
    assert.equal(item.builtin, true);
    assert.ok(item.source.length > 10);
    assert.ok(item.styles.body);
    assert.ok(item.styles.heading1);
    assert.ok(item.styles.heading2);
    assert.ok(item.styles.heading3);
    const { template } = validateFormatTemplate(item, { allowBuiltin: true });
    assert.equal(template.id, item.id);
  }
});

test('font fallback maps specialty Chinese and Latin fonts to Windows-renderable families and rejects unsafe input', () => {
  assert.deepEqual(resolveFontFallback('仿宋_GB2312', 'cjk'), { family: 'FangSong', fallbackFrom: '仿宋_GB2312' });
  assert.deepEqual(resolveFontFallback('楷体_GB2312', 'cjk'), { family: 'KaiTi', fallbackFrom: '楷体_GB2312' });
  assert.deepEqual(resolveFontFallback('方正小标宋简体', 'cjk'), { family: 'SimSun', fallbackFrom: '方正小标宋简体' });
  assert.deepEqual(resolveFontFallback('PingFang SC', 'cjk'), { family: 'Microsoft YaHei', fallbackFrom: 'PingFang SC' });
  assert.deepEqual(resolveFontFallback('Helvetica', 'latin'), { family: 'Arial', fallbackFrom: 'Helvetica' });
  assert.throws(() => resolveFontFallback('SimSun;color:red', 'cjk'), /非法字符/);
  assert.throws(() => resolveFontFallback('', 'cjk'), /无效/);
});

test('parseAiFormatResponse enforces strict schema, applies font fallbacks and blocks invalid/empty output', () => {
  const validJson = JSON.stringify({
    name: '院系公文规范',
    description: '公文测试',
    styles: {
      heading1: {
        cjkFont: '黑体', latinFont: 'Times New Roman', fontSize: '三号', bold: false, italic: false, underline: false,
        alignment: 'left', lineSpacing: 1.75, spaceBefore: 6, spaceAfter: 0, firstLineChars: 2, color: '#000000',
      },
      body: {
        cjkFont: '仿宋_GB2312', latinFont: 'Helvetica', fontSize: '三号', bold: false, italic: false, underline: false,
        alignment: 'justify', lineSpacing: 1.75, spaceBefore: 0, spaceAfter: 0, firstLineChars: 2, color: '#000000',
      },
    },
  });
  const parsed = parseAiFormatResponse('```json\n' + validJson + '\n```');
  assert.equal(parsed.template.styles.body.cjkFont, 'FangSong');
  assert.equal(parsed.template.styles.body.latinFont, 'Arial');
  assert.equal(parsed.template.styles.body.fontSize, 16);
  assert.ok(parsed.fallbacks.some(note => note.includes('仿宋_GB2312')));

  assert.throws(() => parseAiFormatResponse(''), /未返回/);
  assert.throws(() => parseAiFormatResponse('{broken'), /合法 JSON/);
  assert.throws(() => parseAiFormatResponse(JSON.stringify({ error: '无法提取有效格式要求' })), /无法提取/);
  assert.throws(() => parseAiFormatResponse(JSON.stringify({ name: '缺正文', styles: { heading1: sampleTemplate().styles.heading1 } })), /正文/);
  assert.throws(() => parseAiFormatResponse(JSON.stringify({
    name: '非法字段',
    styles: {
      heading1: sampleTemplate().styles.heading1,
      body: { ...sampleTemplate().styles.body, evilScript: true },
    },
  })), /不支持的格式字段/);
  assert.throws(() => parseAiFormatResponse(JSON.stringify({
    name: '字号越界',
    styles: {
      heading1: sampleTemplate().styles.heading1,
      body: { ...sampleTemplate().styles.body, fontSize: 500 },
    },
  })), /字号必须在/);
});

test('format library store lists custom templates before built-in ones and persists across reloads', async () => {
  const backing = new Map();
  const storage = {
    getItem: key => backing.get(key) ?? null,
    setItem: (key, value) => backing.set(key, value),
  };
  const store1 = createFormatLibraryStore({ storage });
  assert.equal(store1.list().length, 3);
  assert.equal(store1.list()[0].builtin, true);

  const savedA = await store1.save(sampleTemplate('自定义格式 A'));
  const savedB = await store1.save(sampleTemplate('自定义格式 B'));
  const ordered = store1.list();
  assert.equal(ordered.length, 5);
  assert.equal(ordered[0].id, savedB.id);
  assert.equal(ordered[1].id, savedA.id);
  assert.equal(ordered[2].builtin, true);

  // Fresh store simulates app restart
  const store2 = createFormatLibraryStore({ storage });
  const reloaded = store2.list();
  assert.deepEqual(reloaded.map(item => item.name).slice(0, 2), ['自定义格式 B', '自定义格式 A']);
  assert.equal(reloaded[2].builtin, true);

  await assert.rejects(() => store2.remove('builtin-gov-gbt9704'), /不可删除/);
  await store2.remove(savedA.id);
  assert.equal(store2.list().length, 4);
});

test('classifyParagraphRoles identifies Chinese document title, heading levels and body paragraphs', () => {
  const items = [
    { id: 'p-1', text: '关于开展年度质量检查的通知', styleId: '', ancestorTableIds: [], format: { fontSize: 22, alignment: 'center', bold: true } },
    { id: 'p-2', text: '一、总体要求', styleId: '', ancestorTableIds: [], format: { fontSize: 16, alignment: 'left', bold: false } },
    { id: 'p-3', text: '（一）工作原则', styleId: '', ancestorTableIds: [], format: { fontSize: 16, alignment: 'left', bold: true } },
    { id: 'p-4', text: '1. 坚持标准统一', styleId: '', ancestorTableIds: [], format: { fontSize: 16, alignment: 'left', bold: true } },
    { id: 'p-5', text: '各部门应严格按照既定时间节点推进落实各项检查工作，确保数据真实准确。', styleId: '', ancestorTableIds: [], format: { fontSize: 12, alignment: 'justify', bold: false } },
  ];
  const map = classifyParagraphRoles(items);
  assert.equal(map.get('p-1'), 'title');
  assert.equal(map.get('p-2'), 'heading1');
  assert.equal(map.get('p-3'), 'heading2');
  assert.equal(map.get('p-4'), 'heading3');
  assert.equal(map.get('p-5'), 'body');
});

test('format library UI replaces the 3 legacy items, blocks empty instructions, and requires preview confirmation before modifying document', async () => {
  const dom = new JSDOM(`<!doctype html><html><body>
    <div id="toolbar-area">
      <div id="toolbar-doc1">
        <div class="sd-toolbar-item-ctn"><button data-item="btn-lineHeight"></button></div>
        <div class="sd-toolbar-separator"></div>
        <div class="sd-toolbar-item-ctn"><button data-item="btn-search"></button></div>
      </div>
      <div id="so-interface-theme-slot"></div>
    </div>
  </body></html>`, { url: 'http://localhost/' });
  const { document } = dom.window;

  let editorDispatchCount = 0;
  const fakeNativeToolbar = {
    toolbarItems: [
      { name: { value: 'lineHeight' } },
      { name: { value: 'linkedStyles' } },
      { name: { value: 'copyFormat' } },
      { name: { value: 'clearFormatting' } },
      { name: { value: 'search' } },
    ],
    overflowItems: [
      { name: { value: 'linkedStyles' } },
      { name: { value: 'copyFormat' } },
      { name: { value: 'clearFormatting' } },
    ],
    updateToolbarState() {},
  };

  const generatedPayload = JSON.stringify(sampleTemplate('指令生成的汇报格式'));
  const host = {
    async generateFormatTemplate(req) {
      assert.equal(req.mode, 'instruction');
      return { rawText: generatedPayload };
    },
  };

  const ui = attachFormatLibraryUi({
    document,
    toolbar: document.getElementById('toolbar-area'),
    getEditor: () => ({ dispatch: () => { editorDispatchCount++; } }),
    getToolbar: () => fakeNativeToolbar,
    host,
    storage: dom.window.localStorage,
  });

  ui.setEditor({ dispatch: () => { editorDispatchCount++; } });
  // Replaced items must be pruned from both toolbarItems and overflowItems
  assert.deepEqual(fakeNativeToolbar.toolbarItems.map(i => i.name.value), ['lineHeight', 'search']);
  assert.deepEqual(fakeNativeToolbar.overflowItems.map(i => i.name.value), []);
  assert.deepEqual(REPLACED_TOOLBAR_ITEMS, ['linkedStyles', 'copyFormat', 'clearFormatting']);

  // Trigger button sits right inside the active toolbar
  const trigger = document.getElementById('so-format-library-trigger');
  assert.ok(trigger);
  assert.equal(trigger.closest('#toolbar-doc1')?.id, 'toolbar-doc1');

  // Open popover and click Create -> Paste instruction
  trigger.click();
  document.getElementById('so-format-library-create-btn').click();
  document.getElementById('so-fl-path-instruction').click();

  // Submitting empty instruction shows validation error
  document.getElementById('so-fl-instruction-submit').click();
  assert.match(document.getElementById('so-format-library-error').textContent, /指令/);

  // Enter valid instruction and generate preview
  const input = document.getElementById('so-fl-instruction-input');
  input.value = '正文宋体小四1.5倍行距，一级标题黑体小三加粗';
  input.dispatchEvent(new dom.window.Event('input'));
  document.getElementById('so-fl-instruction-submit').click();
  await new Promise(resolve => setTimeout(resolve, 20));

  // Preview is visible AND document was NOT modified before confirmation
  assert.ok(document.getElementById('so-format-library-preview'));
  assert.equal(editorDispatchCount, 0);

  // Confirm "仅保存到格式库" saves template without modifying document
  document.getElementById('so-format-preview-save').click();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(editorDispatchCount, 0);
  const cards = [...document.querySelectorAll('.so-fl-card')];
  assert.equal(cards[0].dataset.templateKind, 'custom');
  assert.equal(cards[0].querySelector('.so-fl-card-name').textContent, '指令生成的汇报格式');
  assert.equal(cards[1].dataset.templateKind, 'builtin');

  ui.destroy();
});
