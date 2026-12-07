// Main-process local context only. A Markdown record never grants tool permission.
const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const { isUtf8 } = require('node:buffer');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');

const LIMITS = Object.freeze({ entries: 256, content: 16000, title: 160, styleId: 80, contextId: 1200, recordBytes: 65536, indexBytes: 524288 });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HASH = /^[0-9a-f]{64}$/;
const SCOPES = ['user', 'project', 'session'];
const KINDS = ['preference', 'standard', 'personal'];
const queues = new Map();
const plain = value => value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;
const digest = value => createHash('sha256').update(value).digest('hex');
function decode(bytes) {
  if (!isUtf8(bytes)) throw invalid('Invalid memory UTF-8 encoding');
  return bytes.toString('utf8');
}

function invalid(message, code = 'MEMORY_INVALID') { return Object.assign(new Error(message), { code }); }
function keys(value, allowed, label) {
  if (!plain(value) || Object.keys(value).some(key => !allowed.includes(key))) throw invalid(`Invalid memory ${label}`);
}
function text(value, max, label, { empty = false, multiline = false } = {}) {
  if (typeof value !== 'string' || value.length > max || (!empty && !value.trim()) || (multiline ? /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/ : /[\x00-\x1f\x7f]/).test(value)) throw invalid(`Invalid memory ${label}`);
  return value;
}
function identifier(value) {
  if (typeof value !== 'string' || !UUID.test(value)) throw invalid('Invalid memory ID');
  return value;
}
function captureContext(context) {
  keys(context, ['projectId', 'sessionId', 'documentId'], 'context');
  return Object.fromEntries(['projectId', 'sessionId', 'documentId'].map(key => {
    const value = context[key];
    return [key, value == null || value === '' ? null : digest(text(value, LIMITS.contextId, 'context identifier'))];
  }));
}
function ownerFor(context, scope, kind) {
  const owner = {};
  if (scope === 'project' || scope === 'session') {
    if (scope === 'project' && !context.projectId) throw invalid('Project scope requires a project context');
    owner.projectId = context.projectId;
  }
  if (scope === 'session') {
    if (!context.sessionId) throw invalid('Session scope requires a session context');
    owner.sessionId = context.sessionId;
  }
  if (kind === 'standard') {
    if (!context.documentId) throw invalid('Document standards require a document context');
    owner.documentId = context.documentId;
  }
  return owner;
}
function applies(record, context) {
  const owner = record.owner;
  return (record.scope === 'user' || owner.projectId === context.projectId) &&
    (record.scope !== 'session' || owner.sessionId === context.sessionId) &&
    (record.kind !== 'standard' || owner.documentId === context.documentId);
}

