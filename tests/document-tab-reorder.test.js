import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';

const api=await import('../src/document-tab-reorder.js').catch(()=>({}));
function fixture(t,{reduced=false}={}){
 const dom=new JSDOM('<header><div id="tabs">'+['a','b','c'].map(id=>`<div class="document-tab" data-document-id="${id}"><button role="tab"><span>${id}</span></button><button class="document-tab-close">×</button></div>`).join('')+'<button id="document-tab-new">+</button></div></header>'),document=dom.window.document,container=document.querySelector('#tabs'),reorders=[],animations=[],clicks=[];
 dom.window.matchMedia=()=>({matches:reduced});
 const tabs=()=>[...container.querySelectorAll('.document-tab')],order=()=>tabs().map(item=>item.dataset.documentId),label=id=>container.querySelector(`[data-document-id="${id}"] [role=tab]`);
 for(const tab of tabs()){
  tab.getBoundingClientRect=()=>{const left=tabs().indexOf(tab)*100-container.scrollLeft;return{left,right:left+100,top:0,bottom:36,width:100,height:36};};
  tab.animate=(frames,options)=>{const animation={finished:Promise.resolve(),cancel(){this.canceled=true;}};animations.push({id:tab.dataset.documentId,frames,options,animation});return animation;};
  label(tab.dataset.documentId).onclick=()=>clicks.push(tab.dataset.documentId);
 }
 container.getBoundingClientRect=()=>({left:0,right:320,top:0,bottom:40,width:320,height:40});
 const ui=api.attachDocumentTabReorder({container,onReorder:ids=>reorders.push(ids)});t.after(()=>{ui.destroy();dom.window.close();});
 const pointer=(type,target=dom.window,x=20,y=18,extra={})=>{const event=new dom.window.MouseEvent(type,{button:0,clientX:x,clientY:y,bubbles:true,cancelable:true,...extra});Object.defineProperty(event,'pointerId',{value:1});target.dispatchEvent(event);return event;};
 return{dom,document,container,ui,order,label,pointer,reorders,animations,clicks};
}
test('tab labels retain ordinary clicks below six pixels and preview insertion with animated neighbours above it',t=>{
 const f=fixture(t),original=f.label('a');f.pointer('pointerdown',original,20);f.pointer('pointermove',f.dom.window,25);f.pointer('pointerup');original.click();
 assert.deepEqual(f.clicks,['a']);assert.deepEqual(f.reorders,[]);assert.deepEqual(f.order(),['a','b','c']);
 f.pointer('pointerdown',original,20);f.pointer('pointermove',f.dom.window,170);
 assert.deepEqual(f.order(),['b','a','c']);assert.deepEqual(f.reorders,[]);assert.equal(f.label('a'),original);
 assert.ok(f.animations.some(item=>item.id==='b'&&item.frames[0].transform.includes('100px')));
 f.pointer('pointermove',f.dom.window,170);assert.deepEqual(f.order(),['b','a','c'],'animated neighbours must not oscillate at a stationary pointer');
});
test('a drop commits exactly once and suppresses only its generated label click',t=>{
 const f=fixture(t),label=f.label('a');f.pointer('pointerdown',label,20);f.pointer('pointermove',f.dom.window,290);f.pointer('pointerup');
 assert.deepEqual(f.order(),['b','c','a']);assert.deepEqual(f.reorders,[['b','c','a']]);assert.equal(f.container.lastElementChild.id,'document-tab-new');
 label.click();assert.deepEqual(f.clicks,[]);label.click();assert.deepEqual(f.clicks,['a']);
});
test('pointer cancellation, Escape and disposal restore the original order without committing',t=>{
 const f=fixture(t);
 for(const finish of ['pointercancel','Escape','destroy']){
  f.pointer('pointerdown',f.label('a'),20);f.pointer('pointermove',f.dom.window,290);assert.deepEqual(f.order(),['b','c','a']);
  if(finish==='Escape')f.dom.window.dispatchEvent(new f.dom.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));else if(finish==='destroy')f.ui.destroy();else f.pointer(finish);
  assert.deepEqual(f.order(),['a','b','c']);assert.deepEqual(f.reorders,[]);assert.equal(f.container.classList.contains('so-document-tabs-dragging'),false);
 }
});
test('close, add and titlebar blank areas never start tab reordering',t=>{
 const f=fixture(t);for(const target of [f.container.querySelector('.document-tab-close'),f.document.querySelector('#document-tab-new'),f.container]){f.pointer('pointerdown',target,20);f.pointer('pointermove',f.dom.window,290);f.pointer('pointerup');}
 assert.deepEqual(f.order(),['a','b','c']);assert.deepEqual(f.reorders,[]);assert.equal(f.animations.length,0);
});
test('reduced motion retains the same drop result without starting movement animations',t=>{
 const f=fixture(t,{reduced:true});f.pointer('pointerdown',f.label('c'),220);f.pointer('pointermove',f.dom.window,20);f.pointer('pointerup');
 assert.deepEqual(f.order(),['c','a','b']);assert.equal(f.animations.length,0);assert.deepEqual(f.reorders,[['c','a','b']]);
});
test('an external tab rerender cancels the gesture without resurrecting detached documents',async t=>{
 const f=fixture(t);f.pointer('pointerdown',f.label('a'),20);f.pointer('pointermove',f.dom.window,290);
 f.container.replaceChildren(f.document.createElement('button'));await new Promise(resolve=>setImmediate(resolve));f.pointer('pointerup');
 assert.equal(f.container.querySelectorAll('.document-tab').length,0);assert.deepEqual(f.reorders,[]);assert.equal(f.container.classList.contains('so-document-tabs-dragging'),false);
});
