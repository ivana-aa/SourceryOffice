// 主进程保管路径。页面只能交回会话 token，不能指定要覆盖哪个路径。
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { checkDocx, documentBytes, MAX_FILE } = require('./docx-check.cjs');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

async function snapshot(file, allowMissing = false) {
  try {
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('目标必须是普通文件，不能是目录或符号链接');
    if (stat.size > MAX_FILE) throw new Error('DOCX 超过 30 MiB');
    const bytes = await fs.readFile(file);
    return { bytes, sha256: hash(bytes) };
  } catch (error) {
    if (allowMissing && error.code === 'ENOENT') return null;
    throw error;
  }
}

async function writeExclusive(file, bytes) {
  const handle = await fs.open(file, 'wx');
  try { await handle.writeFile(bytes); await handle.sync(); }
  finally { await handle.close(); }
  if (hash(await fs.readFile(file)) !== hash(bytes)) throw new Error('写入后的字节校验失败');
}

function docxPath(value, append = false) {
  if (typeof value !== 'string' || !path.isAbsolute(value)) throw new Error('文件对话框没有返回有效绝对路径');
  if (append && path.extname(value) === '') value += '.docx';
  if (path.extname(value).toLowerCase() !== '.docx') throw new Error('本版本仅支持 .docx 文件');
  return path.resolve(value);
}
const samePath = (a, b) => a && b && (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);

function createFileService({ dialogs, backupDir }) {
  let active = null;
  let pending = null;
  let busy = false;
  const status = () => active ? { ...active } : { token: null, path: null, name: '', sha256: null };
  async function exclusive(action) {
    if (busy) throw new Error('另一个文件操作正在执行');
    busy = true;
    try { return await action(); } finally { busy = false; }
  }

  const chooseOpen = () => exclusive(async () => {
    pending = null;
    const chosen = await dialogs.open();
    if (!chosen) return { canceled: true };
    const file = docxPath(chosen);
    const source = await snapshot(file);
    await checkDocx(source.bytes);
    const ticket = randomUUID();
    pending = { ticket, path: file, name: path.basename(file), sha256: source.sha256 };
    return { canceled: false, ticket, name: pending.name, bytes: new Uint8Array(source.bytes) };
  });

  const activate = ticket => exclusive(async () => {
    if (!pending || pending.ticket !== ticket) throw new Error('打开请求无效或已过期');
    const source = await snapshot(pending.path);
    if (source.sha256 !== pending.sha256) throw new Error('文件在载入期间被其他程序修改，请重新打开');
    active = { token: randomUUID(), path: pending.path, name: pending.name, sha256: pending.sha256 };
    pending = null;
    return status();
  });

  const unsaved = name => exclusive(async () => {
    if (typeof name !== 'string' || name.length > 200 || name.includes('/') || name.includes('\\')) throw new Error('文档名称无效');
    active = { token: randomUUID(), path: null, name, sha256: null };
    pending = null;
    return status();
  });

  const verify = request => exclusive(async () => {
    if (!active?.path || request?.token !== active.token) throw new Error('文档会话已失效或没有路径授权');
    const current = await snapshot(active.path, true);
    if (current?.sha256 !== active.sha256) throw new Error('磁盘文件被其他程序修改或移除；请重新打开或另存');
    return { canceled: false, ...status(), unchanged: true };
  });

  const save = request => exclusive(async () => {
    if (!active || request?.token !== active.token || Object.hasOwn(request, 'path')) throw new Error('文档会话已失效或没有路径授权');
    const bytes = documentBytes(request.bytes);
    await checkDocx(bytes);
    let target = active.path;
    if (request.saveAs || !target) {
      const chosen = await dialogs.save({ defaultPath: active.path ?? active.name });
      if (!chosen) return { canceled: true };
      target = docxPath(chosen, true);
    }
    const old = await snapshot(target, true);
    if (samePath(target, active.path) && old?.sha256 !== active.sha256) throw new Error('磁盘文件被其他程序修改或移除；请另存为新文件');
    const nextHash = hash(bytes);
    let backupPath = null;
    if (old && old.sha256 !== nextHash) {
      await fs.mkdir(backupDir, { recursive: true });
      backupPath = path.join(backupDir, old.sha256 + '.docx');
      try { await writeExclusive(backupPath, old.bytes); }
      catch (error) {
        if (error.code !== 'EEXIST' || hash(await fs.readFile(backupPath)) !== old.sha256) throw error;
      }
    }
    if (!old || old.sha256 !== nextHash) {
      const temporary = path.join(path.dirname(target), `.${path.basename(target)}.${randomUUID()}.tmp`);
      try {
        await writeExclusive(temporary, bytes);
        const latest = await snapshot(target, true);
        if (latest?.sha256 !== old?.sha256) throw new Error('目标文件在保存期间发生变化，请重试或另存');
        if (old) await fs.rename(temporary, target);
        else { await fs.link(temporary, target); await fs.unlink(temporary); }
      } finally {
        // 仅清理本次以随机名称独占创建的临时文件。
        await fs.unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
      }
    }
    if (hash(await fs.readFile(target)) !== nextHash) throw new Error('保存后读回不一致，请保留当前窗口并另存副本');
    active = { ...active, path: target, name: path.basename(target), sha256: nextHash };
    return { canceled: false, ...status(), backupPath };
  });
  return { chooseOpen, activate, unsaved, verify, save, status };
}

module.exports = { createFileService };
