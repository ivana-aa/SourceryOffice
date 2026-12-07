import { TextSelection } from '@tiptap/pm/state';
import { closeHistory } from '@tiptap/pm/history';
import { isProtected } from './protection-guard.js';

export function selectedTable(state) {
  if (state.selection.node?.type.name === 'table') return { node: state.selection.node, pos: state.selection.from };
  const { $from } = state.selection;
  for (let depth = $from.depth; depth > 0; depth--) {
    if ($from.node(depth).type.name === 'table') return { node: $from.node(depth), pos: $from.before(depth) };
  }
  throw new Error('内核没有生成可调整的表格');
}

/** Capture a selected body table, retaining document and editor identity. */
export function captureSelectedTable(editor) {
  if (!editor?.state?.doc || editor.isDestroyed) return null;
  let table;
  try { table = selectedTable(editor.state); } catch { return null; }
  if (editor.state.selection.to > table.pos + table.node.nodeSize) return null;
  // Counts deliberately support rectangular, unmerged body tables only. A
  // structural edit must not reinterpret merged cells or content controls.
  if (editor.state.doc.resolve(table.pos).depth !== 0) return null;
  const rows = table.node.childCount, cols = table.node.firstChild?.childCount;
  if (!rows || !cols) return null;
  let rectangular = true;
  table.node.forEach(row => {
    if (row.childCount !== cols) rectangular = false;
    row.forEach(cell => { if ((cell.attrs.colspan ?? 1) !== 1 || (cell.attrs.rowspan ?? 1) !== 1 || cell.attrs.cellSdt) rectangular = false; });
  });
  if (!rectangular) return null;
  const border = table.node.firstChild.firstChild.attrs.tableCellProperties?.borders?.tl2br;
  return { ...table, editor, doc: editor.state.doc, id: table.node.attrs.sdBlockId, rows, cols,
    diagonal: Boolean(border && !['none', 'nil'].includes(border.val)) };
}

function meaningfulCell(cell) {
  if (cell.textContent) return true;
  const has = value => value !== null && value !== undefined && value !== false && value !== '' &&
    (typeof value !== 'object' || Object.keys(value).length > 0);
  if (['fontSize', 'background', 'verticalAlign', 'cellMargins', 'borders', 'cellSdt'].some(key => has(cell.attrs[key]))) return true;
  if (Object.entries(cell.attrs.tableCellProperties ?? {}).some(([key, value]) => key !== 'cellWidth' && has(value))) return true;
  let found = false;
  cell.descendants(child => {
    if (child.isAtom || child.marks.length || !['paragraph', 'run', 'text'].includes(child.type.name)) found = true;
    if (['paragraphProperties', 'attributes', 'markTrackChange', 'pageBreakSource', 'sectionMargins'].some(key => has(child.attrs[key]))) found = true;
  });
  return found;
}

function freshAttrs(attrs) {
  return { ...attrs, sdBlockId: crypto.randomUUID(), paraId: null, textId: null, trackChange: null };
}

