const KEY='sourceryoffice.chat-docking.v1';
const MIN_WIDTH=280,MIN_HEIGHT=260;
const clamp=(value,lo,hi)=>Math.max(lo,Math.min(value,Math.max(lo,hi)));
const axis=(length,minimum)=>{const margin=Math.min(8,Math.max(0,(length-1)/2)),max=Math.max(1,length-margin*2);return{margin,max,min:Math.min(minimum,max)};};
export function floatingBounds({x,y,width=340,height=560},bounds){
 const horizontal=axis(bounds.width,MIN_WIDTH),vertical=axis(bounds.height,MIN_HEIGHT),w=clamp(width,horizontal.min,horizontal.max),h=clamp(height,vertical.min,vertical.max);
 return{x:clamp(x,horizontal.margin,bounds.width-w-horizontal.margin),y:clamp(y,vertical.margin,bounds.height-h-vertical.margin),width:w,height:h};
}
function resizedRectangle(rect,direction,dx,dy,bounds){
 const start=floatingBounds(rect,bounds),horizontal=axis(bounds.width,MIN_WIDTH),vertical=axis(bounds.height,MIN_HEIGHT);let left=start.x,right=start.x+start.width,top=start.y,bottom=start.y+start.height;
 if(direction.includes('w'))left=clamp(start.x+dx,horizontal.margin,right-horizontal.min);if(direction.includes('e'))right=clamp(right+dx,left+horizontal.min,bounds.width-horizontal.margin);
 if(direction.includes('n'))top=clamp(start.y+dy,vertical.margin,bottom-vertical.min);if(direction.includes('s'))bottom=clamp(bottom+dy,top+vertical.min,bounds.height-vertical.margin);
 return{x:left,y:top,width:right-left,height:bottom-top};
}
export function insideDock(point,rect){return point.x>=rect.left&&point.x<=rect.right&&point.y>=rect.top&&point.y<=rect.bottom;}

