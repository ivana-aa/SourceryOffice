import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import JSZip from 'jszip';
import { JSDOM } from 'jsdom';
import { Editor } from 'superdoc/super-editor';
import * as image from '../src/basic-image.js';

const move = await import('../src/image-move.js').catch(() => ({}));
const modes = ['square', 'tight', 'through', 'topBottom', 'behind', 'inFront'];
const clean = value => JSON.parse(JSON.stringify(value, (key,value)=>key==='sdBlockRev'?undefined:value));
async function editorFixture(mode='through') {
  const editor=await Editor.open(await fs.readFile(new URL('../public/samples/basic.docx',import.meta.url)),{telemetry:{enabled:false}});
  const selected=image.selectImage(editor,image.listImages(editor)[0].id); image.setImageWrap(editor,selected,mode);
  return {editor,snapshot:image.captureSelectedImage(editor)};
}

test('all six floating wraps move by native offsets with one undo and identical media/wrap/size',async()=>{
  assert.equal(typeof image.moveImageFromDrag,'function');
  for(const mode of modes){const {editor,snapshot}=await editorFixture(mode);try{
    const before=clean(editor.state.doc.toJSON()),depth=editor.doc.history.get().undoDepth;
    image.moveImageFromDrag(editor,snapshot,{horizontal:40,top:-25});
    const after=image.captureSelectedImage(editor);
    assert.deepEqual(after.node.attrs.wrap,snapshot.node.attrs.wrap,mode);
    assert.deepEqual(after.node.attrs.size,snapshot.node.attrs.size,mode);
    assert.equal(after.node.attrs.src,snapshot.node.attrs.src,mode);
    assert.equal(after.node.attrs.marginOffset.horizontal,40,mode); assert.equal(after.node.attrs.marginOffset.top,-25,mode);
    assert.equal(editor.doc.history.get().undoDepth,depth+1,mode);
    assert.equal(editor.commands.undo(),true);assert.deepEqual(clean(editor.state.doc.toJSON()),before,mode);
    assert.equal(editor.commands.redo(),true);
    const bytes=await editor.exportDocx(),zip=await JSZip.loadAsync(bytes),xml=await zip.file('word/document.xml').async('string');
    assert.match(xml,/<wp:posOffset>381000<\/wp:posOffset>/);assert.match(xml,/<wp:posOffset>-238125<\/wp:posOffset>/);
    const reopened=await Editor.open(bytes,{telemetry:{enabled:false}});try{
      const restored=image.selectImage(reopened,image.listImages(reopened)[0].id);
      assert.equal(restored.node.attrs.marginOffset.horizontal,40);assert.equal(restored.node.attrs.marginOffset.top,-25);
      assert.equal(restored.node.attrs.wrap.type,snapshot.node.attrs.wrap.type);
    }finally{reopened.destroy();}
  }finally{editor.destroy();}}
});

test('moving an anchor to another body paragraph retains text and exact image identity in one undo',async()=>{
  assert.equal(typeof image.moveImageFromDrag,'function');
  const {editor,snapshot}=await editorFixture();try{
    const before=clean(editor.state.doc.toJSON()),text=editor.state.doc.textContent,depth=editor.doc.history.get().undoDepth;
    image.moveImageFromDrag(editor,snapshot,{horizontal:50,top:30,targetPos:3});
    const after=image.captureSelectedImage(editor);assert.equal(after.id,snapshot.id);assert.ok(after.pos<snapshot.pos);
    assert.equal(editor.state.doc.resolve(after.pos).node(1).type.name,'paragraph');
    assert.equal(editor.state.doc.textContent,text);assert.equal(editor.doc.history.get().undoDepth,depth+1);
    assert.equal(editor.commands.undo(),true);assert.deepEqual(clean(editor.state.doc.toJSON()),before);
  }finally{editor.destroy();}
});

