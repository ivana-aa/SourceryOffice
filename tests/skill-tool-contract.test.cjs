const test = require('node:test'), assert = require('node:assert/strict');
const { DOCUMENT_TOOLS, createSoAgentHost } = require('../desktop/so-agent-host.cjs');
const { createHttpAgent } = require('../desktop/http-agent.cjs');
const plan = { summary: '依技能整理正文', groups: [{ ids: ['p-20'], format: { cjkFont: '宋体', latinFont: 'Times New Roman', firstLineChars: 2, fontSize: 12, color: '#000000', alignment: 'left' } }], tables: [{ id: 't-70', borders: 'three-line', headerRows: 1, format: { fontSize: 10.5, alignment: 'center', firstLineChars: 0, color: '#000000' }, verticalAlignment: 'center', headerBold: true, repeatHeader: true }], replacements: [{ search: '标题', replacement: '标题\n新增正文', bodyFormat: { color: '#000000', fontSize: 12 } }] };
function assertCombinedColorContract(schema) {
  for (const format of [schema.properties.groups.items.properties.format, schema.properties.tables.items.properties.format, schema.properties.replacements.items.properties.bodyFormat]) {
    assert.equal(format.properties.color?.type, 'string');
    const pattern = new RegExp(format.properties.color.pattern);
    assert.equal(pattern.test('#000000'), true); assert.equal(pattern.test('#aAbBcC'), true);
    for (const invalid of ['red', '000000', '#000', '#00000000']) assert.equal(pattern.test(invalid), false);
  }
}
const toolResponse = (name, args) => ({ choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: [{ id: 'plan', type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }] });
const answer = { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '已准备格式预览' } }] };

test('Codex host exposes deep read and native document plan with skill execution guidance', async t => {
  let host, request;
  host = createSoAgentHost({ runtimeDir: 'unused', sendTool: value => { request = value; queueMicrotask(() => host.replyTool({ requestId: value.requestId, runId: value.runId, result: { proposalId: 'prepared', requiresUserAcceptance: true } })); }, agentFactory: () => ({
    async run(options) {
      assert.ok(options.tools.find(tool => tool.name === 'so_preview_document'));
      assertCombinedColorContract(options.tools.find(tool => tool.name === 'so_preview_document').inputSchema);
      const read = options.tools.find(tool => tool.name === 'so_read_document').inputSchema;
      assert.ok(read.properties.view.enum.includes('paragraphs'));
      assert.match(options.instructions, /so_preview_document/);
      assert.match(options.instructions, /bodyFormat/);
      return { text: JSON.stringify(await options.onToolCall({ name: 'so_preview_document', arguments: plan })) };
    }, close() {},
  }) });
  t.after(() => host.close());
  assert.match((await host.run({ runId: 'skill-plan', documentId: 'report', kind: 'chat', input: '调用技能' })).text, /requiresUserAcceptance/);
  assert.equal(request.name, 'so_preview_document'); assert.deepEqual(request.arguments, plan);
});

test('compatible API uses the same bounded batch plan schema and never receives a commit tool', async t => {
  let calls = 0, dispatched;
  const agent = createHttpAgent({ formatModel: { getSettings: async () => ({ model: 'fixture' }), requestChat: async request => {
    assert.ok(request.tools.some(tool => tool.function.name === 'so_preview_document'));
    assertCombinedColorContract(request.tools.find(tool => tool.function.name === 'so_preview_document').function.parameters);
    assert.equal(request.tools.some(tool => /so_apply|so_commit/.test(tool.function.name)), false);
    return ++calls === 1 ? toolResponse('so_preview_document', plan) : answer;
  } } });
  t.after(() => agent.close());
  const reply = await agent.run({ threadKey: 'skill-api', input: '规范报告', tools: DOCUMENT_TOOLS, onToolCall: async request => { dispatched = request.arguments; return { proposalId: 'prepared', requiresUserAcceptance: true }; } });
  assert.deepEqual(dispatched, plan); assert.equal(reply.text, '已准备格式预览');
});
