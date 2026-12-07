/** File-scoped chat controls. The owner supplies history, context usage and all mutations. */
export function attachChatNavigation({document,container,onSelect=()=>{},onCreate=()=>{},onRemove=()=>{},onRename=()=>{}}){
 const root=document.createElement('nav');root.id='agent-chat-navigation';root.className='chat-navigation';root.setAttribute('aria-label','当前文件的聊天');root.dataset.officeUi='';
 root.innerHTML='<div class="chat-navigation-summary"><span id="agent-chat-document"></span><button id="agent-context-usage" type="button" aria-expanded="false" aria-controls="agent-context-details" hidden></button></div><div class="chat-navigation-controls"><select id="agent-chat-select" aria-label="聊天会话"></select><input id="agent-chat-title" aria-label="聊天名称" autocomplete="off" hidden><button id="agent-chat-new" type="button" aria-label="新建聊天" title="新建聊天"><span aria-hidden="true">+</span></button><button id="agent-chat-rename" type="button" aria-label="重命名聊天" title="重命名聊天"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="m15 5 4 4M4 20l4-1L20 7a2 2 0 0 0-4-4L4 15Z"/></svg></button><button id="agent-chat-remove" type="button" aria-label="删除聊天" title="删除聊天"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7"/></svg></button></div><div id="agent-context-details" role="group" aria-label="上下文用量" hidden></div>';
 container.prepend(root);const $=id=>root.querySelector(`#${id}`),file=$('agent-chat-document'),select=$('agent-chat-select'),input=$('agent-chat-title'),create=$('agent-chat-new'),rename=$('agent-chat-rename'),remove=$('agent-chat-remove'),usageButton=$('agent-context-usage'),usageDetails=$('agent-context-details');
 let disposed=false,activeId=null,busy=false,items=[],signature='',editingId=null,originalTitle='';
 const listeners=[];function listen(element,type,handler){element.addEventListener(type,handler);listeners.push(()=>element.removeEventListener(type,handler));}
 function closeUsage(){usageDetails.hidden=true;usageButton.setAttribute('aria-expanded','false');}
 function endEdit(commit=false){
  if(editingId===null)return;const id=editingId,title=input.value.trim(),previous=originalTitle;editingId=null;input.hidden=true;select.hidden=false;
  if(commit&&!busy&&title&&title!==previous&&items.some(item=>item.id===id))onRename(id,title);
 }
 function startEdit(){
  if(disposed||busy||!activeId)return;const item=items.find(chat=>chat.id===activeId);if(!item)return;editingId=activeId;originalTitle=item.title;input.value=item.title;select.hidden=true;input.hidden=false;input.focus();input.select();
 }
 listen(select,'change',()=>{if(!disposed&&select.value&&select.value!==activeId)onSelect(select.value);});
 listen(create,'click',()=>{if(!disposed)onCreate();});listen(rename,'click',startEdit);listen(remove,'click',()=>{if(!disposed&&!busy&&activeId)onRemove(activeId);});
 listen(input,'blur',()=>endEdit(true));listen(input,'keydown',event=>{
  if(event.isComposing||event.keyCode===229)return;if(event.key==='Enter'||event.key==='Escape'){event.preventDefault();event.stopPropagation();endEdit(event.key==='Enter');select.focus();}
 });
 listen(usageButton,'click',()=>{if(disposed)return;usageDetails.hidden=!usageDetails.hidden;usageButton.setAttribute('aria-expanded',String(!usageDetails.hidden));});
 listen(root,'keydown',event=>{if(event.key==='Escape'&&!usageDetails.hidden){event.preventDefault();event.stopPropagation();closeUsage();usageButton.focus();}});
 listen(document,'pointerdown',event=>{if(!root.contains(event.target))closeUsage();});
 function render({documentName='',chats=[],activeId:nextId=null,usage=null,busy:nextBusy=false}={}){
  if(disposed)return;items=chats.map(chat=>({id:String(chat.id),title:String(chat.title??'').trim()||'新聊天'}));const nextActive=items.find(chat=>chat.id===nextId)?.id??null;
  busy=Boolean(nextBusy);if(editingId!==null&&(editingId!==nextActive||busy))endEdit();activeId=nextActive;
  file.textContent=String(documentName).trim()||'未保存文档';file.title=file.textContent;
  const nextSignature=JSON.stringify(items);if(signature!==nextSignature){signature=nextSignature;select.replaceChildren();if(!items.length)select.append(Object.assign(document.createElement('option'),{value:'',textContent:'新聊天'}));for(const item of items)select.append(Object.assign(document.createElement('option'),{value:item.id,textContent:item.title}));}
  select.value=activeId??'';select.disabled=!items.length;rename.disabled=busy||!activeId;remove.disabled=busy||!activeId;
  const valid=Number.isFinite(usage?.used)&&usage.used>=0&&Number.isFinite(usage?.limit)&&usage.limit>0;
  usageButton.hidden=!valid;if(!valid){closeUsage();usageDetails.textContent='';usageButton.textContent='';return;}
  const used=Math.round(usage.used).toLocaleString('en-US'),limit=Math.round(usage.limit).toLocaleString('en-US'),estimate=usage.estimated?'估算 ':'';
  usageButton.textContent=`${estimate}${used} / ${limit}`;usageButton.title=`${estimate}上下文：${used} / ${limit} tokens`;usageButton.setAttribute('aria-label',usageButton.title);usageButton.style.setProperty('--chat-context-fraction',String(Math.min(1,usage.used/usage.limit)));
  usageDetails.textContent=`${estimate}当前上下文：${used} tokens\n上下文窗口：${limit} tokens\n已使用：${(usage.used/usage.limit*100).toFixed(1)}%`;
 }
 return{render,destroy(){if(disposed)return;disposed=true;editingId=null;for(const unlisten of listeners)unlisten();root.remove();}};
}
