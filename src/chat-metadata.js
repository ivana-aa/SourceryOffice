const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const fields=(value,required,optional=[])=>plain(value)&&required.every(key=>Object.hasOwn(value,key))&&Reflect.ownKeys(value).every(key=>typeof key==='string'&&[...required,...optional].includes(key));
const text=(value,max,min=0)=>typeof value==='string'&&value.length>=min&&value.length<=max;
const ms=value=>Number.isFinite(value)&&value>=0&&value<=31536000000;
export const QUOTE_LIMIT=10,QUOTE_CHARACTERS=12000;
export function validQuote(value){
 if(!fields(value,['id','kind','text','source'])||!text(value.id,160,1)||!text(value.text,QUOTE_CHARACTERS,1))return false;
 const source=value.source;
 if(value.kind==='document')return fields(source,['documentId','name','revision','from','to'],['targetId'])&&text(source.documentId,1000,1)&&text(source.name,1000)&&Number.isInteger(source.revision)&&source.revision>=0&&Number.isInteger(source.from)&&source.from>=0&&Number.isInteger(source.to)&&source.to>source.from&&(!Object.hasOwn(source,'targetId')||text(source.targetId,500,1));
 return value.kind==='chat'&&fields(source,['documentId','conversationId','messageId','role'])&&text(source.documentId,1000,1)&&text(source.conversationId,160,1)&&text(source.messageId,160,1)&&['user','assistant'].includes(source.role);
}
export function validQuotes(value){return Array.isArray(value)&&value.length<=QUOTE_LIMIT&&value.every(validQuote)&&new Set(value.map(item=>item.id)).size===value.length&&value.reduce((sum,item)=>sum+item.text.length,0)<=QUOTE_CHARACTERS;}
export function validMetadata(value){
 if(!fields(value,[],['id','quotes','durationMs','status','phases','reasoningMs']))return false;
 if(Object.hasOwn(value,'id')&&!text(value.id,160,1)||Object.hasOwn(value,'quotes')&&!validQuotes(value.quotes))return false;
 if(Object.hasOwn(value,'durationMs')&&!ms(value.durationMs)||Object.hasOwn(value,'reasoningMs')&&!ms(value.reasoningMs))return false;
 if(Object.hasOwn(value,'status')&&!['completed','preview','stopped','failed','invalidated'].includes(value.status))return false;
 if(Object.hasOwn(value,'phases')&&(!fields(value.phases,['connecting','processing','tools','compacting'])||!Object.values(value.phases).every(ms)))return false;
 return true;
}
export function validChatMessage(value){return fields(value,['role','text'],['metadata'])&&['user','assistant'].includes(value.role)&&text(value.text,40000)&&(!Object.hasOwn(value,'metadata')||validMetadata(value.metadata));}
export function formatDuration(durationMs){const seconds=Math.floor(Math.max(0,durationMs)/1000),minutes=Math.floor(seconds/60);return minutes?`${minutes} 分 ${seconds%60} 秒`:`${seconds} 秒`;}
export function formatMessageTiming(metadata){
 if(!metadata||!Number.isFinite(metadata.durationMs))return '';
 const label=({completed:'已处理',preview:'已处理',stopped:'已停止',failed:'失败',invalidated:'已中断'})[metadata.status]??'处理耗时';
 return `${label} ${formatDuration(metadata.durationMs)}${Number.isFinite(metadata.reasoningMs)?` · 思考 ${formatDuration(metadata.reasoningMs)}`:''}`;
}
export function chatMessageId(message,index){if(message.metadata?.id)return message.metadata.id;let hash=2166136261;for(const char of message.text)hash=Math.imul(hash^char.codePointAt(0),16777619);return `legacy:${index}:${(hash>>>0).toString(16)}`;}
