const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const sourcePath = path.join(__dirname, '../node_modules/superdoc/dist/chunks/src-CQEXB2cH.es.js');
let source = fs.readFileSync(sourcePath, 'utf8');
if (process.env.TABLE_FLOW_TEST_BASELINE !== '1') for (const patch of require('../scripts/superdoc-table-flow.cjs').patches) {
  if (source.includes(patch.marker)) continue;
  assert.equal(source.split(patch.before).length - 1, 1, 'Native table-flow anchor must occur exactly once');
  source = source.replace(patch.before, patch.after);
}
const between = (start, end) => { const at = source.indexOf(start), stop = source.indexOf(end, at); assert.ok(at >= 0 && stop > at); return source.slice(at,stop); };
const native = new Function(`
  const sumArray = a => a.reduce((s,x)=>s+x,0);
  const effectiveTableCellSpacing = () => 0;
  const isAnchoredOutOfFlow = () => false;
  const findBlockForLine = (blocks, line) => blocks.find(b => b.globalStartLine <= line && line < b.globalEndLine);
  const rescaleColumnWidths = (widths,total,available) => widths.map(w=>w*available/total);
  const getCellSpacingPx = value => Number(value)||0;
  const applyInlineStyles = () => {};
  const renderTableFragment = deps => deps.fragment;
  ${between('function getCellSegmentCount(cell)', 'var getCellBlockSegmentCount =')}
  ${between('function getEmbeddedRowLines(row)', 'function getCellPadding(')}
  ${between('function describeCellRenderBlocks(', 'function buildSingleParagraphBlock(')}
  ${between('function getCellPadding(', 'function getCellTotalLines(')}
  ${between('function getRowContentHeight(', 'function hasExplicitRowHeightSlack(')}
  ${between('var COLUMN_MIN_WIDTH_PX =', 'function countHeaderRows(')}
  ${between('function generateFragmentMetadata(', 'function layoutMonolithicTable(')}
  ${between('var renderEmbeddedTable =', 'function renderPartialEmbeddedTable(')}
  return { computeVisibleHeight, computeCellVisibleHeight, describeCellRenderBlocks, computeCellSliceContentHeight, createCellSliceCursor, computeFullCellContentHeight, renderEmbeddedTable };
`)();
const near = (actual, expected) => assert.ok(Math.abs(actual-expected)<1e-8, actual + ' differs from ' + expected);
const fixture = (spacing = 1, border = 0) => {
  const heights = [40.8,59.2,45.4,59.2,46.4];
  return { kind:'table', rows:heights.map(height => ({height,cells:[{blocks:[{kind:'paragraph',lines:[{lineHeight:height}],totalHeight:height}]}]})), totalHeight:251+6*spacing+border, cellSpacingPx:spacing, tableBorderWidths:border ? {top:border/2,bottom:border/2}:undefined };
};