function formatObservation(format) {
  if (!plain(format) || !Object.keys(format).length) throw invalid('Invalid memory format observation');
  if (format.kind === 'fields') {
    const rows = format.intent?.rows ?? format.rows;
    if (!Array.isArray(rows) || rows.length < 1 || rows.length > 16) throw invalid('Invalid memory field rows');
    return { kind: 'fields', rows: rows.map(row => {
      if (!plain(row) || !Array.isArray(row.fields) || row.fields.length < 1 || row.fields.length > 4) throw invalid('Invalid memory fields');
      let lastEnd = 0;
      return { fields: row.fields.map(field => {
        if (!plain(field) || !Number.isInteger(field.startTwips) || !Number.isInteger(field.endTwips) || field.startTwips < lastEnd || field.endTwips <= field.startTwips || field.endTwips > 24000 || !['left', 'distribute'].includes(field.labelAlignment)) throw invalid('Invalid memory field positions');
        lastEnd = field.endTwips;
        // Filled values, text, editor nodes and model commands are deliberately absent.
        return { label: text(field.label, 120, 'field label'), startTwips: field.startTwips, endTwips: field.endTwips, labelAlignment: field.labelAlignment };
      }) };
    }) };
  }
  const bounds = { fontSize: [6, 96], lineSpacing: [0.5, 4], spaceBefore: [0, 144], spaceAfter: [0, 144] };
  const result = {};
  for (const [key, value] of Object.entries(format)) {
    if (key === 'fontFamily') {
      const family = text(value, 100, 'font family').trim();
      if (/[;{}<>]/.test(family)) throw invalid('Invalid memory font family');
      result[key] = family;
    } else if (Object.hasOwn(bounds, key)) {
      const [min, max] = bounds[key];
      if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) throw invalid(`Memory format ${key} is out of bounds`);
      result[key] = value;
    } else if (key === 'alignment') {
      if (!['left', 'center', 'right', 'justify'].includes(value)) throw invalid('Invalid memory alignment');
      result[key] = value;
    } else if (['bold', 'italic', 'underline'].includes(key) && typeof value === 'boolean') result[key] = value;
    else throw invalid(`Unsupported memory format field: ${key}`);
  }
  return result;
}
function captureEntry(entry) {
  keys(entry, ['id', 'scope', 'kind', 'title', 'content', 'enabled', 'format', 'styleId', 'createdAt', 'updatedAt'], 'entry');
  if (!SCOPES.includes(entry.scope) || !KINDS.includes(entry.kind)) throw invalid('Invalid memory scope or kind');
  if (entry.kind === 'personal' && (entry.scope !== 'user' || entry.format !== undefined || entry.styleId !== undefined)) throw invalid('Personal information requires global user scope and text only');
  if (entry.enabled !== undefined && typeof entry.enabled !== 'boolean') throw invalid('Invalid memory enabled flag');
  const result = {
    ...(entry.id === undefined ? {} : { id: identifier(entry.id) }), scope: entry.scope, kind: entry.kind,
    title: text(entry.title, LIMITS.title, 'title').trim(), content: text(entry.content, LIMITS.content, 'content', { empty: entry.format !== undefined, multiline: true }),
    enabled: entry.enabled ?? true,
  };
  if (entry.format !== undefined) result.format = formatObservation(entry.format);
  if (entry.styleId !== undefined) result.styleId = text(entry.styleId, LIMITS.styleId, 'style ID', { empty: true });
  return result;
}
function parseRecord(bytes, id) {
  const sections = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(decode(bytes));
  if (!sections) throw invalid('Invalid memory Markdown record');
  let metadata;
  try { metadata = JSON.parse(sections[1]); } catch { throw invalid('Invalid memory record metadata'); }
  keys(metadata, ['version', 'id', 'scope', 'kind', 'title', 'enabled', 'owner', 'createdAt', 'updatedAt', 'format', 'styleId'], 'record metadata');
  if (metadata.version !== 1 || metadata.id !== id || !Number.isSafeInteger(metadata.createdAt) || !Number.isSafeInteger(metadata.updatedAt) || metadata.createdAt < 0 || metadata.updatedAt < metadata.createdAt) throw invalid('Invalid memory record identity or timestamps');
  const { version, owner, ...entry } = metadata;
  const value = captureEntry({ ...entry, content: sections[2] });
  const ownerKeys = [...(value.scope === 'user' ? [] : ['projectId']), ...(value.scope === 'session' ? ['sessionId'] : []), ...(value.kind === 'standard' ? ['documentId'] : [])];
  keys(owner, ownerKeys, 'record owner');
  if (Object.keys(owner).length !== ownerKeys.length || ownerKeys.some(key => !(value.scope === 'session' && key === 'projectId' && owner[key] === null) && (typeof owner[key] !== 'string' || !HASH.test(owner[key])))) throw invalid('Invalid memory record owner');
  return { ...value, owner: { ...owner }, createdAt: metadata.createdAt, updatedAt: metadata.updatedAt };
}
function serializeRecord(record) {
  const { content, ...metadata } = record;
  const bytes = Buffer.from(`---\n${JSON.stringify({ version: 1, ...metadata }, null, 2)}\n---\n${content}`, 'utf8');
  if (bytes.length > LIMITS.recordBytes) throw invalid('Memory record exceeds byte limit');
  return bytes;
}
function visible(record) { const { owner, ...entry } = record; return structuredClone(entry); }