test('stale/protected snapshots and invalid/non-paragraph destinations cannot move an image',async()=>{
  assert.equal(typeof image.moveImageFromDrag,'function');
  const {editor,snapshot}=await editorFixture();try{
    for(const patch of [{horizontal:NaN,top:0},{horizontal:0,top:90000},{horizontal:0,top:0,targetPos:0}]){
      const before=editor.state.doc;assert.throws(()=>image.moveImageFromDrag(editor,snapshot,patch));assert.equal(editor.state.doc,before);
    }
    editor.doc.protection.setEditingRestriction({mode:'readOnly'});const before=editor.state.doc;
    assert.throws(()=>image.moveImageFromDrag(editor,snapshot,{horizontal:20,top:30}));assert.equal(editor.state.doc,before);
  }finally{editor.destroy();}
});

async function pointerFixture({mode='through',zoom=2}={}) {
  assert.equal(typeof move.attachImageMove,'function');
  const {editor,snapshot}=await editorFixture(mode),dom=new JSDOM('<!doctype html><body><div id="container"><div class="super-editor"><div class="superdoc-page" data-page-index="0"></div><div class="superdoc-page" data-page-index="1"></div></div></div></body>',{pretendToBeVisual:true});
  const document=dom.window.document,container=document.querySelector('#container'),host=container.firstElementChild,pages=[...host.children];
  pages[0].getBoundingClientRect=()=>({left:10,top:20,width:800*zoom,height:1000*zoom,right:10+800*zoom,bottom:20+1000*zoom});
  pages[1].getBoundingClientRect=()=>({left:10,top:2200,width:800*zoom,height:1000*zoom,right:10+800*zoom,bottom:2200+1000*zoom});
  const img=document.createElement('img');img.className='superdoc-table-image';img.dataset.pmStart=String(snapshot.pos);img.dataset.pmEnd=String(snapshot.pos+1);img.dataset.sdImageId=snapshot.id;img.dataset.nodeType='image';img.src=editor.storage.image.media[snapshot.node.attrs.src]??snapshot.node.attrs.src;
  const rect={left:110,top:180,width:snapshot.width*zoom,height:snapshot.height*zoom};rect.right=rect.left+rect.width;rect.bottom=rect.top+rect.height;img.getBoundingClientRect=()=>rect;pages[0].append(img);
  editor.presentationEditor={visibleHost:host,zoom,coordsAtPos:pos=>({left:110,top:pos<20?2300:180,right:111,bottom:pos<20?2320:200,width:1,height:20}),hitTest:()=>({pos:3,pageIndex:1,column:0}),getLayoutSnapshot:()=>({layout:{pages:[{margins:{left:50,top:80}},{margins:{left:50,top:80}}]}})};
  let current=editor,busy=false;const errors=[];const ui=move.attachImageMove({getEditor:()=>current,container,isBusy:()=>busy,notify:(message,error)=>errors.push({message,error})});
  const pointer=(type,x,y,target=img)=>target.dispatchEvent(new dom.window.MouseEvent(type,{bubbles:true,cancelable:true,button:0,clientX:x,clientY:y}));
  return{editor,snapshot,dom,document,container,host,pages,img,rect,ui,errors,pointer,activate(value){current=value;ui.setEditor(value);},busy(value){busy=value;},close(){ui.destroy();editor.destroy();dom.window.close();}};
}

test('floating body drag previews at screen coordinates and commits zoom-adjusted offsets only on pointerup',async()=>{
  const f=await pointerFixture();try{
    const before=f.editor.state.doc,depth=f.editor.doc.history.get().undoDepth;
    f.pointer('pointerdown',130,200);f.pointer('pointermove',210,240,f.document);
    const preview=f.document.querySelector('[data-office-image-move-preview]');assert.ok(preview);assert.equal(f.editor.state.doc,before);
    assert.match(preview.style.transform,/80px, 40px/);
    f.pointer('pointerup',210,240,f.document);
    const after=image.captureSelectedImage(f.editor);assert.equal(after.node.attrs.marginOffset.horizontal,40);assert.equal(after.node.attrs.marginOffset.top,20);
    assert.equal(f.editor.doc.history.get().undoDepth,depth+1);assert.equal(f.document.querySelector('[data-office-image-move-preview]'),null);
    assert.equal(f.editor.commands.undo(),true);assert.equal(image.captureSelectedImage(f.editor).node.attrs.marginOffset.horizontal??0,0);
  }finally{f.close();}
});