/** Retained cells and row properties survive unchanged; new cells are blank. */
function resizeCommittedTable(node, { rows, cols, diagonal }) {
  if (!Number.isInteger(rows) || rows < 1 || rows > 10 || !Number.isInteger(cols) || cols < 1 || cols > 10) throw new Error('行列数必须是 1～10 的整数');
  node.forEach((row, _offset, r) => row.forEach((cell, _cellOffset, c) => {
    if ((r >= rows || c >= cols) && meaningfulCell(cell)) throw new Error('缩减行列会删除内容或格式，已拒绝；请先移走相应单元格内容');
  }));
  const previousCols = node.firstChild.childCount;
  const grid = Array.from({ length: cols }, (_, c) => {
    const existing = node.attrs.grid?.[c];
    const sample = node.attrs.grid?.[previousCols - 1];
    const px = node.firstChild.child(Math.min(c, previousCols - 1)).attrs.colwidth?.[0];
    return existing ?? (sample ? { ...sample } : { col: Math.round((px || 96) * 15) });
  });
  const content = [];
  for (let r = 0; r < rows; r++) {
    const oldRow = r < node.childCount ? node.child(r) : null;
    const templateRow = oldRow ?? node.lastChild;
    const cells = [];
    for (let c = 0; c < cols; c++) {
      let cell = oldRow && c < oldRow.childCount ? oldRow.child(c) : null;
      if (!cell) {
        const template = templateRow.child(Math.min(c, templateRow.childCount - 1));
        const width = grid[c].col / 15;
        const attrs = freshAttrs({ ...template.attrs, colspan: 1, rowspan: 1, cellSdt: null, colwidth: [width],
          tableCellProperties: { ...template.attrs.tableCellProperties, cellWidth: { value: grid[c].col, type: 'dxa' } } });
        // Do not clone the first cell's diagonal onto a newly added cell.
        if (attrs.tableCellProperties.borders) {
          const borders = { ...attrs.tableCellProperties.borders }; delete borders.tl2br; delete borders.tr2bl;
          attrs.tableCellProperties.borders = Object.keys(borders).length ? borders : undefined;
        }
        cell = template.type.createAndFill(attrs);
      }
      if (r === 0 && c === 0 && diagonal !== undefined) {
        const borders = { ...cell.attrs.tableCellProperties?.borders };
        if (diagonal) borders.tl2br ??= { val: 'single', size: 6, color: '000000' };
        else delete borders.tl2br;
        const desired = { ...cell.attrs, tableCellProperties: { ...cell.attrs.tableCellProperties, borders: Object.keys(borders).length ? borders : undefined },
          tableCellPropertiesInlineKeys: [...new Set([...(cell.attrs.tableCellPropertiesInlineKeys ?? []), 'borders'])] };
        // Avoid rewriting an unchanged first cell on a count-only update.
        if (JSON.stringify(desired) !== JSON.stringify(cell.attrs)) cell = cell.type.create(desired, cell.content, cell.marks);
      }
      cells.push(cell);
    }
    content.push(oldRow && cols === oldRow.childCount && cells.every((cell, c) => cell === oldRow.child(c)) ? oldRow :
      templateRow.type.create(oldRow ? oldRow.attrs : freshAttrs(templateRow.attrs), cells, templateRow.marks));
  }
  const attrs = cols === previousCols ? node.attrs : { ...node.attrs, grid,
    tableProperties: { ...node.attrs.tableProperties, tableWidth: { value: grid.reduce((sum, column) => sum + column.col, 0), type: 'dxa' } } };
  return node.type.create(attrs, content, node.marks);
}

export function changeCommittedTable(editor, snapshot, changes) {
  if (!editor?.state?.doc || editor.isDestroyed || editor.options?.editable === false || editor.options?.documentMode === 'viewing') throw new Error('当前文档只读，无法调整表格');
  if (editor.view?.composing || editor.presentationEditor?.isComposing) throw new Error('请先完成当前输入');
  if (isProtected(editor)) throw new Error('文档存在编辑或格式保护，无法调整表格');
  if (!snapshot || snapshot.editor !== editor || snapshot.doc !== editor.state.doc) throw new Error('表格操作已失效，请重新选中当前文档的表格');
  const current = captureSelectedTable(editor);
  if (!current || current.pos !== snapshot.pos || current.node !== snapshot.node || current.id !== snapshot.id) throw new Error('请重新选中需要调整的表格');
  const dimensions = { rows: snapshot.rows, cols: snapshot.cols, ...changes };
  if (dimensions.diagonal !== undefined && typeof dimensions.diagonal !== 'boolean') throw new Error('首格斜线设置无效');
  const next = resizeCommittedTable(snapshot.node, dimensions);
  if (next.eq(snapshot.node)) return false;
  const tr = closeHistory(editor.state.tr.replaceWith(snapshot.pos, snapshot.pos + snapshot.node.nodeSize, next));
  const pos = Math.min(Math.max(editor.state.selection.head, snapshot.pos + 4), snapshot.pos + next.nodeSize - 4);
  tr.setSelection(TextSelection.near(tr.doc.resolve(pos)));
  editor.dispatch(tr);
  if (editor.state.doc === snapshot.doc) throw new Error('文档保护规则拒绝了表格修改');
  // End this edit's history group without another document mutation.
  editor.dispatch(closeHistory(editor.state.tr));
  return true;
}

