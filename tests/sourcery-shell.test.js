import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import {JSDOM} from 'jsdom';
import {attachSourceryShell} from '../src/sourcery-shell.js';
import {createSourceryPreferences} from '../src/sourcery-preferences.js';
import {attachInterfaceThemeControl} from '../src/interface-theme-control.js';
async function fixture(t,overrides={}){
 const dom=new JSDOM(await fs.readFile(new URL('../index.html',import.meta.url),'utf8'),{url:'https://test.local'}),document=dom.window.document;
 const panel=document.createElement('section');panel.id='agent-panel';panel.hidden=true;panel.innerHTML='<div class="agent-connect-row"><button id="agent-connect">连接 Codex</button><button id="agent-clear">清空聊天</button></div><p id="agent-connection"></p><label for="agent-model">模型</label><select id="agent-model"><option>default</option></select><details><summary>连接设置</summary><label for="agent-executable">程序</label><input id="agent-executable"></details><div id="agent-messages"></div><section id="agent-proposal" hidden></section><div class="chat-quote-drafts"><article>引用原文</article></div><label for="agent-message">描述任务</label><textarea id="agent-message"></textarea><div><button id="agent-send">发送</button><button id="agent-stop" disabled>停止</button></div><p id="agent-status"></p><button id="agent-use-format"></button>';
 document.getElementById('workspace-drawer').append(panel);let enabled,delay,provider='codex';
 const pref=createSourceryPreferences(dom.window.localStorage);const memory={entries:()=>[],refresh:async()=>{},save:async()=>{},remove:async()=>{},clear:async()=>{}};
 const shell=attachSourceryShell({document,preferences:pref,memory,format:{setEnabled:v=>enabled=v,setDelay:v=>delay=v},agent:{getProvider:()=>provider,setProvider:v=>provider=v,connect:async()=>{},cancel(){}},onLocale(){},...overrides});
 const interfaceTheme=attachInterfaceThemeControl({document,preferences:pref});
 t.after(()=>{interfaceTheme.destroy();shell.destroy();dom.window.close();});return{dom,document,shell,pref,interfaceTheme,get enabled(){return enabled;},get delay(){return delay;}};
}
test('changing provider invalidates a visible suggestion before connection success or failure',async t=>{
 let invalidated=0,release;const format={setEnabled(){},setDelay(){},refreshContext(){invalidated++;},invalidate(){invalidated++;}};
 const f=await fixture(t,{format,agent:{getProvider:()=> 'codex',cancel(){},setProvider:()=>new Promise((_resolve,reject)=>{release=()=>reject(new Error('连接失败'));})}});
 const input=f.document.querySelector('#settings-provider');input.value='http';const pending=input.onchange();assert.ok(invalidated>=2);release();await pending;assert.match(f.document.querySelector('#settings-status').textContent,/连接失败/);
});
test('rail has only gem settings and add; gem starts active and toggles without changing next startup',async t=>{
 const f=await fixture(t),buttons=[...f.document.querySelectorAll('#office-actions button')];assert.deepEqual(buttons.map(b=>b.id),['sourcery-toggle','sourcery-settings','sourcery-add']);assert.equal(f.enabled,true);
 buttons[0].click();assert.equal(f.enabled,false);assert.equal(f.pref.get().startupEnabled,true);assert.equal(buttons[0].getAttribute('aria-pressed'),'false');
 buttons[2].click();assert.equal(f.document.querySelector('#sourcery-add-panel').hidden,false);assert.equal(f.document.querySelectorAll('[data-add-feature]').length,0);
});
test('settings keep native Tab and expose distinct appearance and language pages',async t=>{
 const f=await fixture(t);f.document.querySelector('#sourcery-settings').click();assert.equal(f.document.querySelector('#sourcery-settings-dialog').open,true);
 const input=f.document.querySelector('#agent-executable');input.focus();const event=new f.dom.window.KeyboardEvent('keydown',{key:'Tab',cancelable:true,bubbles:true});input.dispatchEvent(event);assert.equal(event.defaultPrevented,false);
 f.document.querySelector('[data-settings-tab="appearance"]').click();assert.equal(f.document.querySelector('#settings-appearance').hidden,false);assert.equal(f.document.querySelector('#settings-language').hidden,true);
});
test('theme and language controls leave user document and chat content untouched',async t=>{
 const f=await fixture(t);f.document.querySelector('#documents').textContent='Title 正文';f.document.querySelector('#agent-messages').textContent='我的聊天 Bold';
 const theme=f.document.querySelector('#settings-theme');theme.value='dark';theme.dispatchEvent(new f.dom.window.Event('change'));assert.equal(f.document.documentElement.dataset.soTheme,'dark');
 const language=f.document.querySelector('#settings-language-select');language.value='en-US';language.dispatchEvent(new f.dom.window.Event('change'));assert.equal(f.document.documentElement.lang,'en-US');assert.equal(f.document.querySelector('#documents').textContent,'Title 正文');assert.equal(f.document.querySelector('#agent-messages').textContent,'我的聊天 Bold');
});
test('shell attaches independent reading controls and interface themes expose sun and moon icons',async t=>{
 const f=await fixture(t);assert.ok(f.shell.reading);assert.ok(f.document.querySelector('#so-document-theme'));assert.ok(f.document.querySelector('#so-eye-comfort'));
 for(const theme of ['light','dark'])assert.ok(f.document.querySelector(`[data-interface-theme="${theme}"] svg`));
 f.document.querySelector('[data-interface-theme="dark"]').click();assert.equal(f.pref.get().theme,'dark');assert.equal(f.document.documentElement.dataset.soTheme,'dark');assert.equal(f.shell.reading.getState().documentTheme,'light');
 f.document.querySelector('#so-document-theme').click();assert.equal(f.shell.reading.getState().documentTheme,'dark');assert.equal(f.document.documentElement.dataset.soTheme,'dark');
});

