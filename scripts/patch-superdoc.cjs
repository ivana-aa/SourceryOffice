// OfficeLab modification to SuperDoc (AGPL-3.0), originally applied to 1.47.2 on 2026-10-17.
// Preserve upstream notices. Fail closed on a version/source change.
const fs = require('node:fs');
const path = require('node:path');
const { patches: cellSelectionPatches } = require('./superdoc-cell-selection.cjs');
const fontSlotsPatch = require('./superdoc-font-slots.cjs');
const { patches: cjkWrapPatches } = require('./superdoc-cjk-wrap.cjs');
const { patches: pointerSelectionPatches } = require('./superdoc-pointer-selection.cjs');
const { patches: tableFlowPatches } = require('./superdoc-table-flow.cjs');
const { patches: virtualSpacerPatches } = require('./superdoc-virtual-spacers.cjs');
const { converterPatches, measurePatches, gridUpgrades } = require('./superdoc-docx-fidelity.cjs');
const eastAsianLayout = require('./superdoc-east-asian-layout.cjs');
const root = path.resolve(__dirname, '..');
const installed = path.join(root, 'node_modules/superdoc');
if (JSON.parse(fs.readFileSync(path.join(installed, 'package.json'))).version !== '1.47.6') throw new Error('Re-review SuperDoc geometry patch before changing the locked version');
const before = 'return `${block.id}:table:${contentHash}${tableAttrsKey}`;';
const marker = '/* OfficeLab: table geometry participates in the measure cache key. */';
const after = marker + '\n' +
  'const geometryKey = JSON.stringify([tableBlock.columnWidths, tableBlock.attrs, tableBlock.rows.map(row => [row.attrs, row.cells?.map(cell => [cell.colSpan, cell.rowSpan, cell.attrs])])]);\n' +
  'return `${block.id}:table:${contentHash}${tableAttrsKey}|geometry:${geometryKey}`;';
