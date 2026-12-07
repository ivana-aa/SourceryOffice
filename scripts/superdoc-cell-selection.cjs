// View-only support for nested SuperDoc tables. These functions are injected
// into the locked native build by patch-superdoc.cjs; no PM state is changed.
function resolveCellSelectionTableBlock($cell, blocks) {
  const depths = [];
  for (let depth = 1; depth <= $cell.depth; depth++) {
    if ($cell.node(depth).type.name === 'table') depths.push(depth);
  }
  if (!depths.length) return null;
  const rootPos = $cell.before(depths[0]);
  let rootIndex = -1, currentIndex = 0;
  $cell.doc.descendants((node, pos) => {
    if (node.type.name !== 'table') return true;
    if (pos === rootPos) rootIndex = currentIndex;
    currentIndex++;
    return false;
  });
  let block = blocks.filter(item => item.kind === 'table')[rootIndex];
  for (let index = 1; block && index < depths.length; index++) {
    const parentDepth = depths[index - 1];
    const row = block.rows[$cell.index(parentDepth)];
    const cell = row?.cells[$cell.index(parentDepth + 1)];
    if (!cell) return null;
    // Flow conversion flattens content controls inside cells. Count the PM
    // cell's immediate tables in the same order, stopping at each table.
    const cellDepth = parentDepth + 2, targetPos = $cell.before(depths[index]);
    let tableIndex = -1, ordinal = 0;
    $cell.node(cellDepth).descendants((node, offset) => {
      if (node.type.name !== 'table') return true;
      if ($cell.start(cellDepth) + offset === targetPos) tableIndex = ordinal;
      ordinal++;
      return false;
    });
    block = (cell.blocks ?? (cell.paragraph ? [cell.paragraph] : [])).filter(item => item.kind === 'table')[tableIndex];
  }
  return block ?? null;
}

function paintNestedCellSelection({ selection, tableDepth, blocks, viewportHost, localSelectionLayer, zoom, convertPageLocalToOverlayCoords }) {
  const $anchor = selection.$anchorCell;
  let nested = false;
  for (let depth = 1; depth < tableDepth; depth++) {
    if ($anchor.node(depth).type.name === 'table') nested = true;
  }
  if (!nested) return false;
  const table = resolveCellSelectionTableBlock($anchor, blocks);
  // A nested table must never fall back to its outer table's geometry.
  if (!table || !viewportHost || !(zoom > 0)) return true;
  const selected = new Set();
  selection.forEachCell((_node, pos) => {
    const $cell = $anchor.doc.resolve(pos);
    selected.add($cell.index(tableDepth) + ':' + $cell.index(tableDepth + 1));
  });
  for (const fragment of viewportHost.querySelectorAll('.superdoc-table-fragment[data-block-id]')) {
    if (fragment.dataset.blockId !== table.id || fragment.closest('.superdoc-page-header,.superdoc-page-footer')) continue;
    const page = fragment.closest('.superdoc-page[data-page-index]');
    if (!page) continue;
    const pageIndex = Number(page.dataset.pageIndex), pageRect = page.getBoundingClientRect();
    for (const cell of fragment.children) {
      if (!selected.has(cell.dataset.officeCellRow + ':' + cell.dataset.officeCellIndex)) continue;
      const bounds = cell.getBoundingClientRect();
      let left = Math.max(bounds.left, pageRect.left), top = Math.max(bounds.top, pageRect.top);
      let right = Math.min(bounds.right, pageRect.right), bottom = Math.min(bounds.bottom, pageRect.bottom);
      // Continuation pages clip cells through their enclosing table cell.
      // Use the actual painted slice, including merged and repeated cells.
      for (let parent = cell.parentElement; parent && parent !== page; parent = parent.parentElement) {
        if (parent.style.overflow !== 'hidden') continue;
        const clip = parent.getBoundingClientRect();
        left = Math.max(left, clip.left); top = Math.max(top, clip.top);
        right = Math.min(right, clip.right); bottom = Math.min(bottom, clip.bottom);
      }
      if (right <= left || bottom <= top) continue;
      const coords = convertPageLocalToOverlayCoords(pageIndex, (left - pageRect.left) / zoom, (top - pageRect.top) / zoom);
      if (!coords) continue;
      const highlight = localSelectionLayer.ownerDocument.createElement('div');
      highlight.className = 'presentation-editor__cell-selection-rect';
      Object.assign(highlight.style, {
        position: 'absolute', left: coords.x + 'px', top: coords.y + 'px',
        width: (right - left) / zoom + 'px', height: (bottom - top) / zoom + 'px',
        backgroundColor: 'rgba(51, 132, 255, 0.35)', pointerEvents: 'none',
      });
      localSelectionLayer.appendChild(highlight);
    }
  }
  return true;
}

const originals = {
  painter: 'if (rowTrackedChange && rowTrackedChangeConfig) applyRowTrackedChangeToCell(cellElement, rowTrackedChange, rowTrackedChangeConfig);',
  renderer: 'function renderCellSelectionOverlay({ selection, layout, localSelectionLayer, blocks, measures, cellAnchorTableBlockId, convertPageLocalToOverlayCoords: convertPageLocalToOverlayCoords$1 }) {',
  hierarchy: 'const tableNode = $anchorCell.node(tableDepth);',
  caller: 'cellAnchorTableBlockId: this.#editorInputManager?.cellAnchor?.tableBlockId ?? null,',
};
const patches = [{
  before: originals.painter,
  marker: '/* OfficeLab: painted table cells retain physical grid identity. */',
  after: '/* OfficeLab: painted table cells retain physical grid identity. */\n' +
    'cellElement.dataset.officeCellRow = String(rowIndex);\ncellElement.dataset.officeCellIndex = String(cellIndex);\n' + originals.painter,
}, {
  before: originals.renderer,
  marker: '/* OfficeLab: nested cell highlights follow their own painted table. */',
  after: '/* OfficeLab: nested cell highlights follow their own painted table. */\n' +
    resolveCellSelectionTableBlock.toString() + '\n' + paintNestedCellSelection.toString() + '\n' +
    originals.renderer.replace('selection, layout,', 'selection, layout, viewportHost, zoom,'),
}, {
  before: originals.hierarchy,
  marker: '/* OfficeLab: nested selection cannot use an outer table rectangle. */',
  after: '/* OfficeLab: nested selection cannot use an outer table rectangle. */\n' +
    'if (paintNestedCellSelection({ selection, tableDepth, blocks, viewportHost, localSelectionLayer, zoom, convertPageLocalToOverlayCoords: convertPageLocalToOverlayCoords$1 })) return;\n' + originals.hierarchy,
}, {
  before: originals.caller,
  marker: '/* OfficeLab: native cell overlay receives its own viewport and zoom. */',
  after: '/* OfficeLab: native cell overlay receives its own viewport and zoom. */\n' +
    'viewportHost: this.#viewportHost, zoom: this.#layoutOptions.zoom ?? 1,\n' + originals.caller,
}];
module.exports = { resolveCellSelectionTableBlock, paintNestedCellSelection, patches, originals };