test('embedded table wrappers reserve the measured cell gutters before following text', () => {
  const measure = fixture();
  near(native.computeVisibleHeight(measure.rows,0,5,undefined,measure),257);
  near(native.computeVisibleHeight(measure.rows,1,3,undefined,measure),107.6);
});
test('table slice flow and page-splitting costs include visible table gutters', () => {
  const measure = fixture(), cell = {blocks:[measure]}, padding = {top:0,bottom:0};
  const blocks = native.describeCellRenderBlocks(cell,{blocks:[{kind:'table'}]},padding);
  near(native.computeFullCellContentHeight(cell,{blocks:[{kind:'table'}]},padding),257);
  near(native.computeCellSliceContentHeight(blocks,0,5),257);
  near(native.computeCellSliceContentHeight(blocks,1,3),107.6);
  const cursor = native.createCellSliceCursor(blocks,1);
  near(cursor.advanceLine(1),61.2);
  near(cursor.advanceLine(2),46.4);
  near(cursor.minSegmentCost(2),47.4);
});
test('painted flow keeps collapsed tables unchanged and counts separate outer borders once', () => {
  for (const [spacing,border,expected] of [[0,0,251],[1,4,261]]) {
    const measure = fixture(spacing,border), cell = {blocks:[measure]};
    near(native.computeCellVisibleHeight(cell,0,5),expected);
    near(native.computeVisibleHeight(measure.rows,0,5,undefined,measure),expected);
  }
  const measure = fixture(1,4);
  near(native.computeCellVisibleHeight({blocks:[measure]},1,3),111.6);
  near(native.computeCellVisibleHeight({blocks:[measure]},5,5),0);
});
test('partial rows reserve fragment gutters and empty slices reserve no frame', () => {
  const measure = fixture(1,4);
  near(native.computeVisibleHeight(measure.rows,1,3,{rowIndex:2,partialHeight:20},measure),86.2);
  near(native.computeVisibleHeight(measure.rows,2,2,undefined,measure),0);
  near(native.computeVisibleHeight(measure.rows,4,5,undefined,measure),52.4);
});
test('page cursors preserve paragraph and image costs around multiple embedded tables', () => {
  const measure = fixture(), cell = {blocks:[{kind:'paragraph',lines:[{lineHeight:15}],totalHeight:15},measure,{kind:'image',height:20},measure]};
  const blocks = native.describeCellRenderBlocks(cell,{blocks:[{kind:'paragraph'},{kind:'table'},{kind:'image'},{kind:'table'}]},{top:0,bottom:0});
  near(native.computeCellSliceContentHeight(blocks,0,12),549);
  const cursor = native.createCellSliceCursor(blocks,0);
  let cost = 0; for (let line=0;line<12;line++) cost += cursor.advanceLine(line);
  near(cost,549);
  near(native.computeCellSliceContentHeight(blocks,7,12),257);
});
test('adding table gutters preserves unequal native segment weights in deeper nesting', () => {
  const inner = {kind:'table',rows:[15,85].map(height=>({height,cells:[{blocks:[{kind:'paragraph',lines:[{lineHeight:height}]}]}]})),totalHeight:100};
  const measure = {kind:'table',rows:[{height:100,cells:[{blocks:[inner]}]}],totalHeight:102,cellSpacingPx:1};
  const blocks = native.describeCellRenderBlocks({blocks:[measure]},{blocks:[{kind:'table'}]},{top:0,bottom:0});
  const cursor=native.createCellSliceCursor(blocks,0);
  near(cursor.advanceLine(0),17);
  near(cursor.advanceLine(1),85);
  near(cursor.minSegmentCost(1),87);
  near(native.computeCellSliceContentHeight(blocks,1,2),87);
  near(native.createCellSliceCursor(blocks,1).advanceLine(1),87);
  near(native.computeCellVisibleHeight({blocks:[measure]},1,1),0);
});
test('embedded fragments expose native scaled resize boundaries and preserve partial-row disabling', () => {
  const measure = fixture(); measure.columnWidths=[100]; measure.totalWidth=100;
  const table={kind:'table',id:'nested-table',rows:measure.rows.map(row=>({cells:[{blocks:[{kind:'paragraph'}]}]}))};
  const render=extra=>native.renderEmbeddedTable({table,measure,availableWidth:200,...extra}).element;
  const full=render();
  assert.ok(full.metadata,'Nested table fragments require native resize metadata');
  assert.deepEqual(full.metadata.columnBoundaries.map(b=>[b.index,b.x,b.width]),[[0,1,200]]);
  assert.equal(full.metadata.rowBoundaries.length,5);
  assert.equal(full.metadata.rowBoundaries[0].resizable,true);
  const partial=render({fromRow:1,toRow:3,partialRow:{rowIndex:1,partialHeight:20}});
  assert.deepEqual(partial.metadata.rowBoundaries.map(b=>[b.index,b.height,b.resizable]),[[1,20,false],[2,45.4,true]]);
});
test('table flow patches match both pinned module builds without ambiguous anchors or marker drift', () => {
  const {patches} = require('../scripts/superdoc-table-flow.cjs');
  const normalized = patches.map(({ marker, before, after }) => ({
    marker, before: before.replaceAll('\r\n', '\n'), after: after.replaceAll('\r\n', '\n'),
  }));
  for (const name of ['src-CQEXB2cH.es.js','src-Di7_QZiy.cjs']) {
    let input = fs.readFileSync(path.join(__dirname,'../node_modules/superdoc/dist/chunks',name),'utf8').replaceAll('\r\n', '\n');
    for (const patch of normalized) {
      if (input.includes(patch.marker)) assert.equal(input.split(patch.after).length-1,1,name+': '+patch.marker);
      else { assert.equal(input.split(patch.before).length-1,1,name+': '+patch.marker); input=input.replace(patch.before,patch.after); }
    }
    for (const patch of normalized) assert.equal(input.split(patch.after).length-1,1,name+': '+patch.marker);
  }
});
