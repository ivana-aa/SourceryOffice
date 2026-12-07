const test = require('node:test');
const assert = require('node:assert/strict');
let api;
try { api = require('../desktop/codex-permissions.cjs'); } catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; }

test('restricted config removes shell, integrations and external working directories', () => {
  assert.ok(api, 'Codex permission policy is implemented');
  const config = api.restrictedConfig('D:\\runtime');
  assert.equal(config.default_permissions, 'sourceryoffice');
  assert.deepEqual(config.permissions.sourceryoffice.filesystem, { ':minimal': 'read', 'D:\\runtime': 'read' });
  for (const feature of ['shell_tool', 'apps', 'plugins', 'browser_use', 'computer_use', 'multi_agent', 'code_mode', 'hooks']) assert.equal(config.features[feature], false);
  assert.deepEqual(config.mcp_servers, {}); assert.equal(config.web_search, 'disabled');
});

test('server profile echo must match and never accepts read-only fallback', () => {
  assert.ok(api, 'Codex permission policy is implemented');
  const good = { activePermissionProfile: { id: 'sourceryoffice' }, approvalPolicy: 'never', sandbox: { type: 'readOnly', networkAccess: false } };
  assert.doesNotThrow(() => api.assertThreadPermissions(good));
  for (const bad of [{ ...good, activePermissionProfile: null }, { ...good, activePermissionProfile: { id: ':workspace' } }, { ...good, sandbox: { type: 'dangerFullAccess' } }, { ...good, approvalPolicy: 'on-request' }]) assert.throws(() => api.assertThreadPermissions(bad), /permission|权限/i);
});

test('offered tool audit rejects extra built-ins including shell and apply_patch', () => {
  assert.ok(api, 'Codex permission policy is implemented');
  const dynamic = { type: 'function', name: 'so_capability_probe', parameters: { type: 'object' } };
  assert.doesNotThrow(() => api.assertOfferedTools([dynamic], ['so_capability_probe']));
  for (const extra of [{ type: 'custom', name: 'apply_patch' }, { type: 'function', name: 'exec_command' }, { type: 'web_search' }, { type: 'function', name: 'mcp__server__read' }]) assert.throws(() => api.assertOfferedTools([dynamic, extra], ['so_capability_probe']), /tool|工具/i);
  assert.throws(() => api.assertOfferedTools([], ['so_capability_probe']), /tool|工具/i);
});

test('only bounded SO function declarations are accepted', () => {
  assert.ok(api, 'Codex permission policy is implemented');
  assert.deepEqual(api.normalizeTools([{ name: 'so_read_document', description: 'Read bounded data', inputSchema: { type: 'object', properties: {} } }]), [{ type: 'function', name: 'so_read_document', description: 'Read bounded data', inputSchema: { type: 'object', properties: {} } }]);
  for (const tools of [[{ name: 'exec_command', inputSchema: {} }], [{ name: 'so_x', inputSchema: {} }, { name: 'so_x', inputSchema: {} }], [{ type: 'namespace', name: 'so_x', tools: [] }]]) assert.throws(() => api.normalizeTools(tools), /tool|工具/i);
});

test('wire inventory reads namespaced additional_tools and refuses unchecked code-mode registries', () => {
  assert.equal(typeof api.inspectWireTools, 'function');
  const direct = { input: [{ type: 'additional_tools', tools: [{ type: 'namespace', name: 'functions', tools: [{ type: 'function', name: 'so_capability_probe' }] }] }] };
  assert.deepEqual(api.inspectWireTools(direct), { mode: 'direct', names: ['so_capability_probe'] });
  const wrapped = { input: [{ type: 'additional_tools', tools: [{ type: 'namespace', name: 'functions', tools: [{ type: 'custom', name: 'exec' }, { type: 'function', name: 'wait' }] }] }] };
  assert.deepEqual(api.inspectWireTools(wrapped), { mode: 'code-mode', names: ['exec', 'wait'] });
  assert.throws(() => api.inspectWireTools({ tools: [{ type: 'custom', name: 'apply_patch' }] }), /non-SO|tool/);
  assert.throws(() => api.assertNestedToolNames(['so_capability_probe', 'apply_patch']), /tool|权限/i);
  assert.doesNotThrow(() => api.assertNestedToolNames(['so_capability_probe']));
});

test('MCP audit permits only disabled records with empty tools and resources', () => {
  assert.equal(typeof api.assertMcpInventory, 'function');
  const disabled = { name: 'node_repl', runtimeStatus: 'disabled', tools: {}, resources: [], resourceTemplates: [] };
  assert.doesNotThrow(() => api.assertMcpInventory({ data: [disabled], nextCursor: null }));
  for (const data of [[{ ...disabled, runtimeStatus: 'ready' }], [{ ...disabled, tools: { js: {} } }], [{ ...disabled, resources: [{}] }], [{ ...disabled, resourceTemplates: [{}] }]]) assert.throws(() => api.assertMcpInventory({ data, nextCursor: null }), /MCP/);
});
