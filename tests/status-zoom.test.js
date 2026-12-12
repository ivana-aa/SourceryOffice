import test from 'node:test';
import assert from 'node:assert/strict';
import * as zoom from '../src/document-zoom.js';
import {JSDOM} from 'jsdom';
import {EventEmitter} from 'node:events';

// A fixed "best" percentage or using zoomed page pixels breaks these fixtures.
test('fit page and fit width use unscaled paper dimensions and available viewport', () => {
  assert.equal(typeof zoom.calculateDocumentFitZoom, 'function', 'document fit calculation is available');
  const geometry = {pageWidth:800,pageHeight:1100,viewportWidth:1000,viewportHeight:800,insetX:40,insetY:64};
  assert.equal(zoom.calculateDocumentFitZoom(geometry, 'fit-page'), 66.9);
  assert.equal(zoom.calculateDocumentFitZoom(geometry, 'fit-width'), 120);
  assert.equal(zoom.calculateDocumentFitZoom(geometry, 'auto'), 100);
  assert.equal(zoom.calculateDocumentFitZoom({...geometry,pageWidth:1100,pageHeight:800}, 'fit-page'), 87.2);
  assert.equal(zoom.calculateDocumentFitZoom({...geometry,viewportWidth:680}, 'fit-width'), 80);
  assert.equal(zoom.calculateDocumentFitZoom({...geometry,viewportWidth:680}, 'auto'), 80);
  assert.equal(zoom.calculateDocumentFitZoom({...geometry,pageWidth:0}, 'fit-page'), null);
  assert.equal(zoom.calculateDocumentFitZoom({...geometry,viewportHeight:0}, 'fit-page'), null);
});

function fixture(t) {
  const dom=new JSDOM('<html lang="zh-CN"><body><div id="viewport" style="padding:24px 20px 40px"><div id="documents"><div class="engine-stage"><div class="superdoc-page" data-page-index="0"></div></div></div></div><footer class="statusbar"></footer></body></html>',{pretendToBeVisual:true});
  t.after(()=>dom.window.close());
  const document=dom.window.document,viewport=document.getElementById('viewport');
  let width=1000,height=800,outerWidth=1000,outerHeight=800;
  Object.defineProperties(viewport,{clientWidth:{get:()=>width,configurable:true},clientHeight:{get:()=>height,configurable:true},offsetWidth:{get:()=>outerWidth,configurable:true},offsetHeight:{get:()=>outerHeight,configurable:true}});
  viewport.scrollTo=({top,left})=>{viewport.scrollTop=top;viewport.scrollLeft=left;};
  viewport.getBoundingClientRect=()=>({left:0,right:width,top:0,bottom:height,width,height});
  document.querySelector('.superdoc-page').getBoundingClientRect=()=>({left:100,right:900,top:24,bottom:1124,width:800,height:1100});
  function engine(initial,paper={w:800,h:1100}) {
    const result=new EventEmitter(),presentation=new EventEmitter();
    let value=initial;
    presentation.getLayoutSnapshot=()=>({layout:{pageSize:paper,pages:[{size:paper}]}});
    result.activeEditor={presentationEditor:presentation};
    result.getZoom=()=>value;
    result.setZoom=next=>{value=next;result.emit('zoomChange',{zoom:next,mode:'manual'});};
    return result;
  }
  let current=engine(100),busy=false;
  return {document,viewport,getEngine:()=>current,isBusy:()=>busy,container:document.getElementById('documents'),statusbar:document.querySelector('.statusbar'),engine,
    switchTo:next=>{current=next;},
    setViewport:(w,h=height,ow=w,oh=h)=>{width=w;height=h;outerWidth=ow;outerHeight=oh;},
    resize:(w,h)=>{width=w;height=h;outerWidth=w;outerHeight=h;dom.window.dispatchEvent(new dom.window.Event('resize'));},
    setBusy:value=>{busy=value;},frame:()=>new Promise(resolve=>dom.window.requestAnimationFrame(resolve))};
}