const drawn = 'OfficeLab: drawn table; v1';
const patches = [{ before, after, marker }, {
  before: 'imageBlockId: tableBlock.id,',
  marker: '/* OfficeLab: identify the drawn table wrap zone. */',
  after: 'imageBlockId: tableBlock.id,\n/* OfficeLab: identify the drawn table wrap zone. */\n' +
    'officeLabDrawn: tableBlock.attrs?.tableProperties?.description === ' + JSON.stringify(drawn) + ',',
}, {
  before: 'let leftBoundary = 0;',
  marker: '/* OfficeLab: drawn-table available width starts at the column origin. */',
  after: '/* OfficeLab: drawn-table available width starts at the column origin. */\n' +
    'let leftBoundary = wrappingZones.some(zone => zone.officeLabDrawn) ? columnOrigin : 0;',
}, {
  before: 'const paragraphAnchorBaseY = computeParagraphLayoutStartY({',
  marker: '/* OfficeLab: allow a drawn table to reserve vertical space. */',
  after: '/* OfficeLab: allow a drawn table to reserve vertical space. */\nlet paragraphAnchorBaseY = computeParagraphLayoutStartY({',
}, {
  before: 'let narrowestWidth = columnWidth;',
  marker: '/* OfficeLab: no usable side gap means text flows below the drawn table. */',
  after: '/* OfficeLab: no usable side gap means text flows below the drawn table. */\n' +
    'if (anchoredTablesForPara.some(entry => entry.block.attrs?.tableProperties?.description === ' + JSON.stringify(drawn) + ')) {\n' +
    'const state = ensurePage();\n' +
    'const zones = floatManager.getAllFloatsForPage(state.page.number).filter(zone => zone.officeLabDrawn && zone.columnIndex === state.columnIndex && zone.bounds.y < paragraphAnchorBaseY + totalLineHeight && zone.bounds.y + zone.bounds.height > paragraphAnchorBaseY);\n' +
    'const blocking = zones.filter(zone => Math.max(zone.bounds.x - columnX(state), columnX(state) + columnWidth - zone.bounds.x - zone.bounds.width) < Math.max(24, anchorFirstLineHeight));\n' +
    'if (blocking.length) {\n' +
    'state.cursorY = Math.max(state.cursorY, ...blocking.map(zone => zone.bounds.y + zone.bounds.height + zone.distances.bottom));\n' +
    'state.maxCursorY = Math.max(state.maxCursorY, state.cursorY);\n' +
    'paragraphAnchorBaseY = state.cursorY; paragraphContentEndY = state.cursorY;\n}\n}\n' +
    'let narrowestWidth = columnWidth;',
}, {
  before: 'const x = computeTableAnchorX(anchor, columnIndex, currentColumns, tableWidth, currentMargins, currentPageWidth);',
  marker: '/* OfficeLab: drawn table wrap zone uses the painted page coordinates. */',
  after: '/* OfficeLab: drawn table wrap zone uses the painted page coordinates. */\n' +
    'const x = tableBlock.attrs?.tableProperties?.description === ' + JSON.stringify(drawn) + '\n' +
    '? resolveAnchoredGraphicX(anchor, columnIndex, currentColumns, tableWidth, currentMargins, currentPageWidth)\n' +
    ': computeTableAnchorX(anchor, columnIndex, currentColumns, tableWidth, currentMargins, currentPageWidth);',
}, {
  before: 'function isAnchoredTableFullWidth(block, measure, columnWidth) {',
  marker: '/* OfficeLab: preserve drawn table position at full width. */',
  after: 'function isAnchoredTableFullWidth(block, measure, columnWidth) {\n/* OfficeLab: preserve drawn table position at full width. */\n' +
    'if (block.attrs?.tableProperties?.description === ' + JSON.stringify(drawn) + ') return false;',
}, {
  before: 'function resolveFloatingTableAnchorResolution(blocks, measures, len, tableIndex, tableBlock, paragraphIndexById) {',
  marker: '/* OfficeLab: drawn tables belong to the preceding paragraph page. */',
  after: 'function resolveFloatingTableAnchorResolution(blocks, measures, len, tableIndex, tableBlock, paragraphIndexById) {\n/* OfficeLab: drawn tables belong to the preceding paragraph page. */\n' +
    'if (tableBlock.attrs?.tableProperties?.description === ' + JSON.stringify(drawn) + ') {\n' +
    'const index = findPreviousParagraphIndex(blocks, tableIndex);\n' +
    'if (index != null) return { paragraphIndex: index, offsetV: tableBlock.anchor?.offsetV ?? 0, lineScopedOnAnchor: false };\n}',
}, {
  before: 'const shouldPreLayoutSquareTable = (entry) => entry.lineScopedOnAnchor === true && !paragraphWillSpanPages;',
  marker: '/* OfficeLab: register drawn table before painting anchor text. */',
  after: '/* OfficeLab: register drawn table before painting anchor text. */\n' +
    'const shouldPreLayoutSquareTable = (entry) => entry.block.attrs?.tableProperties?.description === ' + JSON.stringify(drawn) + ' || entry.lineScopedOnAnchor === true && !paragraphWillSpanPages;',
}, {
  // Floating images inside table cells use this shared content painter rather
  // than renderImageFragment. Keep its existing PM identity on the actual IMG
  // so native pointer selection, the image menu and resize adapter can address
  // the exact node, including repeated uses of the same image resource.
  before: 'if (className) img.classList.add(className);',
  marker: '/* OfficeLab: preserve table image pointer identity. */',
  after: 'if (className) img.classList.add(className);\n' +
    '/* OfficeLab: preserve table image pointer identity. */\n' +
    'if (className === "superdoc-table-image" && Number.isInteger(block.attrs?.pmStart) && block.attrs.pmStart >= 0 && block.attrs.pmEnd === block.attrs.pmStart + 1) {\n' +
    'img.dataset.pmStart = String(block.attrs.pmStart); img.dataset.pmEnd = String(block.attrs.pmEnd); img.dataset.nodeType = "image";\n' +
    'if (typeof block.attrs.sdImageId === "string") img.dataset.sdImageId = block.attrs.sdImageId;\n' +
    '}',
}, {
  // The table painter versions its nested images. An offset-only edit changes
  // the native flow block but otherwise reuses the old table DOM indefinitely.
  before: 'var renderedBlockImageVersion = (image) => [',
  marker: '/* OfficeLab: floating image paint versions include native placement. */',
  after: '/* OfficeLab: floating image paint versions include native placement. */\n' +
    'var renderedBlockImageVersion = (image) => [\n' +
    'JSON.stringify([image.anchor ?? null, image.wrap ?? null, image.zIndex ?? null, image.attrs?.anchorParagraphId ?? null]),',
}, {
  // A floating object can occupy a point without any underlying table text
  // hit. Resolve the actual topmost table IMG before the text-line fallback;
  // the existing native image handler still owns selection and focus.
  before: 'logHitChain(hitChain);',
  marker: '/* OfficeLab: table image hit does not require a text line. */',
  after: 'logHitChain(hitChain);\n' +
    '/* OfficeLab: table image hit does not require a text line. */\n' +
    'const tableImageHit = hitChain[0]?.closest?.("img.superdoc-table-image[data-pm-start][data-pm-end]");\n' +
    'if (tableImageHit && domContainer.contains(tableImageHit)) {\n' +
    'const imageStart = Number(tableImageHit.dataset.pmStart), imageEnd = Number(tableImageHit.dataset.pmEnd);\n' +
    'if (Number.isInteger(imageStart) && imageStart >= 0 && imageEnd === imageStart + 1) return imageStart;\n' +
    '}',
}, {
  // Nested table blocks do not carry paragraph PM attrs. Walk the rows that
  // the native embedded painter renders; otherwise a continuation page's PM
  // interval excludes its nested table text and native selection paints zero
  // rectangles despite a correct TextSelection and editor focus.
  before: 'if (blockStart < toLine && blockEnd > fromLine) mergePmRange(range, extractBlockPmRange(block));',
  marker: '/* OfficeLab: nested table selection uses rendered row PM bounds. */',
  after: '/* OfficeLab: nested table selection uses rendered row PM bounds. */\n' +
    'if (blockStart < toLine && blockEnd > fromLine && block?.kind === "table") {\n' +
    'let rowStart = blockStart;\n' +
    'for (let rowIndex = 0; rowIndex < tableMeasure.rows.length; rowIndex++) {\n' +
    'const rowMeasure = tableMeasure.rows[rowIndex];\n' +
    'const rowSegments = getEmbeddedRowLines(rowMeasure).length;\n' +
    'const rowEnd = rowStart + rowSegments;\n' +
    'if (rowStart < toLine && rowEnd > fromLine) {\n' +
    'let partial;\n' +
    'if (rowSegments > 1 && (rowStart < fromLine || rowEnd > toLine)) {\n' +
    'const localFrom = Math.max(0, fromLine - rowStart), localTo = Math.min(rowSegments, toLine - rowStart);\n' +
    'partial = { rowIndex, fromLineByCell: rowMeasure.cells.map(cell => Math.min(localFrom, getCellTotalLines(cell))), toLineByCell: rowMeasure.cells.map(cell => Math.min(localTo, getCellTotalLines(cell))) };\n' +
    '}\n' +
    'mergePmRange(range, computeTableFragmentPmRange(block, tableMeasure, rowIndex, rowIndex + 1, partial));\n' +
    '}\nrowStart = rowEnd;\n}\n}',
}, {
  // Selecting the entire document has no active visual endpoint to reveal.
  // Keep the native AllSelection and overlays without jumping to the last page.
  before: 'if (shouldScrollIntoView) {\n\t\t\tconst head = activeEditor?.view?.state?.selection?.head ?? to;',
  marker: '/* OfficeLab: whole-document selection preserves viewport. */',
  after: '/* OfficeLab: whole-document selection preserves viewport. */\n' +
    'if (shouldScrollIntoView && selection.toJSON?.().type !== "all") {\n\t\t\tconst head = activeEditor?.view?.state?.selection?.head ?? to;',
}, ...cellSelectionPatches, ...cjkWrapPatches, ...require('./superdoc-cjk-justify.cjs').patches, ...pointerSelectionPatches, ...tableFlowPatches, ...virtualSpacerPatches];
const chunks = path.join(installed, 'dist/chunks');
const groups = [
  { name: 'geometry and selection', patches: [...patches, ...measurePatches, ...eastAsianLayout.measurePatches], counts: { esm: 0, cjs: 0 } },
  { name: 'import and flow projection', patches: [...fontSlotsPatch.patches, ...converterPatches, ...eastAsianLayout.converterPatches], counts: { esm: 0, cjs: 0 } },
];
// Function source retains its checkout line endings while the pinned bundle uses LF.
const lf = value => value.replaceAll('\r\n', '\n');
const pending = [];
for (const name of fs.readdirSync(chunks)) {
  if (!/\.(es\.js|cjs)$/.test(name)) continue;
  const file = path.join(chunks, name);
  const source = fs.readFileSync(file, 'utf8');
  const kind = name.endsWith('.es.js') ? 'esm' : 'cjs';
  let updated = lf(source);
  let patchedGroup = false;
  const upgrades = [...require('./superdoc-cjk-wrap.cjs').upgrades, ...fontSlotsPatch.upgrades, ...gridUpgrades];
  for (const migration of upgrades) {
    const previous = lf(migration.before), next = lf(migration.after);
    if (updated.includes(next) || !updated.includes(previous)) continue;
    if (updated.split(previous).length !== 2) throw new Error('Ambiguous SuperDoc patch upgrade in ' + name);
    updated = updated.replace(previous, next);
  }
  for (const group of groups) {
    if (!group.patches.some(patch => updated.includes(patch.marker) || updated.includes(lf(patch.before)))) continue;
    patchedGroup = true;
    for (const template of group.patches) {
      const useCjs = kind === 'cjs' && template.beforeCjs;
      const patch = {
        marker: template.marker,
        before: lf(useCjs ? template.beforeCjs : template.before),
        after: lf(useCjs ? template.afterCjs : template.after),
      };
      if (updated.includes(patch.marker)) {
        if (updated.split(patch.after).length !== 2 || updated.replace(patch.after, '').includes(patch.before)) throw new Error('SuperDoc patch has drifted in ' + name + ': ' + patch.marker);
      } else {
        if (updated.split(patch.before).length !== 2) throw new Error('Missing or ambiguous SuperDoc patch in ' + name + ': ' + patch.marker);
        updated = updated.replace(patch.before, patch.after);
      }
    }
    group.counts[kind]++;
  }
  if (patchedGroup && updated !== source) pending.push({ file, updated });
}
for (const group of groups) if (group.counts.esm !== 1 || group.counts.cjs !== 1) throw new Error('Expected one ESM and one CommonJS SuperDoc build for ' + group.name + '; found ' + JSON.stringify(group.counts));
// Validate every complete module group before writing any of them.
for (const { file, updated } of pending) fs.writeFileSync(file, updated);
console.log('SuperDoc 1.47.6 layout, selection and import patches verified (4 module builds).');
