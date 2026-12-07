import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {Editor,getStarterExtensions} from 'superdoc/super-editor';
import {TextSelection} from '@tiptap/pm/state';
const api=await import('../src/chat-quotes.js').catch(error=>{if(error.code!=='ERR_MODULE_NOT_FOUND')throw error;return{};});
function fixture(t,options={}){
 assert.equal(typeof api.attachChatQuotes,'function','quote drafts must be scoped to each chat');
 const dom=new JSDOM('<div id="body"></div><main></main><textarea></textarea>');
 const document=dom.window.document,editor=new Editor({isHeadless:true,extensions:getStarterExtensions(),loadFromSchema:true,telemetry:{enabled:false},content:{type:'doc',content:[{type:'paragraph',content:[{type:'run',content:[{type:'text',text:'唯一的文档原文'}]}]}]}});
 editor.presentationEditor={element:document.querySelector('#body'),isComposing:false};
 let identity={documentId:'doc',revision:1,name:'论文.docx',conversationId:'main'},messages=[{role:'assistant',text:'聊天原文'}];
 const notices=[],ui=api.attachChatQuotes({document,container:document.querySelector('main'),textarea:document.querySelector('textarea'),getEditor:()=>editor,getIdentity:()=>identity,getMessages:()=>messages,onError:text=>notices.push(text),...options});
 t.after(()=>{ui.destroy();editor.destroy();dom.window.close();});return{dom,document,editor,ui,notices,set identity(value){identity=value;},get identity(){return identity;}};
}
test('document quotes read model text, persist snapshots, and reject stale coordinates before navigation',t=>{
 const f=fixture(t);f.editor.dispatch(f.editor.state.tr.setSelection(TextSelection.create(f.editor.state.doc,2,6)));
 const quote=f.ui.captureDocument();assert.equal(quote.text,'唯一的文');assert.equal(quote.source.revision,1);f.ui.add(quote);
 f.identity={...f.identity,revision:2};f.ui.refresh();assert.match(f.document.querySelector('main').textContent,/来源已变化/);assert.equal(f.ui.locate(quote),false);assert.match(f.notices.at(-1),/来源已变化/);assert.equal(f.ui.list()[0].text,'唯一的文');
});
test('document source navigation runs native selection inside the injected navigation boundary',t=>{
 let navigating=false;const f=fixture(t,{navigateDocument:callback=>{navigating=true;try{return callback();}finally{navigating=false;}}});
 f.editor.dispatch(f.editor.state.tr.setSelection(TextSelection.create(f.editor.state.doc,2,6)));const quote=f.ui.captureDocument();f.editor.dispatch(f.editor.state.tr.setSelection(TextSelection.create(f.editor.state.doc,7)));
 const observed=[];f.editor.on('selectionUpdate',()=>observed.push(navigating));assert.equal(f.ui.locate(quote),true);assert.deepEqual(observed,[true]);assert.deepEqual([f.editor.state.selection.from,f.editor.state.selection.to],[2,6]);assert.equal(navigating,false);
});
test('multiple quotes are isolated across chats, remove individually, and only captured quotes clear on commit',t=>{
 const f=fixture(t),one={id:'q1',kind:'chat',text:'聊天原文',source:{documentId:'doc',conversationId:'main',messageId:'index:0',role:'assistant'}},two={...one,id:'q2',text:'第二段'};
 f.ui.add(one);const sent=f.ui.list();f.ui.add(two);f.ui.commit(sent);assert.deepEqual(f.ui.list().map(q=>q.id),['q2']);
 f.identity={...f.identity,conversationId:'other'};f.ui.refresh();assert.deepEqual(f.ui.list(),[]);f.ui.add({...one,id:'other'});
 f.identity={...f.identity,conversationId:'main'};f.ui.refresh();assert.equal(f.ui.list()[0].id,'q2');f.ui.remove('q2');assert.deepEqual(f.ui.list(),[]);
});
test('quote limits reject extra data without truncating snapshots',t=>{
 const f=fixture(t),quote={id:'q',kind:'chat',text:'x'.repeat(12000),source:{documentId:'doc',conversationId:'main',messageId:'index:0',role:'assistant'}};
 f.ui.add(quote);assert.throws(()=>f.ui.add({...quote,id:'q2',text:'x'}),/12000|上限/);assert.equal(f.ui.list()[0].text.length,12000);
});
test('chat text selection exposes a keyboard reachable add action without changing selection or sending',async t=>{
 const f=fixture(t);f.document.body.insertAdjacentHTML('beforeend','<div id="agent-messages"><div class="agent-message assistant" data-message-index="0">聊天原文</div></div>');
 const message=f.document.querySelector('.agent-message'),range=f.document.createRange();range.setStart(message.firstChild,0);range.setEnd(message.firstChild,2);const selection=f.dom.window.getSelection();selection.addRange(range);
 message.dispatchEvent(new f.dom.window.KeyboardEvent('keyup',{key:'ArrowRight',shiftKey:true,bubbles:true}));await new Promise(resolve=>f.dom.window.setTimeout(resolve,5));const button=f.document.querySelector('.chat-quote-add');assert.equal(button.hidden,false);
 const down=new f.dom.window.MouseEvent('mousedown',{cancelable:true});button.dispatchEvent(down);assert.equal(down.defaultPrevented,true);assert.equal(selection.toString(),'聊天');button.click();assert.equal(f.ui.list()[0].text,'聊天');assert.equal(f.ui.list()[0].source.role,'assistant');assert.match(f.ui.list()[0].source.messageId,/legacy:0:/);assert.equal(f.document.querySelector('textarea').value,'');
 f.document.dispatchEvent(new f.dom.window.CompositionEvent('compositionstart',{bubbles:true}));assert.equal(button.hidden,true);
});
test('eleventh quote is rejected while the first ten remain removable',t=>{
 const f=fixture(t),quote={id:'q',kind:'chat',text:'原文',source:{documentId:'doc',conversationId:'main',messageId:'index:0',role:'assistant'}};for(let index=0;index<10;index++)f.ui.add({...quote,id:`q${index}`});assert.throws(()=>f.ui.add({...quote,id:'overflow'}),/10 条/);assert.equal(f.ui.list().length,10);f.ui.remove('q0');assert.equal(f.ui.list().length,9);
});
