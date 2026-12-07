const bounded=(value,max=160)=>typeof value==='string'&&value.length>0&&value.length<=max&&!/[\x00-\x1f\x7f]/.test(value);
const effortLabels={none:'无',minimal:'最低',low:'低',medium:'中',high:'高',xhigh:'极高',max:'最高',ultra:'超高'};
const stableId=value=>Array.from(value,char=>char.codePointAt(0).toString(16)).join('-');
const label=model=>String(model?.displayName||model?.model||'选择模型').replace(/^gpt[- ]?/i,'');

/** The owner snapshots selection at send time. Changing this picker never starts or cancels a run. */
export function attachComposerModelPicker({document,container,getModel,onChange=()=>{}}){
 const root=document.createElement('div');root.className='composer-model-picker';root.dataset.officeUi='';
 const trigger=document.createElement('button');trigger.id='agent-composer-model';trigger.type='button';trigger.className='composer-model-pill';trigger.setAttribute('aria-haspopup','menu');trigger.setAttribute('aria-expanded','false');trigger.setAttribute('aria-controls','agent-composer-model-menu');root.append(trigger);container.append(root);
 const menu=document.createElement('div');menu.id='agent-composer-model-menu';menu.className='chat-model-popover';menu.hidden=true;menu.setAttribute('role','menu');menu.setAttribute('aria-label','模型和思考程度');menu.dataset.soChatOverlay='';menu.dataset.officeUi='';
 const title=document.createElement('div');title.className='composer-model-menu-title';title.textContent='模型';const options=document.createElement('div');options.className='composer-model-options';
 const effortButton=document.createElement('button');effortButton.id='agent-composer-effort';effortButton.type='button';effortButton.className='composer-effort-trigger';effortButton.setAttribute('role','menuitem');effortButton.setAttribute('aria-haspopup','menu');effortButton.setAttribute('aria-controls','agent-composer-effort-menu');effortButton.setAttribute('aria-expanded','false');
 const effortMenu=document.createElement('div');effortMenu.id='agent-composer-effort-menu';effortMenu.className='composer-effort-menu';effortMenu.hidden=true;effortMenu.setAttribute('role','menu');effortMenu.setAttribute('aria-label','思考程度');
 menu.append(title,options,effortButton,effortMenu);document.body.append(menu);
 let models=[],model='',effort='',provider='codex',disposed=false;const removers=[];
 const listen=(target,type,handler)=>{target.addEventListener(type,handler);removers.push(()=>target.removeEventListener(type,handler));};
 const current=()=>models.find(item=>item.model===model);
 const snapshot=()=>({model,effort,provider});
 function chooseEffort(requested){const selected=current(),choices=selected?.supportedReasoningEfforts??[];return choices.some(item=>item.reasoningEffort===requested)?requested:choices.some(item=>item.reasoningEffort===selected?.defaultReasoningEffort)?selected.defaultReasoningEffort:'';}
 function selectModel(value){if(!models.some(item=>item.model===value))return;const changed=model!==value;model=value;effort=chooseEffort(changed?'':effort);}
 function syncSource(){if(typeof getModel==='function')selectModel(getModel());}
 function position(){
  if(menu.hidden)return;const view=document.defaultView,rect=trigger.getBoundingClientRect(),width=Math.min(264,Math.max(200,(view.innerWidth||1024)-24));
  menu.style.width=`${width}px`;menu.style.left=`${Math.max(12,Math.min(rect.left,(view.innerWidth||1024)-width-12))}px`;menu.style.bottom=`${Math.max(12,(view.innerHeight||768)-rect.top+8)}px`;menu.style.maxHeight=`${Math.max(160,Math.min(rect.top-20||480,(view.innerHeight||768)-24))}px`;
  const menuRect=menu.getBoundingClientRect();effortMenu.dataset.side=menuRect.right+218>(view.innerWidth||1024)?'left':'right';
 }
 function close(focus=false){menu.hidden=true;effortMenu.hidden=true;trigger.setAttribute('aria-expanded','false');effortButton.setAttribute('aria-expanded','false');if(focus&&!disposed)trigger.focus();}
 function render(){
  const selected=current();trigger.textContent=`${label(selected)}${effort?` · ${effortLabels[effort]??effort}`:''} ▾`;trigger.title=selected?`${selected.displayName||model}${effort?` · 思考程度：${effortLabels[effort]??effort}`:''}`:'连接后选择模型';trigger.setAttribute('aria-label',`模型：${trigger.title}`);trigger.disabled=!models.length;
  options.replaceChildren();for(const item of models){const button=document.createElement('button');button.id=`agent-composer-model-option-${stableId(item.model)}`;button.type='button';button.dataset.model=item.model;button.setAttribute('role','menuitemradio');button.setAttribute('aria-checked',String(item.model===model));button.textContent=item.displayName||item.model;options.append(button);}
  const choices=selected?.supportedReasoningEfforts??[];effortButton.disabled=!choices.length;effortButton.textContent=choices.length?`思考程度${effort?` · ${effortLabels[effort]??effort}`:''} ›`:'思考程度 · 服务未提供选项';effortMenu.replaceChildren();
  for(const item of choices){const button=document.createElement('button');button.id=`agent-composer-effort-option-${stableId(item.reasoningEffort)}`;button.type='button';button.dataset.effort=item.reasoningEffort;button.setAttribute('role','menuitemradio');button.setAttribute('aria-checked',String(item.reasoningEffort===effort));button.textContent=effortLabels[item.reasoningEffort]??item.reasoningEffort;button.title=item.description||button.textContent;effortMenu.append(button);}
  if(!choices.length){effortMenu.hidden=true;effortButton.setAttribute('aria-expanded','false');}position();
 }
 function open(focus=false,last=false){if(disposed)return;syncSource();render();if(!models.length)return;menu.hidden=false;trigger.setAttribute('aria-expanded','true');position();if(focus){const buttons=Array.from(options.querySelectorAll('button'));(last?buttons.at(-1):buttons.find(button=>button.dataset.model===model)||buttons[0])?.focus();}}
 function openEffort(){if(effortButton.disabled)return;effortMenu.hidden=false;effortButton.setAttribute('aria-expanded','true');position();(Array.from(effortMenu.querySelectorAll('button')).find(button=>button.dataset.effort===effort)||effortMenu.querySelector('button'))?.focus();}
 function changed(){const value=snapshot();render();close(true);onChange(value);}
 listen(trigger,'click',()=>{if(menu.hidden)open();else close();});
 listen(menu,'click',event=>{const button=event.target.closest('button');if(!button||button.disabled)return;if(button===effortButton){if(effortMenu.hidden)openEffort();else{effortMenu.hidden=true;effortButton.setAttribute('aria-expanded','false');}return;}if(button.dataset.model){selectModel(button.dataset.model);changed();}else if(button.dataset.effort){effort=chooseEffort(button.dataset.effort);changed();}});
 function keys(event){
  if(event.isComposing||event.keyCode===229)return;const node=event.target,key=event.key;
  if(key==='Tab'){close();return;}if(node===trigger&&['ArrowDown','ArrowUp'].includes(key)){event.preventDefault();event.stopPropagation();open(true,key==='ArrowUp');return;}
  if(key==='Escape'&&!menu.hidden){event.preventDefault();event.stopPropagation();if(!effortMenu.hidden){effortMenu.hidden=true;effortButton.setAttribute('aria-expanded','false');effortButton.focus();}else close(true);return;}
  if(node===effortButton&&key==='ArrowRight'){event.preventDefault();event.stopPropagation();openEffort();return;}
  if(effortMenu.contains(node)&&key==='ArrowLeft'){event.preventDefault();event.stopPropagation();effortMenu.hidden=true;effortButton.setAttribute('aria-expanded','false');effortButton.focus();return;}
  if(menu.contains(node)&&['ArrowDown','ArrowUp','Home','End'].includes(key)){event.preventDefault();event.stopPropagation();const buttons=Array.from((effortMenu.contains(node)?effortMenu:menu).querySelectorAll('button')).filter(button=>!button.disabled&&(effortMenu.contains(node)||!effortMenu.contains(button))),index=buttons.indexOf(node),next=key==='Home'?0:key==='End'?buttons.length-1:(index+(key==='ArrowDown'?1:-1)+buttons.length)%buttons.length;buttons[next]?.focus();return;}
  if(['Enter',' '].includes(key)&&node.localName==='button'){event.preventDefault();event.stopPropagation();node.click();}
 }
 listen(root,'keydown',keys);listen(menu,'keydown',keys);
 const outside=event=>{if(!root.contains(event.target)&&!menu.contains(event.target))close();};listen(document,'pointerdown',outside);listen(document,'click',outside);listen(document,'focusin',event=>{if(!menu.hidden&&!root.contains(event.target)&&!menu.contains(event.target))close();});listen(document.defaultView,'resize',position);listen(document,'scroll',position);
 function setModels(value={}){
  if(disposed)return;models=[];for(const item of Array.isArray(value.models)?value.models:[]){if(!bounded(item?.model)||models.some(entry=>entry.model===item.model)||models.length>=100)continue;const choices=[];for(const option of Array.isArray(item.supportedReasoningEfforts)?item.supportedReasoningEfforts:[]){if(!bounded(option?.reasoningEffort,64)||choices.some(entry=>entry.reasoningEffort===option.reasoningEffort)||choices.length>=20)continue;choices.push({reasoningEffort:option.reasoningEffort,description:typeof option.description==='string'?option.description.slice(0,500):''});}models.push({model:item.model,displayName:bounded(item.displayName)?item.displayName:item.model,isDefault:item.isDefault===true,supportedReasoningEfforts:choices,defaultReasoningEffort:item.defaultReasoningEffort});}
  provider=value.provider==='http'?'http':'codex';const requested=value.selectedModel??(typeof getModel==='function'?getModel():model);model=models.some(item=>item.model===requested)?requested:models.find(item=>item.isDefault)?.model??models[0]?.model??'';effort=chooseEffort(value.effort);close();render();
 }
 render();return{setModels,snapshot,close,destroy(){if(disposed)return;disposed=true;for(const remove of removers)remove();root.remove();menu.remove();}};
}
