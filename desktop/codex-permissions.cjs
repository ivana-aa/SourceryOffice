'use strict';

const PROFILE_ID = 'sourceryoffice';
const DISABLED_FEATURES = ['shell_tool', 'unified_exec', 'apps', 'plugins', 'browser_use', 'browser_use_external', 'computer_use', 'multi_agent', 'multi_agent_v2', 'code_mode', 'hooks', 'image_generation', 'view_image', 'sleep_tool', 'tool_suggest', 'memories', 'shell_snapshot', 'request_permissions_tool', 'stable_environment_tools'];

function policyError(message) { return Object.assign(new Error(message), { code: 'CODEX_PERMISSION_BOUNDARY' }); }

function restrictedConfig(runtimeDir) {
  return {
    default_permissions: PROFILE_ID,
    permissions: { [PROFILE_ID]: { filesystem: { ':minimal': 'read', [runtimeDir]: 'read' } } },
    approval_policy: 'never',
    features: { ...Object.fromEntries(DISABLED_FEATURES.map(name => [name, false])), code_mode_host: true },
    mcp_servers: {}, plugins: {}, apps: { _default: { enabled: false } },
    agents: { enabled: false }, web_search: 'disabled',
    project_doc_max_bytes: 0,
  };
}

function assertThreadPermissions(result) {
  if (result?.activePermissionProfile?.id !== PROFILE_ID || result.approvalPolicy !== 'never' || result.sandbox?.type !== 'readOnly' || result.sandbox.networkAccess !== false) {
    throw policyError('Codex did not confirm the SourceryOffice permission profile; connection refused.');
  }
}

function assertOfferedTools(tools, allowedNames) {
  if (!Array.isArray(tools)) throw policyError('Codex tool capability audit returned no tool inventory.');
  const allowed = new Set(allowedNames); const seen = new Set();
  for (const tool of tools) {
    if (tool?.type !== 'function' || !allowed.has(tool.name) || seen.has(tool.name)) throw policyError(`Codex exposed a non-SO tool (${String(tool?.name || tool?.type || 'unknown').slice(0, 80)}); connection refused.`);
    seen.add(tool.name);
  }
  if (seen.size !== allowed.size) throw policyError('Codex dynamic tool capability was not confirmed; connection refused.');
}

function normalizeTools(tools = []) {
  if (!Array.isArray(tools) || tools.length > 32) throw policyError('SO tool limit exceeded.');
  const seen = new Set();
  return tools.map(tool => {
    if (!tool || (tool.type && tool.type !== 'function') || !/^so_[a-z][a-z0-9_]{0,62}$/.test(tool.name) || seen.has(tool.name)) throw policyError('Only unique SO function tools are allowed.');
    if (!tool.inputSchema || typeof tool.inputSchema !== 'object' || Array.isArray(tool.inputSchema) || tool.inputSchema.type !== 'object') throw policyError('SO tool input schema must be an object schema.');
    const result = { type: 'function', name: tool.name, description: String(tool.description || '').slice(0, 4000), inputSchema: tool.inputSchema };
    if (Buffer.byteLength(JSON.stringify(result)) > 65536) throw policyError('SO tool schema exceeds its byte limit.');
    seen.add(tool.name); return result;
  });
}

const PURE_HELPERS = new Set(['wait', 'request_user_input', 'request_user_input_async']);
function wireToolSpecs(body) {
  const specs = Array.isArray(body.tools) ? [...body.tools] : [];
  for (const item of body.input || []) if (item.type === 'additional_tools' && Array.isArray(item.tools)) specs.push(...item.tools);
  return specs.flatMap(spec => spec?.type === 'namespace' && spec.name === 'functions' && Array.isArray(spec.tools) ? spec.tools : [spec]);
}
function inspectWireTools(body) {
  const specs = wireToolSpecs(body);
  if (!specs.length) throw policyError('Codex exposed no inspectable tools.');
  const names = specs.map(spec => String(spec?.name || spec?.type || 'unknown'));
  const codeMode = specs.some(spec => spec?.type === 'custom' && spec.name === 'exec');
  if (!codeMode) { assertOfferedTools(specs, ['so_capability_probe']); return { mode: 'direct', names }; }
  for (const spec of specs) if (!(spec.type === 'custom' && spec.name === 'exec') && !(spec.type === 'function' && PURE_HELPERS.has(spec.name))) throw policyError(`Codex exposed a non-SO tool (${spec.name || spec.type}); connection refused.`);
  return { mode: 'code-mode', names };
}
function assertNestedToolNames(names, { mcpEmpty = false } = {}) {
  if (!Array.isArray(names) || !names.includes('so_capability_probe') || names.length > 40) throw policyError('Codex nested tool registry was not confirmed.');
  const safeMetadata = new Set(['clock__curr_time', 'create_goal', 'get_goal', 'update_goal']);
  const emptyMcpQueries = new Set(['list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource']);
  for (const name of names) if (name !== 'so_capability_probe' && !PURE_HELPERS.has(name) && !safeMetadata.has(name) && !(mcpEmpty && emptyMcpQueries.has(name))) throw policyError(`Codex exposed a non-SO nested tool (${String(name).slice(0, 80)}); connection refused.`);
}
function assertMcpInventory(inventory) {
  if (!Array.isArray(inventory?.data) || inventory.nextCursor || inventory.data.some(server => server.runtimeStatus !== 'disabled' || !server.tools || Object.keys(server.tools).length || !Array.isArray(server.resources) || server.resources.length || !Array.isArray(server.resourceTemplates) || server.resourceTemplates.length)) throw policyError('Codex thread still has available or unverified MCP capabilities; connection refused.');
}

// TOML inline values are emitted as separate argv entries, never interpreted by a shell.
function tomlValue(value) {
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return `[${value.map(tomlValue).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.entries(value).map(([key, item]) => `${JSON.stringify(key)}=${tomlValue(item)}`).join(',')}}`;
  throw new TypeError('Unsupported Codex config value.');
}

function configArgs(config) { return Object.entries(config).flatMap(([key, value]) => ['-c', `${key}=${tomlValue(value)}`]); }

module.exports = { PROFILE_ID, DISABLED_FEATURES, restrictedConfig, assertThreadPermissions, assertOfferedTools, normalizeTools, inspectWireTools, assertNestedToolNames, assertMcpInventory, configArgs, policyError };
