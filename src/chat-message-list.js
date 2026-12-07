/** Stable transcript DOM plus a run-bound streaming row. Scroll intent belongs
 * to the reader: only an already-following reader or an own submit follows new
 * content. Historical messages are plain text, never HTML. */
import {createQuoteCard} from './chat-quotes.js';
import {formatDuration,formatMessageTiming,chatMessageId} from './chat-metadata.js';
export function attachChatMessageList({document,container,onQuoteSource,isQuoteStale=()=>false,getMessageActions=()=>[],onMessageAction=()=>{}}){
 const win=document.defaultView,views=new Map(),animations=new Map();
 let identity=null,rows=[],stream=null,following=true,disposed=false,empty=null,scrollFrame=0,scrolling=false;
 const reduced=()=>win.matchMedia?.('(prefers-reduced-motion: reduce)').matches===true;
 const bottom=()=>Math.max(0,container.scrollHeight-container.clientHeight);
 const atBottom=()=>bottom()-container.scrollTop<=24;
 const onScroll=()=>{if(!scrolling)following=atBottom();};container.addEventListener('scroll',onScroll,{passive:true});
 function cancelScroll(){if(scrollFrame)win.cancelAnimationFrame(scrollFrame);scrollFrame=0;scrolling=false;}
 const interrupt=()=>{cancelScroll();following=atBottom();};
 for(const type of ['wheel','touchstart','pointerdown','keydown'])container.addEventListener(type,interrupt,{passive:true});
 function followBottom(smooth=true){
  if(!following||disposed)return;
  if(!smooth||reduced()||!container.clientWidth){cancelScroll();container.scrollTop=bottom();return;}
  if(scrollFrame)return;
  const from=container.scrollTop,started=win.performance.now();scrolling=true;
  const tick=now=>{scrollFrame=0;if(disposed||!following){scrolling=false;return;}const progress=Math.min(1,(now-started)/220),eased=1-Math.pow(1-progress,3);container.scrollTop=from+(bottom()-from)*eased;if(progress<1)scrollFrame=win.requestAnimationFrame(tick);else{container.scrollTop=bottom();scrolling=false;}};
  scrollFrame=win.requestAnimationFrame(tick);
 }
 function stopMotion(node){animations.get(node)?.cancel();animations.delete(node);}
 function animate(node,frames){if(reduced()||typeof node.animate!=='function')return;stopMotion(node);const motion=node.animate(frames,{duration:180,easing:'cubic-bezier(.2,.75,.25,1)'});animations.set(node,motion);motion.finished?.catch(()=>{}).then(()=>{if(animations.get(node)===motion)animations.delete(node);});}
 function enter(node){animate(node,[{opacity:0,transform:'translateY(12px) scale(.985)'},{opacity:1,transform:'translateY(0) scale(1)'}]);}
 function allRows(){return[...rows,...(stream?[stream.node]:[])];}
 function capture({layout=true}={}){
  if(!layout)return{top:container.scrollTop,rects:new Map(),follow:following};
  const nodes=allRows(),rects=new Map(nodes.map(node=>[node,node.getBoundingClientRect()])),top=container.scrollTop,edge=container.getBoundingClientRect().top;
  const anchor=nodes.find(node=>{const rect=rects.get(node);return!node.hidden&&rect.top+rect.height>edge;});
  return{top,anchor,anchorTop:anchor?rects.get(anchor).top:0,rects,follow:following};
 }
 function restore(before,{follow=false,animateLayout=true,newNodes=[]}={}){
  following=follow||before.follow;
  if(following)followBottom();
  else if(before.anchor?.isConnected)container.scrollTop=before.top+before.anchor.getBoundingClientRect().top-before.anchorTop;
  else container.scrollTop=before.top;
  if(animateLayout&&!following&&!reduced())for(const node of allRows()){
   const old=before.rects.get(node);if(!old||node.hidden)continue;
   const current=node.getBoundingClientRect(),x=old.left-current.left,y=old.top-current.top;
   if(Math.abs(x)>.5||Math.abs(y)>.5)animate(node,[{transform:`translate(${x}px, ${y}px)`},{transform:'translate(0, 0)'}]);
  }
  for(const node of newNodes)if(!node.hidden)enter(node);
 }
 function remove(node){stopMotion(node);node.remove();}
 // The shell may append its branding after our first empty render. Adopt that
 // exact node lazily; detach it around real content without sweeping unrelated
 // shell DOM or rebuilding transcript rows, and reuse it for empty idle chats.
 function syncEmpty(){
  const placeholders=container.querySelectorAll(':scope > .sourcery-empty');
  if(placeholders.length)empty=placeholders[0];
  for(const node of placeholders)if(rows.length||stream||node!==empty)node.remove();
  if(!rows.length&&!stream&&empty&&empty.parentNode!==container)container.append(empty);
 }
 function clear(){for(const node of allRows())remove(node);rows=[];stream=null;}
 function switchView(next){
  if(identity===next)return false;
  cancelScroll();
  if(identity!==null){views.delete(identity);views.set(identity,{top:container.scrollTop,following:following&&atBottom()});if(views.size>256)views.delete(views.keys().next().value);}
  clear();identity=next;const saved=views.get(next);following=saved?.following??true;return saved??{following:true,top:0};
 }
 const observer=typeof win.ResizeObserver==='function'?new win.ResizeObserver(()=>{if(!disposed&&following)followBottom();}):null;
 observer?.observe(container);
 const contentObserver=new win.MutationObserver(()=>{for(const node of container.children)observer?.observe(node);if(following)followBottom();});contentObserver.observe(container,{subtree:true,childList:true,characterData:true});
 return{
  render({identity:next,messages,follow=false,animateNew=false,completeRunId}={}){
   if(disposed)return;const changed=switchView(next),before=capture(),newNodes=[];
   for(let index=0;index<messages.length;index++){
    const message=messages[index];let node=rows[index];
    if(!node&&stream&&stream.runId===completeRunId&&stream.index===index&&message.role==='assistant'){
     node=stream.node;stream=null;rows[index]=node;
    }
    if(!node){node=document.createElement('div');rows[index]=node;newNodes.push(node);}
    const className='agent-message '+message.role;if(node.className!==className)node.className=className;
    if(node.dataset.messageIndex!==String(index))node.dataset.messageIndex=String(index);const sourceId=chatMessageId(message,index);if(node.dataset.messageId!==sourceId)node.dataset.messageId=sourceId;if(node.hidden)node.hidden=false;
    const actions=getMessageActions(sourceId,message);
    const signature=JSON.stringify([message.text,message.metadata??null,(message.metadata?.quotes??[]).map(isQuoteStale),actions]);
    if(node.chatSignature!==signature){
     const metadata=message.metadata,quotes=metadata?.quotes??[],timing=formatMessageTiming(metadata);
     if(!quotes.length&&!timing&&!actions.length){if(node.textContent!==message.text)node.textContent=message.text;}
     else{const text=document.createElement('span');text.className='chat-message-text';text.textContent=message.text;node.replaceChildren(text);for(const quote of quotes)node.append(createQuoteCard(document,quote,{stale:isQuoteStale(quote),onSource:onQuoteSource?()=>onQuoteSource(quote):null}));if(timing){const time=document.createElement('span');time.className='chat-message-timing';time.textContent=timing;time.title=metadata.phases?`连接 ${formatDuration(metadata.phases.connecting)} · 模型处理 ${formatDuration(metadata.phases.processing)} · 工具 ${formatDuration(metadata.phases.tools)} · 上下文压缩 ${formatDuration(metadata.phases.compacting)}`:'真实任务处理耗时';node.append(time);}}
     if(actions.length){const bar=document.createElement('div');bar.className='chat-message-actions';for(const action of actions){const button=document.createElement('button');button.type='button';button.dataset.acceptedUndo=action.id;button.title=action.title??action.label;button.setAttribute('aria-label',action.label);button.disabled=action.disabled;button.innerHTML='<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M8 5 3 10l5 5M3 10h10a7 7 0 0 1 0 14" transform="translate(0 -3)"/></svg>';button.onclick=()=>onMessageAction(action.id);bar.append(button);}node.append(bar);}
     node.chatSignature=signature;
    }
    const position=container.children[index];if(position!==node)container.insertBefore(node,position??null);
   }
   for(const node of rows.slice(messages.length))remove(node);rows.length=messages.length;
   if(stream&&stream.index!==messages.length){remove(stream.node);stream=null;}
   syncEmpty();
   if(changed){following=follow||changed.following;container.scrollTop=following?bottom():changed.top;}
   else restore(before,{follow,animateLayout:true,newNodes:animateNew?newNodes:[]});
   if(changed&&animateNew)for(const node of newNodes)enter(node);
  },
  startStream({identity:target,runId}){
   if(disposed||target!==identity)return;const before=capture({layout:false});if(stream)remove(stream.node);
   const node=document.createElement('div');node.className='agent-message assistant streaming';node.hidden=true;
   stream={runId,index:rows.length,node};container.append(node);syncEmpty();restore(before,{animateLayout:false});
  },
  updateStream({identity:target,runId,text}){
   if(disposed||target!==identity||stream?.runId!==runId)return;const before=capture({layout:false}),wasHidden=stream.node.hidden;
   if(stream.node.textContent!==text)stream.node.textContent=text;stream.node.hidden=!text;
   syncEmpty();
   restore(before,{animateLayout:false,newNodes:wasHidden&&text?[stream.node]:[]});
  },
  removeStream(target,runId){if(disposed||target!==identity||stream?.runId!==runId)return;const before=capture({layout:false});remove(stream.node);stream=null;syncEmpty();restore(before,{animateLayout:false});},
  destroy(){disposed=true;cancelScroll();observer?.disconnect();contentObserver.disconnect();container.removeEventListener('scroll',onScroll);for(const type of ['wheel','touchstart','pointerdown','keydown'])container.removeEventListener(type,interrupt);for(const motion of animations.values())motion.cancel();animations.clear();views.clear();empty=null;},
 };
}
