import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {JSDOM} from 'jsdom';
import {createSourceryPreferences} from '../src/sourcery-preferences.js';
import {capturePrintSnapshot} from '../src/basic-page.js';
// JSDOM does not honor stylesheet !important over inline colors. These fixtures
// use source CSS; real Chromium acceptance also checks SuperDoc inline colors.
const reading=await import('../src/reading-appearance.js').catch(()=>({}));
async function fixture(t,{reduced=false}={}){
 assert.equal(typeof reading.attachReadingAppearance,'function','reading display controller is available');
 const dom=new JSDOM('<!doctype html><html data-so-theme="light"><head><style>.superdoc-page{background-color:white}#black,.ProseMirror p{color:rgb(0,0,0)}#black{border:1px solid black}#red{color:rgb(220,0,0)}html[data-so-theme="dark"] #viewport{background:#15191f}html[data-so-theme="dark"] .statusbar{background:#20242a;color:#e0e7ef}</style></head><body><header>Toolbar</header><div id="toolbar-area"></div><div id="viewport"><div id="documents"><div class="super-editor"><div class="ProseMirror"><p style="line-height:1.5">Editable</p></div><div class="superdoc-page" style="width:816px;height:1056px"><p id="black" style="padding:1px">Black <span id="red" style="font-weight:700">Red</span></p><img src="data:image/png;base64,aGVsbG8=" alt="Logo"></div></div></div></div><aside>Chat</aside><footer class="statusbar">Status</footer></body></html>',{url:'https://test.local',pretendToBeVisual:true});
 const document=dom.window.document,style=document.createElement('style');style.textContent=await fs.readFile(new URL('../src/reading-appearance.css',import.meta.url),'utf8');document.head.append(style);
 dom.window.matchMedia=()=>({matches:reduced,addEventListener(){},removeEventListener(){}});
 const preferences=createSourceryPreferences(dom.window.localStorage),controller=reading.attachReadingAppearance({document,preferences});
 t.after(()=>{controller.destroy();dom.window.close();});return {dom,document,preferences,controller,css:node=>dom.window.getComputedStyle(node)};
}
test('document dark theme keeps UI, colored text and images intact and never edits model styles',async t=>{
 const f=await fixture(t),black=f.document.querySelector('#black'),red=f.document.querySelector('#red'),image=f.document.querySelector('img'),styles=[black.getAttribute('style'),red.getAttribute('style')];
 f.controller.set({documentTheme:'dark'});f.controller.refresh();
 assert.equal(f.document.documentElement.dataset.soTheme,'light');
 assert.equal(f.document.documentElement.dataset.soDocumentTheme,'dark');
 assert.equal(f.css(black).color,'rgb(225, 231, 238)');assert.equal(f.css(red).color,'rgb(220, 0, 0)');
 assert.equal(f.css(image).filter,'');assert.deepEqual([black.getAttribute('style'),red.getAttribute('style')],styles);
 assert.equal(f.css(black).borderTopColor,'rgb(154, 169, 184)');
 assert.equal(f.css(f.document.querySelector('.ProseMirror p')).color,'rgb(225, 231, 238)');
});
test('eye comfort is disabled in dark mode and restores its saved preference in light mode',async t=>{
 const f=await fixture(t),eye=f.document.querySelector('#so-eye-comfort'),theme=f.document.querySelector('#so-document-theme'),statusBefore=f.css(f.document.querySelector('.statusbar')).backgroundColor;
 eye.click();assert.equal(eye.getAttribute('aria-pressed'),'true');assert.equal(f.css(f.document.querySelector('.superdoc-page')).backgroundColor,'rgb(207, 230, 200)');
 assert.equal(f.css(f.document.querySelector('#viewport')).backgroundColor,'rgb(220, 235, 221)');assert.equal(f.css(f.document.querySelector('.statusbar')).backgroundColor,statusBefore);
 theme.click();assert.equal(eye.disabled,true);assert.equal(eye.getAttribute('aria-pressed'),'false');eye.click();assert.equal(f.preferences.get().reading.eyeComfort,true);
 theme.click();assert.equal(eye.disabled,false);assert.equal(eye.getAttribute('aria-pressed'),'true');
 const stage=f.document.createElement('div');stage.className='superdoc-page';f.document.querySelector('#documents').append(stage);f.controller.refresh();assert.equal(f.css(stage).backgroundColor,'rgb(207, 230, 200)');
});

