const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const { spawnSync } = require('node:child_process');
const original = 'return `${block.id}:table:${contentHash}${tableAttrsKey}`;';
const marker = '/* OfficeLab: table geometry participates in the measure cache key. */';
const fontSlots = require('../scripts/superdoc-font-slots.cjs');
const justify = require('../scripts/superdoc-cjk-justify.cjs');
const fontOriginals = fontSlots.patches.map(patch=>patch.before).join('\n');
const fontPatched = fontSlots.patches.map(patch=>patch.after).join('\n');
const drawingOriginals = [
  ...Object.values(require('../scripts/superdoc-cell-selection.cjs').originals),
  ...require('../scripts/superdoc-cjk-wrap.cjs').patches.map(patch => patch.before),
  ...justify.patches.map(patch=>patch.before),
  ...require('../scripts/superdoc-pointer-selection.cjs').patches.map(patch => patch.before),
  ...require('../scripts/superdoc-table-flow.cjs').patches.map(patch => patch.before),
  ...require('../scripts/superdoc-virtual-spacers.cjs').patches.map(patch => patch.before),
  'if (shouldScrollIntoView) {\n\t\t\tconst head = activeEditor?.view?.state?.selection?.head ?? to;',
  'if (className) img.classList.add(className);',
  'var renderedBlockImageVersion = (image) => [',
  'logHitChain(hitChain);',
  'if (blockStart < toLine && blockEnd > fromLine) mergePmRange(range, extractBlockPmRange(block));',
  'imageBlockId: tableBlock.id,',
  'let leftBoundary = 0;',
  'const paragraphAnchorBaseY = computeParagraphLayoutStartY({',
  'let narrowestWidth = columnWidth;',
  'const x = computeTableAnchorX(anchor, columnIndex, currentColumns, tableWidth, currentMargins, currentPageWidth);',
  'function isAnchoredTableFullWidth(block, measure, columnWidth) {',
  'function resolveFloatingTableAnchorResolution(blocks, measures, len, tableIndex, tableBlock, paragraphIndexById) {',
  'const shouldPreLayoutSquareTable = (entry) => entry.lineScopedOnAnchor === true && !paragraphWillSpanPages;',
].join('\n');
function fixture(t, source = original, version = require('../package.json').dependencies.superdoc) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'officelab-patch-'));
  t.after(() => {
    const target = path.resolve(dir);
    assert.ok(target.startsWith(path.join(path.resolve(os.tmpdir()), 'officelab-patch-')));
    fs.rmSync(target, { recursive: true, force: true });
  });
  fs.mkdirSync(path.join(dir, 'scripts'));
  fs.copyFileSync(path.join(__dirname, '../scripts/patch-superdoc.cjs'), path.join(dir, 'scripts/patch-superdoc.cjs'));
  fs.copyFileSync(path.join(__dirname, '../scripts/superdoc-cell-selection.cjs'), path.join(dir, 'scripts/superdoc-cell-selection.cjs'));
  fs.copyFileSync(path.join(__dirname, '../scripts/superdoc-font-slots.cjs'), path.join(dir, 'scripts/superdoc-font-slots.cjs'));
  fs.copyFileSync(path.join(__dirname, '../scripts/superdoc-cjk-wrap.cjs'), path.join(dir, 'scripts/superdoc-cjk-wrap.cjs'));
  fs.copyFileSync(path.join(__dirname, '../scripts/superdoc-pointer-selection.cjs'), path.join(dir, 'scripts/superdoc-pointer-selection.cjs'));
  fs.copyFileSync(path.join(__dirname, '../scripts/superdoc-table-flow.cjs'), path.join(dir, 'scripts/superdoc-table-flow.cjs'));
  fs.copyFileSync(path.join(__dirname, '../scripts/superdoc-virtual-spacers.cjs'), path.join(dir, 'scripts/superdoc-virtual-spacers.cjs'));
  fs.copyFileSync(path.join(__dirname, '../scripts/superdoc-cjk-justify.cjs'), path.join(dir, 'scripts/superdoc-cjk-justify.cjs'));
  const installed = path.join(dir, 'node_modules/superdoc');
  fs.mkdirSync(path.join(installed, 'dist/chunks'), { recursive: true });
  fs.writeFileSync(path.join(installed, 'package.json'), JSON.stringify({ version }));
  const geometryFiles = ['src-test.es.js', 'src-test.cjs'].map(name => path.join(installed, 'dist/chunks', name));
  geometryFiles.forEach(file => {let input=source+'\n'+drawingOriginals;if(file.endsWith('.cjs'))for(const patch of justify.patches)input=input.replace(patch.before,patch.beforeCjs);fs.writeFileSync(file,input);});
  const fontFiles = ['SuperConverter-test.es.js', 'SuperConverter-test.cjs'].map(name => path.join(installed, 'dist/chunks', name));
  fontFiles.forEach(file => fs.writeFileSync(file, fontOriginals));
  return { run: () => spawnSync(process.execPath, [path.join(dir, 'scripts/patch-superdoc.cjs')], { encoding: 'utf8' }), files: [...geometryFiles,...fontFiles], geometryFiles, fontFiles };
}
test('dependency patch applies to both module builds and is idempotent', t => {
  const f = fixture(t);
  assert.equal(f.run().status, 0);
  const first = f.files.map(file => fs.readFileSync(file, 'utf8'));
  assert.ok(f.geometryFiles.every(file => fs.readFileSync(file,'utf8').includes('geometryKey')));
  assert.ok(f.geometryFiles.every(file => fs.readFileSync(file,'utf8').includes('OfficeLab: drawn table; v1')));
  assert.ok(f.fontFiles.every(file => fs.readFileSync(file,'utf8') === fontPatched));
  assert.equal(f.run().status, 0);
  assert.deepEqual(f.files.map(file => fs.readFileSync(file, 'utf8')), first);
});
test('a marker with unpatched or drifted code is rejected', t => {
  const f = fixture(t, marker + '\n' + original);
  assert.notEqual(f.run().status, 0);
});
test('another SuperDoc version is rejected before modifying files', t => {
  const f = fixture(t, original, '2.0.0');
  assert.notEqual(f.run().status, 0);
  assert.ok(f.geometryFiles.every(file => fs.readFileSync(file, 'utf8') === (file.endsWith('.cjs')?justify.patches.reduce((s,p)=>s.replace(p.before,p.beforeCjs),original+'\n'+drawingOriginals):original+'\n'+drawingOriginals)));
  assert.ok(f.fontFiles.every(file => fs.readFileSync(file, 'utf8') === fontOriginals));
});

test('converter drift rejects every module group before any geometry or font file is written', t => {
  const f=fixture(t);
  fs.writeFileSync(f.fontFiles[1],fontOriginals.replace('delete normalized.eastAsiaFontFamily','delete normalized.changedFontSlot'));
  const before=f.files.map(file=>fs.readFileSync(file,'utf8'));
  assert.notEqual(f.run().status,0);
  assert.deepEqual(f.files.map(file=>fs.readFileSync(file,'utf8')),before);
});

test('drift in a drawing patch rejects both module builds without a partial write', t => {
  const f = fixture(t);
  const corrupt = fs.readFileSync(f.files[1], 'utf8').replace('const shouldPreLayoutSquareTable', 'const changedPredicate');
  fs.writeFileSync(f.files[1], corrupt);
  const before = f.files.map(file => fs.readFileSync(file, 'utf8'));
  assert.notEqual(f.run().status, 0);
  assert.deepEqual(f.files.map(file => fs.readFileSync(file, 'utf8')), before);
});
