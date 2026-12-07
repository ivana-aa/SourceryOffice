import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { JSDOM } from 'jsdom';
import JSZip from 'jszip';
import { Editor } from 'superdoc/super-editor';
const api = await import('../src/table-resize.js').catch(() => ({}));
const clean = value => JSON.parse(JSON.stringify(value, (key, item) => key === 'sdBlockRev' ? undefined : item));
const cell = (text, props = '') => `<w:tc><w:tcPr>${props}</w:tcPr><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
const table = (rows, grid = [1500,1500]) => `<w:tbl><w:tblPr><w:tblW w:type="auto" w:w="0"/></w:tblPr><w:tblGrid>${grid.map(w=>`<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>${rows.map(row=>`<w:tr>${row}</w:tr>`).join('')}</w:tbl>`;
async function fixture(t, { zoom = 1, nested = false, merged = false, flow = false, rowspan = false, lockedControl = false } = {}) {
  assert.equal(typeof api.attachTableResize, 'function');
  const zip = await JSZip.loadAsync(await fs.readFile(new URL('../public/samples/basic.docx', import.meta.url)));
  let xml = await zip.file('word/document.xml').async('string');
  const inner = table([cell('A')+cell('B'), cell('C')+cell('D')]);
  const content = lockedControl ? `<w:sdt><w:sdtPr><w:id w:val="942"/><w:lock w:val="sdtContentLocked"/></w:sdtPr><w:sdtContent>${inner}</w:sdtContent></w:sdt>` : nested ? table([`<w:tc><w:tcPr/>${inner}<w:p/></w:tc>`], [3000]) : rowspan ? table([cell('A','<w:vMerge w:val="restart"/>')+cell('B'),cell('','<w:vMerge/>')+cell('D')]) : merged ? table([cell('MERGED', '<w:gridSpan w:val="2"/>'), cell('C')+cell('D')]) : inner;
  zip.file('word/document.xml', xml.replace(/<w:body>[\s\S]*?<w:sectPr/, `<w:body>${content}<w:p/><w:sectPr`));
  const editor = await Editor.open(await zip.generateAsync({ type:'nodebuffer' }), { telemetry:{enabled:false} });
  const tables=[]; editor.state.doc.descendants((node,pos)=>{if(node.type.name==='table')tables.push({node,pos});});
  const target=tables.at(-1), dom=new JSDOM('<!doctype html><body><div id="container"><div class="super-editor"><div id="host"></div></div></div></body>',{pretendToBeVisual:true});
  const document=dom.window.document, container=document.getElementById('container'), host=document.getElementById('host'), painted=document.createElement('div');
  painted.className='superdoc-table-fragment'; painted.dataset.sdBlockId=target.node.attrs.sdBlockId; painted.dataset.layoutStory='body';
  painted.style.width='200px';painted.style.height='60px';
  painted.dataset.tableBoundaries=JSON.stringify({columns:[{i:0,x:0,w:100,min:100,r:1},{i:1,x:100,w:100,min:100,r:1}],segments:[[],merged?[{y:30,h:30}]:[{y:0,h:60}]],rows:[{i:0,y:0,h:30,min:10,r:1},{i:1,y:30,h:30,min:10,r:1}]});
  const rect={left:100,top:80,width:200*zoom,height:60*zoom};rect.right=rect.left+rect.width;rect.bottom=rect.top+rect.height;
  painted.getBoundingClientRect=()=>rect;host.append(painted);
  editor.presentationEditor={visibleHost:host,on(){},off(){},zoom};
  if(flow){const block={kind:'table',id:'native-inner',rows:[{cells:[{blocks:[]},{blocks:[]}]},{cells:[{blocks:[]},{blocks:[]}]}]};editor.presentationEditor.getLayoutSnapshot=()=>({blocks:nested?[{kind:'table',id:'native-outer',rows:[{cells:[{blocks:[block]}]}]}]:[block]});painted.dataset.sdBlockId='native-inner';}
  let current=editor,busy=false;const messages=[];
  const ui=api.attachTableResize({getEditor:()=>current,container,isBusy:()=>busy,notify:(...args)=>messages.push(args)});
  const event=(type,x,y,target=document,extra={})=>{const e=new dom.window.MouseEvent(type,{bubbles:true,cancelable:true,clientX:x,clientY:y,button:0,...extra});target.dispatchEvent(e);return e;};
  t.after(()=>{ui.destroy();delete editor.presentationEditor;editor.destroy();dom.window.close();});
  return{editor,target,painted,rect,ui,document,dom,container,host,messages,event,activate(next){current=next;ui.setEditor(next);},busy(value){busy=value;}};
}

test('native metadata hit test uses screen zoom and suppresses merged-cell internal boundaries',async t=>{
  const f=await fixture(t,{zoom:2,merged:true});
  assert.equal(api.hitTableResize(f.painted,300,100),null);
  const hit=api.hitTableResize(f.painted,300,170);assert.equal(hit.axis,'column');assert.equal(hit.index,0);
  assert.equal(api.hitTableResize(f.painted,180,140).axis,'row');
  assert.equal(api.hitTableResize(f.painted,290,170),null,'tolerance stays in screen pixels');
});

test('hover and drag preview preserve native selection, contents and history; Escape cancels',async t=>{
  const f=await fixture(t);const doc=f.editor.state.doc,selection=f.editor.state.selection.toJSON(),depth=f.editor.doc.history.get().undoDepth;
  f.event('mousemove',200,95,f.painted);assert.equal(f.container.dataset.officeTableResizeCursor,'column');
  f.event('pointerdown',200,95,f.painted);f.event('pointermove',225,95);
  const guide=f.document.querySelector('[data-office-table-resize-guide]');assert.ok(guide);assert.equal(guide.style.pointerEvents,'none');assert.equal(guide.style.left,'225px');
  assert.equal(f.editor.state.doc,doc);assert.deepEqual(f.editor.state.selection.toJSON(),selection);assert.equal(f.editor.doc.history.get().undoDepth,depth);
  f.document.dispatchEvent(new f.dom.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
  assert.equal(f.document.querySelector('[data-office-table-resize-guide]'),null);f.event('pointerup',225,95);
  assert.equal(f.editor.state.doc,doc);assert.equal(f.editor.doc.history.get().undoDepth,depth);
});

test('zoomed column drag commits adjacent widths once, preserves model contents and undoes atomically',async t=>{
  const f=await fixture(t,{zoom:2,merged:true});const before=clean(f.editor.state.doc.toJSON()),selection=f.editor.state.selection.toJSON(),depth=f.editor.doc.history.get().undoDepth;
  f.event('pointerdown',300,170,f.painted);f.event('pointermove',320,170);f.event('pointerup',340,170);
  const node=f.editor.state.doc.nodeAt(f.target.pos);assert.deepEqual(node.attrs.grid.map(c=>c.col),[1800,1200]);
  assert.deepEqual(node.child(0).child(0).attrs.colwidth,[120,80]);assert.equal(node.textContent,f.target.node.textContent);
  assert.deepEqual(f.editor.state.selection.toJSON(),selection);assert.equal(f.editor.doc.history.get().undoDepth,depth+1);
  assert.equal(f.editor.commands.undo(),true);assert.deepEqual(clean(f.editor.state.doc.toJSON()),before);
});

test('nested native flow table identity is exact and row drag changes only native row height',async t=>{
  const f=await fixture(t,{nested:true,zoom:.75,flow:true}),doc=f.editor.state.doc,depth=f.editor.doc.history.get().undoDepth;
  f.event('mousedown',140,102.5,f.painted);f.event('mousemove',140,115.25);f.event('mouseup',140,117.5);
  const inner=f.editor.state.doc.nodeAt(f.target.pos),row=inner.child(0);assert.equal(row.attrs.rowHeight,50);
  assert.deepEqual(row.attrs.tableRowProperties.rowHeight,{value:750,rule:'atLeast'});
  assert.deepEqual(f.editor.state.doc.firstChild.attrs,doc.firstChild.attrs);assert.equal(inner.textContent,f.target.node.textContent);
  assert.equal(f.editor.doc.history.get().undoDepth,depth+1);
  const exported=await f.editor.exportDocx({triggerDownload:false});const saved=await JSZip.loadAsync(exported instanceof Blob?await exported.arrayBuffer():exported);
  const xml=await saved.file('word/document.xml').async('string');assert.match(xml,/<w:trHeight[^>]*w:val="750"/);assert.match(xml,/w:hRule="atLeast"/);
});

test('read-only, protected, busy, stale identity, stale layout and switched editors cannot commit',async t=>{
  const f=await fixture(t);const original=f.editor.state.doc;
  f.editor.options.documentMode='viewing';f.event('mousedown',200,95,f.painted);f.event('mouseup',220,95);assert.equal(f.editor.state.doc,original);
  f.editor.options.documentMode='editing';f.busy(true);f.event('mousedown',200,95,f.painted);f.event('mouseup',220,95);assert.equal(f.editor.state.doc,original);f.busy(false);
  f.painted.dataset.sdBlockId='different';f.event('mousedown',200,95,f.painted);f.event('mouseup',220,95);assert.equal(f.editor.state.doc,original);f.painted.dataset.sdBlockId=f.target.node.attrs.sdBlockId;
  f.event('mousedown',200,95,f.painted);f.activate(null);f.event('mouseup',220,95);assert.equal(f.editor.state.doc,original);f.activate(f.editor);
  f.event('mousedown',200,95,f.painted);f.painted.dataset.tableBoundaries='{}';f.event('mouseup',220,95);assert.equal(f.editor.state.doc,original);
});

test('native partial rows and repeated headers keep their non-resizable metadata decision',async t=>{
  const f=await fixture(t);const m=JSON.parse(f.painted.dataset.tableBoundaries);m.rows[0].r=0;f.painted.dataset.tableBoundaries=JSON.stringify(m);
  assert.equal(api.hitTableResize(f.painted,150,110),null);
});

test('rowspan width updates keep logical columns and every native cell content',async t=>{
  const f=await fixture(t,{rowspan:true,flow:true}),original=f.editor.state.doc;
  f.event('mousedown',200,95,f.painted);f.event('mouseup',220,95);
  const node=f.editor.state.doc.nodeAt(f.target.pos);assert.deepEqual(node.child(0).child(0).attrs.colwidth,[120]);assert.deepEqual(node.child(1).child(0).attrs.colwidth,[80]);
  assert.equal(node.child(0).child(0).attrs.rowspan,2);assert.equal(node.textContent,f.target.node.textContent);
  assert.equal(f.editor.commands.undo(),true);assert.deepEqual(clean(f.editor.state.doc.toJSON()),clean(original.toJSON()));
});

test('protection and document changes during drag cancel before a dimension transaction',async t=>{
  const f=await fixture(t);const original=f.editor.state.doc;
  f.editor.doc.protection.setEditingRestriction({mode:'readOnly'});
  f.event('mousedown',200,95,f.painted);f.event('mouseup',220,95);assert.equal(f.editor.state.doc,original);
  f.editor.doc.protection.clearEditingRestriction();
  f.event('mousedown',200,95,f.painted);f.editor.dispatch(f.editor.state.tr.insertText('Z',5));const changed=f.editor.state.doc;
  f.event('mouseup',220,95);assert.equal(f.editor.state.doc,changed);
  assert.equal(f.document.querySelector('[data-office-table-resize-guide]'),null);
});

test('ordinary content clicks do not lose pointer ownership or alter selection',async t=>{
  const f=await fixture(t);const before=f.editor.state.doc;let received=0;f.painted.addEventListener('pointerdown',()=>received++);
  const e=f.event('pointerdown',150,95,f.painted);assert.equal(e.defaultPrevented,false);assert.equal(received,1);assert.equal(f.editor.state.doc,before);
  f.event('pointerdown',200,95,f.painted);f.dom.window.dispatchEvent(new f.dom.window.Event('blur'));f.event('pointerup',230,95);assert.equal(f.editor.state.doc,before);
});

test('right-edge growth is bounded by the native page content margin',async t=>{
  const f=await fixture(t),page=f.document.createElement('div');page.className='superdoc-page';page.dataset.pageIndex='0';page.getBoundingClientRect=()=>({left:50,top:0,right:450,bottom:600,width:400,height:600});f.painted.replaceWith(page);page.append(f.painted);
  f.editor.presentationEditor.getPages=()=>[{size:{w:400,h:600},margins:{left:50,right:50}}];
  f.event('mousedown',300,95,f.painted);f.event('mouseup',500,95);
  assert.deepEqual(f.editor.state.doc.nodeAt(f.target.pos).attrs.grid.map(c=>c.col),[1500,3000]);
});

test('table dimensions inside a locked content control remain protected',async t=>{
  const f=await fixture(t,{lockedControl:true}),before=f.editor.state.doc,depth=f.editor.doc.history.get().undoDepth;
  assert.equal(before.firstChild.attrs.lockMode,'sdtContentLocked');f.event('mousedown',200,95,f.painted);f.event('mouseup',220,95);
  assert.equal(f.editor.state.doc,before);assert.equal(f.editor.doc.history.get().undoDepth,depth);
});
