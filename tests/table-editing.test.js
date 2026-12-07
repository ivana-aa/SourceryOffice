import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { JSDOM } from 'jsdom';
import { EventEmitter } from 'node:events';
import { capturePrintSnapshot } from '../src/basic-page.js';
const module = await import('../src/table-editing.js').catch(error => { if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error; return {}; });

function fixture(t, { cells, zoom = 1, mode = 'editing' } = {}) {
  assert.equal(typeof module.attachTableEditing, 'function', 'table editing adapter must be implemented');
  const dom = new JSDOM('<!doctype html><section id="viewport"><div id="documents"><div class="engine-stage"><div class="superdoc-page" style="width:816px;height:1056px"><div class="superdoc-table-fragment" data-layout-story="body" style="position:absolute;width:200px;height:60px"></div></div></div></div></section>', { pretendToBeVisual: true });
  const { document } = dom.window, container = document.querySelector('#documents'), table = container.querySelector('.superdoc-table-fragment');
  table.style.transform = `scale(${zoom})`;
  for (const item of cells ?? [{ x: 0, y: 0, w: 100, h: 30 }, { x: 100, y: 0, w: 100, h: 30 }]) {
    const cell = document.createElement('div');
    Object.assign(cell.style, { position: 'absolute', overflow: 'hidden', left: item.x+'px', top: item.y+'px', width: item.w+'px', height: item.h+'px', ...item.style });
    cell.innerHTML = '<div class="superdoc-line" data-pm-start="4"><span class="superdoc-text-run">Native cell text</span></div>';
    table.append(cell);
  }
  const editor = Object.assign(new EventEmitter(), { options: { documentMode: mode }, presentationEditor: new EventEmitter() });
  let current = editor;
  const adapter = module.attachTableEditing({ getEditor: () => current, container });
  adapter.setEditor(editor);
  const flush = () => new Promise(resolve => dom.window.requestAnimationFrame(() => resolve()));
  t.after(() => { adapter.destroy(); dom.window.close(); });
  return { dom, document, container, table, editor, adapter, flush, setCurrent: next => { current = next; } };
}
const lines = table => [...table.querySelectorAll('[data-office-table-guides] line')].map(line => ['x1','y1','x2','y2'].map(key => Number(line.getAttribute(key))));

test('borderless cells get one faint view-only guide per shared edge without changing native cell styles', async t => {
  const f = fixture(t), before = [...f.table.children].map(cell => cell.getAttribute('style'));
  await f.flush();
  assert.equal(lines(f.table).length, 5);
  assert.deepEqual([...f.table.children].filter(el => !el.hasAttribute('data-office-table-guides')).map(cell => cell.getAttribute('style')), before);
  const guide = f.table.querySelector('[data-office-table-guides]');
  assert.equal(guide.getAttribute('data-office-ui'), 'table-guides');
  assert.equal(guide.style.pointerEvents, 'none');
  assert.equal(guide.getAttribute('aria-hidden'), 'true');
});

test('actual visible borders suppress guides, including a border owned by the neighboring cell', async t => {
  const f = fixture(t, { cells: [{ x:0,y:0,w:100,h:30,style:{border:'1px solid black'} }, { x:100,y:0,w:100,h:30,style:{border:'none'} }] });
  await f.flush();
  assert.deepEqual(lines(f.table).sort(), [[100,0,200,0],[100,30,200,30],[200,0,200,30]].sort());
});

test('merged cells follow actual painted rectangles without false internal horizontal lines', async t => {
  const f = fixture(t, { cells: [{x:0,y:0,w:100,h:60},{x:100,y:0,w:100,h:30},{x:100,y:30,w:100,h:30}] });
  await f.flush();
  assert.ok(lines(f.table).some(line => String(line) === '100,30,200,30'));
  assert.ok(!lines(f.table).some(([x1,y1,x2,y2]) => y1===30 && y2===30 && x1<100 && x2>0));
});

test('zoom inherits table transform and guide stroke remains one screen pixel', async t => {
  const f = fixture(t, { zoom:1.5 }); await f.flush();
  assert.equal(f.table.querySelector('[data-office-table-guides]').getAttribute('viewBox'), '0 0 200 60');
  assert.ok([...f.table.querySelectorAll('[data-office-table-guides] line')].every(line => line.getAttribute('vector-effect') === 'non-scaling-stroke'));
  f.table.style.transform='scale(.75)'; f.editor.presentationEditor.emit('layoutUpdated'); await f.flush();
  assert.equal(lines(f.table).length,5);
});

