// Native path extraction and drop cancellation belong to the isolated preload.
// This adapter only reports its bounded result and wakes the existing open queue.
export function attachFileDrop({ host, notify = () => {}, onQueued = () => {} } = {}) {
  if (typeof host?.onFileDrop !== 'function') return { destroy() {} };
  const unsubscribe = host.onFileDrop(result => {
    if (result?.error) { notify(`无法打开拖入文档：${result.error}`, true); return; }
    if (!result) return;
    const messages = [];
    if (result.queued) messages.push(`已将 ${result.queued} 份 DOCX 加入打开队列`);
    if (result.skipped) messages.push(`已忽略 ${result.skipped} 个非 DOCX 文件`);
    if (result.unavailable) messages.push(`${result.unavailable} 份 DOCX 无法取得本机路径，请使用“打开 DOCX”`);
    if (result.notQueued) messages.push(`${result.notQueued} 份文档已在队列或队列已满`);
    if (result.overflow) messages.push(`${result.overflow} 份文档超过本次 16 份上限，请稍后再拖入`);
    if (messages.length) notify(messages.join('；'), Boolean(result.unavailable || result.overflow));
    if (result.pending) {
      try { Promise.resolve(onQueued(result)).catch(error => notify(`无法打开拖入文档：${error.message ?? error}`, true)); }
      catch (error) { notify(`无法打开拖入文档：${error.message ?? error}`, true); }
    }
  });
  return { destroy() { unsubscribe(); } };
}