test('toolbar and settings interface choices stay synchronized through the existing settings handlers',async t=>{
 const f=await fixture(t),button=f.document.querySelector('#so-interface-theme'),settings=f.document.querySelector('#settings-theme');
 button.click();assert.equal(settings.value,'dark');assert.equal(f.pref.get().theme,'dark');assert.equal(f.document.querySelector('[data-interface-theme="dark"]').getAttribute('aria-pressed'),'true');
 f.document.querySelector('[data-interface-theme="light"]').click();assert.equal(button.getAttribute('aria-pressed'),'false');assert.equal(f.interfaceTheme.getState().resolvedTheme,'light');
 settings.value='dark';settings.dispatchEvent(new f.dom.window.Event('change'));assert.equal(button.getAttribute('aria-pressed'),'true');assert.equal(f.pref.get().reading.documentTheme,'light');
});
test('suggestion settings can reset a remembered review position to asking',async t=>{
 const f=await fixture(t),choice=f.document.querySelector('#settings-review-placement');assert.ok(choice);assert.equal(choice.value,'ask');f.pref.set({reviewPlacement:'left'});f.shell.openSettings('suggestions');assert.equal(choice.value,'left');choice.value='ask';choice.dispatchEvent(new f.dom.window.Event('change'));assert.equal(f.pref.get().reviewPlacement,'ask');
});

test('quote drafts stay directly above the input when the shell relocates its composer',async t=>{
 const f=await fixture(t),drafts=f.document.querySelector('.chat-quote-drafts'),composer=f.document.querySelector('.sourcery-composer');assert.equal(drafts.parentElement,composer);assert.equal(drafts.nextElementSibling,f.document.querySelector('#agent-message'));assert.equal(drafts.textContent,'引用原文');
});
test('personal information settings force global scope while retaining editable content, disable and deletion',async t=>{
 let entries=[{id:'synthetic-personal',scope:'user',kind:'personal',title:'个人信息 · 学号',content:'学号是TEST-20260001',enabled:true}],saved;
 const memory={entries:()=>structuredClone(entries),refresh:async()=>{},owner:()=> 'owner',save:async entry=>{saved=entry;entries=[{...entry,id:entry.id??'new'}];return entries[0];},remove:async id=>{entries=entries.filter(item=>item.id!==id);},clear:async()=>{entries=[];}};
 const f=await fixture(t,{memory});f.shell.openSettings('memory');
 const kind=f.document.querySelector('#memory-kind'),scope=f.document.querySelector('#memory-scope');scope.value='project';kind.value='personal';kind.dispatchEvent(new f.dom.window.Event('change'));
 assert.equal(scope.value,'user');assert.equal(scope.disabled,true);assert.equal(f.document.querySelector('#memory-format').disabled,true);
 assert.match(f.document.querySelector('#settings-memory').textContent,/本机|本地/);assert.match(f.document.querySelector('#settings-memory').textContent,/按需/);assert.match(f.document.querySelector('#settings-memory').textContent,/模型服务/);
 f.document.querySelector('[data-memory-id="synthetic-personal"]').click();assert.equal(f.document.querySelector('#memory-content').value,'学号是TEST-20260001');
 f.document.querySelector('#memory-content').value='学号是TEST-20260002';f.document.querySelector('#memory-enabled').checked=false;
 await f.document.querySelector('#memory-form').onsubmit({preventDefault(){}});assert.equal(saved.scope,'user');assert.equal(saved.kind,'personal');assert.equal(saved.enabled,false);assert.equal(saved.content,'学号是TEST-20260002');
 f.document.querySelector('[data-memory-id="synthetic-personal"]').click();await f.document.querySelector('#memory-remove').onclick();assert.deepEqual(entries,[]);
 kind.value='preference';kind.dispatchEvent(new f.dom.window.Event('change'));assert.equal(scope.disabled,false);
});
