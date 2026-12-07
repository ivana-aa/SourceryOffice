'use strict';
const {validateAttachments,attachmentText}=require('./chat-attachments.cjs');

function steeringInput(value){
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(key=>!['input','attachments'].includes(key))||typeof value.input!=='string'||Buffer.byteLength(value.input)>512*1024)throw new Error('补充指令无效或过长');
 const attachments=validateAttachments(value.attachments);
 if(!value.input.trim()&&!attachments.length)throw new Error('补充指令不能为空');
 return{input:value.input,attachments};
}
function userContent(input,attachments=[]){
 return attachments.length?[{type:'text',text:input+'\n'+attachmentText(attachments)},...attachments.filter(item=>item.kind==='image').map(item=>({type:'image_url',image_url:{url:item.dataUrl,detail:'high'}}))]:input;
}
function steerMessages(messages,value){
 const checked=steeringInput(value),next=structuredClone(messages),pending=new Set();
 for(const message of next){if(message.role==='assistant')for(const call of message.tool_calls??[])pending.add(call.id);else if(message.role==='tool')pending.delete(message.tool_call_id);}
 for(const id of pending)next.push({role:'tool',tool_call_id:id,content:JSON.stringify({error:'Superseded by a newer human instruction; no result was accepted.'})});
 next.push({role:'user',content:userContent(checked.input,checked.attachments)});return next;
}
module.exports={steeringInput,userContent,steerMessages};
