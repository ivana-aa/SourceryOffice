import test from 'node:test';import assert from 'node:assert/strict';import {JSDOM} from 'jsdom';
import {createActionRegistry} from '../src/action-registry.js';
const api=await import('../src/module-toolbar.js').catch(()=>({}));
function fixture(t,ids=['a','b']){const dom=new JSDOM('<div id="so-reading-controls"></div><nav id="office-actions">'+ids.map(id=>`<button id="tool-${id}" aria-label="工具${id}">${id}</button>`).join('')+'</nav>',{url:'https://so.test'}),document=dom.window.document;let calls=0;document.getElementById('tool-a').onclick=()=>calls++;assert.equal(typeof api.attachModuleToolbar,'function');const ui=api.attachModuleToolbar({document});t.after(()=>{ui.destroy();dom.window.close();});return{dom,document,ui,get calls(){return calls;}};}
test('modular tools move the original control, preserve its handler, and persist position',t=>{const f=fixture(t),original=f.document.getElementById('tool-a');f.ui.place('tool-a',2);assert.equal(f.document.querySelector('[data-module-slot="2"] #tool-a'),original);original.click();assert.equal(f.calls,1);assert.equal(JSON.parse(f.dom.window.localStorage.getItem('sourceryoffice.modules.v1'))[2],'tool-a');f.ui.place('tool-a',null);assert.equal(f.document.querySelector('#office-actions #tool-a'),original);});
test('keyboard grip pins and returns tools without triggering the tool action',t=>{const f=fixture(t),grip=f.document.querySelector('[data-module-tool="tool-a"] .so-module-grip');grip.dispatchEvent(new f.dom.window.KeyboardEvent('keydown',{key:'Enter',bubbles:true}));assert.ok(f.document.querySelector('[data-module-slot] #tool-a'));assert.equal(f.calls,0);grip.dispatchEvent(new f.dom.window.KeyboardEvent('keydown',{key:'Enter',bubbles:true}));assert.ok(f.document.querySelector('#office-actions #tool-a'));});
test('dropping a tool suppresses the grip click without blocking its next action',t=>{const f=fixture(t),grip=f.document.querySelector('[data-module-tool="tool-a"] .so-module-grip'),slot=f.document.querySelector('[data-module-slot="2"]');f.document.elementFromPoint=()=>slot;grip.dispatchEvent(new f.dom.window.MouseEvent('pointerdown',{button:0,clientX:10,clientY:10,bubbles:true}));f.dom.window.dispatchEvent(new f.dom.window.MouseEvent('pointermove',{clientX:30,clientY:10,bubbles:true}));f.dom.window.dispatchEvent(new f.dom.window.MouseEvent('pointerup',{bubbles:true}));assert.ok(slot.querySelector('#tool-a'));f.document.getElementById('tool-a').click();assert.equal(f.calls,1);});
test('the discovered model action places the same real tool and exposes its final slot',async t=>{const f=fixture(t),actions=createActionRegistry({getEditor:()=>({state:{doc:{}}}),getIdentity:()=>({documentId:'test',revision:1}),getUi:()=>({modules:f.ui})});assert.equal(actions.list({id:'view.modules'}).actions[0]?.available,true);const result=await actions.execute({id:'view.modules',inputJson:JSON.stringify({toolId:'tool-a',slot:1})});assert.equal(result.result.tools.find(tool=>tool.id==='tool-a').slot,1);assert.ok(f.document.querySelector('[data-module-slot="1"] #tool-a'));await assert.rejects(actions.execute({id:'view.modules',inputJson:'{"toolId":"tool-a","slot":99}'}),/无效/);});

const slotOrder=f=>[...f.document.querySelectorAll('[data-module-slot]')].map(slot=>slot.firstElementChild?.dataset.moduleTool??null);
const railOrder=f=>[...f.document.querySelectorAll('#office-actions>[data-module-tool]')].map(tool=>tool.dataset.moduleTool);
function pointer(f,type,target,options={}){target.dispatchEvent(new f.dom.window.MouseEvent(type,{button:0,clientX:30,clientY:20,bubbles:true,cancelable:true,...options}));}
function startDrag(f,id,hit){f.document.elementFromPoint=()=>hit;pointer(f,'pointerdown',f.document.querySelector(`[data-module-tool="${id}"] .so-module-grip`),{clientX:5,clientY:5});pointer(f,'pointermove',f.dom.window);}

test('dragging over an occupied slot previews insertion immediately and cancel restores the exact order',t=>{
 const f=fixture(t,['a','b','c','d']);for(const [i,id]of ['a','b','c'].entries())f.ui.place('tool-'+id,i);
 const saved=f.dom.window.localStorage.getItem('sourceryoffice.modules.v1');
 startDrag(f,'tool-a',f.document.querySelector('[data-module-slot="2"]'));
 assert.deepEqual(slotOrder(f),['tool-b','tool-c','tool-a',null,null]);assert.equal(f.dom.window.localStorage.getItem('sourceryoffice.modules.v1'),saved,'preview is not persisted');
 pointer(f,'pointercancel',f.dom.window);assert.deepEqual(slotOrder(f),['tool-a','tool-b','tool-c',null,null]);assert.deepEqual(railOrder(f),['tool-d']);
});

test('rail-to-slot hover makes room live, drop saves that order and moves original controls only',t=>{
 const f=fixture(t,['a','b','c','d']),original=f.document.getElementById('tool-d');for(const [i,id]of ['a','b','c'].entries())f.ui.place('tool-'+id,i);
 startDrag(f,'tool-d',f.document.querySelector('[data-module-slot="1"]'));assert.deepEqual(slotOrder(f),['tool-a','tool-d','tool-b','tool-c',null]);
 assert.equal(f.document.querySelector('[data-module-slot="1"] #tool-d'),original);assert.equal(f.document.querySelectorAll('#tool-d').length,1);
 pointer(f,'pointerup',f.dom.window);assert.deepEqual(JSON.parse(f.dom.window.localStorage.getItem('sourceryoffice.modules.v1')),['tool-a','tool-d','tool-b','tool-c',null]);
 f.document.getElementById('tool-a').click();assert.equal(f.calls,1);
});

test('hovering rail tools previews their new order and both drop persistence and Escape rollback work',t=>{
 const f=fixture(t,['a','b','c','d']),hit=f.document.querySelector('[data-module-tool="tool-b"]');
 hit.getBoundingClientRect=()=>({top:20,bottom:64,left:0,right:42,width:42,height:44});
 startDrag(f,'tool-d',hit);assert.deepEqual(railOrder(f),['tool-a','tool-d','tool-b','tool-c']);pointer(f,'pointerup',f.dom.window);
 assert.deepEqual(JSON.parse(f.dom.window.localStorage.getItem('sourceryoffice.modules.rail.v1')),['tool-a','tool-d','tool-b','tool-c']);
 startDrag(f,'tool-c',hit);assert.deepEqual(railOrder(f),['tool-a','tool-d','tool-c','tool-b']);
 f.dom.window.dispatchEvent(new f.dom.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));assert.deepEqual(railOrder(f),['tool-a','tool-d','tool-b','tool-c']);
 f.ui.destroy();const restored=api.attachModuleToolbar({document:f.document});t.after(()=>restored.destroy());assert.deepEqual(railOrder(f),['tool-a','tool-d','tool-b','tool-c']);
});
