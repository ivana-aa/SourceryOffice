const path = require('node:path');

// Called only by the main process's trusted IPC handler. The isolated preload
// creates this payload from a real user drop; no renderer method accepts paths.
function createFileDropReceiver({ queue, notify = () => {} }) {
  return value => {
    if (!value || Array.isArray(value) || !Array.isArray(value.paths) || value.paths.length > 16) throw new Error('拖入文档参数无效，每次最多 16 份 DOCX');
    const counts = {};
    for (const key of ['skipped', 'unavailable', 'overflow']) {
      const count = value[key] ?? 0;
      if (!Number.isSafeInteger(count) || count < 0 || count > 1000000) throw new Error('拖入文档计数参数无效');
      counts[key] = count;
    }
    const files = [], seen = new Set();
    for (const file of value.paths) {
      if (typeof file !== 'string' || !path.isAbsolute(file) || /[\u0000-\u001f]/.test(file) || path.extname(file).toLowerCase() !== '.docx') throw new Error('拖入路径必须是本机 DOCX 文件的绝对路径');
      const resolved = path.resolve(file), key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
      if (!seen.has(key)) { seen.add(key); files.push(resolved); }
    }
    const before = queue.size;
    queue.add(files);
    const pending = queue.size, queued = pending - before;
    if (pending) notify();
    return { queued, pending, ...counts, notQueued: value.paths.length - queued };
  };
}

module.exports = { createFileDropReceiver };
