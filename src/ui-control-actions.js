const CONTROL_SELECTOR='button,input,select,textarea';
const FORBIDDEN_IDS=new Set(['agent-accept','agent-dismiss','agent-send','agent-stop','agent-message','format-accept','format-dismiss','commit']);
const text=(value,max=300)=>String(value??'').replace(/\s+/g,' ').trim().slice(0,max);
const record=(value,keys)=>{
 if(!value||typeof value!=='object'||Array.isArray(value)||![Object.prototype,null].includes(Object.getPrototypeOf(value))||Reflect.ownKeys(value).some(key=>typeof key!=='string'||!keys.includes(key)||!Object.hasOwn(Object.getOwnPropertyDescriptor(value,key),'value')))throw new Error('UI操作参数无效');
};
function labelOf(node){
 const labelled=node.getAttribute('aria-labelledby')?.split(/\s+/).map(id=>node.ownerDocument.getElementById(id)?.textContent??'').join(' ');
 return text(node.getAttribute('aria-label')||labelled||Array.from(node.labels??[],label=>label.textContent).join(' ')||node.title||(node.localName==='button'?node.textContent:'')||node.getAttribute('placeholder')||node.name||node.id||node.localName);
}
function hidden(node){
 if(node.localName==='input'&&node.type==='hidden')return true;
 for(let current=node;current?.nodeType===1;current=current.parentElement){
  if(current.hidden||current.hasAttribute('inert')||current.getAttribute('aria-hidden')==='true'||current.localName==='dialog'&&!current.open)return true;
  const style=node.ownerDocument.defaultView.getComputedStyle(current);if(style.display==='none'||['hidden','collapse'].includes(style.visibility))return true;
  if(current.localName==='details'&&!current.open){const summary=Array.from(current.children).find(child=>child.localName==='summary');if(!summary?.contains(node))return true;}
 }
 return false;
}
function modalOf(document){
 const dialogs=Array.from(document.querySelectorAll('dialog[open],[role="dialog"][aria-modal="true"]')).filter(node=>!hidden(node));
 const focused=document.activeElement?.closest('dialog[open],[role="dialog"][aria-modal="true"]');
 return dialogs.includes(focused)?focused:dialogs.at(-1)??null;
}
const isApplicationControl=node=>node.matches(CONTROL_SELECTOR)&&!node.closest('#documents,.ProseMirror,[contenteditable="true"],#draft-editor');
function forbidden(node){
 if(FORBIDDEN_IDS.has(node.id)||node.closest('#agent-proposal,#agent-review-left,.proposal-review,.format-suggestion-card,#preview-card')||node.dataset.action?.startsWith('accept')||node.hasAttribute('data-so-approval'))return '模型不能操作采纳、批准或聊天任务控制';
 if(node.localName==='button'&&/^(?:全部\s*)?(?:采纳|批准)|\b(?:approve|accept changes?)\b/i.test(labelOf(node)))return '模型不能操作采纳或批准控件';
 for(let current=node;current?.nodeType===1;current=current.parentElement)if(Array.from(current.attributes).some(attr=>/^on/i.test(attr.name)&&attr.value.trim()))return '不支持包含内联代码的控件';
 return '';
}
const sensitive=node=>node.localName==='input'&&['password','hidden','file'].includes(node.type);
function collectSecrets(document){return Array.from(document.querySelectorAll('input[type="password"]'),node=>node.value).filter(Boolean);}
function redacted(value,secrets){
 const unique=[...new Set(secrets.filter(Boolean))].sort((a,b)=>b.length-a.length);
 function visit(item){
  if(typeof item==='string'){
   let output='',offset=0;
   while(offset<item.length){let next=-1,length=0;for(const secret of unique){const at=item.indexOf(secret,offset);if(at!==-1&&(next===-1||at<next)){next=at;length=secret.length;}}
    if(next===-1){output+=item.slice(offset);break;}output+=item.slice(offset,next)+'[已隐藏]';offset=next+length;
   }
   return output;
  }
  if(Array.isArray(item))return item.map(visit);
  if(item&&typeof item==='object')return Object.fromEntries(Object.entries(item).map(([key,child])=>[key,visit(child)]));
  return item;
 }
 return visit(value);
}
function compactItem(source,budget){
 const item={...source,...(source.context?{context:{...source.context}}:{}),...(source.options?{options:[...source.options]}:{})};
 while(JSON.stringify(item).length>budget){
  if(item.options?.length){item.options.pop();item.optionsTruncated=true;continue;}
  const field=['value','text','label'].find(key=>typeof item[key]==='string'&&item[key].length>80);
  if(field){item[field]=item[field].slice(0,Math.floor(item[field].length/2));item[field+'Truncated']=true;continue;}
  if(item.context?.dialogLabel?.length>80){item.context.dialogLabel=item.context.dialogLabel.slice(0,80);continue;}
  if(typeof item.value==='string'&&item.value){item.value='';item.valueTruncated=true;continue;}
  return null;
 }
 return item;
}
function fitEntries(items,budget,limit=40){
 const result=[],selected=items.slice(0,limit);let used=2;
 for(let index=0;index<selected.length;index++){
  const remaining=budget-used-1,share=Math.min(remaining,Math.max(350,Math.floor(remaining/(selected.length-index))));
  const item=compactItem(selected[index],share)??compactItem(selected[index],remaining);if(!item)break;
  result.push(item);used+=JSON.stringify(item).length+1;
 }
 return result;
}
function fitFeedback(value){
 const dialogs=fitEntries(value.dialogs,2000,16),statuses=fitEntries(value.statuses,7800-JSON.stringify(dialogs).length,30);
 return{dialogs,statuses,dialogsTruncated:dialogs.length<value.dialogs.length,statusesTruncated:statuses.length<value.statuses.length};
}
function fitEnvelope(value){
 while(JSON.stringify(value).length>20000){
  if(value.states?.length){value.states.pop();value.statesTruncated=true;}
  else if(value.steps?.length){value.steps.pop();value.stepsTruncated=true;}
  else if(value.feedback.statuses.length){value.feedback.statuses.pop();value.feedback.statusesTruncated=true;}
  else if(value.feedback.dialogs.length){value.feedback.dialogs.pop();value.feedback.dialogsTruncated=true;}
  else break;
 }
 return value;
}
/** IDs bind discovered controls, never selectors or executable model code.
 * The owning action registry must keep execute behind human acceptance. */