async function statOrMissing(file) {
  try { return await fs.lstat(file); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
function safeFile(stat) {
  if (stat.isSymbolicLink()) throw invalid('Refusing symbolic link in memory store', 'MEMORY_UNSAFE');
  if (!stat.isFile() || stat.nlink !== 1) throw invalid('Memory target must be an ordinary unlinked file', 'MEMORY_UNSAFE');
}
async function boundedRead(file, limit) {
  const stat = await statOrMissing(file);
  if (!stat) return null;
  safeFile(stat);
  if (stat.size > limit) throw invalid('Memory file exceeds byte limit');
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  let failure;
  try {
    const current = await handle.stat();
    const latest = await fs.lstat(file);
    safeFile(latest);
    if (current.ino !== latest.ino || current.dev !== latest.dev) throw invalid('Memory file changed during read');
    const buffer = Buffer.alloc(limit + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length > limit) throw invalid('Memory file exceeds byte limit');
    return buffer.subarray(0, length);
  } catch (error) { failure = error; throw error; }
  finally { try { await handle.close(); } catch (error) { if (!failure) throw error; } }
}
async function ensureDirectory(root) {
  const parsed = path.parse(root);
  let current = parsed.root;
  for (const segment of root.slice(parsed.root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, segment);
    let stat = await statOrMissing(current);
    if (!stat) {
      try { await fs.mkdir(current); } catch (error) { if (error.code !== 'EEXIST') throw error; }
      stat = await fs.lstat(current);
    }
    if (stat.isSymbolicLink()) throw invalid('Refusing symbolic link memory directory', 'MEMORY_UNSAFE');
    if (!stat.isDirectory()) throw invalid('Memory root must be a directory', 'MEMORY_UNSAFE');
  }
}
async function atomicWrite(root, file, bytes, expected, limit) {
  if (bytes.length > limit) throw invalid('Memory write exceeds byte limit');
  const temporary = path.join(root, `.${randomUUID()}.tmp`);
  let created = false;
  let failure;
  try {
    const handle = await fs.open(temporary, 'wx', 0o600);
    created = true;
    let writeFailure;
    try { await handle.writeFile(bytes); await handle.sync(); }
    catch (error) { writeFailure = error; throw error; }
    finally { try { await handle.close(); } catch (error) { if (!writeFailure) throw error; } }
    await ensureDirectory(root);
    const latest = await boundedRead(file, limit);
    if ((latest === null) !== (expected === null) || (latest && !latest.equals(expected))) throw invalid('Memory file changed externally; reload before saving', 'MEMORY_CONFLICT');
    await fs.rename(temporary, file);
    created = false;
  } catch (error) { failure = error; throw error; }
  finally {
    if (created) {
      try { await fs.unlink(temporary); } catch (error) { if (!failure && error.code !== 'ENOENT') throw error; }
    }
  }
}

/** Fixed main-process root; renderer-supplied IDs are never interpreted as paths. */
function createMemoryStore({ root }) {
  if (typeof root !== 'string' || !path.isAbsolute(root)) throw invalid('Memory root must be an absolute main-process path');
  root = path.resolve(root);
  const queueKey = process.platform === 'win32' ? root.toLowerCase() : root;
  const indexFile = path.join(root, 'index.json');
  const recordFile = id => path.join(root, `${identifier(id)}.md`);
  function exclusive(action) {
    const work = (queues.get(queueKey) ?? Promise.resolve()).then(action);
    const tail = work.catch(() => {});
    queues.set(queueKey, tail);
    void tail.then(() => { if (queues.get(queueKey) === tail) queues.delete(queueKey); });
    return work;
  }
  async function load() {
    await ensureDirectory(root);
    const indexBytes = await boundedRead(indexFile, LIMITS.indexBytes);
    let ids = [];
    if (indexBytes) {
      let index;
      const json = decode(indexBytes).replace(/^\uFEFF/, '');
      try { index = JSON.parse(json); } catch { throw invalid('Invalid memory index JSON'); }
      keys(index, ['version', 'ids'], 'index');
      if (index.version !== 1 || !Array.isArray(index.ids) || index.ids.length > LIMITS.entries || new Set(index.ids).size !== index.ids.length) throw invalid('Invalid memory index or entry limit');
      ids = index.ids.map(identifier);
    }
    const records = [];
    for (const id of ids) {
      const bytes = await boundedRead(recordFile(id), LIMITS.recordBytes);
      // Physical deletion is also respected; the next index mutation prunes stale IDs.
      if (bytes !== null) records.push({ record: parseRecord(bytes, id), bytes });
    }
    return { indexBytes, records };
  }
  const indexData = ids => Buffer.from(JSON.stringify({ version: 1, ids }, null, 2) + '\n');
  const writeIndex = (ids, expected) => atomicWrite(root, indexFile, indexData(ids), expected, LIMITS.indexBytes);
  async function erase(state, selected) {
    if (!selected.length) return { removed: 0 };
    const ids = new Set(selected.map(item => item.record.id));
    // Validate every target before changing the index; never enumerate/delete unrelated files.
    for (const item of selected) {
      const latest = await boundedRead(recordFile(item.record.id), LIMITS.recordBytes);
      if (!latest?.equals(item.bytes)) throw invalid('Memory file changed externally; reload before deleting', 'MEMORY_CONFLICT');
    }
    const nextIndex = indexData(state.records.filter(item => !ids.has(item.record.id)).map(item => item.record.id));
    await atomicWrite(root, indexFile, nextIndex, state.indexBytes, LIMITS.indexBytes);
    const deleted = [];
    try {
      for (const item of selected) {
        await fs.unlink(recordFile(item.record.id));
        deleted.push(item);
      }
    } catch (error) {
      // Ordinary delete failures restore visible memory. A second I/O failure may
      // prevent recovery; retain the actual first error, with recovery as its cause.
      try {
        for (const item of deleted) await atomicWrite(root, recordFile(item.record.id), item.bytes, null, LIMITS.recordBytes);
        await atomicWrite(root, indexFile, state.indexBytes, nextIndex, LIMITS.indexBytes);
      } catch (recoveryError) { if (error.cause === undefined) error.cause = recoveryError; }
      throw error;
    }
    return { removed: selected.length };
  }
  return {
    async list(context) {
      const owner = captureContext(context);
      return exclusive(async () => (await load()).records.filter(item => applies(item.record, owner)).map(item => visible(item.record)));
    },
    async save({ context, entry }) {
      const captured = captureContext(context), value = captureEntry(entry), owner = ownerFor(captured, value.scope, value.kind);
      return exclusive(async () => {
        const state = await load();
        const previous = value.id ? state.records.find(item => item.record.id === value.id) : null;
        if (value.id && (!previous || !applies(previous.record, captured))) throw invalid('Memory entry owner or context does not match');
        if (!previous && state.records.length >= LIMITS.entries) throw invalid('Memory entry limit reached');
        const now = Date.now();
        const record = { ...value, id: value.id ?? randomUUID(), owner, createdAt: previous?.record.createdAt ?? now, updatedAt: Math.max(previous?.record.updatedAt ?? 0, now) };
        const file = recordFile(record.id), bytes = serializeRecord(record);
        await atomicWrite(root, file, bytes, previous?.bytes ?? null, LIMITS.recordBytes);
        if (!previous) {
          try { await writeIndex([...state.records.map(item => item.record.id), record.id], state.indexBytes); }
          catch (error) {
            // Preserve the original index error even if cleanup itself also fails.
            try { await fs.unlink(file); } catch { /* This file alone was created by this request. */ }
            throw error;
          }
        }
        return visible(record);
      });
    },
    async remove({ context, id }) {
      const captured = captureContext(context), entryId = identifier(id);
      return exclusive(async () => {
        const state = await load();
        const selected = state.records.filter(item => item.record.id === entryId && applies(item.record, captured));
        return (await erase(state, selected)).removed > 0;
      });
    },
    async clear({ context, scope, kind }) {
      const captured = captureContext(context);
      if (!SCOPES.includes(scope) || (kind !== undefined && !KINDS.includes(kind))) throw invalid('Invalid memory scope or kind');
      return exclusive(async () => {
        const state = await load();
        return erase(state, state.records.filter(item => item.record.scope === scope && (kind === undefined || item.record.kind === kind) && applies(item.record, captured)));
      });
    },
  };
}
module.exports = { createMemoryStore, MEMORY_LIMITS: LIMITS };
