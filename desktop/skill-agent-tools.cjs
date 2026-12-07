// Provider-independent, read-only model tools. Management remains in native settings.
const { createHash } = require('node:crypto');
const ID = /^(?:codex:[a-f0-9]{64}|sourcery:[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/;
const error = message => Object.assign(new Error(message), { code: 'SKILL_TOOL_INVALID' });
const plain = value => value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;
function options(value, allowed) {
  if (!plain(value) || Object.keys(value).some(key => !allowed.includes(key))) throw error('Invalid skill tool options');
}
function integer(value, minimum, maximum, label) {
  if (!Number.isInteger(value) || value < minimum || value > maximum) throw error(`Invalid skill ${label}`);
  return value;
}
function resourcePath(resource) {
  if (typeof resource !== 'string' || !resource || resource.length > 1000 || /[\\:\x00-\x1f]/.test(resource) || resource.startsWith('/') || resource.split('/').some(part => !part || part === '.' || part === '..' || /[. ]$/.test(part))) throw error('Invalid skill resource path');
  return resource;
}
function descriptor(item) {
  return { id: item.id, name: String(item.name).slice(0, 160), description: String(item.description ?? '').slice(0, 2000), source: item.source, directory: String(item.directory ?? '').slice(0, 4096) };
}

function createSkillAgentTools({ library } = {}) {
  if (typeof library?.list !== 'function' || typeof library?.read !== 'function') throw error('Invalid registered skill library');
  async function enabledCatalog({ source, query = '' } = {}) {
    const entries = [], cursors = new Set();
    let cursor;
    for (let page = 0; page < 20; page++) {
      const result = await library.list({ ...(source ? { source } : {}), query, limit: 100, ...(cursor ? { cursor } : {}) });
      if (!Array.isArray(result?.items) || result.items.length > 100) throw error('Invalid skill catalog page');
      entries.push(...result.items.filter(item => item?.enabled === true && ID.test(item.id) && ['codex', 'sourcery'].includes(item.source) && (!source || item.source === source)));
      if (result.nextCursor == null) return [...new Map(entries.map(item => [item.id, item])).values()];
      if (typeof result.nextCursor !== 'string' || result.nextCursor.length > 500 || cursors.has(result.nextCursor)) throw error('Invalid skill catalog cursor');
      cursors.add(result.nextCursor); cursor = result.nextCursor;
    }
    throw error('Skill catalog page limit exceeded');
  }
  async function findEnabled(id) {
    const item = (await enabledCatalog()).find(entry => entry.id === id);
    if (!item) throw error('Enabled skill not found or disabled');
    return item;
  }
  async function list(args) {
    options(args, ['source', 'query', 'cursor', 'limit']);
    const { source, query = '', cursor, limit = 20 } = args;
    if (source !== undefined && !['codex', 'sourcery'].includes(source)) throw error('Invalid skill source');
    if (typeof query !== 'string' || query.length > 200 || /[\x00-\x1f\x7f]/.test(query)) throw error('Invalid skill query');
    integer(limit, 1, 30, 'list limit');
    const signature = createHash('sha256').update(JSON.stringify([source ?? null, query])).digest('hex').slice(0, 24);
    let offset = 0;
    if (cursor != null) {
      if (typeof cursor !== 'string' || !new RegExp(`^skill-v1:${signature}:\\d{1,4}$`).test(cursor)) throw error('Invalid skill cursor');
      offset = integer(Number(cursor.split(':')[2]), 0, 2000, 'cursor offset');
    }
    // Materialize the bounded catalog before paginating enabled rows. Library
    // cursors count disabled records and therefore cannot be exposed unchanged.
    const all = await enabledCatalog({ source, query });
    const items = all.slice(offset, offset + limit).map(descriptor);
    return { items, nextCursor: offset + limit < all.length ? `skill-v1:${signature}:${offset + limit}` : null };
  }
  async function read(args) {
    options(args, ['id', 'resource', 'offset', 'limit']);
    if (typeof args.id !== 'string' || !ID.test(args.id)) throw error('Invalid skill ID');
    const resource = resourcePath(args.resource ?? 'SKILL.md');
    const offset = integer(args.offset ?? 0, 0, 262144, 'offset');
    const limit = integer(args.limit ?? 16000, 1, 24000, 'read limit');
    const item = await findEnabled(args.id);
    const result = await library.read({ id: item.id, resource });
    if (result?.id !== item.id || result.resource !== resource || typeof result.text !== 'string' || result.text.length > 262144) throw error('Invalid skill text response');
    // Enable state may change while disk reads are pending. Do not release a
    // result after the skill was disabled or removed during that operation.
    await findEnabled(item.id);
    const total = result.text.length;
    if (offset > total) throw error('Invalid skill offset beyond text length');
    const text = result.text.slice(offset, offset + limit);
    const resources = (Array.isArray(result.resources) ? result.resources : []).filter(value => { try { resourcePath(value); return true; } catch { return false; } }).slice(0, 128);
    return { id: item.id, name: descriptor(item).name, source: item.source, resource, text, offset, nextOffset: offset + text.length < total ? offset + text.length : null, total, resources };
  }
  return async function handleSkillTool(name, args = {}) {
    if (name === 'so_list_skills') return list(args);
    if (name === 'so_read_skill') return read(args);
    throw error(`Unknown skill tool: ${String(name).slice(0, 100)}`);
  };
}

module.exports = { createSkillAgentTools };
