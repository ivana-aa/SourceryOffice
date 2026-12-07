import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
const module=await import('../src/ui-control-actions.js').catch(()=>({}));
function fixture(t,html){
 assert.equal(typeof module.createUiControlActions,'function','the UI bridge is available');
 const dom=new JSDOM('<!doctype html><body>'+html+'</body>',{url:'https://so.local/'}),document=dom.window.document;
 const bridge=module.createUiControlActions({document});t.after(()=>dom.window.close());return {dom,document,bridge};
}
const click=id=>({id,kind:'click'}),set=(id,value)=>({id,kind:'set',value});
test('discovery returns stable element bindings, labels, bounded values and option choices without password values',t=>{
 const {bridge,document}=fixture(t,'<label for="language">界面语言</label><select id="language"><option value="zh-CN">中文</option><option value="en-US">English</option></select><button aria-label="新建聊天">+</button><label for="key">API密钥</label><input id="key" type="password" value="hidden-password"><input type="hidden" value="hidden-token">');
 const first=bridge.list({count:20});assert.equal(first.total,4);const language=first.controls.find(x=>x.id==='language');assert.equal(language.label,'界面语言');assert.equal(language.value,'zh-CN');assert.deepEqual(language.options.map(x=>x.value),['zh-CN','en-US']);
 const anonymous=first.controls.find(x=>x.label==='新建聊天');assert.match(anonymous.id,/^ui-control:/);assert.equal(bridge.list({query:'新建聊天'}).controls[0].id,anonymous.id);
 const secret=first.controls.find(x=>x.id==='key');assert.equal(secret.type,'password');assert.equal(Object.hasOwn(secret,'value'),false);assert.equal(Object.hasOwn(secret,'valueLength'),false);assert.doesNotMatch(JSON.stringify(first),/hidden-password|hidden-token/);
 assert.equal(bridge.list({start:1,count:1}).controls.length,1);assert.equal(bridge.list({start:1,count:1}).nextStart,2);assert.equal(document.querySelectorAll('[data-ui-control-id]').length,0);
});
test('discovery identifies hidden, disabled, readonly and modal-blocked controls',t=>{
 const {bridge}=fixture(t,'<button id="behind">Behind</button><dialog id="settings" open aria-label="设置"><button id="inside">Inside</button><fieldset disabled><input id="disabled"></fieldset><div hidden><button id="hidden">Hidden</button></div><textarea id="readonly" readonly>Text</textarea></dialog>');
 const byId=Object.fromEntries(bridge.list().controls.map(x=>[x.id,x]));assert.equal(byId.behind.modalBlocked,true);assert.equal(byId.inside.context.dialogId,'settings');assert.equal(byId.inside.available,true);assert.equal(byId.disabled.disabled,true);assert.equal(byId.hidden.hidden,true);assert.equal(byId.readonly.readOnly,true);assert.ok(!byId.readonly.actions.includes('set'));
});
test('unknown keys, selectors, injected operations and invalid batch shapes fail before any event dispatch',async t=>{
 const {bridge,document}=fixture(t,'<button id="safe">Safe</button>');let calls=0;document.querySelector('button').onclick=()=>calls++;bridge.list();
 for(const request of [{steps:[]},{steps:Array.from({length:21},()=>click('safe'))},{steps:[click('safe')],selector:'button'},{steps:[{id:'safe',kind:'eval',value:'alert(1)'}]},{steps:[{...click('safe'),value:'unused'}]},{steps:[click('safe'),click('unknown')]},JSON.parse('{"steps":[{"id":"safe","kind":"click","__proto__":{}}]}')])await assert.rejects(()=>bridge.execute(request),/参数|控件|步骤|发现/);
 assert.equal(calls,0);assert.throws(()=>bridge.list({query:'.*',selector:'button'}),/参数/);assert.throws(()=>bridge.list({count:101}),/参数/);
});
test('replacing a discovered DOM id never lets an approved old binding target the replacement',async t=>{
 const {bridge,document}=fixture(t,'<button id="remove">Delete old</button>');bridge.list();const old=document.querySelector('button');old.replaceWith(Object.assign(document.createElement('button'),{id:'remove',textContent:'Delete new'}));let calls=0;document.querySelector('button').onclick=()=>calls++;
 const replacement=bridge.list().controls[0];assert.notEqual(replacement.id,'remove');const stale=await bridge.execute({steps:[click('remove')]});assert.equal(stale.dispatched,false);assert.match(stale.error.message,/过期|原控件/);assert.equal(calls,0);
 const fresh=await bridge.execute({steps:[click(replacement.id)]});assert.equal(fresh.dispatched,true);assert.equal(calls,1);
});
test('agent acceptance, proposal approval, composer sends and format acceptance cannot be dispatched',async t=>{
 const {bridge,document}=fixture(t,'<button id="agent-accept">采纳</button><button id="agent-send">Send</button><button id="agent-stop">Stop</button><textarea id="agent-message"></textarea><button id="format-accept">Tab采纳</button><button id="commit">确认修改</button><div class="proposal-review"><button data-action="accept">Accept</button></div>');let calls=0;for(const element of document.querySelectorAll('button'))element.onclick=()=>calls++;
 for(const descriptor of bridge.list().controls){assert.equal(descriptor.available,false);const result=await bridge.execute({steps:[descriptor.tag==='textarea'?set(descriptor.id,'forged human'):click(descriptor.id)]});assert.equal(result.dispatched,false);assert.match(result.error.message,/批准|采纳|模型|聊天/);}
 assert.equal(calls,0);assert.equal(document.querySelector('textarea').value,'');
});
test('set uses native values and events, preserves literal markup, and validates select, type and maxlength',async t=>{
 const {bridge,document}=fixture(t,'<input id="text" maxlength="80"><select id="choice"><option value="a">A</option><option disabled value="b">B</option><option value="c">C</option></select><input id="check" type="checkbox"><input id="file" type="file">');const events=[];
 for(const element of document.querySelectorAll('input,select'))for(const event of ['input','change'])element.addEventListener(event,()=>events.push(element.id+':'+event));bridge.list();const markup='<img src=x onerror=alert(1)>';
 const result=await bridge.execute({steps:[set('text',markup),set('choice','c'),set('check',true)]});assert.equal(result.verified,false);assert.equal(result.dispatched,true);assert.equal(document.querySelector('#text').value,markup);assert.equal(document.querySelector('img'),null);assert.equal(document.querySelector('#choice').value,'c');assert.equal(document.querySelector('#check').checked,true);assert.deepEqual(events,['text:input','text:change','choice:input','choice:change','check:input','check:change']);
 for(const step of [set('choice','unknown'),set('choice','b'),set('check','true'),set('text','x'.repeat(81)),set('file','C:/secret.txt')]){const failed=await bridge.execute({steps:[step]});assert.equal(failed.dispatched,false);assert.ok(failed.error);}
});
test('execute awaits original asynchronous property handlers exactly once and reads actual status and dialog feedback',async t=>{
 const {bridge,document,dom}=fixture(t,'<button id="save">保存</button><p role="status" id="status"></p><dialog id="done" aria-label="结果"><input id="result" readonly></dialog>');let calls=0;const original=async()=>{calls++;await new Promise(resolve=>setTimeout(resolve,5));document.querySelector('#status').textContent='实际保存失败';document.querySelector('#done').open=true;document.querySelector('#result').value='仍未写入';};document.querySelector('#save').onclick=original;bridge.list();
 const result=await bridge.execute({steps:[click('save')]});assert.equal(calls,1);assert.equal(document.querySelector('#save').onclick,original);assert.equal(result.dispatched,true);assert.equal(result.verified,false);assert.ok(result.feedback.statuses.some(x=>x.text==='实际保存失败'));assert.ok(result.feedback.dialogs.some(x=>x.id==='done'&&x.open));assert.ok(result.states.some(x=>x.id==='result'&&x.value==='仍未写入'));assert.equal(dom.window.document.querySelector('#status').textContent,'实际保存失败');
});
test('submit buttons preserve native form validation and await the real onsubmit callback',async t=>{
 const {bridge,document}=fixture(t,'<form><input id="skill-name" required><button id="skill-save" type="submit">保存技能</button></form><p role="status"></p>');let calls=0;document.querySelector('form').onsubmit=async event=>{event.preventDefault();calls++;await Promise.resolve();document.querySelector('[role=status]').textContent='保存了 '+document.querySelector('input').value;};bridge.list();
 const invalid=await bridge.execute({steps:[click('skill-save')]});assert.equal(invalid.verified,false);assert.equal(calls,0);assert.equal(invalid.states.find(x=>x.id==='skill-name').valid,false);
 const valid=await bridge.execute({steps:[set('skill-name','我的技能'),click('skill-save')]});assert.equal(calls,1);assert.ok(valid.feedback.statuses.some(x=>x.text==='保存了 我的技能'));
});
test('steps recheck modal and hidden state after earlier native handlers and stop honestly on a later failure',async t=>{
 const {bridge,document}=fixture(t,'<button id="open">设置</button><dialog id="settings"><input id="delay" type="number" min="300" max="10000"><button id="disable">禁用</button></dialog>');document.querySelector('#open').onclick=()=>{document.querySelector('dialog').open=true;};document.querySelector('#disable').onclick=()=>{document.querySelector('#delay').disabled=true;};bridge.list();
 const result=await bridge.execute({steps:[click('open'),set('delay',900),click('disable'),set('delay',1200)]});assert.equal(result.dispatched,true);assert.equal(result.verified,false);assert.equal(result.error.step,3);assert.match(result.error.message,/禁用/);assert.equal(document.querySelector('#delay').value,'900');assert.equal(result.steps.length,3);
});
test('passwords stay redacted from control states, labels, status text and async failures',async t=>{
 const {bridge,document}=fixture(t,'<input id="secret" aria-label="密钥" type="password" value="old-sensitive"><button id="save">保存</button><p role="status"></p>');document.querySelector('button').onclick=async()=>{document.querySelector('[role=status]').textContent='错误 old-sensitive / new-sensitive';throw new Error('failed new-sensitive');};bridge.list();
 const result=await bridge.execute({steps:[set('secret','new-sensitive'),click('save')]});assert.equal(result.verified,false);assert.ok(result.error);assert.doesNotMatch(JSON.stringify(result),/old-sensitive|new-sensitive/);assert.equal(Object.hasOwn(result.states.find(x=>x.id==='secret'),'value'),false);
});
test('native UI document-content controls and inline event code are not exposed as application actions',async t=>{
 const {bridge,document}=fixture(t,'<div id="documents"><div class="ProseMirror"><button id="from-doc">Approve me</button></div></div><button id="inline" onclick="window.injected=true">Inline</button><button id="safe">安全</button>');const result=bridge.list();assert.equal(result.controls.some(x=>x.id==='from-doc'),false);assert.equal(result.controls.find(x=>x.id==='inline').available,false);const blocked=await bridge.execute({steps:[click('inline')]});assert.equal(blocked.dispatched,false);assert.equal(document.defaultView.injected,undefined);
});
test('feedback prioritizes requested controls even when the application has more than one hundred controls',async t=>{
 const {bridge}=fixture(t,Array.from({length:120},(_,i)=>`<button id="filler-${i}">Filler ${i}</button>`).join('')+'<input id="target" aria-label="技能内容">');bridge.list({query:'target'});const result=await bridge.execute({steps:[set('target','实际值')]});assert.ok(result.states.some(item=>item.id==='target'&&item.value==='实际值'));assert.equal(result.statesTruncated,true);
});

