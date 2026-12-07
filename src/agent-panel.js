import { createAgentHistory, buildAgentInput } from './agent-history.js';
import { createDocumentTools } from './agent-document-tools.js';
import {attachChatComposer} from './chat-composer.js';
import {attachTaskActivity} from './task-activity.js';
import {attachChatMessageList} from './chat-message-list.js';
import {attachChatNavigation} from './chat-navigation.js';
import {prepareConversationContext} from './conversation-context.js';
import {attachChatQuotes} from './chat-quotes.js';
import {validQuotes} from './chat-metadata.js';
import {createProposalReview} from './proposal-review.js';
import {attachReviewSidebar} from './review-sidebar.js';
import {attachComposerModelPicker} from './composer-model-picker.js';
import {chatMessageId} from './chat-metadata.js';
import {editAuthorization} from './edit-authorization.js';
import {attachChatAttachments} from './chat-attachments.js';
import {saveExplicitMemoryRequest,readModelMemory,hasMemoryProposalIntent} from './memory-requests.js';
import {attachMemoryConfirmation} from './memory-confirmation.js';
import {createAcceptedUndo} from './accepted-undo.js';
import './agent-panel.css';

export function attachAgentPanel({document,host,getEditor,getIdentity,getHistoryKey,getStandard,getMemory=()=>[],memory,isBusy,fields,review,actions,preferences,onReviewPlacement=()=>{},notify=()=>{},record=()=>{}}){
  const win=document.defaultView,$=id=>document.getElementById(id),history=createAgentHistory(win.localStorage,{host,onError:error=>{status(error.message,true);notify(error.message,true);}});
  let editor=null,epoch=0,generation=0,connection=null,run=null,suggestionRun=null,proposal=null,applying=false,verification=null,chatsLoaded=!host?.loadChats,quoteDrafts,composer,attachmentDrafts,steering=false;
  const chatMutations=new Set(),historyTransitions=new Map(),mutationKey=(historyKey,conversationId)=>JSON.stringify([historyKey,conversationId]);let historyTransfer=Promise.resolve();
  const button=document.createElement('button');button.id='tab-agent';button.setAttribute('role','tab');button.setAttribute('aria-selected','false');button.setAttribute('aria-controls','agent-panel');button.title='Codex 文档助手';button.innerHTML='<span class="rail-symbol" aria-hidden="true">✧</span><span>助手</span>';
  document.querySelector('.workspace-panel-tabs').prepend(button);
  const panel=document.createElement('section');panel.id='agent-panel';panel.className='panel';panel.hidden=true;
  panel.innerHTML='<div class="agent-connect-row"><button id="agent-connect">连接 Codex</button><button id="agent-clear">清空聊天</button></div><p id="agent-connection" class="hint" role="status">使用本机 Codex 登录，点击连接检测。</p><label for="agent-model">模型</label><select id="agent-model"><option value="">使用 Codex 默认模型</option></select><details><summary>连接设置</summary><label for="agent-executable">Codex 可执行文件（留空自动检测）</label><input id="agent-executable" placeholder="自动检测 Codex CLI" /><p class="hint">复用 CLI 的登录状态。不会读取其他 Codex 聊天；当前 SO 文档内容与相关聊天会发给所选模型。</p></details><div id="agent-messages" role="log" aria-live="polite"></div><section id="agent-proposal" hidden aria-label="AI修改预览"><strong id="agent-proposal-title"></strong><pre id="agent-before"></pre><pre id="agent-after"></pre><div class="format-row"><button id="agent-accept" class="primary">采纳修改</button><button id="agent-dismiss">忽略</button></div><p class="hint">仅修改当前内存文档，可撤销；保存仍由你触发。</p></section><label for="agent-message">描述任务</label><textarea id="agent-message" rows="4" maxlength="12000" placeholder="例如：参考当前封面的格式，补齐选中信息区的横线，保留所有填写内容"></textarea><div class="format-row"><button id="agent-send" class="primary">发送</button><button id="agent-stop" disabled>停止</button></div><p id="agent-status" class="hint" role="status"></p><button id="agent-use-format" class="wide">使用 Codex 进行格式联想</button>';
  $('workspace-drawer').insertBefore(panel,$('edit-panel'));
  $('agent-use-format').textContent='格式偏好…';panel.querySelector('details').append($('agent-use-format'));
  panel.querySelector('#agent-proposal .hint')?.remove();
  const activity=attachTaskActivity({document,container:panel});
  let proposalMessageId=null;const proposalSources=new Map();
  const acceptedUndo=createAcceptedUndo({getEditor,getScope:()=>messageIdentity()});
  const messageList=attachChatMessageList({document,container:$('agent-messages'),onQuoteSource:quote=>quoteDrafts?.locate(quote),isQuoteStale:quote=>quoteDrafts?.isStale(quote)??false,getMessageActions:id=>acceptedUndo.actions(id),onMessageAction:id=>{void safe(()=>undoAccepted(id))();}});
  $('agent-clear').disabled=Boolean(host?.loadChats);
  $('agent-messages').after(activity.element);
  const memoryConfirmation=attachMemoryConfirmation({document,container:panel,memory,getScope:()=>messageIdentity(),onSaved:()=>{status('已确认记录到本机全局记忆。');notify('已确认记录到本机全局记忆。');},onError:error=>notify(error.message,true)});
  activity.element.after($('agent-memory-confirmation'));
  const navigation=attachChatNavigation({document,container:panel,onSelect:id=>changeChat(({historyKey})=>history.select(historyKey,id)),onCreate:()=>changeChat(({historyKey})=>history.create(historyKey)),onRename:(id,title)=>safe(async()=>{const historyKey=key(),capturedEpoch=epoch;await history.rename(historyKey,id,title);if(key()===historyKey&&epoch===capturedEpoch)render();})(),onRemove:id=>changeChat(async({historyKey,documentId})=>{await host?.agentReset?.({documentId,conversationId:id});await history.remove(historyKey,id);},id)});
  let connecting=null,suggestionTail=Promise.resolve(),provider='codex',connectionVersion=0;
  let selectedEffort='';const choiceKey='sourceryoffice.composer-model.v1',savedChoices=(()=>{try{const value=JSON.parse(win.localStorage.getItem(choiceKey)??'{}');return value&&typeof value==='object'&&!Array.isArray(value)?value:{};}catch{return{};}})();
  const modelSlot=document.createElement('div');modelSlot.id='agent-composer-model-slot';$('agent-send').before(modelSlot);
  function saveChoice(value){savedChoices[value.provider]={model:value.model,effort:value.effort};try{win.localStorage.setItem(choiceKey,JSON.stringify(savedChoices));}catch{}}
  const modelPicker=attachComposerModelPicker({document,container:modelSlot,getModel:()=>$('agent-model').value,onChange:value=>{$('agent-model').value=value.model;selectedEffort=value.effort;saveChoice(value);renderNavigation();}});
  function updatePicker(value=connection){if(!value)return;const saved=savedChoices[provider],selected=saved&&value.models?.some(model=>model.model===saved.model)?saved:null;modelPicker.setModels({models:value.models??[],selectedModel:selected?.model??value.selectedModel??$('agent-model').value,provider,effort:selected?.effort??value.effort??value.selectedEffort??selectedEffort});const picked=modelPicker.snapshot();if(picked.model)$('agent-model').value=picked.model;selectedEffort=picked.effort;}
  const changedProvider=()=>win.dispatchEvent(new win.Event('so-model-provider-changed'));
  const key=()=>getHistoryKey?.()??getIdentity().documentId,identity=()=>({...getIdentity(),epoch,conversationId:history.activeId(key())});
  const messageIdentity=(historyKey=key(),conversationId=history.activeId(historyKey))=>JSON.stringify([historyKey,conversationId]);
  const quoteContainer=document.createElement('div');$('agent-message').before(quoteContainer);
  quoteDrafts=attachChatQuotes({document,container:quoteContainer,textarea:$('agent-message'),getEditor,getIdentity:identity,getMessages:()=>history.list(key()),navigateDocument:callback=>{const result=tools.navigate(callback);if(run)run.selection=getEditor().state.selection;return result;},onError:text=>{status(text,true);notify(text,true);}});
  const attachmentContainer=document.createElement('div');$('agent-message').before(attachmentContainer);attachmentDrafts=attachChatAttachments({document,container:attachmentContainer,dropTarget:panel,host,getScope:()=>messageIdentity(),onError:text=>{status(text,true);notify(text,true);}});
  const onFloatingQuote=event=>{const value=event.detail;if(!value||!Number.isInteger(value.messageIndex)||typeof value.text!=='string'||!value.text.trim())return;const message=history.list(key())[value.messageIndex];if(!message||chatMessageId(message,value.messageIndex)!==value.messageId||!message.text.includes(value.text))return;try{quoteDrafts.add({id:crypto.randomUUID(),kind:'chat',text:value.text,source:{documentId:identity().documentId,conversationId:identity().conversationId,messageId:value.messageId,role:message.role}});}catch(error){status(error.message,true);notify(error.message,true);}};
  win.addEventListener('so-floating-chat-selection',onFloatingQuote);
  let proposalReview;
  const leftReview=document.createElement('aside');leftReview.id='agent-review-left';leftReview.hidden=true;leftReview.setAttribute('aria-label','待采纳建议');(document.querySelector('main')??panel.parentNode).append(leftReview);
  const tools=createDocumentTools({getEditor,getIdentity:identity,isBusy,fields,review,actions,onProposal:value=>{
    if(value&&run?.editAuthorization?.mode==='direct'&&value.directEligible){proposal=null;$('agent-proposal').hidden=true;proposalReview?.show(null);return;}
    if(value){if(!proposalSources.has(value.id)){proposalSources.set(value.id,run?.id??history.list(key()).findLast(message=>message.role==='assistant')?.metadata?.id??null);if(proposalSources.size>100)proposalSources.delete(proposalSources.keys().next().value);}proposalMessageId=proposalSources.get(value.id);}
    proposal=value;$('agent-proposal').hidden=!value;
    if(!value)activity.settlePreview();
    if(value){$('agent-proposal-title').textContent=value.summary;$('agent-before').textContent=value.before??'';$('agent-after').textContent=value.after??'';}
    proposalReview?.show(value);
  }});
  $('agent-proposal').dataset.legacyProposal='';
  proposalReview=createProposalReview({chatContainer:panel,leftContainer:leftReview,
    onAccept:itemId=>acceptProposal(itemId),onAcceptGroup:ids=>acceptProposal(ids),onAnalyze:()=>send('请分析当前所有待采纳建议，先用 so_read_review 分段读完，按相似修改分类，再用 so_group_review 提供批量采纳分组，例如表格修改、文字颜色修改。每组至少两项，复制真实 proposalId 和 itemIds，标签必须准确描述整条建议包含的修改。只分组，不重新生成或采纳修改。'),onDismiss:itemId=>{if(proposal)tools.dismiss(proposal.id,itemId);},onLocate:itemId=>{if(proposal){const result=tools.locate(proposal.id,itemId);if(run)run.selection=getEditor().state.selection;return result;}},
    getPreference:()=>preferences?.get().reviewPlacement??'ask',setPreference:value=>preferences?.set({reviewPlacement:value}),
    onPlacementChange:event=>{leftReview.hidden=event.placement!=='left';onReviewPlacement(event);}});
  const syncReviewSide=event=>{const mode=event?.detail?.mode??document.querySelector('main')?.dataset.sourceryDock??'right';const side=mode==='left'?'right':'left';leftReview.dataset.side=side;leftReview.setAttribute('aria-label',`${side==='right'?'右':'左'}侧待采纳建议`);proposalReview.setSidebarSide(side);sidebar.refresh();};
  const sidebar=attachReviewSidebar({document,element:leftReview,getSide:()=>leftReview.dataset.side??'left'});win.addEventListener('so-chat-dock-changed',syncReviewSide);syncReviewSide();
  const reviewResize=()=>proposalReview.setNarrow(win.innerWidth<1000);win.addEventListener('resize',reviewResize);reviewResize();
  function status(text,error=false){$('agent-status').textContent=text;$('agent-status').hidden=!error;if(run)activity.message(run.id,text);}
  function render({follow=false,animateNew=false,completeRunId}={}){
    memoryConfirmation.refresh();
    composer?.setIdentity(messageIdentity());quoteDrafts?.refresh();quoteDrafts?.hide();attachmentDrafts?.refresh();
    messageList.render({identity:messageIdentity(),messages:history.list(key()),follow,animateNew,completeRunId});
    renderNavigation();
  }
  function chatMutating(){return historyTransitions.has(getIdentity().documentId)||chatMutations.has(mutationKey(key(),history.activeId(key())));}
  function renderNavigation(){if(historyTransitions.has(getIdentity().documentId)){navigation.render({documentName:getIdentity().name??key(),chats:[],activeId:null,usage:null,busy:true});document.getElementById('agent-chat-new').disabled=true;return;}let usage=history.context(key()).usage;if(usage&&(usage.provider!==provider||usage.model!==$('agent-model').value))usage=null;navigation.render({documentName:getIdentity().name??key(),chats:history.listChats(key()),activeId:history.activeId(key()),usage,busy:Boolean(run||verification||chatMutating())});document.getElementById('agent-chat-new').disabled=false;}
  async function changeChat(operation,mutatingId){const historyKey=key(),documentId=getIdentity().documentId,enteredEpoch=epoch,token=mutatingId?mutationKey(historyKey,mutatingId):null;let ownsToken=false;try{await history.ready;if(epoch!==enteredEpoch||key()!==historyKey||getIdentity().documentId!==documentId)return;if(token){if(chatMutations.has(token))return;chatMutations.add(token);ownsToken=true;}epoch++;const capturedEpoch=epoch;cancel();activity.clear();await operation({historyKey,documentId});await history.flush();if(epoch!==capturedEpoch||key()!==historyKey||getIdentity().documentId!==documentId)return;render();win.dispatchEvent(new win.Event('so-chat-context-changed'));}catch(error){if(key()===historyKey){status(error.message,true);notify(error.message,true);}}finally{if(ownsToken)chatMutations.delete(token);busy(Boolean(run||verification));}}
  function append(role,text,historyKey=key(),conversationId=history.activeId(historyKey),{completeRunId,metadata}={}){
    const saved=history.append(historyKey,{role,text:String(text).slice(0,40000),...(metadata?{metadata}:{})},conversationId);
    if(historyKey===key()&&conversationId===history.activeId(key())){render({follow:role==='user',animateNew:true,completeRunId});win.dispatchEvent(new win.Event('so-chat-context-changed'));}
    return saved;
  }
  function busy(value){$('agent-send').disabled=Boolean(verification||chatMutating());$('agent-stop').disabled=!value;$('agent-stop').hidden=true;$('agent-clear').disabled=!chatsLoaded||chatMutating();$('agent-connect').disabled=value;$('agent-model').disabled=value;composer?.refresh();renderNavigation();}
  function show(){button.click();if(panel.hidden)button.click();}
  function connectionError(error){
    const text=String(error?.message??error);
    if(/Configured Codex executable was not found/i.test(text))return '配置的 Codex 程序路径已失效。清空连接设置中的路径可自动检测当前版本。';
    if(/Codex CLI was not found/i.test(text))return '未找到本机 Codex 程序，请在连接设置中选择已安装的 Codex 可执行文件。';
    if(/does not support required startup option/i.test(text))return '该 Codex 版本的启动参数与 SO 不兼容，请选择当前安装的 Codex 程序。';
    if(/Codex exposed a non-SO|Codex did not confirm the SourceryOffice permission profile|Codex nested tool registry/i.test(text))return '该 Codex 版本与 SO 当前工具接口不兼容。清空程序路径可自动检测其他已安装的兼容版本。';
    if(/workspace routing discovery timed out/i.test(text))return 'Codex 账户服务连接超时，请检查网络或代理后重试。';
    if(/timed out|CODEX_TIMEOUT/i.test(text))return '连接 Codex 超时，请重试；首次连接需要检查登录状态和可用模型。';
    return text.replace(/^Error invoking remote method '[^']+': (?:Error: )?/,'');
  }
  function taskError(error){
    const text=String(error?.message??error).replace(/^Error invoking remote method '[^']+': (?:Error: )?/,'');
    if(error?.code==='CODEX_TURN_MAX_TIMEOUT'||/Codex turn timed out at its maximum execution time/i.test(text))return '任务执行超时，已达到最长执行时间；本次未采纳的预览已失效，请缩小任务后重试。';
    if(error?.code==='CODEX_TURN_TIMEOUT'||/Codex turn timed out/i.test(text))return '任务等待模型或工具进展超时；本次未采纳的预览已失效，请重试。';
    if(error?.code==='CODEX_COMPACTION_TIMEOUT'||/Codex context compaction timed out/i.test(text))return '聊天上下文压缩超时；本次未采纳的预览已失效，请重试。';
    return text;
  }
  async function connect(){
    if(connecting)return connecting;
    $('agent-connect').disabled=true;connection=null;
    connecting=discover().catch(error=>{
      const message=connectionError(error);$('agent-connection').textContent=(provider==='http'?'API 连接失败：':'Codex 连接失败：')+message;
      throw new Error(message);
    });
    try{return await connecting;}finally{connecting=null;$('agent-connect').disabled=Boolean(run||verification);}
  }
  async function discover(){
    if(!host?.agentConnect)throw new Error('Codex文档助手需要桌面版');
    const version=connectionVersion,source=provider;
    $('agent-connection').textContent=source==='http'?'正在检查 API 模型配置…':'正在检测 Codex 和登录状态…';
    const configured=$('agent-executable').value;
    const value=await host.agentConnect({provider:source,executablePath:source==='codex'?configured:'',model:$('agent-model').value});
    if(version!==connectionVersion||provider!==source)throw new Error('模型设置已更改，旧连接结果已失效');
    connection=value;
    if(source==='codex')$('agent-executable').value=value.configuredExecutablePath??configured;
    $('agent-model').replaceChildren(...(value.models??[]).map(model=>new Option(model.displayName??model.model,model.model)));
    if(!$('agent-model').options.length)$('agent-model').append(new Option('Codex 默认模型',''));
    $('agent-model').value=value.selectedModel??value.models?.find(model=>model.isDefault)?.model??value.models?.[0]?.model??'';
    updatePicker(value);
    renderNavigation();
    $('agent-connection').textContent=source==='http'?'API 模型配置已载入。':(value.authenticated?(value.compatibility?.automaticFallback?'Codex 已连接，已自动选用通过兼容检查的本机版本。':'Codex 已连接，登录状态可用。'):'Codex 已连接，请先在 Codex CLI 完成登录。');
    return value;
  }
  const safe=fn=>async()=>{try{await fn();}catch(error){status(error.message,true);notify(error.message,true);}};
  function cancelSlot(slot){
    if(!slot)return;slot.canceled=true;messageList.removeStream(slot.viewKey,slot.id);
    Promise.resolve(host?.agentCancel?.({runId:slot.nativeRunId??slot.id})).catch(()=>{});
  }
  function cancel({userStopped=false}={}){generation++;if(run){const active=run,timing=activity.finish(active.id,userStopped?'stopped':'invalidated');if(userStopped&&!active.replySaved){active.replySaved=true;void append('assistant',active.text||'任务已停止。',active.historyKey,active.conversationId,{completeRunId:active.id,metadata:{id:active.id,...timing}}).catch(()=>{});}}cancelSlot(run);cancelSlot(suggestionRun);run=null;suggestionRun=null;verification=null;busy(false);tools.invalidate();}
  function binding(){
    const owner=getEditor(),value=identity();
    if(!owner?.state?.doc||owner.isDestroyed)throw new Error('文档内核尚未准备好');
    if(owner.view?.composing||owner.presentationEditor?.isComposing)throw new Error('请先完成当前输入');
    return{editor:owner,doc:owner.state.doc,selection:owner.state.selection,documentId:value.documentId,historyKey:key(),conversationId:value.conversationId,revision:value.revision,epoch,generation};
  }
  function isCurrent(value){
    const owner=getEditor(),current=identity();
    return Boolean(value&&!value.canceled&&value.epoch===epoch&&value.generation===generation&&value.editor===owner&&!owner?.isDestroyed&&
      value.doc===owner?.state?.doc&&value.selection===owner?.state?.selection&&value.documentId===current.documentId&&value.historyKey===key()&&value.conversationId===current.conversationId&&value.revision===current.revision&&
      !owner.view?.composing&&!owner.presentationEditor?.isComposing);
  }
  function expire(message){
    const hadWork=Boolean(run||suggestionRun||proposal||verification);
    cancel();if(hadWork)status(message);
  }
  function context(){const value=tools.context();value.memory=getMemory();value.pendingReview=proposal?{id:proposal.id,summary:proposal.summary,remainingCount:proposal.items.filter(item=>item.status==='pending').length,documentRevision:proposal.revision}:null;if(fields)try{value.fieldRegion=fields.captureFieldRegion(getEditor()).payload;}catch{}return value;}
  function attachmentLabel(items){return items.length?'\n\n'+items.map(item=>`📎 ${item.name}${item.kind==='image'?'（图片）':item.truncated?'（文字已截取前段）':''}`).join('\n'):'';}
  async function steer(text,{onSubmitted,quotes=[],attachments=[]}={}){
    const active=run;if(!active||!isCurrent(active)||active.phase==='summary')throw new Error('任务正在准备，请稍后补充');if(steering)throw new Error('上一条补充消息正在提交');if(typeof host?.agentSteer!=='function')throw new Error('当前模型连接不支持任务内补充，请停止后重试');if(typeof text!=='string'||(!text.trim()&&!quotes.length&&!attachments.length)||text.length>12000||!validQuotes(quotes))throw new Error('补充消息为空或无效');
    const scope=messageIdentity(active.historyKey,active.conversationId),authorization=editAuthorization(text),snapshot=context();snapshot.editExecution={mode:authorization.mode,scope:'current-request'};const input=buildAgentInput({message:text||(!quotes.length&&attachments.length?'请查看本次添加的附件。':''),quotes,context:snapshot,standard:getStandard?.()??null});
    const previousText=active.text;steering=true;active.toolGeneration=(active.toolGeneration??0)+1;tools.invalidate();active.userRequest=text;active.editAuthorization=authorization;busy(true);
    try{const result=await host.agentSteer({runId:active.nativeRunId??active.id,documentId:active.documentId,conversationId:active.conversationId,input,...(attachments.length?{attachmentIds:attachments.map(item=>item.id)}:{})});if(!result?.accepted)throw new Error('补充消息未被模型接受');if(!isCurrent(active)||run!==active)throw new Error('聊天已切换，补充消息已过期');active.attachmentSuperseded=true;active.toolGeneration=result.generation;if(previousText)await append('assistant',previousText,active.historyKey,active.conversationId,{metadata:{id:crypto.randomUUID(),status:'invalidated'}});if(active.streamGeneration!==result.generation){active.text='';active.streamGeneration=result.generation;}await append('user',text+attachmentLabel(attachments),active.historyKey,active.conversationId,{metadata:{id:crypto.randomUUID(),...(quotes.length?{quotes:structuredClone(quotes)}:{})}});messageList.startStream({identity:active.viewKey,runId:active.id});if(active.text)messageList.updateStream({identity:active.viewKey,runId:active.id,text:active.text});attachmentDrafts.commit(attachments,scope);onSubmitted?.();activity.message(active.id,'正在按新消息继续');status('补充消息已发送，正在继续当前任务');return true;}finally{steering=false;busy(Boolean(run||verification));}
  }
  async function send(text,{receipt=false,onSubmitted,quotes=[],attachments=receipt?[]:attachmentDrafts.list()}={}){
    if(!receipt&&!quotes.length&&!attachments.length&&/^(?:确认[，,、\s]*)?(?:记录吧?|记住吧?|保存吧?|确认记录)[。！!\s]*$/u.test(text.trim())&&memoryConfirmation.hasPending()){if(await memoryConfirmation.confirm())onSubmitted?.();return true;}
    if(run&&!receipt)return steer(text,{onSubmitted,quotes,attachments});
    const acceptance=typeof text==='string'&&/^(?:请)?(?:全部采纳|采纳(?:这些|全部)?修改|采纳第\s*\d+\s*处(?:修改)?)\s*[。！!]?$/u.test(text.trim());
    if(!receipt&&proposal&&acceptance&&!quotes.length&&!attachments.length){
      const ordinal=/第\s*(\d+)\s*处/u.exec(text),itemId=ordinal?proposal.items[Number(ordinal[1])-1]?.id:undefined;
      if(ordinal&&!itemId)throw new Error('该修改序号不存在');
      await append('user',text);onSubmitted?.();return acceptProposal(itemId);
    }
    if(chatMutating())throw new Error('聊天记录正在更新，请稍候');
    if(run||verification)throw new Error('请先停止当前任务');if(isBusy())throw new Error('请等待当前文档操作完成');
    if(host?.loadChats){const entered=binding();await history.ready;if(!isCurrent(entered))throw new Error('聊天或原选区已变化');}
    generation++;
    const captured=binding(),capturedKey=key(),capturedChat=captured.conversationId,messages=history.list(capturedKey,capturedChat),snapshot=context(),authorization=receipt?{mode:'review'}:editAuthorization(text);
    snapshot.editExecution={mode:authorization.mode,scope:'current-request'};
    if(typeof text!=='string'||(!text.trim()&&!quotes.length&&!attachments.length)||text.length>12000||!validQuotes(quotes))throw new Error('消息或引用为空、过长或无效');
    const attachmentScope=messageIdentity(capturedKey,capturedChat),capturedAttachments=structuredClone(attachments);
    const persisted=!receipt?append('user',text+attachmentLabel(capturedAttachments),capturedKey,capturedChat,{metadata:{id:crypto.randomUUID(),...(quotes.length?{quotes:structuredClone(quotes)}:{})}}):Promise.resolve();
    let settle;
    const picked=modelPicker.snapshot();const active={...captured,id:crypto.randomUUID(),previousProposalId:proposal?.id,viewKey:messageIdentity(capturedKey,capturedChat),model:picked.model||$('agent-model').value,effort:picked.effort||selectedEffort,canceled:false,text:'',userRequest:receipt?'':text,editAuthorization:authorization,settled:new Promise(resolve=>{settle=resolve;})};
    run=active;busy(true);activity.start(active.id,connection?'正在处理':'正在连接模型');status(connection?'正在处理':'正在连接模型');
    messageList.startStream({identity:active.viewKey,runId:active.id});
    try{
      await persisted;
      if(!connection)await connect();
      if(!connection.authenticated)throw new Error('Codex 尚未登录，请先在 CLI 登录后重新连接');
      if(!active.model){const selected=modelPicker.snapshot();active.model=selected.model;active.effort=selected.effort;}
      if(!isCurrent(active))throw new Error('任务已取消或原选区已过期');
      activity.message(active.id,'正在处理');
      const model=active.model,effort=active.effort,previousContext=history.context(capturedKey,capturedChat),budget=provider==='http'?connection.contextWindowTokens??32768:previousContext.usage?.model===model&&previousContext.usage.provider===provider?previousContext.usage.limit:32768;
      const prepared=await prepareConversationContext({request:text||(!quotes.length&&capturedAttachments.length?'请查看本次添加的附件。':''),quotes,messages,summary:previousContext.summary,context:snapshot,standard:getStandard?.()??null,budget,isCurrent:()=>isCurrent(active)&&run===active,summarize:async data=>{
        active.phase='summary';active.nativeRunId=crypto.randomUUID();activity.message(active.id,'正在压缩聊天上下文');
        const reply=await host.agentRun({runId:active.nativeRunId,documentId:active.documentId,conversationId:capturedChat,kind:'summary',model,...(effort?{effort}:{}),input:JSON.stringify({...data,maxSummaryCharacters:Math.max(240,Math.min(6000,Math.floor(budget*.10)))})});
        if(!isCurrent(active)||run!==active)throw new Error('聊天已切换，旧摘要已失效');
        const parsed=JSON.parse(reply.text.trim().replace(/^```(?:json)?\s*/,'').replace(/\s*```$/,''));if(typeof parsed.summary!=='string')throw new Error('模型未返回有效聊天摘要');return parsed.summary;
      }});
      if(!isCurrent(active)||run!==active)throw new Error('任务已取消或原选区已过期');
      if(prepared.summary&&(prepared.summary.through!==previousContext.summary?.through||prepared.summary.text!==previousContext.summary?.text))await history.setSummary(capturedKey,capturedChat,prepared.summary,messages.slice(0,prepared.summary.through));
      if(!isCurrent(active)||run!==active)throw new Error('任务已取消或原选区已过期');
      active.phase='chat';active.nativeRunId=active.id;history.setUsage(capturedKey,capturedChat,{used:prepared.used,limit:prepared.limit,estimated:true,model,provider});renderNavigation();activity.message(active.id,'正在处理');
      if(!receipt){attachmentDrafts.commit(capturedAttachments,attachmentScope);active.attachmentsSubmitted=true;}
      const reply=await host.agentRun({runId:active.id,documentId:active.documentId,conversationId:capturedChat,kind:'chat',model,...(effort?{effort}:{}),input:prepared.input,...(capturedAttachments.length?{attachmentIds:capturedAttachments.map(item=>item.id)}:{})});
      if(!isCurrent(active)||run!==active)return;
      const timing=activity.finish(active.id,proposal?'preview':'completed');active.replySaved=true;
      await append('assistant',reply.text||active.text||'本次任务已结束。',capturedKey,capturedChat,{completeRunId:active.id,metadata:{id:active.id,...timing}});if(!isCurrent(active)||run!==active)return;status(proposal?'已生成预览，请核对后采纳。':'本次任务已完成。');if(!receipt){attachmentDrafts.commit(capturedAttachments,attachmentScope);onSubmitted?.();}
      record('Codex 文档任务完成');
      return true;
    }catch(error){if(active.attachmentsSubmitted&&!active.attachmentSuperseded)attachmentDrafts.restore(capturedAttachments,attachmentScope);if(run===active&&isCurrent(active)){if(proposal?.id!==active.previousProposalId)tools.invalidate();const timing=activity.finish(active.id,'failed'),message=taskError(error);if(!active.replySaved){active.replySaved=true;try{await append('assistant',active.text?`${active.text}\n\n任务失败：${message}`:`任务失败：${message}`,capturedKey,capturedChat,{completeRunId:active.id,metadata:{id:active.id,...timing}});}catch{}}status(message,true);notify(message,true);}return false;}
    finally{messageList.removeStream(active.viewKey,active.id);if(run===active){run=null;busy(false);}settle();}
  }
  const stopEvent=host?.onAgentEvent?.(event=>{
    if(event.runId!==(run?.nativeRunId??run?.id)||!isCurrent(run))return;
    if(run.phase==='summary'){activity.update(run.id,{type:'status',status:'compacting'});return;}
    if(event.type==='steered'){run.streamGeneration=event.generation;run.text='';messageList.updateStream({identity:run.viewKey,runId:run.id,text:''});activity.message(run.id,'正在按新消息继续');return;}if(Number.isInteger(event.generation)&&event.generation<(run.streamGeneration??0))return;
    activity.update(run.id,event);
    if(event.type==='usage'&&event.usage===null){history.setUsage(key(),run.conversationId,null);renderNavigation();}
    if(event.type==='context-usage'||event.type==='usage'&&event.usage?.modelContextWindow){const value=event.usage,usage=event.type==='context-usage'?value:{used:value.used??value.last?.totalTokens??((value.last?.inputTokens??0)+(value.last?.outputTokens??0)),limit:value.modelContextWindow,estimated:false};if(Number.isFinite(usage.used)&&usage.used>=0&&Number.isInteger(usage.limit)&&usage.limit>=4096&&usage.limit<=2000000)history.setUsage(key(),run.conversationId,{used:usage.used,limit:usage.limit,estimated:usage.estimated===true,model:run.model,provider});renderNavigation();}
    if(event.type==='delta'){run.text=(run.text+(event.delta??'')).slice(0,40000);messageList.updateStream({identity:run.viewKey,runId:run.id,text:run.text});}
  });
  const stopTool=host?.onAgentTool?.(async request=>{
    let result;
    try{
      const active=run;
      const toolGeneration=active?.toolGeneration??0;
      if(Number.isInteger(request.generation)&&request.generation!==toolGeneration)throw new Error('补充消息已更新，旧工具请求已失效');
      if(!active||request.runId!==(active.nativeRunId??active.id)||active.phase==='summary'||request.documentId!==active.documentId||!isCurrent(active))throw new Error('任务目标已切换，工具请求已过期');
      if(request.name==='so_remember_preference'){
        try{result=await saveExplicitMemoryRequest({memory,arguments:request.arguments,userRequest:active.userRequest});memoryConfirmation.clear();}
        catch(error){if(!/本次|授权|明确/.test(error.message)||!hasMemoryProposalIntent(active.userRequest))throw error;result=memoryConfirmation.propose({kind:request.arguments.kind,content:request.arguments.evidence});}
      }else if(request.name==='so_propose_memory'){
        if(!hasMemoryProposalIntent(active.userRequest))throw new Error('本次用户未请求记录记忆');
        result=memoryConfirmation.propose(request.arguments);
      }else if(request.name==='so_read_memory'){
        result=await readModelMemory(memory,request.arguments);
      }else{
        result=await tools.call(request.name,request.arguments);
        if(result?.requiresUserAcceptance&&active.editAuthorization?.mode==='direct'&&tools.canDirectAccept(result.proposalId)){
          if(!isCurrent(active)||run!==active||toolGeneration!==(active.toolGeneration??0))throw new Error('任务目标已切换，直接修改已取消');
          let receipt;applying=true;try{receipt=await tools.acceptDirect(result.proposalId);}finally{applying=false;}
          const latest=binding();if(run!==active||active.canceled||active.editor!==latest.editor||active.documentId!==latest.documentId||active.conversationId!==latest.conversationId||active.epoch!==latest.epoch||active.generation!==latest.generation)throw new Error('任务目标已切换，修改回执已过期');
          Object.assign(active,latest);result={...receipt,executed:true,applied:receipt.changed===true,requiresUserAcceptance:false,authorization:active.editAuthorization};
          record('SO 直接修改回执：'+JSON.stringify({changed:receipt.changed,actualLocations:receipt.actualLocations??0}));
        }
      }
      if(!isCurrent(active)||toolGeneration!==(active.toolGeneration??0))throw new Error('任务目标已切换，工具响应已过期');
    }catch(error){result={error:error.message};}
    host.replyAgentTool({requestId:request.requestId,runId:request.runId,result}).catch(()=>{});
  });
  $('agent-connect').onclick=safe(()=>{status('');return connect();});
  $('agent-clear').onclick=safe(async()=>{
    const documentId=identity().documentId,conversationId=identity().conversationId,historyKey=key(),capturedEpoch=epoch;
    const token=mutationKey(historyKey,conversationId);if(chatMutations.has(token))return;chatMutations.add(token);
    try{cancel();await history.ready;await host?.agentReset?.({documentId,conversationId});await history.clear(historyKey,conversationId);
    if(capturedEpoch===epoch&&identity().documentId===documentId&&key()===historyKey){
      render();status('当前文档聊天已清空。');win.dispatchEvent(new win.Event('so-chat-context-changed'));
    }
    }finally{chatMutations.delete(token);busy(Boolean(run||verification));}
  });
  composer=attachChatComposer({textarea:$('agent-message'),sendButton:$('agent-send'),getQuotes:()=>historyTransitions.has(getIdentity().documentId)?[]:quoteDrafts.list(),getAttachments:()=>historyTransitions.has(getIdentity().documentId)?[]:attachmentDrafts.list(),contentContainers:[document.querySelector('.chat-quote-drafts'),$('agent-attachments')],isRunning:()=>Boolean(run),onStop:()=>{$('agent-stop').onclick();},isBusy:()=>Boolean(verification||steering||chatMutating()||attachmentDrafts.pending()),onSubmit:(text,commit,quotes,attachments)=>{const scope=quoteDrafts.scope();return send(text,{quotes,attachments,onSubmitted:()=>{commit();quoteDrafts.commit(quotes,scope);}});},onError:error=>{status(error.message,true);notify(error.message,true);}});
  $('agent-stop').onclick=()=>{cancel({userStopped:true});status('任务已停止，旧预览已失效。');};
  $('agent-dismiss').onclick=()=>{tools.invalidate();status('已忽略修改。');};
  async function acceptProposal(itemId){
    if(!proposal)return;
    const proposalId=proposal.id,previousRun=run,acceptedEditor=getEditor(),acceptedEpoch=epoch,messageId=proposalMessageId,scope=messageIdentity(),before=acceptedEditor.state.doc,beforeDepth=acceptedUndo.depth(acceptedEditor);
    if(previousRun){const timing=activity.finish(previousRun.id,'preview');previousRun.replySaved=true;void append('assistant',previousRun.text||proposal.summary,previousRun.historyKey,previousRun.conversationId,{completeRunId:previousRun.id,metadata:{id:previousRun.id,...timing}}).catch(()=>{});cancelSlot(previousRun);run=null;busy(false);}
    let receipt;applying=true;
    try{const result=tools.accept(proposalId,itemId);receipt=result?.then?await result:result;}finally{applying=false;}
    if(getEditor()!==acceptedEditor||epoch!==acceptedEpoch)return receipt;
    notify(receipt.canceled?'操作已取消':receipt.waitingForUser?'已打开操作入口，请完成系统对话框':receipt.changed?(receipt.undoable===false?'已应用文档属性修改，尚未保存':'已应用修改，可撤销，尚未保存'):'操作已结束；文档内容未改变');record('SO 操作回执：'+JSON.stringify({changed:receipt.changed,remainingCount:receipt.remainingCount??0}));
    acceptedUndo.register({editor:acceptedEditor,scope,messageId,before,beforeDepth,receipt});render();status('修改已采纳，可撤回。');return receipt;
  }
  function undoAccepted(id){tools.invalidate();if(run||suggestionRun)cancel();applying=true;try{acceptedUndo.undo(id);}finally{applying=false;}render();notify('已撤回本次采纳。');}
  $('agent-accept').onclick=safe(()=>acceptProposal());
  $('agent-use-format').onclick=()=>{document.getElementById('tab-format').click();};
  async function suggestFormat(value){
    if(suggestionRun)cancelSlot(suggestionRun);
    const previous=suggestionTail;let settle;
    const active={...binding(),id:crypto.randomUUID(),canceled:false,settled:new Promise(resolve=>{settle=resolve;})};suggestionRun=active;suggestionTail=active.settled;
    try{
      await previous;
      if(!isCurrent(active))throw new Error('格式任务已取消');
      if(!connection)await connect();
      if(!isCurrent(active))throw new Error('格式任务已取消');
      if(!connection?.authenticated)throw new Error('请先在 Codex CLI 完成登录');
      const reply=await host.agentRun({runId:active.id,documentId:active.documentId,conversationId:active.conversationId,kind:'suggestion',model:$('agent-model').value,
        input:buildAgentInput({message:'根据聊天要求、用户规范和当前局部文档，推断最有帮助的格式补全。若有填写信息区，优先整理固定宽度横线与标签；保留所有原值。',context:value.paragraph,standard:value.standard})});
      if(!isCurrent(active))throw new Error('格式任务已取消');
      const text=reply.text.trim().replace(/^```(?:json)?\s*/,'').replace(/\s*```$/,'');
      const parsed=JSON.parse(text);if(!Object.hasOwn(parsed,'suggestion'))throw new Error('Codex未返回有效格式建议');
      const candidate=parsed.suggestion;
      if(candidate==null)return{suggestion:null,usage:reply.usage};
      if(!candidate||typeof candidate.summary!=='string')throw new Error('格式建议说明无效');
      if(candidate.kind==='fields')return{suggestion:{summary:candidate.summary,format:{kind:'fields',intent:candidate.intent}},usage:reply.usage};
      if(candidate.kind!=='paragraph')throw new Error('Codex格式操作类型无效');
      return{suggestion:{summary:candidate.summary,format:candidate.format},usage:reply.usage};
    }finally{if(suggestionRun===active)suggestionRun=null;settle();}
  }
  const onChange=({transaction}={})=>{if(tools.isNavigating?.())return;if(transaction?.docChanged){quoteDrafts.refresh();if(!applying){expire('文档已编辑，旧任务和预览已失效。');render();}}};
  const onSelection=()=>{if(tools.isNavigating?.()||applying)return;if(proposal&&tools.rebindSelection()){if(run)run.selection=getEditor().state.selection;if(suggestionRun){cancelSlot(suggestionRun);suggestionRun=null;}return;}expire('选区已改变，旧任务已失效。');};
  const composition=event=>{
    const target=event.target;
    if(!applying&&(editor?.view?.dom?.contains?.(target)||editor?.presentationEditor?.element?.contains?.(target)))expire('正在输入，旧任务和预览已失效。');
  };
  win.addEventListener('compositionstart',composition,true);
  const ready=Promise.all([history.ready,host?.agentSettings?.()]).then(([,value])=>{
    chatsLoaded=true;$('agent-clear').disabled=chatMutating();
    if(connectionVersion!==0){render();return;}
    if(typeof value?.executablePath==='string')$('agent-executable').value=value.executablePath;
    if(['codex','http'].includes(value?.provider)){provider=value.provider;changedProvider();}
    if(typeof value?.model==='string'&&value.model){$('agent-model').replaceChildren(new Option(value.model,value.model));}$('agent-clear').disabled=false;render();
  }).catch(()=>{});
  $('agent-model').onchange=safe(async()=>{const model=$('agent-model').value;modelPicker.setModels({models:connection?.models??[{model}],selectedModel:model,provider});const picked=modelPicker.snapshot();selectedEffort=picked.effort;saveChoice(picked);renderNavigation();});
  const setProvider=async value=>{
    if(!['codex','http'].includes(value))throw new Error('模型来源无效');
    connectionVersion++;cancel();provider=value;connection=null;
    $('agent-model').replaceChildren(new Option(value==='http'?'使用 API 设置中的模型':'使用 Codex 默认模型',''));
    selectedEffort='';modelPicker.setModels({models:[],provider});
    renderNavigation();
    changedProvider();
    // Persist a provider switch through the same main-process connection boundary.
    if(connecting)try{await connecting;}catch{}
    if(value==='codex'&&host?.agentSettings){
      const saved=await host.agentSettings({provider:'codex'});
      if(provider!==value)throw new Error('模型来源已再次切换');
      if(typeof saved?.executablePath==='string')$('agent-executable').value=saved.executablePath;
      if(saved?.model)$('agent-model').replaceChildren(new Option(saved.model,saved.model));
    }
    await connect();
  };
  function carryHistory({documentId,previousKey,nextKey,move=false}){
    if(previousKey===nextKey)return Promise.resolve();
    historyTransitions.set(documentId,(historyTransitions.get(documentId)??0)+1);
    if(getIdentity().documentId===documentId){epoch++;cancel();activity.clear();}
    const operation=historyTransfer.catch(()=>{}).then(async()=>{await history.ready;const priorIds=history.listChats(previousKey).map(chat=>chat.id);await history.carryDocument(previousKey,nextKey,{move});for(const conversationId of new Set([...priorIds,...history.listChats(nextKey).map(chat=>chat.id)]))await host?.agentReset?.({documentId,conversationId});if(getIdentity().documentId===documentId&&key()===nextKey){render();win.dispatchEvent(new win.Event('so-chat-context-changed'));}}).finally(()=>{const count=historyTransitions.get(documentId)??1;if(count>1)historyTransitions.set(documentId,count-1);else historyTransitions.delete(documentId);busy(Boolean(run||verification));});
    historyTransfer=operation;return operation;
  }
  return{show,send,suggestFormat,ready,connect,cancel,getProvider:()=>provider,setProvider,pendingReviewCount:()=>proposal?.items?.filter(item=>item.status==='pending').length??(proposal?1:0),
    carryHistory,
    reconnect(){connectionVersion++;cancel();connection=null;return connect();},
    cancelFormat(){cancelSlot(suggestionRun);suggestionRun=null;},chatContext:()=>history.list(key()).slice(-10),
    setEditor(next){epoch++;cancel();activity.clear();editor?.off?.('transaction',onChange);editor?.off?.('selectionUpdate',onSelection);editor=next;editor?.on?.('transaction',onChange);editor?.on?.('selectionUpdate',onSelection);render();},
    destroy(){cancel();modelPicker.destroy();sidebar.destroy();proposalReview.destroy();leftReview.remove();win.removeEventListener('so-chat-dock-changed',syncReviewSide);win.removeEventListener('so-floating-chat-selection',onFloatingQuote);win.removeEventListener('resize',reviewResize);quoteDrafts.destroy();memoryConfirmation.destroy();attachmentDrafts.destroy();composer.destroy();acceptedUndo.destroy();messageList.destroy();activity.destroy();navigation.destroy();editor?.off?.('transaction',onChange);editor?.off?.('selectionUpdate',onSelection);win.removeEventListener('compositionstart',composition,true);stopEvent?.();stopTool?.();panel.remove();button.remove();},
  };
}
