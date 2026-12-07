import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {attachChatNavigation} from '../src/chat-navigation.js';

const chats=[{id:'a',title:'格式调整'},{id:'b',title:'摘要讨论'}];
function fixture(t){
 const dom=new JSDOM('<section id="panel"><div id="messages">聊天内容</div></section>'),document=dom.window.document,container=document.querySelector('#panel'),calls=[];
 const ui=attachChatNavigation({document,container,onSelect:id=>calls.push(['select',id]),onCreate:()=>calls.push(['create']),onRemove:id=>calls.push(['remove',id]),onRename:(id,title)=>calls.push(['rename',id,title])});
 t.after(()=>{ui.destroy();dom.window.close();});
 return{dom,document,container,calls,ui,$:id=>document.getElementById(id),render:overrides=>ui.render({documentName:'实验报告.docx',chats,activeId:'a',busy:false,...overrides}),key(element,key,options={}){return element.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key,bubbles:true,cancelable:true,...options}));}};
}
test('render shows file-scoped choices without creating, selecting, or changing a chat',t=>{
 const f=fixture(t);f.render();assert.equal(f.$('agent-chat-document').textContent,'实验报告.docx');assert.deepEqual([...f.$('agent-chat-select').options].map(option=>[option.value,option.textContent]),[['a','格式调整'],['b','摘要讨论']]);assert.equal(f.$('agent-chat-select').value,'a');assert.equal(f.calls.length,0);assert.equal(f.$('messages').textContent,'聊天内容');
 f.render({documentName:'另一份文件.docx',chats:[{id:'c',title:'独立讨论'}],activeId:'c'});assert.equal(f.$('agent-chat-select').options.length,1);assert.equal(f.$('agent-chat-select').value,'c');assert.equal(f.calls.length,0);
});
test('selection and new chat stay available while a run is busy; rename and delete wait',t=>{
 const f=fixture(t);f.render({busy:true});const select=f.$('agent-chat-select');assert.equal(select.disabled,false);assert.equal(f.$('agent-chat-new').disabled,false);assert.equal(f.$('agent-chat-rename').disabled,true);assert.equal(f.$('agent-chat-remove').disabled,true);select.value='b';select.dispatchEvent(new f.dom.window.Event('change',{bubbles:true}));f.$('agent-chat-new').click();assert.deepEqual(f.calls,[['select','b'],['create']]);f.render({activeId:'b'});f.$('agent-chat-remove').click();assert.deepEqual(f.calls.at(-1),['remove','b']);
});
test('inline rename commits once on Enter or blur and Escape cancels without a native prompt',t=>{
 const f=fixture(t);f.dom.window.prompt=()=>{throw new Error('native prompts are not allowed');};f.render();f.$('agent-chat-rename').click();const input=f.$('agent-chat-title');assert.equal(input.hidden,false);assert.equal(f.document.activeElement,input);input.value='  图表与字体  ';f.key(input,'Enter');input.dispatchEvent(new f.dom.window.Event('blur'));assert.deepEqual(f.calls,[['rename','a','图表与字体']]);assert.equal(input.hidden,true);
 f.$('agent-chat-rename').click();input.value='不要保存';f.key(input,'Escape');assert.equal(f.calls.length,1);f.$('agent-chat-rename').click();input.value='失焦标题';input.dispatchEvent(new f.dom.window.Event('blur'));assert.deepEqual(f.calls.at(-1),['rename','a','失焦标题']);
});
test('rename preserves typed input during rerender and ignores IME Enter',t=>{
 const f=fixture(t);f.render();f.$('agent-chat-rename').click();const input=f.$('agent-chat-title');input.value='尚未写完';input.setSelectionRange(2,3);f.render({usage:{used:300,limit:1000,estimated:true}});assert.equal(input.value,'尚未写完');assert.equal(input.selectionStart,2);f.key(input,'Enter',{isComposing:true});assert.equal(input.hidden,false);assert.equal(f.calls.length,0);f.key(input,'Enter');assert.deepEqual(f.calls,[['rename','a','尚未写完']]);
});
test('changing active chat cancels the old inline edit and empty titles do not rename',t=>{
 const f=fixture(t);f.render();f.$('agent-chat-rename').click();const input=f.$('agent-chat-title');input.value='旧聊天的草稿';f.render({activeId:'b'});input.dispatchEvent(new f.dom.window.Event('blur'));assert.equal(input.hidden,true);assert.equal(f.calls.length,0);f.$('agent-chat-rename').click();input.value='   ';f.key(input,'Enter');assert.equal(f.calls.length,0);assert.equal(f.$('agent-chat-select').value,'b');
});
test('context counter distinguishes estimates, opens details, and hides unavailable values',t=>{
 const f=fixture(t);f.render({usage:{used:13500,limit:128000,estimated:true}});const button=f.$('agent-context-usage'),details=f.$('agent-context-details');assert.equal(button.hidden,false);assert.match(button.textContent,/估算/);assert.match(button.textContent,/13,500\s*\/\s*128,000/);assert.match(button.title,/tokens/);assert.equal(details.hidden,true);button.click();assert.equal(details.hidden,false);assert.equal(button.getAttribute('aria-expanded'),'true');assert.match(details.textContent,/10\.5%/);f.key(button,'Escape');assert.equal(details.hidden,true);
 f.render({usage:{used:22000,limit:128000,estimated:false}});assert.doesNotMatch(button.textContent,/估算/);f.render({usage:null});assert.equal(button.hidden,true);assert.equal(details.hidden,true);f.render({usage:{used:10,limit:0,estimated:true}});assert.equal(button.hidden,true);
});
test('labels are text, unavailable chats cannot mutate, and destroy removes handlers and only owned DOM',t=>{
 const f=fixture(t);f.render({documentName:'<img src=x>',chats:[{id:'x',title:'<b>恶意标题</b>'}],activeId:'x'});assert.equal(f.$('agent-chat-document').textContent,'<img src=x>');assert.equal(f.$('agent-chat-select').querySelector('b'),null);f.render({chats:[],activeId:null});assert.equal(f.$('agent-chat-rename').disabled,true);assert.equal(f.$('agent-chat-remove').disabled,true);assert.equal(f.$('agent-chat-select').disabled,true);f.$('agent-chat-new').click();assert.deepEqual(f.calls,[['create']]);const button=f.$('agent-chat-new');f.ui.destroy();button.click();assert.deepEqual(f.calls,[['create']]);assert.equal(f.$('agent-chat-navigation'),null);assert.equal(f.$('messages').textContent,'聊天内容');
});
