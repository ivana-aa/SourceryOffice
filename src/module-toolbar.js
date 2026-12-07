/** Move real controls between the rail and reading row; handlers/state stay attached. */
export function attachModuleToolbar({document,storage=document.defaultView.localStorage,slots=5}) {
 const win=document.defaultView,rail=document.getElementById('office-actions'),row=document.getElementById('so-reading-controls');
 if(!rail||!row)return{place(){},destroy(){}};
 const key='sourceryoffice.modules.v1',railKey='sourceryoffice.modules.rail.v1',root=document.createElement('div'),modules=new Map(),targets=[],animations=new Map(),landings=new Map();
 let drag=null,disposed=false;
 root.id='so-module-toolbar';root.dataset.officeUi='';root.setAttribute('aria-label','自定义工具模块');row.prepend(root);
 const ghost=document.createElement('div');ghost.className='so-module-ghost';ghost.hidden=true;document.body.append(ghost);
 const title=button=>button.getAttribute('aria-label')||button.title||button.textContent.trim();
 for(let i=0;i<slots;i++){const slot=document.createElement('div');slot.className='so-module-slot';slot.dataset.moduleSlot=String(i);slot.setAttribute('aria-label',`工具放置位置 ${i+1}`);root.append(slot);targets.push(slot);}
 for(const button of [...rail.querySelectorAll(':scope > button[id]')]) {
  const wrapper=document.createElement('div'),grip=document.createElement('button');wrapper.className='so-module-tool';wrapper.dataset.moduleTool=button.id;button.before(wrapper);wrapper.append(button);
  grip.type='button';grip.className='so-module-grip';grip.textContent='⠿';grip.setAttribute('aria-label',`移动${title(button)}；Enter固定或放回右栏`);grip.title='拖动以放置工具，Enter 固定或放回右栏';wrapper.append(grip);
  modules.set(button.id,{button,wrapper,grip,slot:null});grip.addEventListener('pointerdown',down);grip.addEventListener('keydown',keyDown);
 }
 function layout(){return{slots:targets.map(slot=>slot.firstElementChild?.dataset.moduleTool??null),rail:[...rail.children].filter(node=>node.dataset.moduleTool).map(node=>node.dataset.moduleTool)};}
 function persist(){const current=layout();try{storage?.setItem(key,JSON.stringify(current.slots));storage?.setItem(railKey,JSON.stringify(current.rail));}catch{}}
 function apply(next,{save=false,animate=true}={}) {
  const first=new Map([...modules].map(([id,value])=>[id,value.wrapper.getBoundingClientRect()])),focused=document.activeElement;
  for(const animation of animations.values())animation.cancel();animations.clear();
  for(const [index,id]of next.slots.entries())if(id){const value=modules.get(id);if(value.wrapper.parentNode!==targets[index])targets[index].append(value.wrapper);value.slot=index;}
  for(const [index,id]of next.rail.entries()) {
   const value=modules.get(id),sibling=[...rail.children].filter(node=>node.dataset.moduleTool)[index];
   if(sibling!==value.wrapper)rail.insertBefore(value.wrapper,sibling??null);value.slot=null;
  }
  for(const target of targets)target.classList.toggle('so-module-filled',Boolean(target.childElementCount));
  const reduce=win.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  for(const [id,value]of modules) {
   const last=value.wrapper.getBoundingClientRect(),before=first.get(id);landings.set(id,last);
   const x=before.left-last.left,y=before.top-last.top;
   if(animate&&!reduce&&value.wrapper.animate&&(Math.abs(x)>.5||Math.abs(y)>.5)) {
    const animation=value.wrapper.animate([{transform:`translate(${x}px, ${y}px)`},{transform:'translate(0, 0)'}],{duration:210,easing:'cubic-bezier(.2,.8,.2,1)'});
    animations.set(id,animation);animation.onfinish=()=>{if(animations.get(id)===animation)animations.delete(id);};
   }
  }
  if(focused!==document.activeElement&&(root.contains(focused)||rail.contains(focused)))focused.focus({preventScroll:true});
  if(save)persist();
 }
 // Insertion moves neighbours into vacated cells. A full row returns its last tool to the rail.
 function inserted(base,id,destination) {
  const next={slots:[...base.slots],rail:base.rail.filter(value=>value!==id)},old=next.slots.indexOf(id),railIndex=base.rail.indexOf(id);
  if(old>=0)next.slots[old]=null;
  if(destination.kind==='rail'){next.rail.splice(Math.min(destination.index??next.rail.length,next.rail.length),0,id);return next;}
  const index=destination.index;
  if(old>=0){if(old<index)for(let i=old;i<index;i++)next.slots[i]=next.slots[i+1];else for(let i=old;i>index;i--)next.slots[i]=next.slots[i-1];}
  else if(next.slots[index]) {
   let empty=next.slots.findIndex((value,i)=>i>=index&&!value);
   if(empty>=0)for(let i=empty;i>index;i--)next.slots[i]=next.slots[i-1];
   else {
    empty=next.slots.lastIndexOf(null,index);
    if(empty>=0)for(let i=empty;i<index;i++)next.slots[i]=next.slots[i+1];
    else {const displaced=next.slots.at(-1);for(let i=slots-1;i>index;i--)next.slots[i]=next.slots[i-1];next.rail.splice(railIndex<0?next.rail.length:Math.min(railIndex,next.rail.length),0,displaced);}
   }
  }
  next.slots[index]=id;return next;
 }
 function place(id,index,{save=true}={}) {
  if(!modules.has(id)||index!==null&&(!Number.isInteger(index)||!targets[index]))throw new Error('工具放置位置无效');
  if(drag)end(undefined,true);
  apply(inserted(layout(),id,index===null?{kind:'rail'}:{kind:'slot',index}),{save});
 }
 function down(event) {
  if(event.button!==0||event.isPrimary===false||disposed)return;
  event.preventDefault();event.stopPropagation();if(drag)end(undefined,true);
  const id=event.currentTarget.closest('[data-module-tool]').dataset.moduleTool;
  drag={id,pointerId:event.pointerId,grip:event.currentTarget,start:{x:event.clientX,y:event.clientY},before:layout(),moved:false,target:null,targetKey:''};
  for(const [key,value]of modules)landings.set(key,value.wrapper.getBoundingClientRect());
  try{event.currentTarget.setPointerCapture?.(event.pointerId);}catch{}
 }
 function destination(event) {
  const hit=document.elementFromPoint?.(event.clientX,event.clientY);
  // Slot boxes never transform, so animated children cannot make hit targets oscillate.
  for(const [index,target]of targets.entries()){const rect=target.getBoundingClientRect();if(rect.width>0&&event.clientX>=rect.left&&event.clientX<=rect.right&&event.clientY>=rect.top&&event.clientY<=rect.bottom)return{kind:'slot',index};}
  const slot=hit?.closest('[data-module-slot]');if(slot&&root.contains(slot))return{kind:'slot',index:Number(slot.dataset.moduleSlot)};
  if(!hit||!rail.contains(hit))return null;
  const ids=layout().rail.filter(id=>id!==drag.id);
  for(const [index,id]of ids.entries()){const rect=landings.get(id)??modules.get(id).wrapper.getBoundingClientRect();if(event.clientY<rect.top+rect.height/2)return{kind:'rail',index};}
  return{kind:'rail',index:ids.length};
 }
 function move(event) {
  if(!drag||event.pointerId!==drag.pointerId)return;
  if(!drag.moved&&Math.hypot(event.clientX-drag.start.x,event.clientY-drag.start.y)<4)return;
  event.preventDefault();drag.moved=true;root.classList.add('so-module-dragging');rail.classList.add('so-module-rail-target');modules.get(drag.id).wrapper.classList.add('so-module-lifted');
  ghost.hidden=false;ghost.textContent=title(modules.get(drag.id).button);ghost.style.transform=`translate3d(${event.clientX+12}px,${event.clientY+12}px,0)`;
  const target=destination(event),targetKey=JSON.stringify(target);
  if(targetKey!==drag.targetKey){drag.target=target;drag.targetKey=targetKey;if(target)apply(inserted(drag.before,drag.id,target));}
  for(const [index,target]of targets.entries())target.classList.toggle('so-module-over',drag.target?.kind==='slot'&&drag.target.index===index);
  try{drag.grip.setPointerCapture?.(event.pointerId);}catch{}
 }
 function end(event,cancel=false) {
  if(!drag||event&&event.pointerId!==undefined&&event.pointerId!==drag.pointerId)return;
  const value=drag;drag=null;
  if(value.moved){if(cancel||!value.target)apply(value.before);else persist();}
  modules.get(value.id).wrapper.classList.remove('so-module-lifted');root.classList.remove('so-module-dragging');rail.classList.remove('so-module-rail-target');for(const target of targets)target.classList.remove('so-module-over');ghost.hidden=true;
  try{value.grip.releasePointerCapture?.(value.pointerId);}catch{}
 }
 function keyDown(event) {
  const id=event.currentTarget.closest('[data-module-tool]').dataset.moduleTool,value=modules.get(id);
  if(event.key==='Enter'||event.key===' '){event.preventDefault();event.stopPropagation();const empty=targets.findIndex(slot=>!slot.childElementCount);place(id,value.slot===null?(empty<0?0:empty):null);}
  else if(['ArrowLeft','ArrowRight'].includes(event.key)&&value.slot!==null){event.preventDefault();place(id,(value.slot+(event.key==='ArrowRight'?1:slots-1))%slots);}
  else if(event.key==='Escape')end(undefined,true);
 }
 const up=event=>end(event),cancel=event=>end(event,true),escape=event=>{if(event.key==='Escape')end(undefined,true);},click=event=>{if(event.target.closest('.so-module-grip')){event.preventDefault();event.stopImmediatePropagation();}};
 win.addEventListener('pointermove',move,{passive:false});win.addEventListener('pointerup',up);win.addEventListener('pointercancel',cancel);win.addEventListener('keydown',escape);root.addEventListener('click',click,true);rail.addEventListener('click',click,true);
 try {
  const saved=JSON.parse(storage?.getItem(key)??'null'),savedRail=JSON.parse(storage?.getItem(railKey)??'null');
  if(Array.isArray(saved)){const seen=new Set();saved.slice(0,slots).forEach((id,index)=>{if(typeof id==='string'&&modules.has(id)&&!seen.has(id)){seen.add(id);place(id,index,{save:false});}});}
  if(Array.isArray(savedRail)){const current=layout(),order=[...new Set(savedRail.filter(id=>current.rail.includes(id)))];apply({...current,rail:[...order,...current.rail.filter(id=>!order.includes(id))]},{animate:false});}
 }catch{}
 return {place,list:()=>Array.from(modules,([id,value])=>({id,label:title(value.button),slot:value.slot})),
  destroy(){if(disposed)return;disposed=true;end(undefined,true);for(const animation of animations.values())animation.cancel();animations.clear();for(const value of modules.values()){value.grip.removeEventListener('pointerdown',down);value.grip.removeEventListener('keydown',keyDown);rail.append(value.button);value.wrapper.remove();}root.remove();ghost.remove();win.removeEventListener('pointermove',move);win.removeEventListener('pointerup',up);win.removeEventListener('pointercancel',cancel);win.removeEventListener('keydown',escape);rail.removeEventListener('click',click,true);},
 };
}