test('cross-page drag reanchors the image once and uses destination paragraph geometry, not document scroll distance',async()=>{
  const f=await pointerFixture();try{
    const before=f.editor.state.doc,depth=f.editor.doc.history.get().undoDepth;
    f.pointer('pointerdown',130,200);f.pointer('pointermove',250,2390,f.document);
    assert.equal(f.editor.state.doc,before);f.pointer('pointerup',250,2390,f.document);
    const after=image.captureSelectedImage(f.editor);assert.equal(after.id,f.snapshot.id);assert.ok(after.pos<f.snapshot.pos);
    assert.equal(after.node.attrs.marginOffset.horizontal,60);assert.equal(after.node.attrs.marginOffset.top,35);
    assert.equal(after.node.attrs.wrap.type,'Through');assert.equal(f.editor.doc.history.get().undoDepth,depth+1);
  }finally{f.close();}
});

test('Escape, pointercancel, activation roundtrip, protection and busy state restore preview without a move commit',async()=>{
  for(const reason of ['escape','pointercancel','activation','protection','busy']){const f=await pointerFixture();try{
    f.pointer('pointerdown',130,200);f.pointer('pointermove',210,240,f.document);
    if(reason==='escape')f.document.dispatchEvent(new f.dom.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
    if(reason==='pointercancel')f.pointer('pointercancel',210,240,f.document);
    if(reason==='activation'){f.activate(null);f.activate(f.editor);}
    if(reason==='protection')f.editor.doc.protection.setEditingRestriction({mode:'readOnly'});
    if(reason==='busy')f.busy(true);
    const before=f.editor.state.doc;f.pointer('pointerup',210,240,f.document);
    assert.equal(f.editor.state.doc,before,reason);assert.equal(f.document.querySelector('[data-office-image-move-preview]'),null,reason);assert.equal(f.img.style.visibility,'',reason);
  }finally{f.close();}}
});

test('inline images, text and existing resize/table handles keep their own pointer path; stale IDs cannot start movement',async()=>{
  const f=await pointerFixture();try{
    let native=0;f.host.addEventListener('pointerdown',()=>native++);
    f.img.dataset.sdImageId='stale';f.pointer('pointerdown',130,200);f.pointer('pointermove',210,240,f.document);assert.equal(f.document.querySelector('[data-office-image-move-preview]'),null);
    f.img.dataset.sdImageId=f.snapshot.id;
    const text=f.document.createElement('span');f.pages[0].append(text);f.pointer('pointerdown',130,200,text);assert.equal(native,2);
    image.setImageInline(f.editor,image.captureSelectedImage(f.editor));f.pointer('pointerdown',130,200);assert.equal(native,3);
  }finally{f.close();}
});

test('behind-text images have an explicit selected-image grip so text hits remain available',async()=>{
  const f=await pointerFixture({mode:'behind'});try{
    const grip=f.document.querySelector('[data-office-image-move-grip]');assert.equal(grip.hidden,false);
    const before=f.editor.state.doc;
    f.pointer('pointerdown',130,200,grip);f.pointer('pointermove',210,240,f.document);
    assert.equal(f.editor.state.doc,before);f.pointer('pointerup',210,240,f.document);
    const after=image.captureSelectedImage(f.editor);assert.equal(after.node.attrs.wrap.type,'None');assert.equal(after.node.attrs.wrap.attrs.behindDoc,true);
    assert.equal(after.node.attrs.marginOffset.horizontal,40);
  }finally{f.close();}
});