test('status controls change native zoom, synchronize wheel/external updates and preserve each tab',async t=>{
  const module=await import('../src/status-zoom.js').catch(()=>({}));
  assert.equal(typeof module.attachStatusZoom,'function','status zoom UI is available');
  const f=fixture(t),a=f.getEngine(),b=f.engine(90,{w:1100,h:800});
  const control=module.attachStatusZoom(f);t.after(()=>control.destroy());
  const percent=f.document.getElementById('status-zoom-percent'),slider=f.document.getElementById('status-zoom-slider');
  assert.equal(percent.textContent.trim(),'100%');
  slider.value='130';slider.dispatchEvent(new f.document.defaultView.Event('input',{bubbles:true}));
  assert.equal(a.getZoom(),130);assert.equal(percent.textContent.trim(),'130%');
  a.setZoom(90);await f.frame();assert.equal(slider.value,'90');assert.equal(percent.textContent.trim(),'90%');
  f.document.getElementById('status-zoom-plus').click();assert.equal(a.getZoom(),100);
  f.document.getElementById('status-zoom-minus').click();assert.equal(a.getZoom(),90);
  control.setMode('fit-page');assert.equal(a.getZoom(),66.9);
  f.resize(700,600);await f.frame();assert.equal(a.getZoom(),48.7);
  f.switchTo(b);control.setEditor(b.activeEditor);control.refresh();assert.equal(percent.textContent.trim(),'90%');
  control.setMode('fit-width');assert.equal(b.getZoom(),60);
  f.switchTo(a);control.setEditor(a.activeEditor);control.refresh();assert.equal(a.getZoom(),48.7);assert.equal(percent.textContent.trim(),'48.7%');
  const detach=zoom.attachDocumentZoom(f.viewport,()=>a,()=>false);t.after(detach);
  f.viewport.dispatchEvent(new f.document.defaultView.WheelEvent('wheel',{ctrlKey:true,deltaY:-100,bubbles:true,cancelable:true}));await f.frame();await f.frame();
  assert.equal(a.getZoom(),58.7);assert.equal(percent.textContent.trim(),'58.7%');
  f.resize(1000,800);await f.frame();assert.equal(a.getZoom(),58.7,'manual wheel zoom stops automatic fitting');
  f.setBusy(true);control.refresh();assert.equal(slider.disabled,true);f.document.getElementById('status-zoom-plus').click();assert.equal(a.getZoom(),58.7);
});

test('fit follows native page layout changes, menu choices work and destroyed bindings stop reacting',async t=>{
  const module=await import('../src/status-zoom.js').catch(()=>({}));
  assert.equal(typeof module.attachStatusZoom,'function','status zoom UI is available');
  const f=fixture(t),e=f.getEngine(),control=module.attachStatusZoom(f);
  f.document.getElementById('status-zoom-fit').click();assert.equal(e.getZoom(),66.9);
  e.activeEditor.presentationEditor.getLayoutSnapshot=()=>({layout:{pageSize:{w:1100,h:800},pages:[{size:{w:1100,h:800}}]}});
  e.activeEditor.presentationEditor.emit('layoutUpdated');await f.frame();assert.equal(e.getZoom(),87.2);
  const percent=f.document.getElementById('status-zoom-percent');percent.click();
  assert.equal(f.document.getElementById('status-zoom-menu').hidden,false);
  f.document.querySelector('[data-zoom-mode="fit-width"]').click();assert.equal(e.getZoom(),87.2);
  percent.click();f.document.querySelector('[data-zoom-value="100"]').click();assert.equal(e.getZoom(),100);
  assert.equal(f.document.getElementById('status-zoom-menu').hidden,true);
  control.destroy();f.resize(600,400);e.setZoom(130);await f.frame();assert.equal(f.document.querySelector('#status-zoom'),null);
});

