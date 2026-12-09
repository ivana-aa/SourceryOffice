// This window is a UI projection. Only the owner renderer owns chat/model/document state.
const CHANNEL='office:floating-chat',EVENT='office:floating-chat-event';
function installNativeFloatingChat({window,ipcMain,createWindow,preloadPath,pageURL,isTrustedSender,getCursorPosition,getDisplayBounds,getBackgroundColor,hiddenInspection=false,onAttachmentDrop}={}){
 if(!window?.webContents||!ipcMain?.handle||!createWindow)throw new TypeError('悬浮聊天需要主窗口与 IPC');
 const ownerContents=window.webContents;let child=null,childContents=null,disposed=false,offset={x:80,y:120},target=null,snapshot=null,drag=null,closing=false,presented=false,targets=null,motion=null,paintSerial=0;const paints=new Map();
 const alive=()=>!disposed&&!window.isDestroyed?.(),childAlive=()=>child&&!child.isDestroyed?.();
 const ownerBounds=()=>window.getContentBounds?.()??window.getBounds();
 const publish=value=>{if(alive()&&!ownerContents.isDestroyed?.())ownerContents.send(EVENT,value);};
 function trustedOwner(event){if(!alive()||event.sender!==ownerContents||(event.senderFrame&&event.senderFrame!==ownerContents.mainFrame)||isTrustedSender&&!isTrustedSender(event))throw new Error('只允许可信主窗口管理悬浮聊天');}
 function trustedChild(event){if(!childAlive()||event.sender!==childContents||event.senderFrame!==childContents.mainFrame||event.senderFrame.url!==pageURL)throw new Error('悬浮聊天事件来源无效');}
 function follow(){if(!alive()||!childAlive())return;const owner=ownerBounds();target={x:Math.round(owner.x+offset.x),y:Math.round(owner.y+offset.y)};child.setPosition(target.x,target.y,false);}
 function destroyChild(){motion?.cancel();motion=null;for(const finish of paints.values())finish();paints.clear();if(!childAlive())return;closing=true;child.destroy();closing=false;child=null;childContents=null;drag=null;presented=false;snapshot=null;}
 function validateBounds(bounds){if(!bounds||!['x','y','width','height'].every(key=>Number.isFinite(bounds[key]))||Math.abs(bounds.x)>100000||Math.abs(bounds.y)>100000||bounds.width<1||bounds.height<1||bounds.width>10000||bounds.height>10000)throw new Error('悬浮聊天位置无效');}
 function updateTargets(value){if(value===undefined)return;for(const side of ['left','right']){const rect=value?.[side];if(!rect||!['left','top','right','bottom'].every(key=>Number.isFinite(rect[key]))||rect.right<rect.left||rect.bottom<rect.top)throw new Error('悬浮聊天停靠范围无效');}targets=value;}
 function position(bounds){validateBounds(bounds);if(!childAlive())return;const owner=ownerBounds();offset={x:bounds.x,y:bounds.y};target={x:Math.round(owner.x+offset.x),y:Math.round(owner.y+offset.y)};child.setBounds({...target,width:Math.round(bounds.width),height:Math.round(bounds.height)},false);}
 function nextPaint(){if(!childAlive())return Promise.resolve();const token=++paintSerial;return new Promise(resolve=>{const timeout=setTimeout(()=>{paints.delete(token);resolve();},1500);paints.set(token,()=>{clearTimeout(timeout);paints.delete(token);resolve();});childContents.send('office:floating-chat-presentation',{token});});}
 // Material emphasized deceleration: cubic-bezier(.05,.7,.1,1). Solve x before y.
 function ease(progress){const curve=(t,a,b)=>3*(1-t)*(1-t)*t*a+3*(1-t)*t*t*b+t*t*t;let lo=0,hi=1;for(let n=0;n<12;n++){const mid=(lo+hi)/2;if(curve(mid,.05,.1)<progress)lo=mid;else hi=mid;}return curve((lo+hi)/2,.7,1);}
 async function settle(bounds,duration=300){validateBounds(bounds);if(!childAlive())return{open:false};if(motion)return motion.promise;const created=child,start=created.getBounds(),owner=ownerBounds(),end={x:owner.x+bounds.x,y:owner.y+bounds.y,width:bounds.width,height:bounds.height},milliseconds=Math.max(0,Math.min(420,Number(duration)||0));drag=null;let timer,finish;const promise=new Promise(resolve=>finish=resolve),transition={promise,cancel(){clearTimeout(timer);finish();}};motion=transition;const started=Date.now();function frame(){if(child!==created||!childAlive()){finish();return;}const progress=milliseconds?Math.min(1,(Date.now()-started)/milliseconds):1,amount=progress===1?1:ease(progress),rect={};for(const key of ['x','y','width','height'])rect[key]=Math.round(start[key]+(end[key]-start[key])*amount);target={x:rect.x,y:rect.y};offset={x:rect.x-owner.x,y:rect.y-owner.y};created.setBounds(rect,false);if(progress<1)timer=setTimeout(frame,16);else finish();}frame();await promise;if(motion===transition)motion=null;if(child===created&&childAlive())await nextPaint();return{open:childAlive()};}
 async function open(bounds){
  validateBounds(bounds);
  if(childAlive())return{open:true};offset={x:bounds.x,y:bounds.y};const owner=ownerBounds();target={x:Math.round(owner.x+offset.x),y:Math.round(owner.y+offset.y)};
  let width=Math.round(Math.max(280,Math.min(2400,bounds.width))),height=Math.round(Math.max(260,Math.min(2400,bounds.height)));const display=getDisplayBounds?.({...target,width,height});if(display&&['x','y','width','height'].every(key=>Number.isFinite(display[key]))){width=Math.max(280,Math.min(width,display.width));height=Math.max(260,Math.min(height,display.height));target={x:Math.round(Math.max(display.x,Math.min(target.x,display.x+display.width-width))),y:Math.round(Math.max(display.y,Math.min(target.y,display.y+display.height-height)))};offset={x:target.x-owner.x,y:target.y-owner.y};}
  const created=createWindow({title:'Sourcery',parent:window,x:target.x,y:target.y,width,height,minWidth:280,minHeight:260,frame:false,show:false,skipTaskbar:true,minimizable:false,maximizable:false,fullscreenable:false,backgroundColor:getBackgroundColor?.()??'#f6f5f4',autoHideMenuBar:true,webPreferences:{preload:preloadPath,contextIsolation:true,sandbox:true,nodeIntegration:false,webviewTag:false,spellcheck:false,backgroundThrottling:!hiddenInspection}});
  child=created;childContents=created.webContents;const contents=childContents;created.setMenuBarVisibility?.(false);contents.setWindowOpenHandler(()=>({action:'deny'}));contents.on('will-navigate',event=>event.preventDefault());contents.on('will-attach-webview',event=>event.preventDefault());
  created.on('move',()=>{if(!alive()||!childAlive())return;const b=created.getBounds();if(target&&b.x===target.x&&b.y===target.y)return;const o=ownerBounds();offset={x:b.x-o.x,y:b.y-o.y};target={x:b.x,y:b.y};publish({type:'bounds',bounds:b,offset});});
  created.on('resize',()=>{if(childAlive()&&!motion)publish({type:'bounds',bounds:created.getBounds(),offset});});
  created.on('close',event=>{if(closing||!alive())return;event.preventDefault();publish({type:'return'});});
  created.on('closed',()=>{if(child===created){child=null;childContents=null;drag=null;}if(!closing&&alive())publish({type:'closed'});});
  contents.on('did-finish-load',()=>{if(snapshot&&!contents.isDestroyed?.())contents.send('office:floating-chat-snapshot',snapshot);});
  await created.loadURL(pageURL);return{open:child===created&&alive()&&!created.isDestroyed?.()};
 }
 ipcMain.handle(CHANNEL,async(event,value)=>{trustedOwner(event);if(!value||typeof value!=='object')throw new Error('悬浮聊天操作无效');
  if(value.action==='open'){updateTargets(value.targets);return open(value.bounds);}
  if(value.action==='bounds'){updateTargets(value.targets);if(!motion)position(value.bounds);return{open:childAlive()};}
  if(value.action==='present'){updateTargets(value.targets);position(value.bounds);presented=true;if(childAlive()&&!hiddenInspection&&!window.isMinimized?.())(child.showInactive??child.show).call(child);return{open:childAlive()};}
  if(value.action==='settle')return settle(value.bounds,value.duration);
  if(value.action==='close'){if(value.paintOwner)await window.capturePage?.(undefined,{stayHidden:true,stayAwake:true});destroyChild();return{open:false};}
  if(value.action==='snapshot'){if(!value.snapshot||JSON.stringify(value.snapshot).length>6000000)throw new Error('悬浮聊天快照过大或无效');snapshot=value.snapshot;if(childAlive()&&!childContents.isDestroyed?.())childContents.send('office:floating-chat-snapshot',snapshot);return{ok:true};}
  throw new Error('悬浮聊天操作无效');
 });
 const inputEvents=new Set(['click','input','change','keydown','compositionstart','compositionend','focusin','focusout','toggle','selection','contextmenu']);
 ipcMain.handle('office:floating-chat-attachment-drop',async(event,value)=>{trustedChild(event);if(!value||!Array.isArray(value.paths)||value.paths.length>4||JSON.stringify(value).length>16000)throw new Error('悬浮聊天附件参数无效');try{if(value.errors?.length)ownerContents.send('office:chat-attachments',{scope:value.scope,batchId:value.batchId,attachments:[],errors:value.errors});if(!value.paths.length&&!value.clipboard)return{ok:true};if(typeof onAttachmentDrop!=='function')throw new Error('附件读取服务未连接');return await onAttachmentDrop(value);}catch(error){ownerContents.send('office:chat-attachments',{scope:value.scope,batchId:value.batchId,attachments:[],errors:[{name:'附件',message:error.message??'读取失败'}]});throw error;}});
 ipcMain.handle(EVENT,(event,value)=>{trustedChild(event);if(!value||typeof value!=='object'||JSON.stringify(value).length>60000)throw new Error('悬浮聊天事件无效');
  if(value.type==='ready'){const created=child;return Promise.resolve(created.capturePage?.(undefined,{stayHidden:true,stayAwake:true})).then(()=>{if(child===created&&childAlive())publish({type:'ready'});return{ok:true};});}
  if(value.type==='presented'){const created=child;return Promise.resolve(created.capturePage?.(undefined,{stayHidden:true,stayAwake:true})).then(()=>{if(child===created)paints.get(value.token)?.();return{ok:true};});}
  if(value.type==='return'){publish({type:'return'});return{ok:true};}
  if(value.type==='dock'){if(!['left','right'].includes(value.side))throw new Error('悬浮聊天停靠位置无效');publish({type:'dock',side:value.side});return{ok:true};}
  if(value.type==='drag'){
   if(!['start','move','end','cancel'].includes(value.phase))throw new Error('悬浮聊天拖动无效');
   if(motion)return{ok:false};if(value.phase==='cancel'){drag=null;return{ok:true};}const cursor=getCursorPosition?.();if(!cursor||![cursor.x,cursor.y].every(Number.isFinite)){drag=null;return{ok:false};}
   if(value.phase==='end'){
    const moved=drag?.moved;drag=null;const owner=ownerBounds(),edge=Math.min(56,owner.width/4);
    if(moved){const point={x:cursor.x-owner.x,y:cursor.y-owner.y},fallback={left:{left:0,top:0,right:edge,bottom:owner.height},right:{left:owner.width-edge,top:0,right:owner.width,bottom:owner.height}},regions=targets??fallback,side=['left','right'].find(side=>{const r=regions[side];return point.x>=r.left&&point.x<=r.right&&point.y>=r.top&&point.y<=r.bottom;});if(side)publish({type:'dock',side});}return{ok:true};
   }
   if(value.phase==='start')drag={cursor,bounds:child.getBounds(),moved:false};else if(drag){drag.moved=drag.moved||cursor.x!==drag.cursor.x||cursor.y!==drag.cursor.y;child.setPosition(Math.round(drag.bounds.x+cursor.x-drag.cursor.x),Math.round(drag.bounds.y+cursor.y-drag.cursor.y),false);}return{ok:true};
  }
  if(!inputEvents.has(value.type)||typeof value.id!=='string'||!/^c\d+$/.test(value.id))throw new Error('悬浮聊天事件无效');publish(value);return{ok:true};
 });
 const hide=()=>{if(childAlive())child.hide();},show=()=>{if(childAlive()){follow();if(presented&&!hiddenInspection)child.show();}},reload=()=>{snapshot=null;destroyChild();};
 for(const event of ['move','resize','maximize','unmaximize','enter-full-screen','leave-full-screen'])window.on(event,follow);
 window.on('minimize',hide);window.on('restore',show);ownerContents.on('did-start-loading',reload);ownerContents.on('render-process-gone',reload);
 function destroy(){if(disposed)return;destroyChild();disposed=true;ipcMain.removeHandler(CHANNEL);ipcMain.removeHandler(EVENT);ipcMain.removeHandler('office:floating-chat-attachment-drop');for(const event of ['move','resize','maximize','unmaximize','enter-full-screen','leave-full-screen'])window.off(event,follow);window.off('minimize',hide);window.off('restore',show);window.off('closed',destroy);ownerContents.off('did-start-loading',reload);ownerContents.off('render-process-gone',reload);snapshot=null;}
 window.once('closed',destroy);return{destroy};
}
module.exports={installNativeFloatingChat};
