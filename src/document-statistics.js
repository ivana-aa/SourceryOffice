// These counters read immutable editor state and the native pagination result.
// Scrolling reuses the word count; it never reparses or changes the document.
const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;
const words = /[\p{L}\p{N}][\p{L}\p{N}\p{M}_]*(?:[.'’\-][\p{L}\p{N}][\p{L}\p{N}\p{M}_]*)*/gu;

export function countDocumentWords(doc) {
  if (!doc) return 0;
  const blocks = [];
  doc.descendants(node => {
    if (!node.isTextblock) return;
    blocks.push(node.textContent);
    return false;
  });
  const text = blocks.join('\n');
  return (text.match(cjk)?.length ?? 0) + (text.replace(cjk, ' ').match(words)?.length ?? 0);
}

export function chooseVisiblePage(pages, viewport, total) {
  if (!total) return 0;
  let best = null;
  const center = (viewport.top + viewport.bottom) / 2;
  for (const {index, rect} of pages) {
    if (!Number.isInteger(index) || index < 0 || index >= total) continue;
    const width = Math.max(0, Math.min(rect.right, viewport.right) - Math.max(rect.left, viewport.left));
    const height = Math.max(0, Math.min(rect.bottom, viewport.bottom) - Math.max(rect.top, viewport.top));
    const area = width * height;
    const distance = Math.abs((rect.top + rect.bottom) / 2 - center);
    if (area > 0 && (!best || area > best.area || (area === best.area && distance < best.distance))) {
      best = {index, area, distance};
    }
  }
  return best ? best.index + 1 : 1;
}

export function attachDocumentStatistics({viewport, container, getEditor, pageLabel, wordLabel}) {
  const document = container.ownerDocument;
  const view = document.defaultView;
  const events = ['transaction', 'update', 'destroy'];
  let editor = null, presentation = null, frame = 0, destroyed = false, countedDoc = null, count = 0;

  function refresh() {
    if (destroyed) return;
    const doc = editor?.isDestroyed ? null : editor?.state?.doc;
    if (doc !== countedDoc) { countedDoc = doc; count = countDocumentWords(doc); }
    const total = doc ? editor.presentationEditor?.getLayoutSnapshot?.()?.layout?.pages?.length ?? 0 : 0;
    // Parked tabs retain their mounted pages. Only the promoted stage counts.
    const stage = container.querySelector('.engine-stage') ?? container;
    const pages = [...stage.querySelectorAll('.superdoc-page[data-page-index]')]
      .filter(page => !page.closest('[hidden],.parked-stage'))
      .map(page => ({index: Number(page.dataset.pageIndex), rect: page.getBoundingClientRect()}));
    const current = chooseVisiblePage(pages, viewport.getBoundingClientRect(), total);
    const english = document.documentElement.lang.toLowerCase().startsWith('en');
    pageLabel.textContent = `${english ? 'Page: ' : '页面：'}${current}/${total}`;
    wordLabel.textContent = `${english ? 'Words: ' : '字数：'}${count}`;
  }
  function schedule() {
    if (!destroyed && !frame) frame = view.requestAnimationFrame(() => { frame = 0; refresh(); });
  }
  function setEditor(next) {
    if (editor !== next || presentation !== next?.presentationEditor) {
      for (const event of events) editor?.off?.(event, schedule);
      presentation?.off?.('layoutUpdated', schedule);
      editor = next;
      presentation = next?.presentationEditor;
      for (const event of events) editor?.on?.(event, schedule);
      presentation?.on?.('layoutUpdated', schedule);
    }
    schedule();
  }
  const observer = new view.MutationObserver(schedule);
  observer.observe(container, {childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'hidden']});
  observer.observe(document.documentElement, {attributes: true, attributeFilter: ['lang']});
  const resize = view.ResizeObserver ? new view.ResizeObserver(schedule) : null;
  resize?.observe(viewport);
  viewport.addEventListener('scroll', schedule, true);
  view.addEventListener('resize', schedule);
  setEditor(getEditor() ?? null);
  refresh();
  return {
    refresh, setEditor,
    destroy() {
      if (destroyed) return;
      setEditor(null);
      destroyed = true;
      if (frame) view.cancelAnimationFrame(frame);
      observer.disconnect(); resize?.disconnect();
      viewport.removeEventListener('scroll', schedule, true);
      view.removeEventListener('resize', schedule);
    },
  };
}
