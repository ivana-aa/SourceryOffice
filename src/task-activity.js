import {formatDuration} from './chat-metadata.js';
const TOOLS={so_read_document:'读取文档',so_preview_text:'生成文字修改预览',so_preview_document:'按规范整理文档并生成预览',so_preview_format:'生成格式预览',so_preview_fields:'整理填写区域',so_remember_preference:'记录偏好',so_list_skills:'查找技能',so_read_skill:'读取技能',so_audit_document:'审计文档',so_render_pages:'渲染并检查页面'};
/** Measures public lifecycle only. Generic thinking status does not prove a reasoning interval. */
export function attachTaskActivity({document,container,now=()=>document.defaultView.performance.now(),schedule=fn=>document.defaultView.setInterval(fn,1000),unschedule=id=>document.defaultView.clearInterval(id)}){
 const root=document.createElement('details');root.id='agent-activity';root.hidden=true;root.className='agent-task-activity';root.innerHTML='<summary><span class="task-pulse" aria-hidden="true"></span><span class="task-current" role="status"></span><span class="task-duration"></span></summary><ol></ol>';container.append(root);
 let runId=null,steps=[],pending=new Map(),timer=null,started=0,phaseStarted=0,phase='processing',phases,result=null,reasoningStart=null,reasoningMs=0,hasReasoning=false;
 const label=root.querySelector('.task-current'),duration=root.querySelector('.task-duration'),list=root.querySelector('ol');
 function stopTimer(){if(timer!==null){unschedule(timer);timer=null;}}
 function elapsed(){return Math.max(0,Math.round(now()-started));}
 function tick(){duration.textContent=` · ${formatDuration(elapsed())}`;}
 function setPhase(next){const at=now();phases[phase]+=Math.max(0,at-phaseStarted);phase=next;phaseStarted=at;}
 function message(text){label.textContent=text;}
 function phaseFor(text){return /连接/.test(text)?'connecting':/压缩/.test(text)?'compacting':'processing';}
 function finish(id,state='completed'){
  if(runId!==id)return null;if(result)return structuredClone(result);setPhase(phase);stopTimer();const ms=elapsed();if(reasoningStart!==null){reasoningMs+=Math.max(0,now()-reasoningStart);reasoningStart=null;}
  result={durationMs:ms,status:state,phases:Object.fromEntries(Object.entries(phases).map(([key,value])=>[key,Math.round(value)])),...(hasReasoning?{reasoningMs:Math.round(reasoningMs)}:{})};
  root.dataset.state=state;pending.clear();for(const item of steps)if(item.dataset.state==='running')item.dataset.state=state==='failed'?'failed':'done';const visible=['preview','stopped','failed'].includes(state);root.hidden=!visible;if(!visible)root.open=false;message(({preview:'等待采纳',stopped:'已停止',failed:'任务失败'})[state]??'');duration.textContent=` · ${formatDuration(ms)}`;return structuredClone(result);
 }
 function add(text,state='running'){const item=document.createElement('li');item.textContent=text;item.dataset.state=state;list.append(item);steps.push(item);if(steps.length>32)steps.shift().remove();return item;}
 return{start(id,text='正在处理'){stopTimer();runId=id;steps=[];pending.clear();result=null;reasoningStart=null;reasoningMs=0;hasReasoning=false;started=phaseStarted=now();phase=phaseFor(text);phases={connecting:0,processing:0,tools:0,compacting:0};list.replaceChildren();root.hidden=false;root.open=false;root.dataset.state='running';message(text);tick();timer=schedule(tick);add(text);},
  update(id,event){if(runId!==id||root.dataset.state!=='running')return;const tool=TOOLS[event.tool]??'执行文档任务',key=event.callId??event.tool;
   if(event.type==='tool-start'){setPhase('tools');message(`正在${tool}`);pending.set(key,add(tool));}
   else if(event.type==='tool-complete'){const item=pending.get(key);if(item){item.dataset.state=event.status==='failed'?'failed':'done';if(event.status==='failed')item.textContent+=' · 失败';}pending.delete(key);if(!pending.size)setPhase('processing');message(pending.size?`正在${[...pending.values()].at(-1).textContent}`:'正在处理');}
   else if(event.type==='status'&&!pending.size){const text=event.status==='connecting'?'正在连接模型':event.status==='compacting'?'正在压缩聊天上下文':'正在处理';setPhase(phaseFor(text));message(text);}
   else if(event.type==='reasoning-start'&&reasoningStart===null){reasoningStart=now();hasReasoning=true;}
   else if(event.type==='reasoning-end'&&reasoningStart!==null){reasoningMs+=Math.max(0,now()-reasoningStart);reasoningStart=null;}
  },
  message(id,text){if(runId===id&&root.dataset.state==='running'){if(!pending.size)setPhase(phaseFor(text));message(text);}},
  settlePreview(){if(root.dataset.state==='preview'){root.hidden=true;root.open=false;}},finish,
  clear(){stopTimer();runId=null;steps=[];pending.clear();result=null;root.hidden=true;root.open=false;message('');duration.textContent='';list.replaceChildren();},destroy(){stopTimer();root.remove();},get element(){return root;}};
}