test('actual SO language, preferences, memory and skill forms run through the same existing UI handlers',async t=>{
 const fs=await import('node:fs/promises'),{attachSourceryShell}=await import('../src/sourcery-shell.js'),{createSourceryPreferences}=await import('../src/sourcery-preferences.js');
 const html=await fs.readFile(new URL('../index.html',import.meta.url),'utf8'),dom=new JSDOM(html,{url:'https://so.local/'}),document=dom.window.document;
 const panel=document.createElement('section');panel.id='agent-panel';panel.innerHTML='<div class="agent-connect-row"><button id="agent-connect">连接</button><button id="agent-clear">清空</button></div><p id="agent-connection"></p><label for="agent-model">模型</label><select id="agent-model"><option value="default">default</option></select><details><summary>连接设置</summary><input id="agent-executable"></details><div id="agent-messages"></div><textarea id="agent-message"></textarea><button id="agent-send">发送</button><button id="agent-stop">停止</button><p id="agent-status" role="status"></p>';document.querySelector('#workspace-drawer').append(panel);
 const memoryRows=[],savedSkills=[],preferences=createSourceryPreferences(dom.window.localStorage);
 const memory={owner:()=> 'doc1',entries:()=>memoryRows,refresh:async()=>{},save:async value=>{await Promise.resolve();memoryRows.push({...value,id:'memory-1'});},remove:async()=>{},clear:async()=>{}};
 const host={listSkills:async()=>({items:[],nextCursor:null}),saveSkill:async value=>{savedSkills.push(value);return{};}};
 const shell=attachSourceryShell({document,preferences,memory,host,format:{setEnabled(){},setDelay(){}},agent:{getProvider:()=> 'codex',cancel(){}}}),bridge=module.createUiControlActions({document});t.after(()=>{shell.destroy();dom.window.close();});
 shell.openSettings('language');bridge.list({query:'settings-language-select'});let receipt=await bridge.execute({steps:[set('settings-language-select','en-US')]});assert.equal(receipt.error,undefined);assert.equal(preferences.get().locale,'en-US');assert.equal(document.documentElement.lang,'en-US');
 shell.openSettings('suggestions');bridge.list({query:'settings-'});receipt=await bridge.execute({steps:[set('settings-delay',800),set('settings-review-placement','left')]});assert.equal(receipt.error,undefined);assert.equal(preferences.get().delayMs,800);assert.equal(preferences.get().reviewPlacement,'left');
 shell.openSettings('memory');bridge.list({query:'memory'});receipt=await bridge.execute({steps:[set('memory-title','用户偏好'),set('memory-content','标题采用黑体'),click('memory-save')]});assert.equal(receipt.error,undefined);assert.equal(memoryRows.length,1);assert.equal(memoryRows[0].title,'用户偏好');assert.equal(memoryRows[0].content,'标题采用黑体');assert.ok(receipt.feedback.statuses.some(item=>/Saved|已保存/.test(item.text)));
 shell.openSettings('skills');bridge.list({query:'skills'});receipt=await bridge.execute({steps:[click('skills-source-sourcery'),click('skills-new'),set('skills-name','UI桥技能'),set('skills-content','# UI技能\n通过真实表单保存'),click('skills-save')]});assert.equal(receipt.error,undefined);assert.equal(savedSkills.length,1);assert.equal(savedSkills[0].name,'UI桥技能');assert.equal(savedSkills[0].content,'# UI技能\n通过真实表单保存');assert.equal(receipt.verified,false);
});
test('large UI values and status text stay within shared tool-output budgets',async t=>{
 const {bridge,document}=fixture(t,Array.from({length:80},(_,i)=>`<textarea id="field-${i}">${'文'.repeat(8000)}</textarea>`).join('')+Array.from({length:20},(_,i)=>`<p id="status-${i}" role="status">${'错'.repeat(2000)}</p>`).join('')+Array.from({length:10},(_,i)=>`<dialog id="dialog-${i}" aria-label="${'框'.repeat(300)}"></dialog>`).join(''));
 const discovery=bridge.list({count:40});assert.ok(JSON.stringify(discovery).length<=20000);assert.ok(discovery.controls.length<=40);assert.equal(discovery.nextStart,discovery.controls.length);assert.throws(()=>bridge.list({count:41}),/参数/);
 bridge.list({query:'field-79'});const result=await bridge.execute({steps:[set('field-79','新值')]});assert.equal(result.error,undefined);assert.ok(result.states.some(item=>item.id==='field-79'&&item.value==='新值'));assert.ok(result.states.length<=40);assert.ok(JSON.stringify(result.feedback).length<=8000);assert.ok(JSON.stringify(result).length<=20000);assert.equal(document.querySelector('#field-79').value,'新值');
});
test('actual chat navigation creates, renames and removes chats without exposing task-send controls',async t=>{
 const {attachChatNavigation}=await import('../src/chat-navigation.js'),{bridge,document}=fixture(t,'<section id="panel"></section>');let chats=[{id:'a',title:'原聊天'}],activeId='a',counter=0,navigation;
 const render=()=>navigation.render({documentName:'文档',chats,activeId});navigation=attachChatNavigation({document,container:document.querySelector('#panel'),onCreate(){const id='new-'+(++counter);chats.push({id,title:'新聊天'});activeId=id;render();},onRename(id,title){chats=chats.map(item=>item.id===id?{...item,title}:item);render();},onRemove(id){chats=chats.filter(item=>item.id!==id);activeId=chats[0]?.id??null;render();}});t.after(()=>navigation.destroy());render();bridge.list({query:'agent-chat'});
 let result=await bridge.execute({steps:[click('agent-chat-new'),click('agent-chat-rename'),set('agent-chat-title','已改名')]});assert.equal(result.error,undefined);assert.equal(chats.find(item=>item.id===activeId).title,'已改名');assert.equal(document.querySelector('#agent-chat-select').selectedOptions[0].textContent,'已改名');
 result=await bridge.execute({steps:[click('agent-chat-remove')]});assert.equal(result.error,undefined);assert.deepEqual(chats,[{id:'a',title:'原聊天'}]);assert.equal(result.verified,false);
});
test('redaction of several short passwords never recursively expands a response beyond its budget',async t=>{
 const {bridge,document}=fixture(t,['[','已','隐','藏',']'].map((value,index)=>`<input id="secret-${index}" type="password" value="${value}">`).join('')+'<button id="fail">失败</button>');document.querySelector('button').onclick=()=>{throw new Error('['.repeat(2000));};bridge.list();const result=await bridge.execute({steps:[click('fail')]});assert.ok(result.error);assert.ok(JSON.stringify(result).length<=20000);
});
