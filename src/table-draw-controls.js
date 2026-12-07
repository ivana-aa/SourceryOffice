/** Numeric controls remain outside the inert speculative document. */
export function createDrawControls(container, onChange) {
  const element = container.ownerDocument.createElement('div'); element.id = 'table-draw-controls';
  const count = (name, label, id) => `<div id="table-${name === 'cols' ? 'column' : 'row'}-control" class="table-count-control" aria-label="${label}"><button type="button" data-count="${name}" data-step="-1" aria-label="减少${label}">−</button><input id="table-draw-${name}" aria-label="${label}" type="number" min="1" max="10" step="1" value="3"><button type="button" data-count="${name}" data-step="1" aria-label="增加${label}">+</button></div>`;
  element.innerHTML = count('cols', '列数') + count('rows', '行数') + '<button id="table-draw-diagonal" type="button" aria-label="首格斜线分割" aria-pressed="false" title="首格斜线分割"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18"/><path d="M3 3L21 21"/></svg></button>';
  container.append(element);
  const inputs = Object.fromEntries(['rows', 'cols'].map(key => [key, element.querySelector(`#table-draw-${key}`)]));
  const diagonal = element.querySelector('#table-draw-diagonal');
  const last = { rows: 3, cols: 3 };
  const sync = (emit = true) => {
    for (const name of ['rows', 'cols']) for (const step of [-1, 1]) element.querySelector(`[data-count="${name}"][data-step="${step}"]`).disabled = step < 0 ? last[name] <= 1 : last[name] >= 10;
    if (emit) onChange();
  };
  for (const [name, input] of Object.entries(inputs)) {
    input.addEventListener('input', () => {
      if (!input.value) { onChange(); return; }
      last[name] = Math.max(1, Math.min(10, Math.trunc(Number(input.value)) || 1)); input.value = String(last[name]); sync();
    });
    input.addEventListener('blur', () => { input.value = String(last[name]); sync(); });
    input.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); input.blur(); } });
  }
  element.addEventListener('click', event => {
    const button = event.target.closest('[data-count]');
    if (button) { const key = button.dataset.count; last[key] = Math.max(1, Math.min(10, last[key] + Number(button.dataset.step))); inputs[key].value = String(last[key]); sync(); }
  });
  diagonal.onclick = () => { diagonal.setAttribute('aria-pressed', String(diagonal.getAttribute('aria-pressed') !== 'true')); onChange(); };
  return {
    element,
    get valid() { return Object.values(inputs).every(input => input.value && input.checkValidity()); },
    values: () => ({ rows: last.rows, cols: last.cols, diagonal: diagonal.getAttribute('aria-pressed') === 'true' }),
    setValues(values) {
      for (const key of ['rows', 'cols']) { last[key] = values[key]; inputs[key].value = String(values[key]); }
      diagonal.setAttribute('aria-pressed', String(Boolean(values.diagonal))); sync(false);
    },
    reset() { for (const key of ['rows', 'cols']) { last[key] = 3; inputs[key].value = '3'; } diagonal.setAttribute('aria-pressed', 'false'); element.classList.remove('beside-table'); container.append(element); sync(); },
    position(box, documents) {
      // Moving an already-mounted node blurs its focused numeric input. Layout
      // updates change coordinates only, preserving selection and typed values.
      if (element.parentElement !== documents) documents.append(element);
      element.classList.add('beside-table');
      const origin = documents.getBoundingClientRect();
      const left = box.left - origin.left, top = box.top - origin.top;
      Object.assign(element.querySelector('#table-column-control').style, { left: `${left + (box.right - box.left) / 2}px`, top: `${top - 38}px` });
      Object.assign(element.querySelector('#table-row-control').style, { left: `${left - 8}px`, top: `${top + (box.bottom - box.top) / 2}px` });
      Object.assign(diagonal.style, { left: `${left - 36}px`, top: `${top - 36}px` });
    },
  };
}
