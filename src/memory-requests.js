const plain=value=>value&&Object.getPrototypeOf(value)===Object.prototype;
const kinds=['preference','standard','personal'],scopes=['user','project','session'];
const remember=/记住|记下|保存|存储|记录|加入.{0,6}记忆|\b(?:remember|store|save|retain)\b/iu;
const preference=/记住|记下|偏好|习惯|以后|默认|规范|标准|remember|prefer|always|default|standard/iu;
const refusal=/(?:不要|不用|不必|不能|不许|别|无需|不需要|不允许).{0,10}(?:记住|记下|保存|存储|记录)|(?:do\s+not|don't|never)\s+(?:remember|store|save|retain)/iu;
const secrets=/密码|口令|验证码|密钥|私钥|\b(?:password|passcode|secret|token|api[ _-]?key|private[ _-]?key)\b/iu;
const personalFacts=/(?:我叫|(?:我的)?(?:姓名|名字|学号|学校|院校|学院|专业|班级|年级|邮箱|电话|手机号|生日|地址)(?:是|为|[:：]))\s*[^，,。；;\n]+|\bmy\s+(?:name|student\s*(?:id|number)|school|university|major|email|phone)\s+(?:is|:)\s*\S+/iu;
const personalDeclaration=/我叫|(?:我的)?(?:姓名|名字|学号|学校|院校|学院|专业|班级|年级|邮箱|电话|手机号|生日|地址)(?:是|为|[:：])|\bmy\s+(?:name|student\s*(?:id|number)|school|university|major|email|phone)\s+(?:is|:)/iu;
const error=message=>new Error(message);
/** Keep exact offsets while removing quoted/code DATA from authorization. */
function trustedText(text){
  const mask=part=>' '.repeat(part.length);
  let result=text.replace(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)/gu,mask).replace(/^\s*>.*$/gmu,mask).replace(/`[^`\n]*`/gu,mask);
  for(const pattern of [/“[^”]*”/gu,/「[^」]*」/gu,/『[^』]*』/gu,/"[^"\n]*"/gu,/'[^'\n]*'/gu])result=result.replace(pattern,mask);
  return result;
}
export function hasMemoryProposalIntent(text){const value=trustedText(String(text??''));return (remember.test(value)||/^\s*确认(?:吧|了)?[。！!\s]*$/u.test(value))&&!refusal.test(value);}
function authorization(value,userRequest){
  if(!plain(value)||Object.keys(value).some(key=>!['scope','kind','evidence'].includes(key))||!scopes.includes(value.scope)||!kinds.includes(value.kind))throw error('记忆记录参数无效');
  const evidence=value.evidence;
  if(typeof userRequest!=='string'||typeof evidence!=='string'||!evidence.trim()||evidence.length>1000)throw error('记忆必须引用本次用户消息中的明确要求');
  const trusted=trustedText(userRequest),intent=value.kind==='personal'?remember:preference;
  let index=userRequest.indexOf(evidence),approved=false;
  while(index>=0){
    const before=userRequest.slice(0,index),from=Math.max(before.lastIndexOf('。'),before.lastIndexOf('！'),before.lastIndexOf('？'),before.lastIndexOf('\n'),before.lastIndexOf(';'),before.lastIndexOf('；'))+1;
    const tail=userRequest.slice(index+evidence.length),stop=tail.search(/[。！？\n;；]/u),to=stop<0?userRequest.length:index+evidence.length+stop;
    const clause=trusted.slice(from,to);
    const ownEvidence=trusted.slice(index,index+evidence.length);
    if(intent.test(clause)&&!refusal.test(clause)&&ownEvidence.trim()&&(value.kind!=='personal'||personalDeclaration.test(ownEvidence))){approved=true;break;}
    index=userRequest.indexOf(evidence,index+1);
  }
  if(!approved)throw error('记忆需要本次用户明确授权，引用、附件或历史内容不能授权保存');
  if(secrets.test(evidence))throw error('记忆不保存密码、验证码或密钥');
  if(value.kind==='personal'){
    if(!personalFacts.test(evidence))throw error('请在本次消息中明确提供要记住的个人信息');
  }
  return evidence;
}
export async function saveExplicitMemoryRequest({memory,arguments:value,userRequest}){
  if(!memory?.save)throw error('本地记忆尚未准备好');
  const classified=plain(value)&&typeof value.evidence==='string'&&personalFacts.test(value.evidence)?{...value,kind:'personal'}:value;
  const evidence=authorization(classified,userRequest),personal=classified.kind==='personal';
  const labels=personal?['姓名','学号','学校','院校','学院','专业','班级','年级','邮箱','电话','手机号','生日','地址'].filter(label=>evidence.includes(label)):[];
  const title=personal?`个人信息${labels.length?' · '+labels.join('、'):''}`:evidence.replace(/\s+/gu,' ').slice(0,80);
  const saved=await memory.save({scope:personal?'user':classified.scope,kind:classified.kind,title,content:evidence,enabled:true});
  return{id:saved.id,title:saved.title,scope:saved.scope,kind:saved.kind,saved:true,storage:'local',...(personal?{global:true,availableOnRequest:true}:{})};
}
/** Personal bodies are fetched only for an explicit model read, rather than
 * being appended to every conversation's automatic context. */
export async function readModelMemory(memory,args={}){
  if(!memory?.entries)throw error('本地记忆尚未准备好');
  if(!plain(args)||Object.keys(args).some(key=>!['query','kind','start','count','offset','limit'].includes(key)))throw error('记忆读取参数无效');
  const {query='',kind,start=0,count=8,offset=0,limit=3000}=args;
  if(typeof query!=='string'||query.length>200||kind!==undefined&&!kinds.includes(kind)||!Number.isInteger(start)||start<0||start>256||!Number.isInteger(count)||count<1||count>8||!Number.isInteger(offset)||offset<0||offset>16000||!Number.isInteger(limit)||limit<1||limit>3000)throw error('记忆读取范围无效');
  await memory.refresh?.();
  const needle=query.toLocaleLowerCase(),matching=memory.entries().filter(item=>item.enabled&&(!kind||item.kind===kind)&&(!needle||`${item.title}\n${item.content}`.toLocaleLowerCase().includes(needle)));
  let budget=6000;const items=[];
  for(const entry of matching.slice(start,start+count)){
    if(!budget)break;const content=String(entry.content??''),fragment=content.slice(offset,offset+Math.min(limit,budget)),nextOffset=offset+fragment.length<content.length?offset+fragment.length:null;
    items.push({id:entry.id,scope:entry.scope,kind:entry.kind,title:String(entry.title??'').slice(0,160),content:fragment,contentLength:content.length,offset,nextOffset,truncated:nextOffset!==null});budget-=fragment.length;
  }
  return{items,total:matching.length,start,nextStart:start+items.length<matching.length?start+items.length:null,storage:'local'};
}
