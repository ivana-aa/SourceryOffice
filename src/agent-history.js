import {validChatMessage,validQuotes} from './chat-metadata.js';
const KEY='sourceryoffice.agent-history.v2',LEGACY='sourceryoffice.agent-history.v1';
const clone=value=>structuredClone(value),plain=value=>value&&typeof value==='object'&&!Array.isArray(value);
const exact=(value,keys)=>plain(value)&&Object.keys(value).length===keys.length&&Object.keys(value).every(key=>keys.includes(key));
const valid=validChatMessage;
const validKey=key=>typeof key==='string'&&key.length>0&&key.length<=1000&&!['__proto__','constructor','prototype'].includes(key);
const validId=id=>id==='main'||typeof id==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id);
const newChat=(id='main',title='新聊天')=>({id,title,messages:[],summary:null,usage:null});
const validTitle=title=>typeof title==='string'&&Boolean(title.trim())&&title.length<=160;
const validUsage=value=>value===null||exact(value,['used','limit','estimated','model','provider'])&&typeof value.used==='number'&&Number.isFinite(value.used)&&value.used>=0&&typeof value.limit==='number'&&Number.isFinite(value.limit)&&value.limit>=4096&&value.limit<=2000000&&typeof value.estimated==='boolean'&&typeof value.model==='string'&&['codex','http'].includes(value.provider);
function checkedSnapshot(value){
 if(!exact(value,['version','documents'])||value.version!==2||!plain(value.documents)||Object.keys(value.documents).length>256)throw new Error('本地聊天记录格式无效');
 for(const[key,doc]of Object.entries(value.documents)){
  if(!validKey(key)||!exact(doc,['active','chats'])||!plain(doc.chats)||!validId(doc.active)||!Object.hasOwn(doc.chats,doc.active)||Object.keys(doc.chats).length>256)throw new Error('本地聊天文档身份无效');
  for(const[id,chat]of Object.entries(doc.chats)){
   if(!validId(id)||!exact(chat,['id','title','messages','summary','usage'])||chat.id!==id||!validTitle(chat.title)||!Array.isArray(chat.messages)||!chat.messages.every(valid))throw new Error('本地聊天内容无效');
   if(chat.summary!==null&&(!exact(chat.summary,['text','through'])||typeof chat.summary.text!=='string'||!chat.summary.text.trim()||chat.summary.text.length>16000||!Number.isInteger(chat.summary.through)||chat.summary.through<0||chat.summary.through>chat.messages.length))throw new Error('本地聊天摘要无效');
   if(!validUsage(chat.usage))throw new Error('本地聊天上下文用量无效');
  }
 }
 return clone(value);
}
/** Complete local transcripts; model context is selected separately. */
export function createAgentHistory(storage,{host,onError=()=>{}}={}) {
 let data={version:2,documents:{}},tail=Promise.resolve(),loading=Boolean(host?.loadChats),loadFailure=null;
 const report=error=>{try{onError(error);}catch{/* An error observer must not change persistence ordering. */}};
 const writable=()=>{if(loading)throw new Error('聊天记录正在加载，请稍后重试');if(loadFailure)throw new Error('聊天记录加载失败，请先恢复或重新载入本地记录');};
 try{const saved=JSON.parse(storage?.getItem(KEY)??'null');if(saved)data=checkedSnapshot(saved);else{
  const legacy=JSON.parse(storage?.getItem(LEGACY)??'null');if(legacy?.version===1&&plain(legacy.documents))for(const[key,messages]of Object.entries(legacy.documents))if(validKey(key)&&Array.isArray(messages)&&messages.every(valid))data.documents[key]={active:'main',chats:{main:{...newChat('main','原有聊天'),messages:clone(messages)}}};
 }}catch{/* Broken browser cache is never interpreted as instructions. */}
 const getDoc=key=>{if(!validKey(key))throw new Error('聊天文档身份无效');if(!Object.hasOwn(data.documents,key)){if(Object.keys(data.documents).length>=256)throw new Error('本地聊天文档数量已达上限');data.documents[key]={active:'main',chats:{main:newChat()}};}return data.documents[key];};
 const getChat=(key,id)=>{if(id!==undefined&&!validId(id))throw new Error('聊天身份无效');const doc=getDoc(key),target=id??doc.active;if(!Object.hasOwn(doc.chats,target))throw new Error('聊天已删除或不存在');return doc.chats[target];};
 function persist(){const snapshot=checkedSnapshot(data);if(!host?.saveChats){storage?.setItem(KEY,JSON.stringify(snapshot));return Promise.resolve();}const operation=tail.catch(()=>{}).then(()=>host.saveChats(snapshot));tail=operation;void operation.catch(report);return operation;}
 const ready=host?.loadChats?Promise.resolve().then(()=>host.loadChats()).then(async saved=>{if(saved!==null&&saved!==undefined)data=checkedSnapshot(saved);else if(Object.keys(data.documents).length)await persist();loading=false;}).catch(error=>{loading=false;loadFailure=error;report(error);throw error;}):Promise.resolve();
 return {ready,flush:()=>tail,snapshot:()=>clone(data),
  activeId:key=>getDoc(key).active,listChats:key=>Object.values(getDoc(key).chats).map(({id,title})=>({id,title})),
  list:(key,id)=>clone(getChat(key,id).messages),context:(key,id)=>{const chat=getChat(key,id);return clone({summary:chat.summary,messages:chat.messages.slice(chat.summary?.through??0),usage:chat.usage});},
  append(key,message,id){writable();if(!valid(message))throw new Error('聊天角色、文字或元数据无效');const chat=getChat(key,id);if(!chat.messages.length&&message.role==='user'&&chat.title==='新聊天')chat.title=(message.text||message.metadata?.quotes?.[0]?.text||'').replace(/\s+/g,' ').trim().slice(0,24)||'新聊天';chat.messages.push(clone(message));return persist();},
  create(key,title='新聊天'){writable();if(!validTitle(title))throw new Error('聊天名称无效');const doc=getDoc(key);if(Object.keys(doc.chats).length>=256)throw new Error('当前文件聊天数量已达上限');const id=crypto.randomUUID();doc.chats[id]=newChat(id,title.trim());doc.active=id;void persist();return id;},
  select(key,id){writable();if(!validId(id))throw new Error('聊天身份无效');getChat(key,id);const doc=getDoc(key);doc.active=id;return persist();},
  rename(key,id,title){writable();if(!validTitle(title))throw new Error('聊天名称无效');getChat(key,id).title=title.trim();return persist();},
  remove(key,id){writable();if(!validId(id))throw new Error('聊天身份无效');getChat(key,id);const doc=getDoc(key);delete doc.chats[id];if(!Object.keys(doc.chats).length)doc.chats.main=newChat();if(doc.active===id)doc.active=Object.keys(doc.chats)[0];return persist();},
  clear(key,id){writable();const chat=getChat(key,id);chat.messages=[];chat.summary=null;chat.usage=null;return persist();},
  carryDocument(previousKey,nextKey,{move=false}={}){
   writable();if(!validKey(previousKey)||!validKey(nextKey))throw new Error('聊天文档身份无效');if(typeof move!=='boolean')throw new Error('聊天移动选项无效');
   if(previousKey===nextKey||!Object.hasOwn(data.documents,previousKey))return Promise.resolve();
   const candidate=clone(data),carried=clone(candidate.documents[previousKey]),destination=Object.hasOwn(candidate.documents,nextKey)?candidate.documents[nextKey]:null;
   const placeholder=destination&&destination.active==='main'&&Object.keys(destination.chats).length===1&&Object.hasOwn(destination.chats,'main')&&destination.chats.main.title==='新聊天'&&!destination.chats.main.messages.length&&destination.chats.main.summary===null&&destination.chats.main.usage===null;
   if(!destination||placeholder)candidate.documents[nextKey]=carried;
   else{
    const reserved=new Set([...Object.keys(destination.chats),...Object.keys(carried.chats)]);let active;
    for(const [sourceId,chat]of Object.entries(carried.chats)){
     let id=sourceId;if(Object.hasOwn(destination.chats,id)){do{id=crypto.randomUUID();}while(reserved.has(id));reserved.add(id);}
     destination.chats[id]={...chat,id};if(sourceId===carried.active)active=id;
    }
    destination.active=active;
   }
   if(move)delete candidate.documents[previousKey];
   // Check the complete final shape and both capacity limits before replacing
   // live data; a failed merge cannot delete or poison either original record.
   const validated=checkedSnapshot(candidate);data=validated;return persist();
  },
  setSummary(key,id,{text,through},expected){writable();const chat=getChat(key,id);if(typeof text!=='string'||!text.trim()||text.length>16000||!Number.isInteger(through)||through<0||through>chat.messages.length)throw new Error('聊天摘要无效');if(through<(chat.summary?.through??0)||expected&&JSON.stringify(chat.messages.slice(0,through))!==JSON.stringify(expected))throw new Error('聊天记录已变化，旧摘要已失效');chat.summary={text,through};return persist();},
  setUsage(key,id,usage){writable();const doc=data.documents[key];if(!validKey(key)||!validId(id)||!doc||!Object.hasOwn(doc.chats,id))return;if(!validUsage(usage))throw new Error('聊天上下文用量无效');doc.chats[id].usage=clone(usage);},
 };
}
export function buildAgentInput({message,history=[],quotes=[],context,standard=null,summary=null}) {
  if(typeof message!=='string'||(!message.trim()&&!quotes.length)||message.length>12000||!validQuotes(quotes))throw new Error('消息或引用为空、过长或无效');
  const recent=history.filter(valid).map(item=>clone(item));
  const scoped=structuredClone(context);
  const encode=()=>JSON.stringify({request:message,history:recent,...(quotes.length?{quotes}:{}),...(summary?{conversationSummary:summary}:{}),context:scoped,standard});
  while(encode().length>100000&&scoped?.memory?.length)scoped.memory.pop();
  while(encode().length>100000&&scoped?.habits?.length)scoped.habits.pop();
  const result=encode();
  if(result.length>100000)throw new Error('文档上下文过长，请缩小选区');
  return result;
}