export function resizeTable(node, dimensions, tableId = node.attrs.sdBlockId ?? crypto.randomUUID()) {
  const rows = [];
  if (!Number.isInteger(dimensions.rows) || dimensions.rows < 1 || dimensions.rows > 10 || !Number.isInteger(dimensions.cols) || dimensions.cols < 1 || dimensions.cols > 10) throw new Error('行列数必须在 1～10 之间');
  // This is the empty-table drawing adapter, not a destructive shrink tool.
  node.forEach((row, _offset, r) => row.forEach((cell, _cellOffset, c) => {
    let hasObject = false;
    cell.descendants(child => { if (child.isAtom && !child.isText) hasObject = true; });
    if ((r >= dimensions.rows || c >= dimensions.cols) && (cell.textContent || hasObject)) throw new Error('缩减行列会删除内容，已拒绝');
  }));
  const heightTwips = Math.round(dimensions.rowHeight * 15);
  // v1's exporter compares this display value with its 3-decimal twips
  // conversion. An unrounded float takes an upstream string fallback path
  // which drops w:trHeight. Keep both representations consistent.
  const heightPixels = Math.round(heightTwips / 15 * 1000) / 1000;
  for (let r = 0; r < dimensions.rows; r++) {
    const row = r < node.childCount ? node.child(r) : node.type.schema.nodes.tableRow.createAndFill();
    const cells = [];
    for (let c = 0; c < dimensions.cols; c++) {
      const cell = c < row.childCount ? row.child(c) : node.type.schema.nodes.tableCell.createAndFill();
      const borders = { ...cell.attrs.tableCellProperties?.borders };
      if (r === 0 && c === 0 && dimensions.diagonal !== undefined) {
        if (dimensions.diagonal) borders.tl2br = { val: 'single', size: 6, color: '000000' };
        else delete borders.tl2br;
      }
      cells.push(cell.type.create({ ...cell.attrs, colwidth: [dimensions.columnWidths[c]],
        tableCellProperties: { ...cell.attrs.tableCellProperties, cellWidth: { value: Math.round(dimensions.columnWidths[c] * 15), type: 'dxa' }, ...(Object.keys(borders).length ? { borders } : { borders: undefined }) },
        tableCellPropertiesInlineKeys: [...new Set([...(cell.attrs.tableCellPropertiesInlineKeys ?? []), 'cellWidth', 'borders'])],
      }, cell.content, cell.marks));
    }
    rows.push(row.type.create({
      ...row.attrs, rowHeight: heightPixels,
      tableRowProperties: { ...row.attrs.tableRowProperties, rowHeight: { value: heightTwips, rule: 'atLeast' } },
    }, cells, row.marks));
  }
  const floating = dimensions.position ? { floatingTableProperties: {
    horzAnchor: 'page', vertAnchor: 'page', tblpX: Math.round(dimensions.position.x * 15), tblpY: Math.round(dimensions.position.y * 15),
    leftFromText: 0, rightFromText: 0, topFromText: 0, bottomFromText: 0,
  }, description: 'OfficeLab: drawn table; v1' } : {};
  return node.type.create({ ...node.attrs, sdBlockId: tableId, grid: dimensions.columnWidths.map(col => ({ col: Math.round(col * 15) })),
    tableProperties: { ...node.attrs.tableProperties, tableWidth: { value: Math.round(dimensions.width * 15), type: 'dxa' }, ...floating } }, rows, node.marks);
}

export function insertDrawnTable(editor, anchor, dimensions) {
  // One transaction contains selection, insertion and dimensions, so one undo
  // restores the document. No user text range is replaced by a dragged box.
  return editor.chain()
    .insertTableAt({ pos: anchor, rows: dimensions.rows, columns: dimensions.cols })
    .command(({ tr }) => {
      const table = { pos: anchor, node: tr.doc.nodeAt(anchor) };
      if (table.node?.type.name !== 'table') return false;
      tr.replaceWith(table.pos, table.pos + table.node.nodeSize, resizeTable(table.node, dimensions));
      tr.setSelection(TextSelection.near(tr.doc.resolve(table.pos + 4)));
      return true;
    }).run();
}
