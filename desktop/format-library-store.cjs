const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const MAX_BYTES = 512 * 1024;
const MAX_ITEMS = 50;
const CONTROL_CHARS = /[\x00-\x1f\x7f]/;
const UNSAFE_FONT = /[\x00-\x1f\x7f;{}<>]/;
const SAFE_ID = /^[a-zA-Z0-9_-]{1,80}$/;
const HEX_COLOR = /^#[0-9A-Fa-f]{6}$/;
const ROLES = ['title', 'heading1', 'heading2', 'heading3', 'body'];
const REQUIRED_ROLES = ['body', 'heading1'];
const STYLE_KEYS = ['cjkFont', 'latinFont', 'fontSize', 'bold', 'italic', 'underline', 'alignment', 'lineSpacing', 'spaceBefore', 'spaceAfter', 'firstLineChars', 'color'];
const BOUNDS = { fontSize: [6, 96], lineSpacing: [0.5, 4], spaceBefore: [0, 144], spaceAfter: [0, 144], firstLineChars: [0, 10] };

const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value)
  && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

function validateStyle(raw) {
  if (!plain(raw) || Object.keys(raw).some(key => !STYLE_KEYS.includes(key))) {
    throw new Error('样式字段无效');
  }
  for (const key of ['cjkFont', 'latinFont']) {
    if (typeof raw[key] !== 'string' || !raw[key].trim() || raw[key].length > 100 || UNSAFE_FONT.test(raw[key])) {
      throw new Error(`字体字段 ${key} 无效`);
    }
  }
  for (const [key, [min, max]] of Object.entries(BOUNDS)) {
    if (typeof raw[key] !== 'number' || !Number.isFinite(raw[key]) || raw[key] < min || raw[key] > max) {
      throw new Error(`数值字段 ${key} 超出范围`);
    }
  }
  for (const key of ['bold', 'italic', 'underline']) {
    if (typeof raw[key] !== 'boolean') throw new Error(`布尔字段 ${key} 无效`);
  }
  if (!['left', 'center', 'right', 'justify'].includes(raw.alignment)) {
    throw new Error('对齐方式无效');
  }
  if (typeof raw.color !== 'string' || !HEX_COLOR.test(raw.color)) {
    throw new Error('颜色值无效');
  }
  return {
    cjkFont: raw.cjkFont.trim(),
    latinFont: raw.latinFont.trim(),
    fontSize: raw.fontSize,
    bold: raw.bold,
    italic: raw.italic,
    underline: raw.underline,
    alignment: raw.alignment,
    lineSpacing: raw.lineSpacing,
    spaceBefore: raw.spaceBefore,
    spaceAfter: raw.spaceAfter,
    firstLineChars: raw.firstLineChars,
    color: raw.color.toUpperCase(),
  };
}

function validateRecord(input) {
  if (!plain(input)) throw new Error('格式模板无效');
  const allowed = ['id', 'name', 'description', 'builtin', 'source', 'createdAt', 'updatedAt', 'styles'];
  if (Object.keys(input).some(key => !allowed.includes(key))) throw new Error('格式模板包含未知字段');
  if (input.builtin === true) throw new Error('内置格式不可覆写');
  const id = input.id ? String(input.id) : `custom-${randomUUID()}`;
  if (!SAFE_ID.test(id) || id.startsWith('builtin-')) throw new Error('自定义格式标识无效');
  if (typeof input.name !== 'string' || !input.name.trim() || input.name.trim().length > 60 || CONTROL_CHARS.test(input.name)) {
    throw new Error('格式名称须为 1～60 个有效字符');
  }
  const description = input.description ?? '';
  if (typeof description !== 'string' || description.length > 240 || CONTROL_CHARS.test(description)) {
    throw new Error('格式说明无效');
  }
  const source = typeof input.source === 'string' && !CONTROL_CHARS.test(input.source) ? input.source.trim().slice(0, 160) : 'custom';
  if (!plain(input.styles) || Object.keys(input.styles).some(role => !ROLES.includes(role))) {
    throw new Error('格式样式层级无效');
  }
  for (const role of REQUIRED_ROLES) {
    if (!Object.hasOwn(input.styles, role)) throw new Error(`格式缺少必需层级：${role}`);
  }
  const styles = {};
  for (const role of ROLES) {
    if (Object.hasOwn(input.styles, role) && input.styles[role] != null) {
      styles[role] = validateStyle(input.styles[role]);
    }
  }
  const now = Date.now();
  return {
    id,
    name: input.name.trim(),
    description: description.trim(),
    builtin: false,
    source,
    createdAt: Number.isSafeInteger(input.createdAt) && input.createdAt >= 0 ? input.createdAt : now,
    updatedAt: Number.isSafeInteger(input.updatedAt) && input.updatedAt >= 0 ? input.updatedAt : now,
    styles,
  };
}

function createFormatLibraryStore({ filePath } = {}) {
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath)) {
    throw new TypeError('格式库存储路径无效');
  }

  function loadAll() {
    try {
      const stat = fs.lstatSync(filePath);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_BYTES) return [];
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (!plain(parsed) || parsed.version !== 1 || !Array.isArray(parsed.custom)) return [];
      const items = [];
      const seen = new Set();
      for (const entry of parsed.custom.slice(0, MAX_ITEMS)) {
        try {
          const valid = validateRecord(entry);
          if (!seen.has(valid.id)) {
            seen.add(valid.id);
            items.push(valid);
          }
        } catch {
          // Ignore corrupted entry while keeping valid saved templates.
        }
      }
      return items;
    } catch {
      return [];
    }
  }

  function persistAll(items) {
    const dir = path.dirname(filePath);
    const tempPath = path.join(dir, `.format-library-${randomUUID()}.tmp`);
    try {
      fs.mkdirSync(dir, { recursive: true });
      try {
        const stat = fs.lstatSync(filePath);
        if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('invalid');
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      fs.writeFileSync(tempPath, JSON.stringify({ version: 1, custom: items }, null, 2), { flag: 'wx', mode: 0o600 });
      fs.renameSync(tempPath, filePath);
    } catch {
      throw new Error('格式库无法安全保存');
    } finally {
      try { fs.rmSync(tempPath, { force: true }); } catch { /* ignore */ }
    }
  }

  return {
    list() {
      return loadAll();
    },
    save(input) {
      const record = validateRecord(input);
      const existing = loadAll().filter(item => item.id !== record.id);
      if (existing.length >= MAX_ITEMS) {
        throw new Error(`最多保存 ${MAX_ITEMS} 套自定义格式`);
      }
      const next = [record, ...existing];
      persistAll(next);
      return record;
    },
    remove(input) {
      if (!plain(input) || Object.keys(input).some(key => key !== 'id') || typeof input.id !== 'string' || !SAFE_ID.test(input.id) || input.id.startsWith('builtin-')) {
        throw new Error('删除格式参数无效');
      }
      const existing = loadAll();
      const next = existing.filter(item => item.id !== input.id);
      persistAll(next);
      return { ok: true, removed: existing.length !== next.length };
    },
  };
}

module.exports = { createFormatLibraryStore, validateRecord };