test('dark interface keeps its workspace and status surfaces dark while eye comfort tints only the paper',async t=>{
 const f=await fixture(t);
 f.document.documentElement.dataset.soTheme='dark';f.controller.set({eyeComfort:true});
 assert.equal(f.css(f.document.querySelector('.superdoc-page')).backgroundColor,'rgb(207, 230, 200)');
 assert.equal(f.css(f.document.querySelector('#viewport')).backgroundColor,'rgb(21, 25, 31)');assert.equal(f.css(f.document.querySelector('.statusbar')).backgroundColor,'rgb(32, 36, 42)');
});

test('dark interface gives the native font color icon a light pad while preserving the selected color bar',async t=>{
 const f=await fixture(t),button=f.document.createElement('div');button.dataset.item='btn-color';button.innerHTML='<div class="sd-toolbar-icon"><div class="sd-toolbar-icon__icon--color"><svg><path/></svg></div><div class="color-bar" style="background-color:rgb(220,0,0)"></div></div>';f.document.querySelector('#toolbar-area').append(button);f.document.documentElement.dataset.soTheme='dark';
 const pad=button.querySelector('.sd-toolbar-icon');assert.equal(f.css(pad).backgroundColor,'rgb(248, 250, 252)');assert.ok(parseFloat(f.css(pad).borderRadius)>0);assert.equal(f.css(button.querySelector('.color-bar')).backgroundColor,'rgb(220, 0, 0)');
 f.document.documentElement.dataset.soTheme='light';assert.notEqual(f.css(pad).backgroundColor,'rgb(248, 250, 252)');
});
test('print snapshots suspend display colors and always restore the screen state after success or failure',async t=>{
 const f=await fixture(t);f.controller.set({documentTheme:'dark',eyeComfort:true});f.controller.refresh();
 const snapshot=await capturePrintSnapshot(f.document.querySelector('#documents'));
 assert.equal(snapshot.pages[0].node.style['background-color'],'rgb(255, 255, 255)');
 const black=snapshot.pages[0].node.children.find(n=>n.tag==='p');assert.equal(black.style.color,'rgb(0, 0, 0)');assert.equal(black.style['border-top-color'],'rgb(0, 0, 0)');
 assert.doesNotMatch(JSON.stringify(snapshot),/so-reading|rgb\(225, 231, 238\)/);
 assert.equal(f.css(f.document.querySelector('#black')).color,'rgb(225, 231, 238)');
 f.document.querySelector('img').src='https://bad.test/image.png';await assert.rejects(()=>capturePrintSnapshot(f.document.querySelector('#documents')),/图片/);
 assert.equal(f.document.documentElement.hasAttribute('data-so-reading-suspended'),false);assert.equal(f.css(f.document.querySelector('#black')).color,'rgb(225, 231, 238)');
});
test('theme animation enters vertically with deceleration and rapid toggles cancel stale work',async t=>{
 const f=await fixture(t),calls=[];f.dom.window.Element.prototype.animate=function(frames,options){const call={frames,options,cancelled:false};calls.push(call);return {cancel(){call.cancelled=true;},finished:new Promise(()=>{})};};
 f.document.querySelector('#so-document-theme').click();assert.equal(calls.length,2);assert.equal(calls[0].options.duration,220);assert.equal(calls[0].options.easing,'cubic-bezier(0.05, 0.7, 0.1, 1)');assert.equal(calls[0].frames[0].transform,'translateY(24px)');assert.equal(calls[0].frames[1].transform,'translateY(0)');
 f.document.querySelector('#so-document-theme').click();assert.equal(calls[0].cancelled,true);assert.equal(calls[1].cancelled,true);assert.equal(f.controller.getState().documentTheme,'light');
});
test('reduced motion switches immediately and destroy releases observer, buttons and theme markers',async t=>{
 const f=await fixture(t,{reduced:true});let animations=0;f.dom.window.Element.prototype.animate=()=>{animations++;};
 f.document.querySelector('#so-document-theme').click();assert.equal(animations,0);assert.equal(f.controller.getState().documentTheme,'dark');
 f.controller.destroy();assert.equal(f.document.querySelector('#so-reading-controls'),null);assert.equal(f.document.querySelector('[data-so-reading-ink]'),null);assert.equal(f.document.documentElement.hasAttribute('data-so-document-theme'),false);
});

