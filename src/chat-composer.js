/** Composer behavior only; the owning agent calls commit once it accepts a task. */
export function attachChatComposer({textarea,sendButton,onSubmit,getQuotes=()=>[],getAttachments=()=>[],isRunning=()=>false,onStop=()=>{},isBusy=()=>sendButton.disabled,onError=()=>{},contentContainers=[],minHeight=44,maxHeight=220}){
 const win=textarea.ownerDocument.defaultView,drafts=new Map();let composing=false,version=0,disposed=false,motion=null,identity=null;
 textarea.rows=1;textarea.style.resize='none';
 function resize({animate=false}={}){if(disposed)return;const before=textarea.getBoundingClientRect().height||parseFloat(textarea.style.height)||minHeight;motion?.cancel();motion=null;textarea.style.height='0px';const size=Math.max(minHeight,textarea.scrollHeight),height=Math.min(maxHeight,size);textarea.style.height=`${height}px`;textarea.style.overflowY=size>maxHeight?'auto':'hidden';if(animate&&before!==height&&!win.matchMedia?.('(prefers-reduced-motion: reduce)').matches&&typeof textarea.animate==='function'){motion=textarea.animate([{height:`${before}px`},{height:`${height}px`}],{duration:180,easing:'cubic-bezier(.2,.75,.25,1)'});motion.finished?.catch(()=>{});}}
 function refresh(){if(disposed)return;const content=Boolean(textarea.value.trim()||getQuotes().length||getAttachments().length),action=isRunning()&&!content?'stop':'send';sendButton.setAttribute('aria-label',action==='stop'?'停止当前任务':'发送消息');sendButton.title=action==='stop'?'停止当前任务':'发送消息';if(sendButton.dataset.composerAction!==action){sendButton.dataset.composerAction=action;sendButton.innerHTML=action==='stop'?'<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none"/></svg>':'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5m-6 6 6-6 6 6"/></svg>';}}
 function submit(keyboard=false){
  const value=textarea.value,capturedIdentity=identity,quotes=structuredClone(getQuotes()),attachments=structuredClone(getAttachments());if(disposed||composing)return;if(isRunning()&&!value.trim()&&!quotes.length&&!attachments.length){if(!keyboard)onStop();refresh();return;}if(isBusy()||(!value.trim()&&!quotes.length&&!attachments.length))return;
  let committed=false;const commit=()=>{committed=true;};
  textarea.value='';version++;const clearedVersion=version;resize({animate:true});refresh();
  const rejected=error=>{if(!committed&&!disposed&&capturedIdentity===identity&&!composing&&version===clearedVersion&&textarea.value===''){textarea.value=value;version++;resize();}onError(error);};
  try{Promise.resolve(onSubmit(value,commit,quotes,attachments)).catch(rejected);}catch(error){rejected(error);}
 }
 const input=()=>{version++;resize();refresh();};
 const key=event=>{if(event.key!=='Enter'||event.shiftKey||event.altKey||event.ctrlKey||event.metaKey||event.isComposing||event.keyCode===229||composing)return;event.preventDefault();event.stopPropagation();submit(true);};
 const composition=event=>{composing=event.type==='compositionstart';if(composing)version++;};
 const previous=sendButton.onclick;sendButton.onclick=()=>submit();
 const observer=typeof win.MutationObserver==='function'?new win.MutationObserver(refresh):null;for(const node of contentContainers)if(node)observer?.observe(node,{subtree:true,childList:true});
 textarea.addEventListener('keydown',key);textarea.addEventListener('input',input);textarea.addEventListener('compositionstart',composition);textarea.addEventListener('compositionend',composition);win.addEventListener('resize',resize);resize();refresh();
 return{resize,refresh,submit,setIdentity(next){if(next===identity)return;drafts.set(identity,textarea.value);identity=next;textarea.value=drafts.get(next)??'';version++;resize();refresh();},destroy(){disposed=true;drafts.clear();observer?.disconnect();motion?.cancel();motion=null;sendButton.onclick=previous;textarea.removeEventListener('keydown',key);textarea.removeEventListener('input',input);textarea.removeEventListener('compositionstart',composition);textarea.removeEventListener('compositionend',composition);win.removeEventListener('resize',resize);}};
}