test('guides stay out of captured print/PDF snapshots while real borders remain', async t => {
  const f = fixture(t, {cells:[{x:0,y:0,w:200,h:60,style:{borderTop:'2px solid black'}}]}); await f.flush();
  const snapshot = await capturePrintSnapshot(f.container);
  const json = JSON.stringify(snapshot);
  assert.doesNotMatch(json, /table-guides|stroke-dasharray|non-scaling-stroke/);
  assert.match(json, /Native cell text/);
  assert.match(json, /"border-top-style":"solid"/);
});

test('native text pointers and resize/drawing handles keep their event ownership', async t => {
  const f = fixture(t); await f.flush();
  for (const target of [f.table.querySelector('.superdoc-text-run'), f.table.appendChild(f.document.createElement('button'))]) {
    let received = 0; target.addEventListener('pointerdown', () => received++);
    const event = new f.dom.window.MouseEvent('pointerdown', { bubbles:true,cancelable:true,button:0 });
    target.dispatchEvent(event);
    assert.equal(received,1); assert.equal(event.defaultPrevented,false);
  }
});

test('switch/destroy clear old guides and subscriptions, while viewing mode shows no guides', async t => {
  const f=fixture(t); await f.flush(); assert.ok(lines(f.table).length);
  f.setCurrent(null); f.editor.presentationEditor.emit('layoutUpdated'); await f.flush(); assert.equal(lines(f.table).length,0);
  f.setCurrent(f.editor); f.editor.options.documentMode='viewing'; f.adapter.setEditor(f.editor); await f.flush(); assert.equal(lines(f.table).length,0);
  f.editor.options.documentMode='editing'; f.editor.emit('documentModeChange'); await f.flush(); assert.ok(lines(f.table).length);
  f.adapter.destroy(); assert.equal(lines(f.table).length,0); assert.equal(f.editor.presentationEditor.listenerCount('layoutUpdated'),0);
});

test('screen-only stylesheet also excludes editing guides from browser print', async () => {
  let css=''; try { css=await fs.readFile(new URL('../src/table-editing.css',import.meta.url),'utf8'); } catch {}
  assert.match(css, /@media\s+print[\s\S]*data-office-table-guides[\s\S]*display:\s*none\s*!important/);
});

test('view-only guides preserve actual DOCX nil borders, merged cells, selection and undo history on export', async t => {
  const { Editor } = await import('superdoc/super-editor');
  const { undoDepth } = await import('@tiptap/pm/history');
  const { default: JSZip } = await import('jszip');
  const zip=await JSZip.loadAsync(await fs.readFile(new URL('../public/samples/basic.docx',import.meta.url)));
  let xml=await zip.file('word/document.xml').async('string');
  const nil=['top','bottom','left','right','insideH','insideV'].map(side=>`<w:${side} w:val="nil"/>`).join('');
  const content=`<w:tbl><w:tblPr><w:tblBorders>${nil}</w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>MERGED BORDERLESS</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:p/>`;
  xml=xml.replace(/<w:body>[\s\S]*?<w:sectPr/,`<w:body>${content}<w:sectPr`);zip.file('word/document.xml',xml);
  const e=await Editor.open(await zip.generateAsync({type:'nodebuffer'}),{telemetry:{enabled:false}});t.after(()=>e.destroy());
  const f=fixture(t,{cells:[{x:0,y:0,w:200,h:60}]});f.adapter.setEditor(null);
  const adapter=module.attachTableEditing({getEditor:()=>e,container:f.container});t.after(()=>adapter.destroy());
  const doc=e.state.doc,selection=e.state.selection.toJSON(),depth=undoDepth(e.state);
  await f.flush();assert.ok(lines(f.table).length);
  assert.equal(e.state.doc,doc);assert.deepEqual(e.state.selection.toJSON(),selection);assert.equal(undoDepth(e.state),depth);
  const exported=await e.exportDocx({triggerDownload:false});
  const output=await JSZip.loadAsync(exported instanceof Blob?await exported.arrayBuffer():exported);
  const saved=await output.file('word/document.xml').async('string');
  assert.doesNotMatch(saved,/table-guides|stroke-dasharray/);assert.match(saved,/w:gridSpan[^>]*w:val="2"/);
  for(const side of ['top','bottom','left','right','insideH','insideV']) assert.match(saved,new RegExp(`<w:${side}[^>]*w:val="nil"`));
});

test('native compound-border paint suppresses guides when its cell border is intentionally transparent', async t => {
  const f=fixture(t,{cells:[{x:0,y:0,w:200,h:60,style:{borderTop:'3px solid transparent'}}]});
  const rect=f.document.createElement('div');rect.className='superdoc-compound-border-rect';rect.style.borderTop='1px solid black';f.table.append(rect);
  await f.flush();
  assert.ok(!lines(f.table).some(([,y1,,y2])=>y1===0 && y2===0));
  assert.equal(lines(f.table).length,3);
});

