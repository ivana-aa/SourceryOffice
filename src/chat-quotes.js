import {validQuote,validQuotes,chatMessageId} from './chat-metadata.js';

/** Immutable source snapshots. These locations are navigation hints, never write authority. */
export function attachChatQuotes({document,container,textarea,getEditor,getIdentity,getMessages=()=>[],getScope,navigateDocument=callback=>callback(),onError=()=>{}}){
 const win=document.defaultView,drafts=new Map(),root=document.createElement('div'),floating=document.createElement('button');let candidate=null,disposed=false,refreshTimer=null,composing=false;
 root.className='chat-quote-drafts';root.setAttribute('aria-label','待发送引用');container.append(root);
 floating.type='button';floating.className='chat-quote-add';floating.textContent='添加到对话';floating.hidden=true;floating.setAttribute('aria-label','将选中文字添加到对话');document.body.append(floating);
 const scope=()=>getScope?.()??JSON.stringify([getIdentity().documentId,getIdentity().conversationId]);
 const list=()=>structuredClone(drafts.get(scope())??[]);
 function stale(quote){const identity=getIdentity();if(quote.kind==='document')return quote.source.documentId!==identity.documentId||quote.source.revision!==identity.revision;return quote.source.documentId!==identity.documentId||quote.source.conversationId!==identity.conversationId||!getMessages().some((message,index)=>chatMessageId(message,index)===quote.source.messageId&&message.role===quote.source.role&&message.text.includes(quote.text));}
 function refresh(){if(disposed)return;root.replaceChildren();for(const quote of list())root.append(createQuoteCard(document,quote,{stale:stale(quote),onSource:()=>locate(quote),onRemove:()=>remove(quote.id)}));root.hidden=!root.childElementCount;}
 function add(quote){if(!validQuote(quote))throw new Error('引用内容或来源无效');const next=[...list(),structuredClone(quote)];if(!validQuotes(next))throw new Error('引用上限为 10 条、合计 12000 字符，请先移除部分引用');drafts.set(scope(),next);refresh();return quote;}
 function remove(id){drafts.set(scope(),list().filter(item=>item.id!==id));refresh();}
 function commit(quotes,capturedScope=scope()){const ids=new Set(quotes.map(item=>item.id));drafts.set(capturedScope,(drafts.get(capturedScope)??[]).filter(item=>!ids.has(item.id)));refresh();}
 function captureDocument(){const editor=getEditor(),identity=getIdentity(),state=editor?.state;if(!state?.doc||editor.isDestroyed||editor.view?.composing||editor.presentationEditor?.isComposing||composing)return null;const {from,to}=state.selection;if(from===to)return null;const text=state.doc.textBetween(from,to,'\n');if(!text.trim())return null;const source={documentId:identity.documentId,name:identity.name??identity.documentId,revision:identity.revision,from,to};try{const resolved=state.doc.resolve(from);for(let depth=resolved.depth;depth>0;depth--){const attrs=resolved.node(depth).attrs,id=attrs.sdBlockId??attrs.paraId??attrs.id;if(typeof id==='string'&&id){source.targetId=id;break;}}}catch{}return{id:crypto.randomUUID(),kind:'document',text,source};}
 function locate(quote){
  if(stale(quote)){onError('引用来源已变化，保留原文快照；请重新选择来源');return false;}
  if(quote.kind==='document'){const editor=getEditor(),{from,to}=quote.source;let actual;try{actual=editor.state.doc.textBetween(from,to,'\n');}catch{}if(actual!==quote.text){onError('引用来源无法确认，不能按旧位置定位');return false;}try{let located=false;navigateDocument(()=>{editor.commands.setTextSelection({from,to});editor.commands.scrollIntoView?.();editor.commands.focus?.();located=true;});return located;}catch{onError('当前编辑器无法定位该引用');return false;}}
  const index=getMessages().findIndex((message,index)=>chatMessageId(message,index)===quote.source.messageId),node=document.querySelector(`#agent-messages [data-message-index="${index}"]`);if(!node){onError('引用来源消息已不可用');return false;}node.scrollIntoView?.({block:'center'});node.classList.add('chat-quote-source-highlight');win.setTimeout(()=>node.classList.remove('chat-quote-source-highlight'),900);return true;
 }
 function hide(){floating.hidden=true;candidate=null;}
 function selected(event){if(disposed||composing||floating.contains(event?.target))return;hide();const selection=win.getSelection?.(),anchor=selection?.anchorNode?.nodeType===1?selection.anchorNode:selection?.anchorNode?.parentElement,message=anchor?.closest?.('#agent-messages .agent-message');let rect;
  if(message&&!selection.isCollapsed&&message.contains(selection.focusNode)){const index=Number(message.dataset.messageIndex),original=getMessages()[index],text=selection.toString();if(!original||!text.trim()||!original.text.includes(text))return;candidate={id:crypto.randomUUID(),kind:'chat',text,source:{documentId:getIdentity().documentId,conversationId:getIdentity().conversationId,messageId:chatMessageId(original,index),role:original.role}};rect=selection.rangeCount?selection.getRangeAt(0).getBoundingClientRect?.():null;}
  else {const editor=getEditor(),target=event?.target;if(target&&!editor?.view?.dom?.contains?.(target)&&!editor?.presentationEditor?.element?.contains?.(target))return;candidate=captureDocument();if(!candidate)return;try{const start=editor.view.coordsAtPos(candidate.source.from);rect={left:start.left,top:start.top,bottom:start.bottom};}catch{rect=editor.presentationEditor?.element?.getBoundingClientRect?.();}}
  const capturedScope=scope();candidate={quote:candidate,scope:capturedScope};floating.style.left=`${Math.max(8,Math.min(win.innerWidth-150,rect?.left??16))}px`;floating.style.top=`${Math.max(8,Math.min(win.innerHeight-42,(rect?.top??70)-38))}px`;floating.hidden=false;
 }
 const schedule=event=>{win.clearTimeout(refreshTimer);refreshTimer=win.setTimeout(()=>selected(event),0);};
 const prevent=event=>event.preventDefault();floating.addEventListener('pointerdown',prevent);floating.addEventListener('mousedown',prevent);floating.onclick=()=>{const value=candidate;if(!value||value.scope!==scope())return hide();try{add(value.quote);hide();textarea.focus();}catch(error){onError(error.message);}};
 const composition=event=>{composing=event.type==='compositionstart';if(composing)hide();};
 document.addEventListener('pointerup',schedule);document.addEventListener('keyup',schedule);document.addEventListener('compositionstart',composition,true);document.addEventListener('compositionend',composition,true);
 return{list,add,remove,commit,captureDocument,locate,isStale:stale,refresh,scope,hide,get element(){return root;},destroy(){disposed=true;win.clearTimeout(refreshTimer);document.removeEventListener('pointerup',schedule);document.removeEventListener('keyup',schedule);document.removeEventListener('compositionstart',composition,true);document.removeEventListener('compositionend',composition,true);drafts.clear();root.remove();floating.remove();}};
}

export function createQuoteCard(document,quote,{stale=false,onSource,onRemove}={}){
 const card=document.createElement('section');card.className='chat-quote-card';card.dataset.quoteId=quote.id;
 const source=document.createElement('button');source.type='button';source.className='chat-quote-source';source.textContent=quote.kind==='document'?`文档 · ${quote.source.name}`:`聊天 · ${quote.source.role==='assistant'?'助手':'用户'}`;source.onclick=onSource??null;if(!onSource)source.disabled=true;card.append(source);
 if(stale){const badge=document.createElement('span');badge.className='chat-quote-stale';badge.textContent='来源已变化';card.append(badge);}
 const details=document.createElement('details'),summary=document.createElement('summary'),text=document.createElement('blockquote');summary.textContent=quote.text.length>100?quote.text.slice(0,100)+'…':quote.text;text.textContent=quote.text;details.append(summary,text);card.append(details);
 if(onRemove){const remove=document.createElement('button');remove.type='button';remove.className='chat-quote-remove';remove.setAttribute('aria-label','移除此引用');remove.textContent='×';remove.onclick=onRemove;card.append(remove);}return card;
}
