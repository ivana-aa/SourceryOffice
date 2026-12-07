/** Normal title dragging belongs to Electron's app-region caption and the OS
 * move loop (including Snap and dragging out of maximize). Only an explicit
 * fallback may capture pointers and update window coordinates through IPC. */
export function attachWindowDrag({document,host,mode='native'}){
 if(mode!=='manual')return{destroy(){}};
 const win=document.defaultView,root=document.querySelector('.app-header.office-shell');if(!root||!host?.dragWindow)return{destroy(){}};
 let pressed=null,raf=null,tail=Promise.resolve(),suppress=false,disposed=false;
 document.documentElement.setAttribute('data-office-window-drag','manual');
 const send=phase=>{tail=tail.catch(()=>{}).then(()=>host.dragWindow(phase));void tail.catch(()=>{});};
 function end(event){if(!pressed||event&&event.pointerId!==undefined&&event.pointerId!==pressed.id)return;if(raf!==null){(win.cancelAnimationFrame??win.clearTimeout).call(win,raf);raf=null;}if(pressed.dragging){if(event?.type==='pointerup')send('move');suppress=true;win.setTimeout(()=>{suppress=false;},0);}send('end');try{pressed.target.releasePointerCapture?.(pressed.id);}catch{}pressed=null;root.classList.remove('office-window-dragging');}
 function down(event){if(disposed||event.button!==0||event.isPrimary===false||!root.contains(event.target)||event.target.closest('.office-app-menu,[data-window-controls],input,textarea,select,#document-tabs [role="tab"],#document-tabs .document-tab-close,#document-tab-new'))return;end();pressed={id:event.pointerId??1,x:event.clientX,y:event.clientY,target:event.target,threshold:event.target.closest('button,a,[role="tab"],[role="menuitem"],[role="button"]')?4:0,dragging:false};send('start');try{pressed.target.setPointerCapture?.(pressed.id);}catch{}}
 function move(event){if(!pressed||(event.pointerId??1)!==pressed.id)return;if(!pressed.dragging){if(Math.hypot(event.clientX-pressed.x,event.clientY-pressed.y)<=pressed.threshold)return;pressed.dragging=true;suppress=true;root.classList.add('office-window-dragging');}event.preventDefault();if(raf===null)raf=(win.requestAnimationFrame??(callback=>win.setTimeout(callback,16)))(()=>{raf=null;if(pressed?.dragging)send('move');});}
 function click(event){if(suppress&&root.contains(event.target)){event.preventDefault();event.stopImmediatePropagation();}}
 const blur=()=>end();root.addEventListener('pointerdown',down,true);win.addEventListener('pointermove',move,{passive:false});win.addEventListener('pointerup',end);win.addEventListener('pointercancel',end);win.addEventListener('blur',blur);win.addEventListener('click',click,true);
 return{destroy(){if(disposed)return;end();disposed=true;root.removeEventListener('pointerdown',down,true);win.removeEventListener('pointermove',move);win.removeEventListener('pointerup',end);win.removeEventListener('pointercancel',end);win.removeEventListener('blur',blur);win.removeEventListener('click',click,true);document.documentElement.removeAttribute('data-office-window-drag');}};
}
