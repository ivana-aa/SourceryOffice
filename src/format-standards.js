const KEY = 'officelab.format-standards.v1';
const EXAMPLE = { id: 'general-example', name: '通用规范示例', instructions: '正文使用宋体、12磅、1.5倍行距、两端对齐；标题使用黑体、16磅、加粗、居中、段前12磅、段后6磅。根据当前段落的内容判断正文或标题。只建议必要的格式变化，符合规范时不要建议，不改动文字。' };
const valid = value => value && typeof value.id === 'string' && /^[a-zA-Z0-9-]{1,80}$/.test(value.id)
  && typeof value.name === 'string' && value.name.trim() && value.name.length <= 60
  && typeof value.instructions === 'string' && value.instructions.trim() && value.instructions.length <= 6000;
export function createStandardStore(storage) {
  let data = { standards: [{ ...EXAMPLE }], selectedId: null };
  try {
    const saved = JSON.parse(storage.getItem(KEY) ?? 'null');
    if (saved?.version === 1 && Array.isArray(saved.standards) && saved.standards.length <= 20 && saved.standards.every(valid)
        && new Set(saved.standards.map(s => s.id)).size === saved.standards.length) {
      data = { standards: saved.standards, selectedId: saved.standards.some(s => s.id === saved.selectedId) ? saved.selectedId : null };
    }
  } catch { /* Invalid local data does not become a selected document policy. */ }
  function persist(next) { storage.setItem(KEY, JSON.stringify({ version: 1, ...next })); data = next; }
  return {
    list: () => structuredClone(data.standards),
    selected: () => structuredClone(data.standards.find(s => s.id === data.selectedId) ?? null),
    select(id) {
      if (id !== null && !data.standards.some(s => s.id === id)) throw new Error('请选择已有规范');
      persist({ ...data, selectedId: id });
    },
    save(value) {
      const item = { id: value.id ?? crypto.randomUUID(), name: value.name?.trim(), instructions: value.instructions?.trim() };
      if (!valid(item)) throw new Error('规范名称须为1～60字，说明须为1～6000字');
      const standards = data.standards.filter(s => s.id !== item.id);
      if (standards.length >= 20) throw new Error('最多保存20份规范');
      standards.push(item); persist({ standards, selectedId: item.id }); return structuredClone(item);
    },
    remove(id) { persist({ standards: data.standards.filter(s => s.id !== id), selectedId: data.selectedId === id ? null : data.selectedId }); },
  };
}
