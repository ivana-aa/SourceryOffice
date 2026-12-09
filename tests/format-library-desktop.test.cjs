const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createFormatLibraryStore } = require('../desktop/format-library-store.cjs');
const { createFormatLibraryAi } = require('../desktop/format-library-ai.cjs');

function validRecord(name = '自定义学术模板') {
  return {
    name,
    description: '桌面持久化测试',
    source: 'instruction',
    styles: {
      heading1: {
        cjkFont: 'SimHei', latinFont: 'Arial', fontSize: 16, bold: true, italic: false, underline: false,
        alignment: 'center', lineSpacing: 1.5, spaceBefore: 12, spaceAfter: 6, firstLineChars: 0, color: '#000000',
      },
      body: {
        cjkFont: 'SimSun', latinFont: 'Times New Roman', fontSize: 12, bold: false, italic: false, underline: false,
        alignment: 'justify', lineSpacing: 1.5, spaceBefore: 0, spaceAfter: 0, firstLineChars: 2, color: '#000000',
      },
    },
  };
}

test('desktop format library store persists custom templates atomically and preserves newest-first order', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'so-fl-store-'));
  try {
    const filePath = path.join(dir, 'format-library.json');
    const store = createFormatLibraryStore({ filePath });
    assert.deepEqual(store.list(), []);

    const first = store.save(validRecord('模板一'));
    const second = store.save(validRecord('模板二'));
    assert.deepEqual(store.list().map(i => i.name), ['模板二', '模板一']);

    // Reopen simulates restart
    const reloaded = createFormatLibraryStore({ filePath });
    assert.deepEqual(reloaded.list().map(i => i.id), [second.id, first.id]);

    assert.throws(() => reloaded.save({ ...validRecord('伪造内置'), id: 'builtin-gov-gbt9704' }), /内置|标识/);
    assert.throws(() => reloaded.remove({ id: 'builtin-gov-gbt9704' }), /无效/);

    const removed = reloaded.remove({ id: first.id });
    assert.equal(removed.removed, true);
    assert.deepEqual(reloaded.list().map(i => i.id), [second.id]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('desktop format library AI validates inputs, handles unconfigured models, and returns raw model JSON', async () => {
  let calledPayload = null;
  const ai = createFormatLibraryAi({
    getDocumentAgent: () => ({ settings: () => ({ provider: 'http' }) }),
    formatModel: {
      async getSettings() { return { model: 'mock-model', endpoint: 'http://127.0.0.1:9999/v1', hasKey: false }; },
      async requestChat(input) {
        calledPayload = input;
        return { choices: [{ message: { content: JSON.stringify(validRecord('AI生成模板')) } }] };
      },
    },
  });

  await assert.rejects(() => ai.generate({ mode: 'instruction', instruction: '   ' }), /指令/);
  await assert.rejects(() => ai.generate({ mode: 'document', documentSummary: { samples: [] } }), /文档为空/);

  const res = await ai.generate({ mode: 'instruction', instruction: '正文宋体小四，一级标题黑体三号' });
  assert.equal(res.provider, 'http');
  assert.equal(res.model, 'mock-model');
  assert.ok(calledPayload.messages[1].content.includes('正文宋体小四'));
  assert.equal(JSON.parse(res.rawText).name, 'AI生成模板');

  const unconfiguredAi = createFormatLibraryAi({
    getDocumentAgent: () => ({ settings: () => ({ provider: 'http' }) }),
    formatModel: { async getSettings() { return { model: '' }; }, async requestChat() {} },
  });
  await assert.rejects(() => unconfiguredAi.generate({ mode: 'instruction', instruction: '正文仿宋' }), /配置 API 模型/);
});
