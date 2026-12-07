// SuperDoc 1.47.2 imports/exports OOXML diagonal borders but its page painter
// paints only the four outer edges. Add a non-interactive SVG from model data.
export function attachTableDiagonals(presentation, host) {
  const win = host.ownerDocument.defaultView;
  let frame = 0;
  const paint = () => {
    frame = 0;
    const editor = presentation.editor;
    if (!editor) return;
    for (const cell of host.querySelectorAll('.superdoc-table-fragment > div')) {
      cell.querySelector(':scope > .officelab-cell-diagonals')?.remove();
      const line = cell.querySelector('[data-pm-start]');
      if (!line || cell.closest('.superdoc-table-fragment')?.dataset.layoutStory !== 'body') continue;
      const pos = Number(line.dataset.pmStart);
      if (!Number.isInteger(pos) || pos < 0 || pos > editor.state.doc.content.size) continue;
      const resolved = editor.state.doc.resolve(pos);
      let borders;
      for (let depth = resolved.depth; depth > 0; depth--) {
        if (['tableCell', 'tableHeader'].includes(resolved.node(depth).type.name)) { borders = resolved.node(depth).attrs.tableCellProperties?.borders; break; }
      }
      const sides = ['tl2br', 'tr2bl'].filter(key => borders?.[key] && !['nil', 'none'].includes(borders[key].val));
      if (!sides.length) continue;
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.classList.add('officelab-cell-diagonals'); svg.setAttribute('viewBox', '0 0 100 100'); svg.setAttribute('preserveAspectRatio', 'none'); svg.setAttribute('aria-hidden', 'true');
      for (const side of sides) {
        const border = borders[side], stroke = document.createElementNS(svg.namespaceURI, 'line');
        stroke.setAttribute('x1', side === 'tl2br' ? '0' : '100'); stroke.setAttribute('y1', '0');
        stroke.setAttribute('x2', side === 'tl2br' ? '100' : '0'); stroke.setAttribute('y2', '100');
        stroke.setAttribute('vector-effect', 'non-scaling-stroke');
        stroke.setAttribute('stroke', /^[a-f\d]{6}$/i.test(border.color) ? '#' + border.color : '#000');
        stroke.setAttribute('stroke-width', String(Math.max(.5, (Number(border.size) || 6) / 6)));
        svg.append(stroke);
      }
      cell.append(svg);
    }
  };
  const schedule = () => { if (!frame) frame = win.requestAnimationFrame(paint); };
  presentation.on('layoutUpdated', schedule); schedule();
  return () => { presentation.off('layoutUpdated', schedule); if (frame) win.cancelAnimationFrame(frame); host.querySelectorAll('.officelab-cell-diagonals').forEach(el => el.remove()); };
}
