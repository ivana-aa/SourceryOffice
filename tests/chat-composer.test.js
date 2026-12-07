import test from 'node:test';import assert from 'node:assert/strict';import {JSDOM} from 'jsdom';
import {attachChatComposer} from '../src/chat-composer.js';
test('sending clears immediately before the model settles and never clears the next draft',t=>{let done;const f=fixture(t,{onSubmit:(_value,commit)=>{done=commit;return new Promise(()=>{});}});f.textarea.value='发送内容';f.sendButton.click();assert.equal(f.textarea.value,'');f.textarea.value='下一条草稿';f.textarea.dispatchEvent(new f.dom.window.Event('input'));done();assert.equal(f.textarea.value,'下一条草稿');});
function fixture(t,options={}){const dom=new JSDOM('<textarea></textarea><button>send</button>'),textarea=dom.window.document.querySelector('textarea'),sendButton=dom.window.document.querySelector('button'),sent=[];let height=48;Object.defineProperty(textarea,'scrollHeight',{get:()=>height});const ui=attachChatComposer({textarea,sendButton,onSubmit:(value,commit)=>{sent.push(value);commit();},...options});t.after(()=>{ui.destroy();dom.window.close();});return{dom,textarea,sendButton,sent,ui,set height(value){height=value;},key(value={}){const e=new dom.window.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true,...value});textarea.dispatchEvent(e);return e;}};}
test('Enter submits exactly once, clears accepted input and Shift+Enter stays native',t=>{const f=fixture(t);f.textarea.value='任务';assert.equal(f.key().defaultPrevented,true);assert.deepEqual(f.sent,['任务']);assert.equal(f.textarea.value,'');f.textarea.value='line';assert.equal(f.key({shiftKey:true}).defaultPrevented,false);assert.equal(f.sent.length,1);});
test('IME Enter never submits, and busy/blank submissions do not start another task',t=>{const f=fixture(t,{isBusy:()=>true});f.textarea.value='中文';assert.equal(f.key({isComposing:true}).defaultPrevented,false);f.key();assert.equal(f.sent.length,0);assert.equal(f.textarea.value,'中文');});
test('acceptance arriving later cannot clear newer draft text',t=>{let commit;const f=fixture(t,{onSubmit:(_value,done)=>{commit=done;}});f.textarea.value='first';f.sendButton.click();f.textarea.value='new draft';f.textarea.dispatchEvent(new f.dom.window.Event('input'));commit();assert.equal(f.textarea.value,'new draft');});
test('auto height grows and shrinks within bounds without a manual resize grip',t=>{const f=fixture(t);assert.equal(f.textarea.style.resize,'none');f.height=500;f.ui.resize();assert.equal(f.textarea.style.height,'220px');assert.equal(f.textarea.style.overflowY,'auto');f.height=42;f.ui.resize();assert.equal(f.textarea.style.height,'44px');assert.equal(f.textarea.style.overflowY,'hidden');});
test('accepted submission animates the measured composer shrink and respects reduced motion',t=>{
 for(const reduced of [false,true]){
  let commit;const f=fixture(t,{onSubmit:(_value,done)=>{commit=done;}}),animations=[];
  f.dom.window.matchMedia=()=>({matches:reduced});f.textarea.animate=(frames,options)=>{animations.push({frames,options});return{cancel(){}};};
  f.height=170;f.ui.resize();f.textarea.value='较长的已发送内容';f.height=42;f.sendButton.click();commit();
  assert.equal(f.textarea.value,'');assert.equal(f.textarea.style.height,'44px');
  if(reduced)assert.equal(animations.length,0);else{assert.equal(animations.length,1);assert.equal(animations[0].frames[0].height,'170px');assert.equal(animations[0].frames.at(-1).height,'44px');assert.ok(animations[0].options.duration>0);}
 }
});
test('an old acceptance cannot clear a draft once a new IME composition has started',t=>{
 let commit;const f=fixture(t,{onSubmit:(_value,done)=>{commit=done;}});f.textarea.value='此前的内容';f.sendButton.click();
 f.textarea.dispatchEvent(new f.dom.window.CompositionEvent('compositionstart'));commit();assert.equal(f.textarea.value,'');
});
test('quote-only submissions send structured data and rejected submissions keep the draft',async t=>{
 const quote={id:'q'},quotes=[quote];let commit,received;
 const f=fixture(t,{getQuotes:()=>quotes,onSubmit:(text,done,captured)=>{received={text,captured};commit=done;}});
 f.sendButton.click();assert.deepEqual(received,{text:'',captured:[quote]});assert.equal(f.textarea.value,'');
 f.textarea.value='失败保留';f.key();assert.equal(f.textarea.value,'');commit();assert.equal(f.textarea.value,'');
});

test('attachment-only input submits a captured attachment list',t=>{let captured;const attachment={id:'one',name:'photo.png',kind:'image'},f=fixture(t,{getAttachments:()=>[attachment],onSubmit:(_text,commit,_quotes,items)=>{captured=items;commit();}});f.sendButton.click();assert.deepEqual(captured,[attachment]);attachment.id='new';assert.equal(captured[0].id,'one');});

test('a running composer shares one button: empty stops and new text or attachments sends',t=>{let stopped=0;const files=[];const f=fixture(t,{isRunning:()=>true,onStop:()=>stopped++,getAttachments:()=>files});f.ui.refresh();assert.equal(f.sendButton.dataset.composerAction,'stop');f.sendButton.click();assert.equal(stopped,1);f.textarea.value='补充要求';f.textarea.dispatchEvent(new f.dom.window.Event('input'));assert.equal(f.sendButton.dataset.composerAction,'send');f.sendButton.click();assert.deepEqual(f.sent,['补充要求']);assert.equal(stopped,1);files.push({id:'img'});f.ui.refresh();assert.equal(f.sendButton.dataset.composerAction,'send');f.sendButton.click();assert.equal(f.sent.length,2);});
test('composer drafts and delayed commits are isolated by chat identity',t=>{
 let commit;const f=fixture(t,{onSubmit:(_text,done)=>{commit=done;}});f.ui.setIdentity('A');f.textarea.value='A草稿';f.textarea.dispatchEvent(new f.dom.window.Event('input'));f.key();f.ui.setIdentity('B');f.textarea.value='B草稿';commit();assert.equal(f.textarea.value,'B草稿');f.ui.setIdentity('A');assert.equal(f.textarea.value,'');
});
test('destroying an active shrink handles the native animation cancellation promise',async t=>{
 let commit,reject,canceled=0;const f=fixture(t,{onSubmit:(_value,done)=>{commit=done;}});
 f.textarea.animate=()=>({finished:new Promise((_resolve,no)=>{reject=no;}),cancel(){canceled++;reject(new f.dom.window.DOMException('Animation cancelled','AbortError'));}});
 f.height=170;f.ui.resize();f.textarea.value='发送后收起';f.height=42;f.sendButton.click();commit();f.ui.destroy();
 await new Promise(resolve=>setImmediate(resolve));assert.equal(canceled,1);
});
