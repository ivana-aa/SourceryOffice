import {createFormatHabits} from './format-habits.js';
import {createStandardStore} from './format-standards.js';

/** Cached scoped context; persistence stays behind the desktop's fixed IPC. */
export function createLocalMemory({host,getContext,onChange=()=>{},onError=()=>{}}){
 let entries=[],epoch=0,queue=Promise.resolve(),migrating=null;
 const identity=()=>structuredClone(getContext());
 const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
 const relevant=()=>entries.filter(item=>item.enabled).sort((a,b)=>Number(b.kind==='standard')-Number(a.kind==='standard')||({session:3,project:2,user:1}[b.scope]??0)-({session:3,project:2,user:1}[a.scope]??0));
 const bounded=item=>item.kind==='personal'?{id:item.id,scope:item.scope,kind:item.kind,title:'个人信息',availableOnRequest:true}:{id:item.id,scope:item.scope,kind:item.kind,title:String(item.title??'').slice(0,120),content:String(item.content??'').slice(0,6000),...(item.format?{format:structuredClone(item.format)}:{}),...(item.styleId?{styleId:item.styleId}:{})};
 async function refresh(){
  const current=identity(),token=++epoch;entries=[];onChange();
  if(!host?.listMemory)return [];
  try{const value=await host.listMemory(current);if(token===epoch&&same(current,identity())){entries=Array.isArray(value)?value:[];onChange();}return value;}
  catch(error){if(token===epoch)onError(error);return [];}
 }
 const persist=async(method,payload,current=identity())=>{
  if(!host?.[method])throw new Error('本地记忆需要桌面版');
  const result=await host[method]({context:current,...payload});
  if(same(current,identity()))await refresh();return result;
 };
 return{
  refresh,owner:()=>JSON.stringify(identity()),entries:()=>structuredClone(entries),context:()=>relevant().slice(0,8).map(bounded),
  standard:()=>{const active=relevant().filter(item=>item.kind==='standard');return active.length?{name:active.map(item=>item.title).join('；').slice(0,120),instructions:active.map(item=>item.content).join('\n\n').slice(0,6000)}:null;},
  save:entry=>persist('saveMemory',{entry}),remove:id=>persist('removeMemory',{id}),clear:({scope,kind}={})=>persist('clearMemory',{scope,...(kind?{kind}:{})}),
  async carryStandards(previous,next){
   if(!host?.listMemory||!host?.saveMemory)return;
   // Save-as is a new disk identity. Keep the source's norms and copy them to
   // the new document, without moving project-wide preferences across folders.
   const [before,after]=await Promise.all([host.listMemory(previous),host.listMemory(next)]);
   for(const item of before.filter(entry=>entry.kind==='standard')){
    if(after.some(entry=>entry.kind==='standard'&&entry.scope===item.scope&&entry.title===item.title&&entry.content===item.content))continue;
    const {id,createdAt,updatedAt,...entry}=item;await host.saveMemory({context:next,entry});
   }
   if(same(next,identity()))await refresh();
  },
  migrateLegacy(storage){
   if(migrating)return migrating;
   const marker='sourceryoffice.memory-migrated.v1';
   if(!host?.saveMemory||storage?.getItem(marker)==='true')return Promise.resolve();
   migrating=(async()=>{
    let saved=[];try{const raw=storage?.getItem('sourceryoffice.format-habits.v1');if(raw&&raw.length<150000){const old=JSON.parse(raw);if(old?.version===1&&Array.isArray(old.entries))saved=old.entries.slice(-64);}}catch{}
    for(const item of saved){
     let observation;try{observation={source:item.source,styleId:item.styleId,format:item.format?.kind==='fields'?{kind:'fields',intent:{rows:item.format.rows}}:item.format};createFormatHabits(null).remember(observation);}catch{continue;}
     await this.remember(observation);
    }
    // Old standards had no document owner. Preserve them visibly, disabled,
    // instead of silently applying a global template to the first open file.
    if(storage?.getItem('officelab.format-standards.v1')){
     const previous=createStandardStore(storage).list(),current=identity(),existing=await host.listMemory(current);
     for(const item of previous){const title=`旧规范 · ${item.name}`;if(!existing.some(entry=>entry.title===title&&entry.content===item.instructions))await host.saveMemory({context:current,entry:{scope:'user',kind:'preference',title,content:item.instructions,enabled:false}});}
    }
    storage?.setItem(marker,'true');await refresh();
   })().catch(error=>{onError(error);throw error;}).finally(()=>{migrating=null;});return migrating;
  },
  remember(value){
   // Reuse the existing strict compacting validation; field values are never retained.
   const checked=createFormatHabits(null);checked.remember(value);const observation=checked.profile()[0],current=identity();
   const result=queue.then(async()=>{
    if(!host?.saveMemory)return;
    const candidates=await host.listMemory(current);
    const previous=candidates.find(item=>item.kind==='preference'&&item.scope==='user'&&item.styleId===observation.styleId&&JSON.stringify(item.format)===JSON.stringify(observation.format));
    // Do not overwrite human-edited text or re-enable a disabled observation.
    if(previous)return previous;
    const entry={scope:'user',kind:'preference',title:observation.styleId?`格式习惯 · ${observation.styleId}`:'格式习惯',content:`来源：${value.source==='accepted'?'实际采纳':'手动设置'}\n\n仅在相似场景参考以下格式，当前明确要求优先。\n\n\`\`\`json\n${JSON.stringify(observation.format,null,2)}\n\`\`\``,enabled:true,format:observation.format,styleId:observation.styleId};
    return persist('saveMemory',{entry},current);
   });queue=result.catch(onError);return result;
  },
 };
}
