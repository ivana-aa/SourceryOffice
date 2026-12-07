// The model proposes; only accept() may call the document formatter.
export function createFormatCompletion({ capture, request, apply, validate, onState, cancelRequest = () => {}, delayMs = 900 }) {
  let enabled = false, standard = null, generation = 0, timer = null, current = null, candidate = null;
  let dismissed = null, disposed = false, applying = false;
  const cache = new Map();
  const same = (a, b) => Boolean(a && b && a.doc === b.doc && a.key === b.key);
  const emit = state => { if (!disposed) onState(state); };
  function invalidate() {
    generation++; clearTimeout(timer); timer = null;
    if (current?.loading) cancelRequest();
    current = null; candidate = null;
    emit({ phase: enabled ? 'idle' : 'off' });
  }
  function display(snapshot, key, suggestion, usage) {
    if (!suggestion) { candidate = null; emit({ phase: 'none', message: '当前段落暂无格式建议' }); return; }
    if (typeof suggestion.summary !== 'string' || !suggestion.summary.trim() || suggestion.summary.length > 240) throw new Error('模型建议说明无效');
    const format = validate(suggestion.format);
    candidate = { snapshot, key, summary: suggestion.summary, format };
    emit({ phase: 'suggestion', ...candidate, usage });
  }
  async function refresh({ immediate = false, manual = false } = {}) {
    if (disposed || applying) return;
    let snapshot;
    try{snapshot=capture();}catch(error){invalidate();emit({phase:'error',message:error.message??'无法读取当前段落'});return;}
    if (!enabled && !manual) {
      if (current && !same(snapshot, current.snapshot)) invalidate();
      return;
    }
    if (!standard || !snapshot) {
      invalidate();
      if (manual) emit({ phase: 'error', message: !standard ? '请先选择并保存一份规范' : '请将光标放在正文段落中（不含表格、页眉页脚或跨段选区）' });
      return;
    }
    const key = JSON.stringify({ paragraph: snapshot.payload, standard });
    if (!manual&&(dismissed === key || (current && same(snapshot, current.snapshot) && current.key === key))) return;
    if(manual)dismissed=null;
    invalidate();
    const token = generation, chosenStandard = structuredClone(standard);
    current = { snapshot, key, loading: false };
    if (cache.has(key)) { display(snapshot, key, cache.get(key).suggestion, cache.get(key).usage); return; }
    const run = async () => {
      timer = null;
      try {
        if (token !== generation || disposed || !same(snapshot, capture())) return;
        current.loading = true; emit({ phase: 'loading',snapshot, message: '正在判断当前段落的适用格式…' });
        const reply = await request({ paragraph: snapshot.payload, standard: chosenStandard });
        if (token !== generation || disposed) return;
        if (!same(snapshot, capture())) { invalidate(); return; }
        current.loading = false;
        if (!reply || !Object.hasOwn(reply, 'suggestion')) throw new Error('模型未返回有效的格式建议');
        display(snapshot, key, reply.suggestion, reply.usage);
        cache.set(key, reply);
        if (cache.size > 32) cache.delete(cache.keys().next().value);
      } catch (error) {
        if (token !== generation || disposed) return;
        try{if(!same(snapshot,capture())){invalidate();return;}}catch{/* Show the original context error below. */}
        if (current) current.loading = false;
        candidate = null; current = null;
        emit({ phase: 'error', message: error.message ?? '格式建议生成失败' });
      }
    };
    if (immediate) return run();
    emit({ phase: 'waiting',snapshot, message: '输入停顿后自动联想' });
    timer = setTimeout(run, delayMs);
  }
  return {
    setContext(context) {
      invalidate(); enabled = Boolean(context.enabled);
      standard = context.standard ? structuredClone(context.standard) : null;
      dismissed = null; emit({ phase: enabled ? 'idle' : 'off' });
    },
    refresh, invalidate,
    setDelay(value) { if(!Number.isInteger(value)||value<300||value>10000)throw new Error('联想延迟应为 300 至 10000 毫秒');delayMs=value;invalidate(); },
    clearCache() { invalidate(); cache.clear(); },
    get hasSuggestion() { return Boolean(candidate); },
    accept() {
      if (!candidate) return false;
      const selected = candidate;
      try{if (!same(selected.snapshot, capture())) { invalidate(); return false; }}catch(error){invalidate();emit({phase:'error',message:error.message??'无法读取当前段落'});return false;}
      invalidate(); applying = true;
      try {
        const changed = apply(selected.snapshot, selected.format);
        emit({ phase: changed ? 'applied' : 'none', message: changed ? '已应用格式建议，可撤销，尚未保存' : '当前段落已符合建议格式' });
        return Boolean(changed);
      } catch (error) { emit({ phase: 'error', message: error.message ?? '格式操作失败' }); return false; }
      finally { applying = false; }
    },
    dismiss() { dismissed = current?.key ?? candidate?.key ?? null; invalidate(); emit({ phase: 'dismissed', message: '已忽略当前建议' }); },
    dispose() { invalidate(); disposed = true; cache.clear(); },
  };
}
