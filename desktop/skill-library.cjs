// Main-process local context only. Skill text and scripts never grant or execute tools.
const fs = require('node:fs/promises');
const path = require('node:path');
const { isUtf8 } = require('node:buffer');
const { createHash, randomUUID } = require('node:crypto');

const LIMITS = Object.freeze({ fileBytes: 262144, assetBytes: 8388608, importBytes: 20971520, resourceFiles: 256, resourceBytes: 2097152, skills: 2000, scanEntries: 20000, depth: 16, page: 100 });
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const ID = new RegExp(`^(codex:[0-9a-f]{64}|sourcery:${UUID})$`);
const TEXT_EXTENSIONS = new Set(['.md', '.markdown', '.txt', '.json', '.yaml', '.yml', '.toml', '.ini', '.cfg', '.csv', '.tsv', '.xml', '.html', '.css', '.js', '.cjs', '.mjs', '.ts', '.tsx', '.jsx', '.py', '.sh', '.ps1', '.bat', '.sql', '.tex', '.rst']);
const queues = new Map();
const error = (message, code = 'SKILL_INVALID') => Object.assign(new Error(message), { code });
const missing = cause => cause?.code === 'ENOENT' || cause?.code === 'ENOTDIR';
const digest = value => createHash('sha256').update(value).digest('hex');
const within = (root, target) => target === root || target.startsWith(root + path.sep);
const comparable = value => process.platform === 'win32' ? value.toLowerCase() : value;
const plain = value => value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;
function object(value, allowed) {
  if (!plain(value) || Object.keys(value).some(key => !allowed.includes(key))) throw error('Invalid skill options');
}
function text(value, max, label, empty = false) {
  if (typeof value !== 'string' || value.length > max || (!empty && !value.trim()) || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value)) throw error(`Invalid skill ${label}`);
  return value;
}
function identifier(id) {
  if (typeof id !== 'string' || !ID.test(id)) throw error('Invalid skill ID');
  return id;
}
function resourcePath(value) {
  if (typeof value !== 'string' || value.length > 1000 || !value || /[\\:\x00-\x1f]/.test(value) || path.posix.isAbsolute(value) || value.split('/').some(part => !part || part === '.' || part === '..' || /[. ]$/.test(part))) throw error('Invalid skill resource path');
  return value;
}
function textResource(name) { return TEXT_EXTENSIONS.has(path.extname(name).toLowerCase()) || /^(readme|license|makefile)$/i.test(path.basename(name)); }
async function directoryRoot(directory, create = false) {
  if (create) await fs.mkdir(directory, { recursive: true });
  const stat = await fs.lstat(directory);
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw error('Skill root path must be a real directory');
  return fs.realpath(directory);
}
// Check every component, including the root, both before and after reading.
async function confined(root, target) {
  if (!within(root, target)) throw error('Skill resource path escapes its root');
  const rootStat = await fs.lstat(root);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) throw error('Skill root path is a link or missing directory');
  let current = root;
  for (const part of path.relative(root, target).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    if ((await fs.lstat(current)).isSymbolicLink()) throw error('Skill resource path contains a symbolic link');
  }
  const real = await fs.realpath(target);
  if (!within(comparable(root), comparable(real))) throw error('Skill resource path escapes its root');
  return real;
}
async function readBytes(root, target, maxBytes) {
  await confined(root, target);
  const handle = await fs.open(target, 'r');
  try {
    const before = await handle.stat();
    if (!before.isFile() || before.size > maxBytes) throw error('Skill resource exceeds file size limit');
    const bytes = Buffer.alloc(Math.min(before.size + 1, maxBytes + 1));
    let length = 0;
    while (length < bytes.length) {
      const read = await handle.read(bytes, length, bytes.length - length, length);
      if (!read.bytesRead) break;
      length += read.bytesRead;
    }
    if (length > maxBytes || length !== before.size || (await handle.stat()).size !== before.size) throw error('Skill resource size limit exceeded or changed during read');
    await confined(root, target);
    const current = await fs.stat(target);
    if (current.ino !== before.ino || current.dev !== before.dev) throw error('Skill resource changed during read');
    return bytes.subarray(0, length);
  } finally { await handle.close(); }
}
async function readText(root, target) {
  const contents = await readBytes(root, target, LIMITS.fileBytes);
  if (!isUtf8(contents)) throw error('Invalid skill UTF-8 text encoding');
  const decoded = contents.toString('utf8').replace(/^\uFEFF/, '');
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(decoded)) throw error('Binary skill resource is not text');
  return decoded;
}
async function canonicalTarget(target) {
  try { return await fs.realpath(target); } catch (cause) {
    if (!missing(cause)) throw cause;
    const parent = path.dirname(target);
    if (parent === target) throw cause;
    return path.join(await canonicalTarget(parent), path.basename(target));
  }
}
function scalar(value) {
  if (value.startsWith('"') && value.endsWith('"')) { try { return JSON.parse(value); } catch { throw error('Invalid skill manifest text'); } }
  if (value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1).replaceAll("''", "'");
  return value.replace(/\s+#.*$/, '').trim();
}
function manifest(markdown, fallback) {
  const normalized = markdown.replace(/\r\n/g, '\n');
  const match = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(normalized);
  let name = fallback;
  let description = '';
  if (match) {
    const lines = match[1].split('\n');
    for (let i = 0; i < lines.length; i++) {
      const field = /^(name|description):\s*(.*)$/.exec(lines[i]);
      if (!field) continue;
      let value = field[2];
      if (/^[>|][-+]?\s*$/.test(value)) {
        const folded = value.startsWith('>');
        const block = [];
        while (i + 1 < lines.length && (/^\s/.test(lines[i + 1]) || !lines[i + 1])) block.push(lines[++i].trim());
        value = block.join(folded ? ' ' : '\n').trim();
      } else value = scalar(value);
      if (field[1] === 'name') name = value;
      else description = value;
    }
  }
  text(name, 160, 'name');
  text(description, 2000, 'description', true);
  return { name, description, body: match ? normalized.slice(match[0].length) : normalized };
}
function versionGroup(directory) {
  const parts = directory.split(path.sep);
  const index = parts.findIndex(part => /^\d+\.\d+\.\d+(?:[-+].*)?$/.test(part));
  if (index < 0 || !parts.slice(0, index).some(part => /^(cache|plugins)$/i.test(part))) return null;
  return { key: comparable([...parts.slice(0, index), ...parts.slice(index + 1)].join(path.sep)), version: parts[index] };
}
function compareVersion(a, b) {
  const aa = a.split(/[.+-]/); const bb = b.split(/[.+-]/);
  for (let i = 0; i < 3; i++) { const difference = Number(aa[i]) - Number(bb[i]); if (difference) return difference; }
  if (aa.length === 3 && bb.length !== 3) return 1;
  if (bb.length === 3 && aa.length !== 3) return -1;
  return a.localeCompare(b, 'en', { numeric: true });
}
function publicDescriptor(item) { const { _root, ...descriptor } = item; return descriptor; }

function createSkillLibrary({ codexRoots = [], managedRoot } = {}) {
  if (!Array.isArray(codexRoots) || codexRoots.some(root => typeof root !== 'string' || !path.isAbsolute(root)) || typeof managedRoot !== 'string' || !path.isAbsolute(managedRoot)) throw error('Skill roots must be absolute main-process paths');
  const managed = path.resolve(managedRoot);
  const roots = [...new Set(codexRoots.map(root => path.resolve(root)))];
  // A managed directory inside a Codex root would turn references into editable records.
  if (roots.some(root => within(comparable(root), comparable(managed)) || within(comparable(managed), comparable(root)))) throw error('Codex and managed skill roots must be separate');
  async function managedRootPath(create = false) {
    const resolved = comparable(await canonicalTarget(managed));
    for (const root of roots) {
      const codex = comparable(await canonicalTarget(root));
      if (within(codex, resolved) || within(resolved, codex)) throw error('Codex and managed skill roots must be separate');
    }
    return directoryRoot(managed, create);
  }
  function mutate(operation) {
    const key = comparable(managed);
    const next = (queues.get(key) || Promise.resolve()).catch(() => {}).then(operation);
    queues.set(key, next);
    return next.finally(() => { if (queues.get(key) === next) queues.delete(key); });
  }
  async function descriptor(root, directory, source) {
    await confined(root, directory);
    const content = await readText(root, path.join(directory, 'SKILL.md'));
    const info = manifest(content, path.basename(directory));
    let enabled = true;
    if (source === 'sourcery') {
      if (!new RegExp(`^${UUID}$`).test(path.basename(directory))) throw error('Invalid managed skill directory');
      const meta = JSON.parse(await readText(root, path.join(directory, '.sourcery-skill.json')));
      if (!plain(meta) || meta.version !== 1 || typeof meta.enabled !== 'boolean') throw error('Invalid managed skill metadata');
      enabled = meta.enabled;
    }
    return { id: source === 'codex' ? `codex:${digest(comparable(directory))}` : `sourcery:${path.basename(directory)}`, name: info.name, description: info.description, source, enabled, readOnly: source === 'codex', directory, _root: root };
  }
  async function catalog() {
    const found = new Map();
    let scanned = 0;
    async function walk(root, directory, source, depth = 0) {
      if (depth > LIMITS.depth || ++scanned > LIMITS.scanEntries) throw error('Skill discovery scan limit exceeded', 'SKILL_LIMIT');
      await confined(root, directory);
      let entries = await fs.readdir(directory, { withFileTypes: true });
      entries.sort((a, b) => a.name.localeCompare(b.name));
      if (entries.some(entry => entry.name === 'SKILL.md' && entry.isFile())) {
        try {
          const item = await descriptor(root, directory, source);
          found.set(item.id, item);
          if (found.size > LIMITS.skills) throw error('Skill catalog limit exceeded', 'SKILL_LIMIT');
        } catch (cause) { if (cause.code === 'SKILL_LIMIT') throw cause; }
        // Codex permits nested skills (for example workctl/workctl-operator).
        // A parent manifest is a catalog entry, not a discovery boundary.
        if (source === 'sourcery') return;
      }
      for (const entry of entries) {
        if (++scanned > LIMITS.scanEntries) throw error('Skill discovery scan limit exceeded', 'SKILL_LIMIT');
        if (entry.isSymbolicLink() || !entry.isDirectory() || entry.name === 'node_modules' || entry.name === '.git') continue;
        if (source === 'sourcery' && !new RegExp(`^${UUID}$`).test(entry.name)) continue;
        try { await walk(root, path.join(directory, entry.name), source, depth + 1); } catch (cause) { if (!missing(cause)) throw cause; }
      }
    }
    for (const configured of roots) {
      try { const root = await directoryRoot(configured); await walk(root, root, 'codex'); } catch (cause) { if (!missing(cause) && cause.code !== 'SKILL_INVALID') throw cause; }
    }
    try { const root = await managedRootPath(); await walk(root, root, 'sourcery'); } catch (cause) { if (!missing(cause)) throw cause; }
    const groups = new Map();
    for (const item of found.values()) {
      const group = item.source === 'codex' && versionGroup(item.directory);
      if (!group) continue;
      const current = groups.get(group.key);
      if (!current || compareVersion(group.version, current.version) > 0) groups.set(group.key, { version: group.version, id: item.id });
    }
    return [...found.values()].filter(item => { const group = item.source === 'codex' && versionGroup(item.directory); return !group || groups.get(group.key).id === item.id; }).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  }
  async function lookup(id) {
    identifier(id);
    const item = (await catalog()).find(entry => entry.id === id);
    if (!item) throw error('Skill not found or missing', 'SKILL_NOT_FOUND');
    await confined(item._root, item.directory);
    return item;
  }
  async function resources(item, strict = false) {
    const files = [];
    let bytes = 0; let textBytes = 0; let entriesSeen = 0;
    async function walk(directory, depth = 0) {
      if (depth > LIMITS.depth) throw error('Skill resource depth limit exceeded');
      await confined(item.directory, directory);
      const entries = await fs.readdir(directory, { withFileTypes: true });
      for (const entry of entries) {
        if (++entriesSeen > LIMITS.resourceFiles * 4) throw error('Skill resource scan limit exceeded');
        if (entry.name === '.sourcery-skill.json') continue;
        const target = path.join(directory, entry.name);
        if (entry.isSymbolicLink()) { if (strict) throw error('Imported skill resource path contains a link'); continue; }
        if (entry.isDirectory()) { await walk(target, depth + 1); continue; }
        if (!entry.isFile()) { if (strict) throw error('Imported skill contains a non-file resource'); continue; }
        const relative = path.relative(item.directory, target).split(path.sep).join('/');
        resourcePath(relative);
        try {
          await confined(item.directory, target);
          const stat = await fs.stat(target);
          if (stat.size > LIMITS.assetBytes) throw error('Skill resource file size limit exceeded', 'SKILL_LIMIT');
          bytes += stat.size;
          if (textResource(relative)) textBytes += stat.size;
          if (bytes > LIMITS.importBytes || textBytes > LIMITS.resourceBytes || files.length >= LIMITS.resourceFiles) throw error('Skill resource total size limit exceeded', 'SKILL_LIMIT');
          const value = strict ? (textResource(relative) ? await readText(item.directory, target) : await readBytes(item.directory, target, LIMITS.assetBytes)) : undefined;
          files.push({ resource: relative, contents: value });
        } catch (cause) { if (strict || cause.code === 'SKILL_LIMIT') throw cause; }
      }
    }
    await walk(item.directory);
    return files.sort((a, b) => a.resource < b.resource ? -1 : a.resource > b.resource ? 1 : 0);
  }
  async function list(options = {}) {
    object(options, ['source', 'query', 'cursor', 'limit']);
    const { source, query = '', cursor, limit = 50 } = options;
    if (source !== undefined && !['codex', 'sourcery'].includes(source)) throw error('Invalid skill source');
    text(query, 200, 'query', true);
    if (!Number.isInteger(limit) || limit < 1 || limit > LIMITS.page) throw error('Invalid skill page limit');
    let offset = 0;
    const signature = digest(`${source || ''}\n${query}`).slice(0, 16);
    if (cursor != null) {
      if (typeof cursor !== 'string' || !new RegExp(`^${signature}:\\d{1,5}$`).test(cursor)) throw error('Invalid skill cursor');
      offset = Number(cursor.split(':')[1]);
    }
    const needle = query.toLocaleLowerCase();
    const all = (await catalog()).filter(item => (!source || source === item.source) && `${item.name}\n${item.description}\n${item.directory}`.toLocaleLowerCase().includes(needle));
    const items = all.slice(offset, offset + limit).map(publicDescriptor);
    return { items, nextCursor: offset + limit < all.length ? `${signature}:${offset + limit}` : null };
  }
  async function read(options) {
    object(options, ['id', 'resource']);
    const resource = resourcePath(options.resource ?? 'SKILL.md');
    const item = await lookup(options.id);
    if (!textResource(resource)) throw error('Skill resource must be a supported text file');
    const value = await readText(item.directory, path.join(item.directory, ...resource.split('/')));
    return { id: item.id, name: item.name, source: item.source, resource, text: value, resources: (await resources(item)).map(file => file.resource) };
  }
  async function atomic(root, target, contents) {
    await confined(root, path.dirname(target));
    try { await confined(root, target); } catch (cause) { if (!missing(cause)) throw cause; }
    const temporary = path.join(path.dirname(target), `.skill-${randomUUID()}.tmp`);
    try { await fs.writeFile(temporary, contents, { flag: 'wx', mode: 0o600 }); await confined(root, temporary); await confined(root, path.dirname(target)); await fs.rename(temporary, target); }
    finally { await fs.rm(temporary, { force: true }); }
  }
  async function save(options) {
    object(options, ['id', 'name', 'description', 'content', 'enabled']);
    text(options.name, 160, 'name');
    if (/[\\/:\r\n]|^\.+$/.test(options.name) || options.name.includes('..')) throw error('Invalid skill name');
    text(options.content, LIMITS.fileBytes, 'content');
    if (options.description !== undefined) text(options.description, 2000, 'description', true);
    if (options.enabled !== undefined && typeof options.enabled !== 'boolean') throw error('Invalid skill enabled state');
    if (options.id !== undefined) { identifier(options.id); if (options.id.startsWith('codex:')) throw error('Codex skills are read-only'); }
    return mutate(async () => {
      const root = await managedRootPath(true);
      const prior = options.id ? await lookup(options.id) : null;
      if (!prior && (await catalog()).length >= LIMITS.skills) throw error('Skill catalog limit exceeded');
      const directory = prior?.directory || path.join(root, randomUUID());
      const parsed = manifest(options.content, options.name);
      const description = options.description ?? prior?.description ?? parsed.description;
      const content = `---\nname: ${JSON.stringify(options.name.trim())}\ndescription: ${JSON.stringify(description)}\n---\n\n${parsed.body.replace(/^\n+/, '')}`;
      if (Buffer.byteLength(content) > LIMITS.fileBytes) throw error('Skill content size limit exceeded');
      if (!prior) await fs.mkdir(directory);
      await confined(root, directory);
      try {
        await atomic(root, path.join(directory, 'SKILL.md'), content);
        await atomic(root, path.join(directory, '.sourcery-skill.json'), JSON.stringify({ version: 1, enabled: options.enabled ?? prior?.enabled ?? true }));
        return publicDescriptor(await descriptor(root, directory, 'sourcery'));
      } catch (cause) { if (!prior) await fs.rm(directory, { recursive: true, force: true }); throw cause; }
    });
  }
  async function remove(options) {
    object(options, ['id']); identifier(options.id);
    if (options.id.startsWith('codex:')) throw error('Codex skills are read-only');
    return mutate(async () => {
      let item;
      try { item = await lookup(options.id); } catch (cause) { if (cause.code === 'SKILL_NOT_FOUND') return false; throw cause; }
      await confined(item._root, item.directory);
      await fs.rm(item.directory, { recursive: true });
      return true;
    });
  }
  async function importDirectory(selected) {
    if (typeof selected !== 'string' || !path.isAbsolute(selected)) throw error('Skill import path must be supplied by the native chooser');
    return mutate(async () => {
      const source = await directoryRoot(path.resolve(selected));
      const contents = await readText(source, path.join(source, 'SKILL.md'));
      manifest(contents, path.basename(source));
      const files = await resources({ directory: source }, true);
      const root = await managedRootPath(true);
      if (within(comparable(source), comparable(root)) || within(comparable(root), comparable(source))) throw error('Skill import path overlaps managed root');
      if ((await catalog()).length >= LIMITS.skills) throw error('Skill catalog limit exceeded');
      const directory = path.join(root, randomUUID());
      await fs.mkdir(directory);
      try {
        for (const file of files) {
          const target = path.join(directory, ...file.resource.split('/'));
          await fs.mkdir(path.dirname(target), { recursive: true });
          await atomic(root, target, file.contents);
        }
        await atomic(root, path.join(directory, '.sourcery-skill.json'), JSON.stringify({ version: 1, enabled: true }));
        return publicDescriptor(await descriptor(root, directory, 'sourcery'));
      } catch (cause) { await confined(root, directory); await fs.rm(directory, { recursive: true, force: true }); throw cause; }
    });
  }
  return { list, read, save, remove, importDirectory };
}

module.exports = { createSkillLibrary, LIMITS };
