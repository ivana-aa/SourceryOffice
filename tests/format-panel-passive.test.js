import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {JSDOM} from 'jsdom';
import {Editor} from 'superdoc/super-editor';
import {TextSelection} from '@tiptap/pm/state';
const sourceUrl=new URL('../src/format-panel.js',import.meta.url);
const source=(await fs.readFile(sourceUrl,'utf8')).replace(/import '\.\/[^']+\.css';/g,'').replace(/from '(\.\/[^']+)'/g,(_,name)=>'from '+JSON.stringify(new URL(name,sourceUrl).href));
const {attachFormatPanel}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
const wait=()=>new Promise(resolve=>setTimeout(resolve,50));
async function fixture(t,{focused=true,chat=[{role:'user',text:'正文沿用附近段落'}]}={}){
 const dom=new JSDOM(await fs.readFile(new URL('../index.html',import.meta.url),'utf8'),{url:'https://example.test/'}),document=dom.window.document;
 const oldOption=globalThis.Option;globalThis.Option=dom.window.Option;
 const editor=await Editor.open(await fs.readFile(new URL('../public/samples/basic.docx',import.meta.url)),{telemetry:{enabled:false}});
 editor.presentationEditor={element:document.querySelector('#documents'),getActiveEditor:()=>focused?editor:null,on(){},off(){}};
 editor.coordsAtPos=()=>({left:30,top:20,bottom:40});document.querySelector('#viewport').getBoundingClientRect=()=>({left:0,top:0,right:1000,bottom:800,width:1000,height:800});
 const calls=[],notes=[],agent={chatContext:()=>chat,cancelFormat(){},suggestFormat:async value=>{calls.push(value);return{suggestion:{summary:'延续正文格式',format:{fontSize:12}}};}};
 const panel=attachFormatPanel({documents:document.querySelector('#documents'),viewport:document.querySelector('#viewport'),host:{formatSettings:async()=>({endpoint:'',model:'',hasKey:false})},getEditor:()=>editor,isBusy:()=>false,agent,notify:(...value)=>notes.push(value),record(){},delayMs:5});panel.setEditor(editor);
 t.after(()=>{panel.destroy();editor.destroy();dom.window.close();globalThis.Option=oldOption;});return{panel,dom,document,editor,calls,notes};
}
test('passive mode is enabled without a selected standard and has no public detection workflow',async t=>{
 const f=await fixture(t);
 assert.equal(f.document.querySelector('#format-enabled').checked,true);
 assert.equal(f.document.querySelector('#tab-format').hidden,true);
 assert.equal(f.document.querySelector('#format-detect').hidden,true);
 assert.ok(f.document.querySelector('#format-advanced'));
});
test('a valid retained body paragraph can be inspected while settings hold focus',async t=>{
 const f=await fixture(t,{focused:false});await f.document.querySelector('#format-detect').onclick();
 assert.equal(f.calls.length,1);assert.equal(f.document.querySelector('#format-suggestion').hidden,false);
});
test('typing automatically supplies neighboring document formats and habits without a setup click',async t=>{
 const f=await fixture(t);f.editor.dispatch(f.editor.state.tr.insertText('追加正文'));await wait();
 assert.equal(f.calls.length,1);assert.ok(f.calls[0].paragraph.nearby.length);
 assert.ok(Array.isArray(f.calls[0].paragraph.habits));assert.equal(f.calls[0].paragraph.chat[0].text,'正文沿用附近段落');
 const before=f.editor.state.doc;assert.equal(f.document.querySelector('#format-suggestion').hidden,false);assert.equal(f.editor.state.doc,before);
 f.document.querySelector('#format-dismiss').click();await wait();assert.equal(f.editor.state.doc,before);
});

test('unpositioned suggestions cannot steal Tab or change a document invisibly',async t=>{
 const f=await fixture(t);f.editor.coordsAtPos=()=>null;await f.document.querySelector('#format-detect').onclick();
 const before=f.editor.state.doc,event=new f.dom.window.KeyboardEvent('keydown',{key:'Tab',bubbles:true,cancelable:true});f.document.querySelector('#documents').dispatchEvent(event);
 assert.equal(f.document.querySelector('#format-suggestion').hidden,true);assert.equal(event.defaultPrevented,false);assert.equal(f.editor.state.doc,before);
});

test('actual range formatting and future typing marks record only the manually changed properties',async t=>{
 const f=await fixture(t),e=f.editor;
 e.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc,3,8)));
 f.document.querySelector('#toolbar-area').dispatchEvent(new f.dom.window.Event('pointerdown',{bubbles:true}));
 e.commands.setFontSize('18pt');
 let entries=JSON.parse(f.dom.window.localStorage.getItem('sourceryoffice.format-habits.v1')).entries;
 assert.deepEqual(entries.at(-1).format,{fontSize:18});assert.equal(entries.at(-1).source,'manual');
 e.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc,3)));
 f.document.querySelector('#toolbar-area').dispatchEvent(new f.dom.window.Event('pointerdown',{bubbles:true}));e.commands.setFontSize('20pt');
 entries=JSON.parse(f.dom.window.localStorage.getItem('sourceryoffice.format-habits.v1')).entries;assert.deepEqual(entries.at(-1).format,{fontSize:20});
});

test('long valid chat remains useful context without overflowing the model input budget',async t=>{
 const f=await fixture(t,{chat:Array.from({length:10},()=>({role:'user',text:'长'.repeat(11700)}))});
 f.editor.dispatch(f.editor.state.tr.insertText('短正文'));await wait();
 assert.equal(f.calls.length,1);assert.equal(f.calls[0].paragraph.chat.length,10);assert.ok(f.calls[0].paragraph.chat.every(item=>item.text.length===2500));assert.ok(JSON.stringify(f.calls[0]).length<88000);
});

test('changing italic in a mixed-script paragraph does not learn the Latin font as a global preference',async t=>{
 const f=await fixture(t),e=f.editor;let pos;e.state.doc.forEach((node,at)=>{if(node.type.name==='paragraph'&&node.textContent.startsWith('样式继承文字'))pos=at+3;});assert.ok(pos);
 e.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc,pos)));
 f.document.querySelector('#toolbar-area').dispatchEvent(new f.dom.window.Event('pointerdown',{bubbles:true}));e.commands.toggleItalic();
 const entries=JSON.parse(f.dom.window.localStorage.getItem('sourceryoffice.format-habits.v1')).entries;assert.deepEqual(entries.at(-1).format,{italic:true});
});