/** One DOM panel in the application window. Motion never writes editor state. */
export function attachSourceryDocking({document,drawer,gemButton,canvas,storage,onLayout=()=>{},nativeWindows=false}){
 const win=document.defaultView,main=canvas,toolbar=document.getElementById('toolbar-area');let state={mode:'right',originSide:'right',x:80,y:50,sizes:{left:{width:340},right:{width:340},floating:{width:340,height:600}}},pressed=null,drag=null,resizeGesture=null,raf=null,suppressClick=false,disposed=false,nativeFloating=false;
 try{const parsed=JSON.parse(storage?.getItem(KEY)??'null');if(parsed&&['left','right','floating'].includes(parsed.mode)&&Number.isFinite(parsed.x)&&Number.isFinite(parsed.y)){state.mode=parsed.mode;state.x=parsed.x;state.y=parsed.y;for(const mode of ['left','right','floating'])for(const dimension of mode==='floating'?['width','height']:['width']){const value=parsed.sizes?.[mode]?.[dimension];if(Number.isFinite(value)&&value>=1&&value<=10000)state.sizes[mode][dimension]=value;}}}catch{}
 const copyState=()=>structuredClone(state);
 try{const saved=JSON.parse(storage?.getItem(KEY)??'null');state.originSide=['left','right'].includes(saved?.originSide)?saved.originSide:state.mode==='left'?'left':'right';}catch{}
 main.classList.add('so-workspace');main.append(drawer);main.prepend(toolbar);
 const tabs=document.getElementById('document-tabs'),titlebar=document.querySelector('[data-window-titlebar]');if(tabs&&titlebar)titlebar.insertBefore(tabs,document.querySelector('[data-window-controls]'));
 const oldHeading=document.querySelector('.document-heading');if(oldHeading)oldHeading.hidden=true;
 gemButton.innerHTML='<img class="so-gem-frame" src="/ui/dock-outline.svg" alt=""><img class="so-gem-body" src="/ui/resize-dots.svg" alt="" draggable="false">';
 const body=gemButton.querySelector('.so-gem-body');body.dataset.gemBody='';
 const left=document.createElement('button');left.id='sourcery-left-dock';left.type='button';left.setAttribute('aria-label','将 Sourcery 固定在左侧');left.innerHTML='<img class="so-gem-frame" src="/ui/dock-outline.svg" alt="">';main.append(left);
 const floating=document.createElement('div');floating.id='sourcery-floating-gem';floating.dataset.officeUi='';main.append(floating);
 const header=drawer.querySelector('.aside-heading');let pendingPosition=null,pendingResize=null,labelVersion='';const animations=new Map(),resizeControls=[];
 for(const direction of ['dock','n','ne','e','se','s','sw','w','nw']){const element=document.createElement('button');element.type='button';element.className='so-panel-resize';element.dataset.soResize=direction;element.dataset.officeUi='';if(direction==='dock'){element.setAttribute('role','separator');element.setAttribute('aria-orientation','vertical');}const down=event=>beginResize(event,direction,element),key=event=>resizeKey(event,direction);element.addEventListener('pointerdown',down);element.addEventListener('keydown',key);drawer.append(element);resizeControls.push({element,direction,down,key});}
 const contentBounds=()=>{const m=main.getBoundingClientRect(),t=toolbar.getBoundingClientRect(),rail=document.getElementById('workspace-tools')?.getBoundingClientRect().width??0;return{left:m.left,top:Math.max(m.top,t.bottom),width:Math.max(1,m.width-rail),height:Math.max(1,m.bottom-Math.max(m.top,t.bottom))};};
 const dockMaximum=bounds=>Math.max(1,Math.min(bounds.width-16,Math.max(MIN_WIDTH,bounds.width-240)));
 const dockWidth=(value,bounds)=>clamp(value,Math.min(MIN_WIDTH,dockMaximum(bounds)),dockMaximum(bounds));
 function resizeLabels(){const english=document.documentElement.lang.startsWith('en'),version=`${english}:${state.mode}`;if(labelVersion===version)return;labelVersion=version;const names=english?{n:'top',ne:'top right',e:'right',se:'bottom right',s:'bottom',sw:'bottom left',w:'left',nw:'top left'}:{n:'上边缘',ne:'右上角',e:'右边缘',se:'右下角',s:'下边缘',sw:'左下角',w:'左边缘',nw:'左上角'};for(const {element,direction}of resizeControls){const label=direction==='dock'?(english?`Resize ${state.mode} chat panel`:`调整${state.mode==='left'?'左':'右'}侧聊天宽度`):(english?`Resize chat panel ${names[direction]}`:`调整聊天面板${names[direction]}大小`);element.setAttribute('aria-label',label);element.title=label;}left.setAttribute('aria-label',english?'Dock Sourcery on the left':'将 Sourcery 固定在左侧');}
 const persist=()=>{try{storage?.setItem(KEY,JSON.stringify(state));}catch{}};
 function frameRect(element){return element.getBoundingClientRect();}
 function stopAnimation(element){const animation=animations.get(element);if(animation){animation.cancel();animations.delete(element);}}
 function animateFromRect(element,fromRect,duration=320){
  stopAnimation(element);if(win.matchMedia?.('(prefers-reduced-motion: reduce)').matches||!element.animate)return;
  const toRect=element.getBoundingClientRect();if(!fromRect.width||!fromRect.height||!toRect.width||!toRect.height)return;
  const dx=fromRect.left-toRect.left,dy=fromRect.top-toRect.top,sx=fromRect.width/toRect.width,sy=fromRect.height/toRect.height;
  if(Math.abs(dx)<.1&&Math.abs(dy)<.1&&Math.abs(sx-1)<.001&&Math.abs(sy-1)<.001)return;
  const transform=win.getComputedStyle(element).transform,base=transform&&transform!=='none'?transform:'';
  const animation=element.animate([{transform:`translate3d(${dx}px,${dy}px,0) ${base} scale(${sx},${sy})`,transformOrigin:'0 0'},{transform:base||'translate3d(0,0,0)',transformOrigin:'0 0'}],{duration,easing:'cubic-bezier(.2,.85,.25,1)',fill:'none'});
  animations.set(element,animation);animation.addEventListener?.('finish',()=>{if(animations.get(element)===animation)animations.delete(element);},{once:true});
 }
 function setGem(x,y){floating.style.transform=`translate3d(${x}px,${y}px,0)`;}
 function placeFloating(position,moveGem=true){
  const bounds=contentBounds(),rect=nativeWindows?{x:position.x,y:position.y,width:Math.max(MIN_WIDTH,position.width),height:Math.max(MIN_HEIGHT,position.height)}:floatingBounds(position,bounds),origin=main.getBoundingClientRect(),top=bounds.top-origin.top;
  drawer.style.width=`${rect.width}px`;drawer.style.height=`${rect.height}px`;drawer.style.transform=`translate3d(${rect.x}px,${top+rect.y}px,0)`;
  if(moveGem)setGem(rect.x+12,top+rect.y+8);return rect;
 }
 function changed(){win.dispatchEvent(new win.CustomEvent('so-chat-dock-changed',{detail:{mode:state.mode,shown:!drawer.hidden,dragging:Boolean(drag),state:copyState(),rect:drawer.getBoundingClientRect().toJSON?.()??{left:drawer.getBoundingClientRect().left,top:drawer.getBoundingClientRect().top,width:drawer.getBoundingClientRect().width,height:drawer.getBoundingClientRect().height}}}));}
 function detach(){if(state.mode!=='floating')state.originSide=state.mode;state.mode='floating';}
 function layout({animate=true}={}){
  if(disposed)return;const shown=!drawer.hidden;main.style.setProperty('--so-toolbar-height',`${toolbar.getBoundingClientRect().height}px`);
  main.dataset.sourceryDock=state.mode;main.classList.toggle('so-chat-hidden',!shown);drawer.dataset.dock=state.mode;
  drawer.classList.toggle('so-dock-animate',animate);floating.classList.toggle('so-dock-animate',animate);
  const bounds=contentBounds(),width=state.mode==='floating'?state.sizes.floating.width:dockWidth(state.sizes[state.mode].width,bounds);
  main.style.setProperty('--so-chat-width',`${width}px`);main.style.setProperty('--so-left-dock',shown&&state.mode==='left'?`${width}px`:'0px');main.style.setProperty('--so-right-dock',shown&&state.mode==='right'?`${width}px`:'0px');
  left.hidden=state.mode!=='left'&&!drag;floating.hidden=state.mode!=='floating'&&!drag;
  if(state.mode==='floating'){
   if(!nativeFloating&&body.parentElement!==floating)floating.append(body);const rect=placeFloating({...state,...state.sizes.floating},!drag);if(!nativeWindows){state.x=rect.x;state.y=rect.y;}
  }else{
   const parent=state.mode==='left'?left:gemButton;if(body.parentElement!==parent)parent.append(body);
   drawer.style.removeProperty('width');drawer.style.removeProperty('height');drawer.style.removeProperty('transform');floating.style.removeProperty('transform');
  }
  for(const {element,direction}of resizeControls){element.hidden=!shown||(direction==='dock'?state.mode==='floating':state.mode!=='floating');if(direction==='dock'){element.setAttribute('aria-valuenow',String(width));element.setAttribute('aria-valuemin',String(Math.min(MIN_WIDTH,dockMaximum(bounds))));element.setAttribute('aria-valuemax',String(dockMaximum(bounds)));}}
  resizeLabels();drawer.classList.toggle('so-left-heading',state.mode==='left');onLayout();if(!drag&&!pressed&&!resizeGesture)changed();
 }
 function notifyLayout(){win.dispatchEvent(new win.Event('resize'));}
 function point(event){const bounds=contentBounds(),origin=main.getBoundingClientRect();return{x:event.clientX-origin.left,y:event.clientY-origin.top,bounds,origin};}
 function renderPosition(){raf=null;if(disposed)return;if(pendingResize&&resizeGesture){const value=pendingResize;pendingResize=null;applyResize(value);return;}if(!pendingPosition||!drag)return;const value=pendingPosition;pendingPosition=null;setGem(value.gemX,value.gemY);if(drag.following){const rect=placeFloating(value.panel,false);state.x=nativeWindows?value.panel.x:rect.x;state.y=nativeWindows?value.panel.y:rect.y;changed();}if(drag.gemStartRect){const fromRect=drag.gemStartRect;drag.gemStartRect=null;animateFromRect(body,fromRect,180);}}
 function schedule(position){pendingPosition=position;if(raf!==null)return;raf=(win.requestAnimationFrame??(callback=>win.setTimeout(callback,16)))(renderPosition);}
 function flushPosition(){if(raf!==null){(win.cancelAnimationFrame??win.clearTimeout).call(win,raf);raf=null;}renderPosition();}
 function begin(event,fromHeader=false){
  if(pressed||drag||resizeGesture||event.button!==0||event.isPrimary===false||disposed)return;
  if(fromHeader&&event.target.closest('button,input,textarea,select'))return;
  const panelRect=drawer.getBoundingClientRect(),originRect=(state.mode==='floating'?body:state.mode==='left'?left:gemButton).getBoundingClientRect();
  pressed={id:event.pointerId??1,x:event.clientX,y:event.clientY,event,fromHeader,previous:copyState(),originRect,panelRect,offsetX:event.clientX-panelRect.left,offsetY:event.clientY-panelRect.top};
  const activate=()=>{
   if(!pressed)return;const gemRect=body.getBoundingClientRect();stopAnimation(body);stopAnimation(drawer);drag={...pressed,following:fromHeader||state.mode==='floating',gemStartRect:fromHeader?gemRect:null};drawer.hidden=false;
   main.classList.add('so-gem-dragging');drawer.classList.remove('so-dock-animate');floating.classList.remove('so-dock-animate');left.hidden=false;floating.hidden=false;floating.append(body);suppressClick=true;
   if(drag.following){detach();layout({animate:false});}
   const origin=main.getBoundingClientRect();setGem(gemRect.left-origin.left,gemRect.top-origin.top);
   try{gemButton.setPointerCapture?.(drag.id);}catch{}
   move(pressed.event);
  };
  pressed.activate=activate;
 }
 function resizeStart(direction,x,y,target,id){const rect=drawer.getBoundingClientRect(),bounds=contentBounds();return{direction,mode:state.mode,startX:x,startY:y,target,id,previous:copyState(),rect:{x:rect.left-bounds.left,y:rect.top-bounds.top,width:rect.width,height:rect.height}};}
 function resizeValue(gesture,x,y){const bounds=contentBounds(),dx=x-gesture.startX,dy=y-gesture.startY;return gesture.mode==='floating'?resizedRectangle(gesture.rect,gesture.direction,dx,dy,bounds):{width:dockWidth(gesture.rect.width+(gesture.mode==='left'?dx:-dx),bounds)};}
 function applyResize(value){if(state.mode==='floating'){state.x=value.x;state.y=value.y;state.sizes.floating={width:value.width,height:value.height};}else state.sizes[state.mode].width=value.width;layout({animate:false});}
 function beginResize(event,direction,element){
  if(disposed||pressed||drag||resizeGesture||event.button!==0||event.isPrimary===false||element.hidden)return;event.preventDefault();event.stopPropagation();resizeGesture=resizeStart(direction,event.clientX,event.clientY,element,event.pointerId??1);stopAnimation(body);stopAnimation(drawer);main.classList.add('so-panel-resizing');suppressClick=true;try{element.setPointerCapture?.(resizeGesture.id);}catch{}
 }
 function finishResize(event,cancelled=false){
  if(!resizeGesture||(event.pointerId??1)!==resizeGesture.id)return;const previous=resizeGesture;
  if(cancelled){if(raf!==null)(win.cancelAnimationFrame??win.clearTimeout).call(win,raf);raf=null;pendingResize=null;state=previous.previous;}else flushPosition();
  resizeGesture=null;main.classList.remove('so-panel-resizing');layout({animate:false});try{previous.target.releasePointerCapture?.(previous.id);}catch{}persist();notifyLayout();win.setTimeout(()=>{suppressClick=false;},0);
 }
 function resizeKey(event,direction){const change=event.shiftKey?20:10,movement={ArrowLeft:[-change,0],ArrowRight:[change,0],ArrowUp:[0,-change],ArrowDown:[0,change]}[event.key];if(!movement||event.isComposing||event.keyCode===229||disposed||pressed||drag||resizeGesture)return;event.preventDefault();event.stopPropagation();const gesture=resizeStart(direction,0,0,null,null);stopAnimation(body);stopAnimation(drawer);applyResize(resizeValue(gesture,...movement));persist();notifyLayout();}
 function move(event){
  if(resizeGesture){if((event.pointerId??1)!==resizeGesture.id)return;event.preventDefault();pendingResize=resizeValue(resizeGesture,event.clientX,event.clientY);if(raf===null)raf=(win.requestAnimationFrame??(callback=>win.setTimeout(callback,16)))(renderPosition);return;}
  if(!pressed)return;if((event.pointerId??1)!==pressed.id)return;
  if(!drag){const moved=Math.hypot(event.clientX-pressed.x,event.clientY-pressed.y);if(moved>=(pressed.fromHeader?6:4))pressed.activate();else return;}
  event.preventDefault();const p=point(event),distance=Math.hypot(event.clientX-(drag.originRect.left+drag.originRect.width/2),event.clientY-(drag.originRect.top+drag.originRect.height/2));
  if(!drag.following&&distance>=Math.max(240,drag.panelRect.width||340)/2){drag.following=true;detach();state.x=drag.panelRect.left-p.bounds.left;state.y=drag.panelRect.top-p.bounds.top;layout({animate:false});}
  const panel={x:event.clientX-p.bounds.left-(drag.fromHeader?drag.offsetX:34),y:event.clientY-p.bounds.top-(drag.fromHeader?drag.offsetY:24),...state.sizes.floating};
  schedule({gemX:p.x-16,gemY:p.y-20,panel});
  const target={x:event.clientX,y:event.clientY};left.classList.toggle('so-dock-target',insideDock(target,frameRect(left)));gemButton.classList.toggle('so-dock-target',insideDock(target,frameRect(gemButton)));
 }
 function finish(event,cancelled=false){
  if(resizeGesture){finishResize(event,cancelled);return;}if(!pressed||((event.pointerId??1)!==pressed.id))return;
  if(!drag){pressed=null;return;}
  flushPosition();
  const pointNow={x:event.clientX,y:event.clientY},p=point(event),oldRect=drawer.getBoundingClientRect(),oldGemRect=body.getBoundingClientRect();stopAnimation(drawer);stopAnimation(body);
  if(cancelled)state={...drag.previous};else if(insideDock(pointNow,frameRect(left)))state.mode='left';else if(insideDock(pointNow,frameRect(gemButton)))state.mode='right';else{
   detach();const position={x:event.clientX-p.bounds.left-(drag.fromHeader?drag.offsetX:34),y:event.clientY-p.bounds.top-(drag.fromHeader?drag.offsetY:24),...state.sizes.floating},rect=nativeWindows?position:floatingBounds(position,p.bounds);state.x=rect.x;state.y=rect.y;
  }
  const wasDragged=drag;pressed=null;drag=null;main.classList.remove('so-gem-dragging');left.classList.remove('so-dock-target');gemButton.classList.remove('so-dock-target');
  layout();
  if(!nativeFloating&&!(nativeWindows&&state.mode==='floating')){animateFromRect(drawer,oldRect);animateFromRect(body,oldGemRect);}
  try{gemButton.releasePointerCapture?.(wasDragged.id);}catch{}persist();notifyLayout();
  win.setTimeout(()=>{suppressClick=false;},0);
 }
 const bodyDown=event=>{if(event.target===body){event.preventDefault();begin(event);}};
 const headerDown=event=>begin(event,true),up=event=>finish(event),cancel=event=>finish(event,true);
 const lostCapture=event=>{const id=event.pointerId??1;if(event.target.hasPointerCapture?.(id))return;if(resizeGesture?.id===id&&event.target===resizeGesture.target)finishResize({pointerId:id},true);else if(drag?.id===id&&event.target===gemButton)finish({pointerId:id,clientX:pressed.x,clientY:pressed.y},true);};
 const click=event=>{if(suppressClick){event.preventDefault();event.stopImmediatePropagation();}else if(event.target===body&&body.parentElement!==gemButton){event.preventDefault();event.stopImmediatePropagation();gemButton.click();}};
 const nativeDrag=event=>event.preventDefault();
 const resize=()=>{if(!drag&&!resizeGesture){layout({animate:false});persist();}};
 const visibility=new win.MutationObserver(records=>{if(records.some(record=>record.attributeName==='hidden'))layout({animate:false});});visibility.observe(drawer,{attributes:true,attributeFilter:['hidden']});
 win.addEventListener('pointerdown',bodyDown,true);header.addEventListener('pointerdown',headerDown);win.addEventListener('pointermove',move,{passive:false});win.addEventListener('pointerup',up);win.addEventListener('pointercancel',cancel);win.addEventListener('lostpointercapture',lostCapture,true);win.addEventListener('click',click,true);body.addEventListener('dragstart',nativeDrag);win.addEventListener('resize',resize);
 const toolbarResize=win.ResizeObserver?new win.ResizeObserver(()=>{if(!drag)layout({animate:false});}):null;toolbarResize?.observe(toolbar);
 const localeObserver=new win.MutationObserver(resizeLabels);localeObserver.observe(document.documentElement,{attributes:true,attributeFilter:['lang']});
 left.onclick=()=>gemButton.click();floating.setAttribute('role','button');floating.setAttribute('aria-label','Sourcery');floating.tabIndex=0;floating.onkeydown=event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();gemButton.click();}};layout({animate:false});
 return{get state(){return copyState();},get dockClientBounds(){return drawer.getBoundingClientRect();},get dockTargets(){const bounds=contentBounds(),origin=main.getBoundingClientRect(),leftWidth=dockWidth(state.sizes.left.width,bounds),rightWidth=dockWidth(state.sizes.right.width,bounds);return{left:{left:bounds.left,top:bounds.top,right:bounds.left+leftWidth,bottom:bounds.top+bounds.height},right:{left:bounds.left+bounds.width-rightWidth,top:bounds.top,right:origin.right,bottom:bounds.top+bounds.height}};},get floatingClientBounds(){const bounds=contentBounds();return{left:bounds.left+state.x,top:bounds.top+state.y,...state.sizes.floating};},setNativeFloating(value){nativeFloating=Boolean(value);main.classList.toggle('so-chat-native-floating',nativeFloating);if(nativeFloating)gemButton.append(body);else if(state.mode==='floating')floating.append(body);},updateFloatingBounds(bounds,offset){if(!nativeFloating||state.mode!=='floating')return;const origin=contentBounds();if(offset){state.x=offset.x-origin.left;state.y=offset.y-origin.top;}if(bounds?.width>=MIN_WIDTH&&bounds?.height>=MIN_HEIGHT)state.sizes.floating={width:bounds.width,height:bounds.height};persist();},float(rect){const bounds=contentBounds();if(rect){if(Number.isFinite(rect.x??rect.left))state.x=(rect.x??rect.left)-bounds.left;if(Number.isFinite(rect.y??rect.top))state.y=(rect.y??rect.top)-bounds.top;for(const size of ['width','height'])if(Number.isFinite(rect[size])&&rect[size]>=1)state.sizes.floating[size]=rect[size];}detach();layout({animate:false});persist();notifyLayout();},dock(side,{animate=true}={}){if(!['left','right'].includes(side))throw new Error('固定位置无效');const oldRect=drawer.getBoundingClientRect(),oldGemRect=body.getBoundingClientRect();stopAnimation(drawer);stopAnimation(body);state.mode=side;state.originSide=side;layout({animate});if(animate){animateFromRect(drawer,oldRect);animateFromRect(body,oldGemRect);}persist();notifyLayout();},layout,destroy(){if(disposed)return;if(resizeGesture)finishResize({pointerId:resizeGesture.id},true);if(drag)finish({pointerId:drag.id,clientX:pressed.x,clientY:pressed.y},true);disposed=true;if(raf!==null)(win.cancelAnimationFrame??win.clearTimeout).call(win,raf);raf=null;pendingPosition=null;pendingResize=null;pressed=null;for(const element of animations.keys())stopAnimation(element);visibility.disconnect();toolbarResize?.disconnect();localeObserver.disconnect();for(const {element,down,key}of resizeControls){element.removeEventListener('pointerdown',down);element.removeEventListener('keydown',key);element.remove();}win.removeEventListener('pointerdown',bodyDown,true);header.removeEventListener('pointerdown',headerDown);win.removeEventListener('pointermove',move);win.removeEventListener('pointerup',up);win.removeEventListener('pointercancel',cancel);win.removeEventListener('lostpointercapture',lostCapture,true);win.removeEventListener('click',click,true);body.removeEventListener('dragstart',nativeDrag);win.removeEventListener('resize',resize);gemButton.append(body);left.remove();floating.remove();}};
}
