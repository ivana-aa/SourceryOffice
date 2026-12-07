/** A model may propose DATA; only the human's click authorizes local persistence. */
export function attachMemoryConfirmation({document,container,memory,getScope,onSaved=()=>{},onError=()=>{}}){
 const pending=new Map();let disposed=false,busy=false;
 const root=document.createElement('section');root.id='agent-memory-confirmation';root.className='agent-memory-confirmation';root.hidden=true;container.append(root);
 function refresh(){
  const candidate=pending.get(getScope());root.replaceChildren();root.hidden=!candidate;if(!candidate)return;
  const title=document.createElement('strong');title.textContent='确认记录到本地全局记忆？';
  const content=document.createElement('pre');content.textContent=candidate.content;
  const detail=document.createElement('p');detail.textContent='以下内容将保存在本机，可在设置中修改或删除；模型仅在相关任务中按需读取。';
  const yes=document.createElement('button');yes.id='agent-memory-confirm';yes.className='primary';yes.textContent='确认记录';yes.disabled=busy;yes.onclick=()=>{void confirm();};
  const no=document.createElement('button');no.id='agent-memory-cancel';no.textContent='不记录';no.disabled=busy;no.onclick=()=>{pending.delete(getScope());refresh();};root.append(title,content,detail,yes,no);
 }
 async function confirm(){const scope=getScope(),candidate=pending.get(scope);if(!candidate||busy||disposed)return false;busy=true;refresh();try{const saved=await memory.save({scope:'user',kind:candidate.kind,title:candidate.kind==='personal'?'个人信息':candidate.title,content:candidate.content,enabled:true});if(pending.get(scope)===candidate)pending.delete(scope);await onSaved(saved,scope);return true;}catch(error){onError(error);return false;}finally{busy=false;if(!disposed)refresh();}}
 return{refresh,confirm,clear(){pending.delete(getScope());refresh();},hasPending:()=>pending.has(getScope()),propose(value){
  if(!value||typeof value.content!=='string'||!value.content.trim()||value.content.length>3000||!['personal','preference','standard'].includes(value.kind)||/密码|验证码|密钥|私钥|\b(?:password|passcode|secret|token|api[ _-]?key|private[ _-]?key)\b/iu.test(value.content))throw new Error('待记录内容为空、过长或包含不应保存的密钥信息');
  const candidate={kind:value.kind,content:value.content,title:typeof value.title==='string'?value.title.slice(0,100):'用户确认的偏好'};pending.set(getScope(),candidate);refresh();return{saved:false,requiresUserConfirmation:true,displayedContent:candidate.content,confirmation:'Click 确认记录 in SO; do not ask the user to retype these facts.'};
 },destroy(){disposed=true;pending.clear();root.remove();}};
}
