const path = require('node:path');
const { createFileService } = require('./file-service.cjs');
const canonical = value => {
  if (!value) return null;
  const normalized = path.resolve(path.extname(value) ? value : value + '.docx');
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
};

// Each document keeps the existing tested file service. The router only owns
// ticket/token lifetime and cross-tab path collisions; it grants no new paths.
function createWorkspaceFiles({ dialogs, backupDir }) {
  const entries = new Map();
  let pending = null, busy = false;
  const exclusive = async action => {
    if (busy) throw new Error('另一个文件操作正在执行');
    busy = true; try { return await action(); } finally { busy = false; }
  };
  const lookup = request => {
    const entry = entries.get(request?.token);
    if (!entry) throw new Error('文档会话已失效');
    return entry;
  };
  const sameOpen = (file, owner) => [...entries.values()].find(entry => entry !== owner && canonical(entry.service.status().path) === canonical(file));
  const create = (open=()=>dialogs.open()) => {
    const entry = {};
    entry.service = createFileService({ backupDir, dialogs: {
      open,
      save: async context => {
        const selected = await dialogs.save(context);
        if (selected && sameOpen(selected, entry)) throw new Error('目标文件已在另一标签中打开，请切换该标签或选择其他路径');
        return selected;
      },
    } });
    return entry;
  };
  return {
    // Only main-process native launch events call this. No renderer API accepts a path.
    openPath: file => exclusive(async () => {
      pending=null;
      const entry=create(async()=>file),result=await entry.service.chooseOpen();
      if(!result.canceled)pending={entry,ticket:result.ticket};return result;
    }),
    chooseOpen: () => exclusive(async () => {
      pending = null;
      const entry = create(), result = await entry.service.chooseOpen();
      if (!result.canceled) pending = { entry, ticket: result.ticket };
      return result;
    }),
    activate: ticket => exclusive(async () => {
      if (!pending || pending.ticket !== ticket) throw new Error('打开请求无效或已过期');
      const {entry} = pending;pending = null;
      const identity = await entry.service.activate(ticket), existing = sameOpen(identity.path, entry);
      if (existing) return {...existing.service.status(),existing:true};
      if (entries.size >= 16) throw new Error('当前已打开16份文档，请先关闭不需要的标签');
      entries.set(identity.token, entry);return identity;
    }),
    unsaved: name => exclusive(async () => {
      if (entries.size >= 16) throw new Error('当前已打开16份文档，请先关闭不需要的标签');
      const entry = create(), identity = await entry.service.unsaved(name);entries.set(identity.token,entry);return identity;
    }),
    save: request => exclusive(() => lookup(request).service.save(request)),
    verify: request => exclusive(() => lookup(request).service.verify(request)),
    release: request => exclusive(async () => {lookup(request);entries.delete(request.token);return {ok:true};}),
  };
}
module.exports={createWorkspaceFiles};