test('caret and selection painting does not rescan the document reading colors',async t=>{
 const f=await fixture(t),overlay=f.document.createElement('div');overlay.className='presentation-editor__selection-layer presentation-editor__selection-layer--local';f.document.querySelector('.super-editor').append(overlay);
 const settle=()=>new Promise(resolve=>f.dom.window.requestAnimationFrame(()=>f.dom.window.requestAnimationFrame(resolve)));await settle();
 const original=f.dom.window.getComputedStyle.bind(f.dom.window);let reads=0;f.dom.window.getComputedStyle=node=>{if(node.matches('.superdoc-page,.superdoc-page *,.ProseMirror,.ProseMirror *'))reads++;return original(node);};
 overlay.innerHTML='<div class="presentation-editor__selection-caret" style="left:12px;top:40px"></div>';overlay.style.opacity='1';overlay.firstElementChild.classList.add('active');await settle();
 assert.equal(reads,0,'painting a local caret must leave all document color measurements cached');
});

test('changed source colors still refresh the reading markers after ignoring overlay work',async t=>{
 const f=await fixture(t),black=f.document.querySelector('#black');f.controller.set({documentTheme:'dark'});
 black.style.color='rgb(220, 0, 0)';await new Promise(resolve=>f.dom.window.requestAnimationFrame(()=>f.dom.window.requestAnimationFrame(resolve)));
 assert.equal(black.hasAttribute('data-so-reading-ink'),false);assert.equal(f.css(black).color,'rgb(220, 0, 0)');
 const child=f.document.createElement('span');child.textContent='Added';child.style.color='rgb(0,0,0)';black.append(child);await new Promise(resolve=>f.dom.window.requestAnimationFrame(()=>f.dom.window.requestAnimationFrame(resolve)));
 assert.equal(child.hasAttribute('data-so-reading-ink'),true);
});

test('native image resize UI and its ownership class do not remeasure document colors',async t=>{
 const f=await fixture(t),editor=f.document.querySelector('.super-editor');
 const original=f.dom.window.getComputedStyle.bind(f.dom.window);let reads=0;f.dom.window.getComputedStyle=node=>{reads++;return original(node);};
 const overlay=f.document.createElement('div');overlay.className='superdoc-image-resize-overlay';editor.append(overlay);overlay.style.left='20px';editor.classList.add('office-image-native-resize-owned');f.document.querySelector('img').classList.add('superdoc-image-selected');
 await new Promise(resolve=>f.dom.window.requestAnimationFrame(()=>f.dom.window.requestAnimationFrame(resolve)));
 assert.equal(reads,0,'transient image controls do not change any source document colors');
});

test('meaningful editor ancestor classes still refresh descendant source colors',async t=>{
 const f=await fixture(t),style=f.document.createElement('style');style.textContent='.source-tint #black{color:rgb(220,0,0)}';f.document.head.append(style);f.controller.set({documentTheme:'dark'});
 f.document.querySelector('.super-editor').classList.add('source-tint');await new Promise(resolve=>f.dom.window.requestAnimationFrame(()=>f.dom.window.requestAnimationFrame(resolve)));
 assert.equal(f.document.querySelector('#black').hasAttribute('data-so-reading-ink'),false);assert.equal(f.css(f.document.querySelector('#black')).color,'rgb(220, 0, 0)');
});
