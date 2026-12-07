// Native nested-table flow uses the same measured gutters as its cell painter.
// Keep PM segments/text unchanged; reserve only actual cell-spacing/border geometry.
function embeddedTableFrameHeight(measure, visibleRowCount) {
  if (!measure || visibleRowCount <= 0) return 0;
  const spacing = measure.cellSpacingPx ?? 0;
  const rowHeight = measure.rows.reduce((sum, row) => sum + (row.height || 0), 0);
  const fullGaps = measure.rows.length > 0 ? (measure.rows.length + 1) * spacing : 0;
  // totalHeight includes outer borders only for separate borders. Using its
  // measured remainder avoids adding collapsed table borders a second time.
  const outerBorders = Math.max(0, (measure.totalHeight ?? rowHeight + fullGaps) - rowHeight - fullGaps);
  return (visibleRowCount + 1) * spacing + outerBorders;
}
function embeddedTableSliceFrameHeight(measure, fromSegment, toSegment) {
  if (fromSegment >= toSegment) return 0;
  let segment = 0, visibleRows = 0;
  for (const row of measure.rows) {
    const start = segment;
    segment += getEmbeddedRowSegmentCount(row);
    if (start < toSegment && segment > fromSegment) visibleRows++;
  }
  return embeddedTableFrameHeight(measure, visibleRows);
}
const patches = [];
function patch(before, label, after) {
  const marker = `/* OfficeLab: ${label}. */`;
  patches.push({ before, marker, after: marker + '\n' + after });
}
patch('function computeVisibleHeight(rows, fromRow, toRow, partialRow) {',
  'embedded table frames reserve measured gutters',
  embeddedTableFrameHeight.toString() + '\n' + embeddedTableSliceFrameHeight.toString() + '\nfunction computeVisibleHeight(rows, fromRow, toRow, partialRow, tableMeasure) {');
patch('else height += rows[r$1]?.height || 0;\n\treturn height;\n}\nfunction computeCellVisibleHeight',
  'embedded visible height includes its table frame',
  'else height += rows[r$1]?.height || 0;\n\treturn height + embeddedTableFrameHeight(tableMeasure, Math.max(0, Math.min(toRow, rows.length) - fromRow));\n}\nfunction computeCellVisibleHeight');
patch('const visibleHeight = computeVisibleHeight(measure.rows, effectiveFromRow, effectiveToRow, paramPartialRow);',
  'embedded table painter receives measured frame geometry',
  'const visibleHeight = computeVisibleHeight(measure.rows, effectiveFromRow, effectiveToRow, paramPartialRow, measure);');
patch('const visibleHeight = computeVisibleHeight(tableMeasure.rows, embeddedFromRow, embeddedToRow, partialRowInfo);',
  'embedded table flow receives measured frame geometry',
  'const visibleHeight = computeVisibleHeight(tableMeasure.rows, embeddedFromRow, embeddedToRow, partialRowInfo, tableMeasure);');
patch('const nestedTable = blk;\n\t\t\tfor (const nestedRow of nestedTable.rows) {',
  'nested visible rows retain table frame geometry',
  'const nestedTable = blk;\n\t\t\tlet visibleRows = 0;\n\t\t\tfor (const nestedRow of nestedTable.rows) {\n\t\t\t\tconst rowStartSegment = segIdx;');
patch('\t\t\t\t\tsegIdx++;\n\t\t\t\t}\n\t\t\t}\n\t\t} else {\n\t\t\tconst blkHeight',
  'nested flow counts the visible table frame once',
  '\t\t\t\t\tsegIdx++;\n\t\t\t\t}\n\t\t\t\tif (cellFrom < cellTo && rowStartSegment < cellTo && segIdx > cellFrom) visibleRows++;\n\t\t\t}\n\t\t\tcellVisHeight += embeddedTableFrameHeight(nestedTable, visibleRows);\n\t\t} else {\n\t\t\tconst blkHeight');
patch('\t\t\t\ttotalHeight: sumLines,\n\t\t\t\tvisibleHeight: sumLines,',
  'table slice descriptors retain the measured table',
  '\t\t\t\ttableMeasure,\n\t\t\t\ttotalHeight: tableMeasure.totalHeight ?? sumLines,\n\t\t\t\tvisibleHeight: tableMeasure.totalHeight ?? sumLines,');
patch('\t\t} else {\n\t\t\tif (block.visibleHeight === 0) continue;\n\t\t\tfor (let i = localStart; i < localEnd; i++) height += block.lineHeights[i];',
  'table pagination slices reserve the painted frame',
  '\t\t} else {\n\t\t\tif (block.visibleHeight === 0) continue;\n\t\t\tfor (let i = localStart; i < localEnd; i++) height += block.lineHeights[i];\n\t\t\tif (block.kind === "table" && block.tableMeasure) height += embeddedTableSliceFrameHeight(block.tableMeasure, localStart, localEnd);');
patch('if (localLine === 0 && startedFromLine0 && block.kind === "paragraph") cost += block.spacingBefore;\n\t\t\tif (block.kind === "paragraph" || block.visibleHeight > 0) cost += lineHeight;',
  'table page fitting charges the incremental visible frame',
  'if (localLine === 0 && startedFromLine0 && block.kind === "paragraph") cost += block.spacingBefore;\n\t\t\tif (block.kind === "paragraph" || block.visibleHeight > 0) cost += lineHeight;\n\t\t\tif (block.kind === "table" && block.tableMeasure) {\n\t\t\t\tconst localStart = Math.max(0, startLine - block.globalStartLine);\n\t\t\t\tcost += embeddedTableSliceFrameHeight(block.tableMeasure, localStart, localLine + 1) - embeddedTableSliceFrameHeight(block.tableMeasure, localStart, localLine);\n\t\t\t}');
patch('if (localLine === 0 && block.kind === "paragraph") cost += block.spacingBefore;\n\t\t\tif (block.kind === "paragraph" || block.visibleHeight > 0) cost += lineHeight;',
  'minimum table segment cost includes its frame',
  'if (localLine === 0 && block.kind === "paragraph") cost += block.spacingBefore;\n\t\t\tif (block.kind === "paragraph" || block.visibleHeight > 0) cost += lineHeight;\n\t\t\tif (block.kind === "table" && block.tableMeasure) cost += embeddedTableSliceFrameHeight(block.tableMeasure, localLine, localLine + 1);');
patch('const tm = measure;\n\t\t\tfor (const row of tm.rows) height += row.height;',
  'full nested cell height includes measured table geometry',
  'const tm = measure;\n\t\t\theight += tm.totalHeight ?? tm.rows.reduce((sum, row) => sum + row.height, 0);');
patch('partialRow: paramPartialRow\n\t};\n\tconst effectiveColumnWidths = columnWidths ?? measure.columnWidths;',
  'nested table fragments expose native resize boundaries',
  'partialRow: paramPartialRow\n\t};\n\tfragment.metadata = generateFragmentMetadata(measure, table, effectiveFromRow, effectiveToRow, 0, columnWidths ?? measure.columnWidths, paramPartialRow);\n\tconst effectiveColumnWidths = columnWidths ?? measure.columnWidths;');
module.exports = { patches, embeddedTableFrameHeight };
