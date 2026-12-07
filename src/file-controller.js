// 文件操作协调器：不知道本机路径如何读写，只调用宿主授予的能力。
// 编辑器提供当前内存内容；磁盘服务提供写入回执，两者不能混为一谈。
export function createFileController({ host, editor, onState = () => {} }) {
  let state = { token: null, path: null, name: '', dirty: false, busy: false };
  const status = () => ({ ...state });
  const emit = () => onState(status());
  async function perform(action) {
    if (state.busy || editor.isBusy?.()) throw new Error('请等待当前操作执行完成');
    state.busy = true; emit();
    try { return await action(); }
    finally { state.busy = false; emit(); }
  }

  async function saveCurrent(saveAs = false) {
    if (!state.token) throw new Error('文档尚未准备好');
    if (!saveAs && state.path && !state.dirty) {
      await host.verify({ token: state.token });
      return true;
    }
    const revision = editor.revision();
    const bytes = await editor.export();
    if (editor.revision() !== revision) throw new Error('导出期间文档发生变化，请重新保存');
    const result = await host.save({ token: state.token, bytes, saveAs });
    if (result.canceled) return false;
    state = { ...state, token: result.token, name: result.name, path: result.path,
      dirty: editor.revision() !== revision };
    emit();
    return !state.dirty;
  }

  async function mayLeave(reason) {
    if (!state.dirty) return true;
    const choice = await host.askUnsaved({ name: state.name, reason });
    if (choice === 'discard') return true;
    if (choice === 'save') return await saveCurrent();
    return false;
  }

  return {
    status,
    adopt(identity) {
      if (!identity?.token || typeof identity.name !== 'string') throw new Error('文档身份无效');
      state = {...state,...identity,dirty:false};emit();
    },
    changed() { state.dirty = true; emit(); },
    open: () => perform(async () => {
      if (!await mayLeave('open')) return false;
      const selected = await host.chooseOpen();
      if (selected.canceled) return false;
      // load 的 activate 回调仅在新编辑器已成功就绪后调用。
      const active = await editor.load(selected.bytes, selected.name, () => host.activate(selected.ticket));
      state = { ...state, ...active, dirty: false }; emit();
      return true;
    }),
    sample: name => perform(async () => {
      if (!await mayLeave('sample')) return false;
      const active = await editor.sample(name, () => host.unsaved(name + '.docx'));
      state = { ...state, ...active, dirty: false }; emit();
      return true;
    }),
    save: (saveAs = false) => perform(() => saveCurrent(saveAs)),
    requestClose: () => perform(() => mayLeave('close')),
    close: () => perform(async () => {
      if (!await mayLeave('close')) return false;
      await host.closeWindow();
      return true;
    }),
  };
}
