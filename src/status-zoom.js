import {calculateDocumentFitZoom,DOCUMENT_ZOOM_MIN,DOCUMENT_ZOOM_MAX} from './document-zoom.js';

const fitIcon='<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><path d="M6 2.5H3v3M14 2.5h3v3M3 14.5v3h3M17 14.5v3h-3"/><rect x="6" y="4.5" width="8" height="11" rx=".6"/><path d="M8 7h4M8 9.5h4M8 12h3"/></svg>';
const finitePositive=value=>Number.isFinite(value)&&value>0;
const clamp=value=>Math.max(DOCUMENT_ZOOM_MIN,Math.min(DOCUMENT_ZOOM_MAX,Number(value)));

/** Document-only zoom. Native toolbar DOM and browser/Electron scale stay owned by their existing controllers. */
export function attachStatusZoom({viewport,container,statusbar,getEngine,isBusy=()=>false,onWindowState}) {
  const document=viewport.ownerDocument,win=document.defaultView,states=new WeakMap();
  const root=document.createElement('div');root.id='status-zoom';root.dataset.officeUi='';root.setAttribute('role','group');
  root.innerHTML=`<button type="button" id="status-zoom-fit">${fitIcon}</button><button type="button" id="status-zoom-percent" aria-haspopup="menu" aria-expanded="false">100%</button><button type="button" id="status-zoom-minus" aria-label="缩小">−</button><input id="status-zoom-slider" type="range" min="${DOCUMENT_ZOOM_MIN}" max="${DOCUMENT_ZOOM_MAX}" step="0.1" value="100"><button type="button" id="status-zoom-plus" aria-label="放大">+</button><div id="status-zoom-menu" role="menu" hidden><button type="button" role="menuitemradio" data-zoom-mode="auto"></button><button type="button" role="menuitemradio" data-zoom-mode="fit-page"></button><button type="button" role="menuitemradio" data-zoom-mode="fit-width"></button><div class="status-zoom-menu-divider" role="separator"></div>${[50,75,90,100,125,130,150,200].map(value=>`<button type="button" role="menuitemradio" data-zoom-value="${value}">${value}%</button>`).join('')}</div>`;
  statusbar.append(root);document.documentElement.dataset.soStatusZoom='';
  const find=id=>root.querySelector(`#status-zoom-${id}`),fit=find('fit'),percent=find('percent'),minus=find('minus'),plus=find('plus'),slider=find('slider'),menu=find('menu');
  let engine=null,editor=null,presentation=null,state=null,frame=0,settleFrame=0,alignFrame=0,destroyed=false,fitDeferred=false,applyingFit=false,fitGuard=null;

  function closeMenu(restoreFocus=false) {menu.hidden=true;percent.setAttribute('aria-expanded','false');if(restoreFocus)percent.focus();}
  function currentZoom() {const value=engine?.getZoom?.();return finitePositive(value)?value:100;}
  function render() {
    if(destroyed)return;
    const english=document.documentElement.lang.toLowerCase().startsWith('en'),value=currentZoom(),text=`${Number(value.toFixed(1))}%`,disabled=!engine||!editor||editor.isDestroyed||isBusy();
    root.setAttribute('aria-label',english?'Document zoom':'文档缩放');
    percent.textContent=text;percent.title=english?'Choose zoom level':'选择显示比例';percent.setAttribute('aria-label',`${english?'Zoom':'显示比例'} ${text}`);
    fit.title=english?'Best fit · Fit page':'最佳显示比例 · 适合页面';fit.setAttribute('aria-label',fit.title);fit.setAttribute('aria-pressed',String(state?.mode==='fit-page'));
    minus.title=english?'Zoom out':'缩小';minus.setAttribute('aria-label',minus.title);plus.title=english?'Zoom in':'放大';plus.setAttribute('aria-label',plus.title);
    slider.value=String(value);slider.setAttribute('aria-label',english?'Document zoom percentage':'文档显示比例');slider.setAttribute('aria-valuetext',text);
    for(const node of [fit,percent,slider,...menu.querySelectorAll('button')])node.disabled=Boolean(disabled);
    minus.disabled=Boolean(disabled||value<=DOCUMENT_ZOOM_MIN);plus.disabled=Boolean(disabled||value>=DOCUMENT_ZOOM_MAX);
    const modeLabels={auto:english?'Auto fit':'自动适应','fit-page':english?'Fit page':'适合页面','fit-width':english?'Fit page width':'适合页宽'};
    for(const node of menu.querySelectorAll('[data-zoom-mode]')) {
      node.textContent=modeLabels[node.dataset.zoomMode]??node.dataset.zoomMode;
      node.setAttribute('aria-checked',String(state?.mode===node.dataset.zoomMode));
    }
    for(const node of menu.querySelectorAll('[data-zoom-value]'))node.setAttribute('aria-checked',String(state?.mode==='manual'&&Number(node.dataset.zoomValue)===value));
    root.dataset.zoomMode=state?.mode??'manual';
    if(disabled)closeMenu();
  }
  function geometry() {
    const layout=presentation?.getLayoutSnapshot?.()?.layout;
    const stage=container.querySelector('.engine-stage:not(.staging):not(.parked-stage)')??container.querySelector('.engine-stage')??container;
    const viewportRect=viewport.getBoundingClientRect();let selected=null,bestArea=-1;
    for(const page of stage.querySelectorAll('.superdoc-page[data-page-index]')) {
      if(page.closest('[hidden],.parked-stage,.staging'))continue;
      const rect=page.getBoundingClientRect(),area=Math.max(0,Math.min(rect.right,viewportRect.right)-Math.max(rect.left,viewportRect.left))*Math.max(0,Math.min(rect.bottom,viewportRect.bottom)-Math.max(rect.top,viewportRect.top));
      if(area>bestArea){selected=page;bestArea=area;}
    }
    const index=Number(selected?.dataset.pageIndex??0),page=layout?.pages?.[index],size=page?.size??layout?.pageSize;
    const rect=selected?.getBoundingClientRect(),scale=currentZoom()/100,css=win.getComputedStyle(viewport),px=property=>parseFloat(css[property])||0;
    return {pageIndex:index,pageWidth:size?.w??selected?.offsetWidth??(rect?.width/scale),pageHeight:size?.h??selected?.offsetHeight??(rect?.height/scale),
      viewportWidth:viewport.clientWidth,viewportHeight:viewport.clientHeight,
      outerWidth:viewport.offsetWidth||viewport.clientWidth,outerHeight:viewport.offsetHeight||viewport.clientHeight,
      insetX:px('paddingLeft')+px('paddingRight'),insetY:px('paddingTop')+px('paddingBottom')};
  }
  function fitToViewport() {
    if(!engine||!state||state.mode==='manual'){fitDeferred=false;fitGuard=null;return;}
    if(isBusy()){fitDeferred=true;return;}
    fitDeferred=false;
    const metrics=geometry();
    let value=calculateDocumentFitZoom(metrics,state.mode);
    if(value==null)return;
    const guardKey=`${state.mode}:${metrics.outerWidth}x${metrics.outerHeight}:${Math.round(metrics.pageWidth)}x${Math.round(metrics.pageHeight)}`;
    if(!fitGuard||fitGuard.key!==guardKey)fitGuard={key:guardKey,zooms:new Set()};
    if(fitGuard.zooms.has(value))value=Math.min(...fitGuard.zooms);
    else fitGuard.zooms.add(value);
    state.zoom=value;
    if(Math.abs(currentZoom()-value)>.05){
      applyingFit=true;
      try{engine.setZoom(value);}finally{applyingFit=false;}
    }
    return metrics.pageIndex;
  }
  function revealFittedPage(index) {
    if(alignFrame)win.cancelAnimationFrame(alignFrame);
    const owner=engine;
    alignFrame=win.requestAnimationFrame(()=>{
      alignFrame=0;if(destroyed||engine!==owner||state?.mode!=='fit-page')return;
      const stage=container.querySelector('.engine-stage:not(.staging):not(.parked-stage)')??container.querySelector('.engine-stage')??container;
      const page=stage.querySelector(`.superdoc-page[data-page-index="${index}"]`);
      if(!page)return;
      const rect=page.getBoundingClientRect(),viewportRect=viewport.getBoundingClientRect(),padding=parseFloat(win.getComputedStyle(viewport).paddingTop)||0;
      viewport.scrollTo({top:Math.max(0,viewport.scrollTop+rect.top-viewportRect.top-padding),left:0,behavior:'instant'});
    });
  }
  function zoomChanged(payload) {
    const value=currentZoom();
    if(state&&!applyingFit&&(Math.abs(value-state.zoom)>.05||payload?.mode==='manual')){state.mode='manual';state.zoom=value;fitGuard=null;}
    render();
  }
  function schedule() {if(!destroyed&&!frame)frame=win.requestAnimationFrame(()=>{frame=0;refresh();});}
  function scheduleSettle() {
    schedule();
    if(destroyed||settleFrame)return;
    settleFrame=win.requestAnimationFrame(()=>{settleFrame=win.requestAnimationFrame(()=>{settleFrame=0;refresh();});});
  }
  function setEditor(next=getEngine()?.activeEditor??null) {
    const nextEngine=getEngine()??null,nextPresentation=next?.presentationEditor??null;
    if(nextEngine!==engine||next!==editor||nextPresentation!==presentation) {
      engine?.off?.('zoomChange',zoomChanged);presentation?.off?.('layoutUpdated',schedule);
      engine=nextEngine;editor=next;presentation=nextPresentation;fitGuard=null;closeMenu();
      if(engine&&!states.has(engine)){
        const initial=currentZoom();
        states.set(engine,{mode:Math.abs(initial-100)>.05?'manual':'auto',zoom:initial});
      }
      state=engine?states.get(engine):null;
      if(state?.mode==='manual'&&Math.abs(currentZoom()-state.zoom)>.05){
        applyingFit=true;
        try{engine.setZoom(state.zoom);}finally{applyingFit=false;}
      }
      engine?.on?.('zoomChange',zoomChanged);presentation?.on?.('layoutUpdated',schedule);
      fitToViewport();
    }
    if(fitDeferred&&!isBusy())fitToViewport();
    render();
  }
  function refresh() {if(destroyed)return;setEditor();fitToViewport();render();}
  function setZoom(value) {
    if(!engine||!editor||editor.isDestroyed||isBusy()||!Number.isFinite(Number(value)))return;
    state.mode='manual';state.zoom=clamp(value);fitGuard=null;engine.setZoom(state.zoom);render();
  }
  function setMode(mode) {
    if(!['auto','fit-page','fit-width'].includes(mode))throw new TypeError('Unknown document fit mode');
    if(!engine||!editor||editor.isDestroyed||isBusy())return;
    state.mode=mode;fitGuard=null;const index=fitToViewport();if(mode==='fit-page'&&index!=null)revealFittedPage(index);render();
  }
  fit.onclick=()=>setMode('fit-page');minus.onclick=()=>setZoom(currentZoom()-10);plus.onclick=()=>setZoom(currentZoom()+10);slider.oninput=()=>setZoom(slider.value);
  percent.onclick=()=>{menu.hidden=!menu.hidden;percent.setAttribute('aria-expanded',String(!menu.hidden));if(!menu.hidden)menu.querySelector('[aria-checked="true"]')?.focus();};
  menu.onclick=event=>{const button=event.target.closest('button');if(!button)return;if(button.dataset.zoomMode)setMode(button.dataset.zoomMode);else if(button.dataset.zoomValue)setZoom(button.dataset.zoomValue);closeMenu(true);};
  function outside(event){if(!root.contains(event.target))closeMenu();}
  function keydown(event) {
    if(event.key==='Escape'&&!menu.hidden){event.preventDefault();closeMenu(true);}
    if(!menu.hidden&&['ArrowDown','ArrowUp','Home','End'].includes(event.key)) {
      event.preventDefault();const buttons=[...menu.querySelectorAll('button:not(:disabled)')],index=buttons.indexOf(document.activeElement);
      buttons[event.key==='Home'?0:event.key==='End'?buttons.length-1:(index+(event.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length]?.focus();
    }
  }
  const resize=win.ResizeObserver?new win.ResizeObserver(schedule):null;resize?.observe(viewport);
  const observer=new win.MutationObserver(schedule);observer.observe(container,{childList:true,subtree:true,attributes:true,attributeFilter:['class','hidden']});observer.observe(document.documentElement,{attributes:true,attributeFilter:['lang']});
  const unsubWindowState=typeof onWindowState==='function'?onWindowState(scheduleSettle):null;
  win.addEventListener('resize',schedule);win.addEventListener('so-chat-dock-changed',scheduleSettle);document.addEventListener('pointerdown',outside);root.addEventListener('keydown',keydown);
  setEditor();
  return {setEditor,refresh,setMode,
    destroy(){if(destroyed)return;destroyed=true;if(frame)win.cancelAnimationFrame(frame);if(settleFrame)win.cancelAnimationFrame(settleFrame);if(alignFrame)win.cancelAnimationFrame(alignFrame);unsubWindowState?.();engine?.off?.('zoomChange',zoomChanged);presentation?.off?.('layoutUpdated',schedule);observer.disconnect();resize?.disconnect();win.removeEventListener('resize',schedule);win.removeEventListener('so-chat-dock-changed',scheduleSettle);document.removeEventListener('pointerdown',outside);root.removeEventListener('keydown',keydown);root.remove();delete document.documentElement.dataset.soStatusZoom;},
  };
}