test('fit deferred during a busy operation catches up when the editor becomes available',async t=>{
  const {attachStatusZoom}=await import('../src/status-zoom.js'),f=fixture(t),control=attachStatusZoom(f);t.after(()=>control.destroy());
  control.setMode('fit-page');assert.equal(f.getEngine().getZoom(),66.9);
  f.setBusy(true);f.resize(700,600);await f.frame();assert.equal(f.getEngine().getZoom(),66.9);
  f.setBusy(false);control.setEditor(f.getEngine().activeEditor);assert.equal(f.getEngine().getZoom(),48.7);
});

test('choosing fit page brings the fitted visible page into the viewport after zoom paints',async t=>{
  const {attachStatusZoom}=await import('../src/status-zoom.js'),f=fixture(t),control=attachStatusZoom(f);t.after(()=>control.destroy());
  f.viewport.scrollTop=500;
  f.document.querySelector('.superdoc-page').getBoundingClientRect=()=>({left:100,right:900,top:-350,bottom:750,width:800,height:1100});
  control.setMode('fit-page');await f.frame();
  assert.equal(f.viewport.scrollTop,126,'page top is aligned below viewport padding instead of leaving a cropped page');
});

test('auto mode adapts across fullscreen, window restore, resize and sidebar changes while preserving manual zoom',async t=>{
  const {attachStatusZoom}=await import('../src/status-zoom.js'),f=fixture(t),e=f.getEngine();
  let windowStateListener=null;
  f.setViewport(709,541);
  const control=attachStatusZoom({...f,onWindowState:cb=>{windowStateListener=cb;return()=>{windowStateListener=null;};}});
  t.after(()=>control.destroy());
  const root=f.document.getElementById('status-zoom'),percent=f.document.getElementById('status-zoom-percent');
  // Narrow normal window fits width automatically (669 / 800 = 83.6%).
  assert.equal(root.dataset.zoomMode,'auto');
  assert.equal(e.getZoom(),83.6);
  assert.equal(percent.textContent.trim(),'83.6%');
  // Entering fullscreen expands to 100% (caps at 100% when viewport fits page width).
  f.setViewport(1509,996);
  windowStateListener?.({fullscreen:true,maximized:false});
  await f.frame();await f.frame();await f.frame();
  assert.equal(e.getZoom(),100);
  assert.equal(percent.textContent.trim(),'100%');
  // Leaving fullscreen back to narrow normal window recalculates automatically even without a separate resize event.
  f.setViewport(549,481);
  windowStateListener?.({fullscreen:false,maximized:false});
  await f.frame();await f.frame();await f.frame();
  assert.equal(e.getZoom(),63.6);
  assert.equal(percent.textContent.trim(),'63.6%');
  // Hiding sidebar widens editing viewport -> expands back to 100%.
  f.setViewport(889,481);
  f.document.defaultView.dispatchEvent(new f.document.defaultView.CustomEvent('so-chat-dock-changed',{detail:{shown:false}}));
  await f.frame();await f.frame();await f.frame();
  assert.equal(e.getZoom(),100);
  // Explicit manual zoom is preserved across subsequent window/fullscreen resizes.
  percent.click();
  f.document.querySelector('[data-zoom-value="125"]').click();
  assert.equal(root.dataset.zoomMode,'manual');
  assert.equal(e.getZoom(),125);
  f.setViewport(549,481);
  windowStateListener?.({fullscreen:false,maximized:false});
  await f.frame();await f.frame();await f.frame();
  assert.equal(e.getZoom(),125,'manual zoom is not overwritten by auto resize');
  // Re-selecting auto fit from menu restores automatic fitting immediately.
  percent.click();
  f.document.querySelector('[data-zoom-mode="auto"]').click();
  assert.equal(root.dataset.zoomMode,'auto');
  assert.equal(e.getZoom(),63.6);
  // Scrollbar ping-pong at identical outer viewport dimensions settles on the non-overflowing zoom.
  f.setViewport(780,600,780,600);control.refresh();assert.equal(e.getZoom(),92.5);
  f.setViewport(765,600,780,600);control.refresh();assert.equal(e.getZoom(),90.6);
  f.setViewport(780,600,780,600);control.refresh();assert.equal(e.getZoom(),90.6,'oscillation guard settles on smaller safe zoom');
});
