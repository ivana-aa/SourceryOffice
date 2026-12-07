/** Preview reorders the original tab controls; only dropping notifies the
 * document owner. Close/new controls and titlebar blanks keep their actions. */
export function attachDocumentTabReorder({container,onReorder=()=>{}}){
 if(!container?.ownerDocument)return{destroy(){}};
 const document=container.ownerDocument,win=document.defaultView,animations=new Map();
 let drag=null,disposed=false,suppressed=null,suppressTimer=null;
 container.dataset.officeTabReorder='';
 const tabs=()=>[...container.querySelectorAll(':scope > .document-tab[data-document-id]')];
 const ids=()=>tabs().map(item=>item.dataset.documentId);
 const reduced=()=>win.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
 function cancelAnimations(){for(const animation of animations.values())animation.cancel();animations.clear();}
 function animate(node,transform){
  if(reduced()||!node.animate||Math.abs(transform)<.5)return;
  const animation=node.animate([{transform:`translateX(${transform}px)`},{transform:'translateX(0px)'}],{duration:210,easing:'cubic-bezier(.2,.8,.2,1)'});
  animations.set(node,animation);animation.finished?.catch(()=>{});
  animation.onfinish=()=>{if(animations.get(node)===animation)animations.delete(node);};
 }
 function sameNodes(){const current=tabs();return Boolean(drag&&current.length===drag.before.length&&drag.before.every(item=>current.includes(item)));}
 function applyOrder(order,{settle=false}={}){
  const current=tabs(),first=new Map(current.map(item=>[item,item.getBoundingClientRect()])),focused=document.activeElement;
  cancelAnimations();if(drag)drag.item.style.transform=drag.transform;
  const add=container.querySelector('#document-tab-new');
  for(const item of order)container.insertBefore(item,add??null);
  for(const item of order){const after=item.getBoundingClientRect(),before=first.get(item);if(!before)continue;if(settle||item!==drag?.item)animate(item,before.left-after.left);}
  if(focused!==document.activeElement&&container.contains(focused))focused.focus({preventScroll:true});
 }
 function positioned(event){
  if(!drag)return;
  const scroll=container.scrollLeft-drag.scrollLeft,delta=event.clientX-drag.x+scroll;
  const center=drag.rect.left+drag.rect.width/2+delta;
  let index=drag.index;
  // Original slot centres stay fixed while neighbours animate. This avoids
  // transformed hit targets repeatedly reversing a stationary pointer's order.
  while(index+1<drag.slots.length&&center>=drag.slots[index+1])index++;
  while(index>0&&center<=drag.slots[index-1])index--;
  const order=drag.before.filter(item=>item!==drag.item);order.splice(index,0,drag.item);
  if(order.some((item,i)=>tabs()[i]!==item))applyOrder(order);
  // getBoundingClientRect includes the previous drag transform. Temporarily
  // restore its original value to measure its new flex-layout landing place.
  drag.item.style.transform=drag.transform;
  const landing=drag.item.getBoundingClientRect().left;
  drag.item.style.transform=`translateX(${drag.rect.left+delta-scroll-landing}px)`;
 }
 function down(event){
  if(disposed||event.button!==0||event.isPrimary===false||drag)return;
  const label=event.target?.closest?.('[role="tab"]'),item=label?.closest('.document-tab[data-document-id]');
  if(!label||!item||item.parentNode!==container||label.disabled||event.target.closest('.document-tab-close,#document-tab-new'))return;
  const before=tabs();if(new Set(before.map(item=>item.dataset.documentId)).size!==before.length)return;
  const rect=item.getBoundingClientRect();drag={item,label,before,id:event.pointerId??1,x:event.clientX,y:event.clientY,rect,index:before.indexOf(item),scrollLeft:container.scrollLeft,
   slots:before.map(tab=>{const box=tab.getBoundingClientRect();return box.left+box.width/2;}),transform:item.style.transform,moved:false};
  try{label.setPointerCapture?.(drag.id);}catch{}
 }
 function move(event){
  if(!drag||(event.pointerId??1)!==drag.id)return;
  if(!sameNodes()){finish(undefined,true,true);return;}
  if(!drag.moved&&Math.hypot(event.clientX-drag.x,event.clientY-drag.y)<6)return;
  event.preventDefault();drag.moved=true;container.classList.add('so-document-tabs-dragging');drag.item.classList.add('so-document-tab-lifted');
  positioned(event);
 }
 function suppressClick(id){
  if(suppressTimer!==null)win.clearTimeout(suppressTimer);suppressed=id;
  suppressTimer=win.setTimeout(()=>{suppressed=null;suppressTimer=null;},0);
 }
 function finish(event,cancel=false,external=false){
  if(!drag||event?.pointerId!==undefined&&event.pointerId!==drag.id)return;
  const current=drag,valid=sameNodes(),changed=valid&&tabs().some((item,index)=>item!==current.before[index]);
  if(current.moved){
   suppressClick(current.item.dataset.documentId);
   if(valid&&!external)applyOrder(cancel?current.before:tabs(),{settle:true});
  }
  current.item.style.transform=current.transform;current.item.classList.remove('so-document-tab-lifted');container.classList.remove('so-document-tabs-dragging');
  try{current.label.releasePointerCapture?.(current.id);}catch{}
  drag=null;
  if(current.moved&&changed&&!cancel&&!external)onReorder(ids());
 }
 const up=event=>finish(event),cancel=event=>finish(event,true),blur=()=>finish(undefined,true);
 const escape=event=>{if(event.key==='Escape'&&drag){event.preventDefault();finish(undefined,true);}};
 const click=event=>{const label=event.target?.closest?.('[role="tab"]');if(suppressed&&label?.closest('[data-document-id]')?.dataset.documentId===suppressed){suppressed=null;event.preventDefault();event.stopImmediatePropagation();}};
 const observer=new win.MutationObserver(()=>{if(drag&&!sameNodes())finish(undefined,true,true);});observer.observe(container,{childList:true});
 container.addEventListener('pointerdown',down);container.addEventListener('click',click,true);
 win.addEventListener('pointermove',move,{passive:false});win.addEventListener('pointerup',up);win.addEventListener('pointercancel',cancel);win.addEventListener('blur',blur);win.addEventListener('keydown',escape);
 return{destroy(){if(disposed)return;finish(undefined,true);disposed=true;cancelAnimations();if(suppressTimer!==null)win.clearTimeout(suppressTimer);observer.disconnect();container.removeEventListener('pointerdown',down);container.removeEventListener('click',click,true);win.removeEventListener('pointermove',move);win.removeEventListener('pointerup',up);win.removeEventListener('pointercancel',cancel);win.removeEventListener('blur',blur);win.removeEventListener('keydown',escape);delete container.dataset.officeTabReorder;}};
}
