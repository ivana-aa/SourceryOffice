// 这里仅管理“请求能否执行”。实际 DOCX 修改交给适配器和 SuperDoc。
// revision 是当前内存文档的修订号，不等于磁盘文件的版本号。
export function createSession(adapter) {
  let revision = 0;
  let documentId = crypto.randomUUID();
  let pending = null;
  let busy = false;

  const status = () => ({ documentId, revision, busy, pending: pending?.id ?? null });
  const changed = () => { revision++; pending = null; };

  async function read() {
    return { ...status(), text: await adapter.readText() };
  }

  async function preview({ search, replacement }) {
    if (busy) throw new Error('另一个修改正在执行');
    pending = null;
    if (typeof search !== 'string' || !search.length) throw new Error('原文不能为空');
    if (typeof replacement !== 'string') throw new Error('替换内容必须是文字');
    if (search === replacement) throw new Error('新旧文字相同，无需修改');
    const baseRevision = revision;
    const text = await adapter.readText();
    if (baseRevision !== revision) throw new Error('文档已变化，请重新预览');
    const at = text.indexOf(search);
    if (at < 0) throw new Error('找不到指定原文');
    if (text.indexOf(search, at + 1) >= 0) throw new Error('匹配到多处内容；原文必须唯一，请扩大定位文字');
    pending = { id: crypto.randomUUID(), documentId, revision, search, replacement, before: text };
    return { ...pending, before: search, after: replacement };
  }

  async function commit(id) {
    if (busy) throw new Error('另一个修改正在执行');
    const p = pending;
    if (!p || p.id !== id || p.documentId !== documentId || p.revision !== revision) {
      throw new Error('预览已过期，请重新预览');
    }
    busy = true;
    try {
      const current = await adapter.readText();
      if (pending !== p || p.revision !== revision || current !== p.before) {
        pending = null;
        throw new Error('文档已变化，旧预览过期');
      }
      await adapter.replaceExact(p.search, p.replacement);
      // 内核事件也可能已更新 revision；此处保证没有事件时仍然失效旧请求。
      if (revision === p.revision) changed();
      pending = null;
      return { ok: true, ...status(), busy: false, search: p.search, replacement: p.replacement };
    } finally {
      busy = false;
    }
  }

  return {
    read, preview, commit, changed, status,
    reset() { documentId = crypto.randomUUID(); changed(); },
  };
}