export function createUiControlActions({document}){
 if(!document?.defaultView)throw new Error('UI文档尚未就绪');
 const win=document.defaultView,bindings=new Map(),nodeIds=new WeakMap();let nextId=0,running=false;
 function idFor(node){
  if(nodeIds.has(node))return nodeIds.get(node);
  let id=node.id&&node.id.length<=200&&!bindings.has(node.id)?node.id:'';
  if(!id)do{id='ui-control:'+(++nextId);}while(bindings.has(id)||document.getElementById(id));
  bindings.set(id,{reference:new WeakRef(node),domId:id===node.id?node.id:null});nodeIds.set(node,id);return id;
 }
 function describe(node,modal=modalOf(document)){
  const id=idFor(node),type=node.localName==='input'?node.type:node.localName==='button'?node.type:node.localName;
  const disabled=node.matches(':disabled')||node.getAttribute('aria-disabled')==='true'||Boolean(node.closest('[aria-disabled="true"]'));
  const invisible=hidden(node),readOnly=Boolean(node.readOnly),modalBlocked=Boolean(modal&&!modal.contains(node)),blocked=forbidden(node);
  const actions=[];if(node.localName==='button'||node.localName==='input'&&node.type!=='hidden')actions.push('click');
  if(!readOnly&&(node.localName==='textarea'||node.localName==='select'&&!node.multiple||node.localName==='input'&&!['button','submit','reset','image','file','hidden'].includes(type)))actions.push('set');
  const reasons=[blocked,disabled?'控件已禁用':'',invisible?'控件当前隐藏':'',modalBlocked?'请先处理当前模态对话框':'',!actions.length?'控件没有可用交互':''].filter(Boolean);
  const dialog=node.closest('dialog,[role="dialog"]');
  const result={id,tag:node.localName,type,label:labelOf(node),available:!reasons.length,disabled,hidden:invisible,readOnly,modalBlocked,actions:reasons.length?[]:actions,reasons,context:{dialogId:dialog?.id??null,dialogLabel:dialog?labelOf(dialog):null}};
  if(!sensitive(node)&&node.localName!=='button'){
   if(['checkbox','radio'].includes(type))result.checked=node.checked;
   else{result.value=String(node.value??'').slice(0,4000);result.valueLength=String(node.value??'').length;result.valueTruncated=result.valueLength>4000;}
   if(node.validity){result.valid=node.validity.valid;if(!result.valid)result.validationMessage=text(node.validationMessage,500);}
  }
  if(node.localName==='select'){result.options=Array.from(node.options).slice(0,100).map(option=>({value:option.value,label:text(option.label),disabled:option.disabled||option.parentElement?.disabled===true,selected:option.selected}));result.optionsTruncated=node.options.length>100;}
  const pressed=node.getAttribute('aria-pressed'),expanded=node.getAttribute('aria-expanded');if(pressed!==null)result.pressed=pressed;if(expanded!==null)result.expanded=expanded;
  return result;
 }
 function scan(){const modal=modalOf(document);return Array.from(document.querySelectorAll(CONTROL_SELECTOR)).filter(isApplicationControl).map(node=>describe(node,modal));}
 function resolve(id){const binding=bindings.get(id);if(!binding)throw new Error('控件ID尚未发现');const node=binding.reference.deref();if(!node?.isConnected||node.ownerDocument!==document||!isApplicationControl(node)||(binding.domId&&(node.id!==binding.domId||document.getElementById(binding.domId)!==node)))throw new Error('原控件已过期，请重新发现');return node;}
 function feedback(){
  return{statuses:Array.from(document.querySelectorAll('[role="status"]')).filter(node=>!hidden(node)).slice(0,50).map(node=>({id:node.id||null,text:text(node.textContent,2000)})).filter(item=>item.text),dialogs:Array.from(document.querySelectorAll('dialog,[role="dialog"]')).slice(0,32).map(node=>({id:node.id||null,label:labelOf(node),open:node.localName==='dialog'?node.open:!hidden(node),modal:node===modalOf(document)}))};
 }
 function checkedValue(node,value){
  if(node.localName==='button'||node.localName==='input'&&['button','submit','reset','image','file','hidden'].includes(node.type))throw new Error('此控件不能设置值');
  if(['checkbox','radio'].includes(node.type)){if(typeof value!=='boolean'||node.type==='radio'&&!value&&node.checked)throw new Error('勾选值需要布尔值；单选框不可直接取消');return value;}
  if(typeof value!=='string'&&!(node.localName==='input'&&node.type==='number'&&typeof value==='number'&&Number.isFinite(value)))throw new Error('控件值类型无效');
  const next=String(value);if(next.includes('\u0000')||next.length>262144||node.maxLength>=0&&next.length>node.maxLength)throw new Error('控件值超过允许长度');
  if(node.localName==='select'){if(!Array.from(node.options).some(option=>option.value===next&&!option.disabled&&!option.parentElement?.disabled))throw new Error('选择值不存在或选项已禁用');}
  if(node.localName==='input'){
   const probe=node.cloneNode(false);probe.value=next;
   if(probe.value!==next||probe.validity?.badInput||probe.validity?.rangeOverflow||probe.validity?.rangeUnderflow||probe.validity?.stepMismatch)throw new Error('值不符合原生输入控件约束');
  }
  return next;
 }
 async function nativeEvents(node,step){
  const originals=[],pending=[],errors=[];let waiting=false,timer=null;
  // Property callbacks are observable promises. addEventListener handlers have
  // native fire-and-forget semantics, so receipts deliberately stay unverified.
  for(let current=node;current;current=current.parentNode)for(const property of ['onclick','oninput','onchange','onfocus','onblur','onsubmit']){
   const original=current[property];if(typeof original!=='function')continue;
   const wrapper=function(event){try{const value=original.call(this,event);if(value&&typeof value.then==='function')pending.push(Promise.resolve(value).catch(error=>{errors.push(error);}));return value;}catch(error){errors.push(error);event.preventDefault();return false;}};
   current[property]=wrapper;originals.push({current,property,original,wrapper});
  }
  const eventError=event=>{errors.push(event.error??new Error(event.message));};win.addEventListener('error',eventError);
  try{
   node.focus();
   if(step.kind==='click')node.click();
   else if(['checkbox','radio'].includes(node.type)){
    if(node.checked!==step.value)node.click();else{node.dispatchEvent(new win.Event('input',{bubbles:true}));node.dispatchEvent(new win.Event('change',{bubbles:true}));}
   }else{
    const prototype=node.localName==='input'?win.HTMLInputElement.prototype:node.localName==='textarea'?win.HTMLTextAreaElement.prototype:win.HTMLSelectElement.prototype;
    Object.getOwnPropertyDescriptor(prototype,'value').set.call(node,step.value);
    node.dispatchEvent(new win.Event('input',{bubbles:true}));node.dispatchEvent(new win.Event('change',{bubbles:true}));
   }
   if(step.kind==='set')node.blur();
   await Promise.resolve();
   if(pending.length){await Promise.race([Promise.all(pending),new Promise(resolve=>{timer=win.setTimeout(()=>{waiting=true;resolve();},3000);})]);}
   if(errors.length)throw errors[0];return{waitingForUi:waiting};
  }finally{if(timer!==null)win.clearTimeout(timer);win.removeEventListener('error',eventError);for(const {current,property,original,wrapper}of originals)if(current[property]===wrapper)current[property]=original;}
 }
 return{
  list(args={}){
   record(args,['query','start','count']);const{query='',start=0,count=25}=args;
   if(typeof query!=='string'||query.length>200||!Number.isInteger(start)||start<0||!Number.isInteger(count)||count<1||count>40)throw new Error('UI查询参数无效');
   const controls=scan().filter(item=>!query||(item.id+' '+item.label).toLowerCase().includes(query.toLowerCase()));
   const page=fitEntries(redacted(controls.slice(start,start+count),collectSecrets(document)),19500,count);
   return{controls:page,total:controls.length,nextStart:start+page.length<controls.length?start+page.length:null};
  },
  async execute(args){
   record(args,['steps']);if(!Array.isArray(args.steps)||args.steps.length<1||args.steps.length>20)throw new Error('UI步骤需要1至20项');
   let size=0;for(const step of args.steps){record(step,['id','kind','value']);if(typeof step.id!=='string'||!step.id.length||step.id.length>200||!['click','set'].includes(step.kind)||step.kind==='click'&&Object.hasOwn(step,'value')||step.kind==='set'&&!Object.hasOwn(step,'value')||Object.hasOwn(step,'value')&&!['string','boolean','number'].includes(typeof step.value)||typeof step.value==='number'&&!Number.isFinite(step.value))throw new Error('UI步骤参数无效');size+=typeof step.value==='string'?step.value.length:0;if(size>300000)throw new Error('UI步骤参数过长');if(!bindings.has(step.id))throw new Error('控件ID尚未发现');}
   if(running)throw new Error('当前UI交互正忙');running=true;
   const secrets=collectSecrets(document),completed=[];let failure=null,dispatched=false,waitingForUi=false;
   try{
    for(let index=0;index<args.steps.length;index++){
     const step=args.steps[index];
     try{
      const node=resolve(step.id),state=describe(node);if(!state.available)throw new Error(state.reasons.join('；'));if(!state.actions.includes(step.kind))throw new Error('此控件当前不支持该交互');
      const prepared=step.kind==='set'?{...step,value:checkedValue(node,step.value)}:step;
      dispatched=true;const result=await nativeEvents(node,prepared);completed.push({id:step.id,kind:step.kind,dispatched:true,waitingForUi:result.waitingForUi});waitingForUi ||=result.waitingForUi;
      secrets.push(...collectSecrets(document));if(result.waitingForUi)break;
     }catch(error){failure={step:index,message:text(error?.message??error,2000)};break;}
    }
    secrets.push(...collectSecrets(document));const allStates=scan(),targets=new Set(args.steps.map(step=>step.id));
    const states=[...allStates.filter(item=>targets.has(item.id)),...allStates.filter(item=>!targets.has(item.id)&&!item.hidden),...allStates.filter(item=>!targets.has(item.id)&&item.hidden)];
    const response=redacted({dispatched,verified:false,steps:completed,completedCount:completed.length,feedback:feedback(),waitingForUi,...(failure?{error:failure}:{})},secrets);
    response.feedback=fitFeedback(response.feedback);
    response.states=fitEntries(redacted(states,secrets),Math.max(0,19800-JSON.stringify(response).length),40);response.statesTruncated=response.states.length<states.length;
    return fitEnvelope(response);
   }finally{running=false;}
  },
 };
}