async function nativeTableRange() {
  const {runInNewContext}=await import('node:vm');
  const chunks=new URL('../node_modules/superdoc/dist/chunks/',import.meta.url);
  const name=(await fs.readdir(chunks)).find(name=>/^src-.*\.es\.js$/.test(name));
  const source=await fs.readFile(new URL(name,chunks),'utf8');
  const between=(a,b)=>source.slice(source.indexOf(a),source.indexOf(b,source.indexOf(a)));
  const context={};
  runInNewContext(between('function getEmbeddedRowLines(', 'function getCellPadding(')+
    between('function getCellTotalLines(', 'var ROW_HEIGHT_EPSILON')+
    between('const extractBlockPmRange =', 'function layoutTextboxContent(')+
    between('function mergePmRange(', 'function applyTableFragmentPmRange(')+
    ';globalThis.range=computeTableFragmentPmRange;',context);
  return (...args)=>JSON.parse(JSON.stringify(context.range(...args)));
}
function nestedRangeFixture() {
  const para=(from,to)=>({block:{kind:'paragraph',attrs:{pmStart:from,pmEnd:to}},measure:{kind:'paragraph',lines:[]}});
  const rows=[para(10,30),para(50,80),para(100,130)].map(item=>({block:{cells:[{blocks:[item.block],colSpan:2}]},measure:{height:30,cells:[{blocks:[item.measure]}]}}));
  const nested={kind:'table',attrs:{},rows:rows.map(row=>row.block)},nestedMeasure={kind:'table',rows:rows.map(row=>row.measure)};
  return {block:{rows:[{cells:[{blocks:[nested]}]}]},measure:{rows:[{cells:[{blocks:[nestedMeasure]}]}]}};
}

test('native table selection bounds include nested merged table text instead of dropping its empty table attrs', async()=>{
  const range=await nativeTableRange(),f=nestedRangeFixture();
  assert.deepEqual(range(f.block,f.measure,0,1),{pmStart:10,pmEnd:130});
});

test('native continuation table bounds include only the nested rows rendered on that page', async()=>{
  const range=await nativeTableRange(),f=nestedRangeFixture();
  assert.deepEqual(range(f.block,f.measure,0,1,{rowIndex:0,fromLineByCell:[1],toLineByCell:[2]}),{pmStart:50,pmEnd:80});
});

test('native partial-row bounds recurse through multiple nested table levels',async()=>{
  const range=await nativeTableRange(),f=nestedRangeFixture();
  const nested={kind:'table',attrs:{},rows:f.block.rows},nestedMeasure={kind:'table',rows:f.measure.rows};
  const block={rows:[{cells:[{blocks:[nested]}]}]},measure={rows:[{cells:[{blocks:[nestedMeasure]}]}]};
  assert.deepEqual(range(block,measure,0,1,{rowIndex:0,fromLineByCell:[1],toLineByCell:[2]}),{pmStart:50,pmEnd:80});
});

test('borderless native cells with visible overflow for content controls still receive guides',async t=>{
  const f=fixture(t,{cells:[{x:0,y:0,w:200,h:60,style:{overflow:'visible',paddingLeft:'4px'}}]});await f.flush();assert.equal(lines(f.table).length,4);
});

test('virtualized tables mounted after the layout event receive guides without an observer repaint loop',async t=>{
  const f=fixture(t);await f.flush();
  const replacement=f.table.cloneNode(true);replacement.querySelector('[data-office-table-guides]')?.remove();
  f.table.replaceWith(replacement);
  await new Promise(resolve=>f.dom.window.setTimeout(resolve,0));await f.flush();
  const guide=replacement.querySelector('[data-office-table-guides]');assert.ok(guide,'late native page mount must paint guides without a layoutUpdated event');
  await f.flush();await f.flush();
  assert.equal(replacement.querySelector('[data-office-table-guides]'),guide,'the adapter must ignore its own SVG mutations');
});

test('opening unlock on an inert ancestor outside the observed document container repaints guides',async t=>{
  const f=fixture(t),viewport=f.container.parentElement;
  viewport.setAttribute('inert','');await f.flush();assert.equal(lines(f.table).length,0);
  viewport.removeAttribute('inert');await new Promise(resolve=>f.dom.window.setTimeout(resolve,0));await f.flush();
  assert.equal(lines(f.table).length,5,'opening completion must repaint without requiring a document edit or zoom');
});
