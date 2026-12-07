import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
const api=await import('../src/chat-message-list.js').catch(error=>{if(error.code!=='ERR_MODULE_NOT_FOUND')throw error;return{};});
function fixture(t,{reduced=false}={}){
 assert.equal(typeof api.attachChatMessageList,'function','attachChatMessageList must reconcile stable messages and preserve reader scroll');
 const dom=new JSDOM('<main></main>',{pretendToBeVisual:true}),container=dom.window.document.querySelector('main'),animations=[];
 dom.window.matchMedia=()=>({matches:reduced});
 Object.defineProperty(container,'clientHeight',{get:()=>100});
 Object.defineProperty(container,'scrollHeight',{get:()=>[...container.children].reduce((sum,node)=>sum+40+node.textContent.length,0)});
 container.getBoundingClientRect=()=>({top:0,left:0,width:400,height:100});
 dom.window.HTMLElement.prototype.getBoundingClientRect=function(){const index=[...container.children].indexOf(this);return{top:index*60-container.scrollTop,left:0,width:400,height:60};};
 dom.window.HTMLElement.prototype.animate=function(frames,options){const record={node:this,frames,options,canceled:false};animations.push(record);return{cancel(){record.canceled=true;}};};
 const ui=api.attachChatMessageList({document:dom.window.document,container});t.after(()=>{ui.destroy();dom.window.close();});
 const messages=Array.from({length:12},(_,index)=>({role:index%2?'assistant':'user',text:`消息 ${index} ${'x'.repeat(50)}`}));
 return{dom,container,ui,messages,animations};
}
test('history rows keep their DOM and a streaming reply becomes the completed row without duplicate content',t=>{
 const f=fixture(t);f.ui.render({identity:'A/main',messages:f.messages});const nodes=[...f.container.children];
 f.ui.startStream({identity:'A/main',runId:'run-1'});f.ui.updateStream({identity:'A/main',runId:'run-1',text:'<b>实际流式回答</b>'});
 const stream=f.container.querySelector('.streaming');assert.ok(stream);assert.equal(stream.querySelector('b'),null);
 f.ui.render({identity:'A/main',messages:[...f.messages,{role:'assistant',text:'<b>实际流式回答</b>'}],completeRunId:'run-1'});
 assert.deepEqual([...f.container.children].slice(0,nodes.length),nodes);assert.equal(f.container.lastElementChild,stream);assert.equal(stream.classList.contains('streaming'),false);
 assert.equal(f.container.textContent.match(/实际流式回答/g).length,1);
});
test('structured quotes remain plain text with source actions and public timing persists on reply rows',t=>{
 const f=fixture(t),quote={id:'q',kind:'document',text:'<script>原文</script>',source:{documentId:'A',name:'论文.docx',revision:1,from:2,to:5}};
 f.ui.render({identity:'A/main',messages:[{role:'user',text:'',metadata:{quotes:[quote]}},{role:'assistant',text:'回复',metadata:{durationMs:61000,status:'completed',phases:{connecting:1000,processing:58000,tools:2000,compacting:0}}}]});
 assert.equal(f.container.querySelector('script'),null);assert.match(f.container.textContent,/原文/);assert.match(f.container.querySelector('.chat-message-timing').textContent,/1 分 1 秒/);assert.match(f.container.querySelector('.chat-message-timing').title,/工具/);
 const row=f.container.firstElementChild;f.ui.render({identity:'A/main',messages:[{role:'user',text:'',metadata:{quotes:[quote]}}]});assert.equal(f.container.firstElementChild,row);
});
test('streaming and reconciliation retain an older reading position while own submission may follow the bottom',t=>{
 const f=fixture(t);f.ui.render({identity:'A/main',messages:f.messages});f.container.scrollTop=120;f.container.dispatchEvent(new f.dom.window.Event('scroll'));
 f.ui.startStream({identity:'A/main',runId:'run-1'});f.ui.updateStream({identity:'A/main',runId:'run-1',text:'流式回答'.repeat(80)});assert.equal(f.container.scrollTop,120);
 f.ui.render({identity:'A/main',messages:f.messages});assert.equal(f.container.scrollTop,120);
 f.ui.render({identity:'A/main',messages:[...f.messages,{role:'user',text:'我主动发送'}],follow:true,animateNew:true});
 assert.equal(f.container.scrollTop,f.container.scrollHeight-f.container.clientHeight);
});
test('a reader already at the bottom follows streamed growth and chat switches restore each reading position',t=>{
 const f=fixture(t);f.ui.render({identity:'A/main',messages:f.messages});f.ui.startStream({identity:'A/main',runId:'a'});f.ui.updateStream({identity:'A/main',runId:'a',text:'增长'.repeat(80)});
 assert.equal(f.container.scrollTop,f.container.scrollHeight-f.container.clientHeight);
 f.container.scrollTop=140;f.container.dispatchEvent(new f.dom.window.Event('scroll'));f.ui.render({identity:'B/main',messages:f.messages.slice(0,3)});
 const b=f.container.textContent;f.ui.updateStream({identity:'A/main',runId:'a',text:'不能串入B'});assert.equal(f.container.textContent,b);
 f.ui.render({identity:'A/main',messages:f.messages});assert.equal(f.container.scrollTop,140);
});
test('new bubbles enter and retained rows FLIP when layout moves, with all motion bypassed for reduced-motion users',t=>{
 for(const reduced of[false,true]){
  const f=fixture(t,{reduced});f.ui.render({identity:'A/main',messages:f.messages});f.animations.length=0;
  const records=[...f.messages,{role:'user',text:'主动发送'}];f.ui.render({identity:'A/main',messages:records,follow:true,animateNew:true});
  if(reduced)assert.equal(f.animations.length,0);else{assert.ok(f.animations.some(item=>item.frames.some(frame=>frame.opacity===0)));}
  f.container.scrollTop=120;f.container.dispatchEvent(new f.dom.window.Event('scroll'));const node=f.container.firstElementChild;let top=10;node.getBoundingClientRect=()=>({top,left:0,width:400,height:60});
  const originalText=node.textContent;Object.defineProperty(node,'textContent',{configurable:true,get:()=>originalText,set(){top=40;}});f.animations.length=0;
  f.ui.render({identity:'A/main',messages:[{role:'user',text:'改变行布局的实际内容'},...records.slice(1)]});
  if(reduced)assert.equal(f.animations.length,0);else assert.ok(f.animations.some(item=>item.node===node&&item.frames[0].transform?.includes('-30px')));
 }
});
test('unchanged history does not rewrite existing message DOM',t=>{
 const f=fixture(t);f.ui.render({identity:'A/main',messages:f.messages});const observer=new f.dom.window.MutationObserver(()=>{});
 observer.observe(f.container,{subtree:true,childList:true,characterData:true,attributes:true});
 f.ui.render({identity:'A/main',messages:f.messages.map(message=>({...message}))});assert.equal(observer.takeRecords().length,0,'an unchanged transcript should leave existing message DOM untouched');observer.disconnect();
});
test('streamed tail updates avoid measuring the full transcript',t=>{
 const f=fixture(t);f.ui.render({identity:'A/main',messages:f.messages});let measured=0;for(const node of f.container.children){const rect=node.getBoundingClientRect.bind(node);node.getBoundingClientRect=()=>{measured++;return rect();};}
 f.ui.startStream({identity:'A/main',runId:'tail'});f.ui.updateStream({identity:'A/main',runId:'tail',text:'新流式内容'});
 assert.equal(measured,0,'a tail-only text update must not read every historical bubble layout');
});
test('a shell empty placeholder inserted after the initial render disappears on submission and returns only for empty idle history',t=>{
 const f=fixture(t);f.ui.render({identity:'A/main',messages:[]});
 const placeholder=f.dom.window.document.createElement('div');placeholder.className='sourcery-empty';placeholder.innerHTML='<img src="/ui/document.svg" alt=""><span>Sourcery</span>';f.container.append(placeholder);
 const message={role:'user',text:'第一条用户消息'};f.ui.render({identity:'A/main',messages:[message],follow:true,animateNew:true});
 assert.equal(f.container.querySelector('.sourcery-empty'),null);assert.equal(f.container.children.length,1);assert.equal(f.container.textContent,message.text);
 const row=f.container.firstElementChild;f.ui.render({identity:'A/main',messages:[message]});assert.equal(f.container.firstElementChild,row);
 f.ui.render({identity:'B/main',messages:[]});assert.equal(f.container.firstElementChild,placeholder);assert.equal(placeholder.querySelector('span').textContent,'Sourcery');
 f.ui.render({identity:'A/main',messages:[message]});assert.equal(f.container.querySelector('.sourcery-empty'),null);assert.equal(f.container.children.length,1);
});
test('a stream without a submitted user row hides late shell branding and cancellation restores the same placeholder',t=>{
 const f=fixture(t);f.ui.render({identity:'A/main',messages:[]});const placeholder=f.dom.window.document.createElement('div');placeholder.className='sourcery-empty';placeholder.textContent='Sourcery';f.container.append(placeholder);
 f.ui.startStream({identity:'A/main',runId:'receipt'});assert.equal(f.container.querySelector('.sourcery-empty'),null);
 f.ui.updateStream({identity:'A/main',runId:'receipt',text:'文档核对结果'});assert.equal(f.container.textContent,'文档核对结果');
 f.ui.removeStream('A/main','receipt');assert.equal(f.container.firstElementChild,placeholder);assert.equal(f.container.childElementCount,1);
});
