const active=new WeakMap();
export function askSaveChoice(document,{title,detail,accept}){
 return new Promise(resolve=>{const dialog=document.createElement('dialog');dialog.className='so-save-choice';dialog.setAttribute('aria-label',title);const heading=document.createElement('h2'),body=document.createElement('p'),yes=document.createElement('button'),no=document.createElement('button');heading.textContent=title;body.textContent=detail;yes.textContent=accept;yes.className='primary';no.textContent='取消';yes.type=no.type='button';dialog.append(heading,body,yes,no);document.body.append(dialog);let settled=false;const finish=value=>{if(settled)return;settled=true;dialog.close();dialog.remove();resolve(value);};yes.onclick=()=>finish(true);no.onclick=()=>finish(false);dialog.addEventListener('cancel',e=>{e.preventDefault();finish(false);});dialog.showModal();no.focus();});
}
export function saveWithReviewPrompt({document,pendingCount=0,saveAs=false,getIdentity,save,ask=options=>askSaveChoice(document,options)}){
 if(active.has(document))return active.get(document);
 const identity=getIdentity();const current=()=>{if(getIdentity()!==identity)throw new Error('当前文档已切换，请重新保存');};
 const operation=(async()=>{
  if(pendingCount>0){const allowed=await ask({title:`还有 ${pendingCount} 处待采纳修改`,detail:'待采纳建议尚未写入文档。是否直接保存当前已应用的内容？',accept:'直接保存当前内容'});current();if(!allowed)return false;}
  current();try{return await save(saveAs);}catch(error){if(saveAs||!/(?:EPERM|EACCES|EBUSY)/.test(String(error?.code??'')+' '+String(error?.message??error)))throw error;
   const allowed=await ask({title:'原文件暂时无法替换',detail:'文件可能被其他程序占用，或当前位置不允许写入。是否另存副本？当前修改仍保留在窗口中。',accept:'另存副本'});current();if(!allowed)return false;return save(true);
  }
 })().finally(()=>active.delete(document));active.set(document,operation);return operation;
}
