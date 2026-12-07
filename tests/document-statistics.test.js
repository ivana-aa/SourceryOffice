import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { Editor, getStarterExtensions } from 'superdoc/super-editor';
import { countDocumentWords, chooseVisiblePage, attachDocumentStatistics } from '../src/document-statistics.js';

const p=text=>({type:'paragraph',content:[{type:'run',content:[{type:'text',text}]}]});
function editor(t,content){const e=new Editor({isHeadless:true,extensions:getStarterExtensions(),loadFromSchema:true,telemetry:{enabled:false},content:{type:'doc',content}});t.after(()=>e.destroy());return e;}
test('Chinese counts by character, Latin/numbers by token, without counting spaces, punctuation or images',t=>{
 const e=editor(t,[p('中文 input_ids 2026，BiLSTM。'),p('测试 3.14，hello-world __'),{type:'paragraph',content:[{type:'run',content:[{type:'image',attrs:{src:'data:image/png;base64,AA==',alt:'not counted'}}]}]}]);
 assert.equal(countDocumentWords(e.state.doc),9);
 const nested=editor(t,[{type:'table',content:[{type:'tableRow',content:[{type:'tableCell',content:[p('表格 cells')]}]}]}]);
 assert.equal(countDocumentWords(nested.state.doc),3);
});
test('page position follows visible pages, not the document caret or the number of mounted pages',()=>{
 const viewport={left:0,right:1000,top:100,bottom:800};
 assert.equal(chooseVisiblePage([{index:3,rect:{left:0,right:800,top:-400,bottom:300}},{index:4,rect:{left:0,right:800,top:330,bottom:1030}}],viewport,7),5);
 assert.equal(chooseVisiblePage([{index:3,rect:{left:0,right:800,top:-600,bottom:100}},{index:4,rect:{left:0,right:800,top:100,bottom:800}}],viewport,7),5);
 assert.equal(chooseVisiblePage([],viewport,0),0);
});
test('live status updates after edits, re-pagination, scrolling and switching documents without mutating content',t=>{
 const dom=new JSDOM('<html lang="zh-CN"><div id="viewport"><div id="documents"><div class="superdoc-page" data-page-index="4"></div></div></div><span id="page"></span><span id="words"></span></html>',{pretendToBeVisual:true});t.after(()=>dom.window.close());
 const d=dom.window.document,view=d.getElementById('viewport'),container=d.getElementById('documents'),page=d.querySelector('.superdoc-page');
 view.getBoundingClientRect=()=>({left:0,right:1000,top:100,bottom:800});page.getBoundingClientRect=()=>({left:0,right:800,top:100,bottom:800});
 const a=editor(t,[p('中文 text')]),b=editor(t,[p('第二份文档')]);let current=a,total=7;
 for(const e of [a,b])e.presentationEditor={getLayoutSnapshot:()=>({layout:{pages:Array.from({length:total},()=>({}))}})};
 const stats=attachDocumentStatistics({viewport:view,container,getEditor:()=>current,pageLabel:d.getElementById('page'),wordLabel:d.getElementById('words')});t.after(()=>stats.destroy());
 const before=a.state.doc;stats.refresh();assert.equal(d.getElementById('page').textContent,'页面：5/7');assert.equal(d.getElementById('words').textContent,'字数：3');assert.equal(a.state.doc,before);
 a.commands.insertContent('新增');stats.refresh();assert.equal(d.getElementById('words').textContent,'字数：5');
 total=9;stats.refresh();assert.equal(d.getElementById('page').textContent,'页面：5/9');
 current=b;stats.setEditor(b);stats.refresh();assert.equal(d.getElementById('words').textContent,'字数：5');
 d.documentElement.lang='en-US';stats.refresh();assert.equal(d.getElementById('page').textContent,'Page: 5/9');
 current=null;stats.setEditor(null);stats.refresh();assert.equal(d.getElementById('words').textContent,'Words: 0');
});
