import test from 'node:test';import assert from 'node:assert/strict';import {JSDOM} from 'jsdom';
import {attachTaskActivity} from '../src/task-activity.js';
test('elapsed duration records real public phases and releases every scheduled timer',t=>{
 const dom=new JSDOM('<main></main>');t.after(()=>dom.window.close());let now=1000,tick,cleared=0;
 const ui=attachTaskActivity({document:dom.window.document,container:dom.window.document.querySelector('main'),now:()=>now,schedule:fn=>{tick=fn;return 1;},unschedule:()=>cleared++});
 ui.start('A','正在连接模型');now=2000;ui.message('A','正在处理');now=4000;ui.update('A',{type:'tool-start',tool:'so_read_document',callId:'one'});now=6000;ui.update('A',{type:'tool-complete',callId:'one'});now=6500;ui.update('A',{type:'status',status:'compacting'});now=7100;tick();assert.match(ui.element.textContent,/6 秒/);
 const result=ui.finish('A','stopped');assert.deepEqual(result,{durationMs:6100,status:'stopped',phases:{connecting:1000,processing:2500,tools:2000,compacting:600}});assert.equal(result.reasoningMs,undefined);assert.equal(cleared,1);
 now=30000;assert.deepEqual(ui.finish('A','completed'),result);ui.start('B');now=31000;ui.clear();assert.equal(cleared,2);ui.destroy();
});
test('generic thinking is processing time and only explicit public intervals create a reasoning duration',t=>{
 const dom=new JSDOM('<main></main>');t.after(()=>dom.window.close());let now=0;const ui=attachTaskActivity({document:dom.window.document,container:dom.window.document.querySelector('main'),now:()=>now,schedule:()=>1,unschedule:()=>{}});t.after(()=>ui.destroy());
 ui.start('generic');now=1000;ui.update('generic',{type:'status',status:'thinking'});now=5000;const generic=ui.finish('generic');assert.equal(generic.reasoningMs,undefined);assert.equal(generic.phases.processing,5000);
 ui.start('public');now=6000;ui.update('public',{type:'reasoning-start',text:'private chain must never display'});now=9000;ui.update('public',{type:'reasoning-end'});now=10000;const publicResult=ui.finish('public');assert.equal(publicResult.reasoningMs,3000);assert.doesNotMatch(ui.element.textContent,/private chain/);
});
test('public activity tracks actual overlapping tools and rejects stale run events',t=>{
 const dom=new JSDOM('<main></main>');t.after(()=>dom.window.close());const ui=attachTaskActivity({document:dom.window.document,container:dom.window.document.querySelector('main')});
 ui.start('A');ui.update('A',{type:'tool-start',tool:'so_list_skills',callId:'one'});ui.update('A',{type:'tool-start',tool:'so_read_document',callId:'two'});ui.update('A',{type:'tool-complete',tool:'so_list_skills',callId:'one'});
 assert.match(ui.element.querySelector('.task-current').textContent,/正在读取文档/);assert.equal(ui.element.querySelectorAll('li[data-state="done"]').length,1);
 ui.finish('A','preview');assert.match(ui.element.textContent,/等待采纳/);ui.update('A',{type:'status'});assert.match(ui.element.querySelector('.task-current').textContent,/等待采纳/);ui.settlePreview();assert.equal(ui.element.hidden,true);
 ui.start('B');ui.update('A',{type:'tool-start',tool:'so_read_skill'});assert.doesNotMatch(ui.element.textContent,/读取技能/);ui.update('B',{type:'tool-start',tool:'so_read_skill',callId:'bad'});ui.update('B',{type:'tool-complete',tool:'so_read_skill',callId:'bad',status:'failed'});assert.match(ui.element.querySelector('li[data-state="failed"]').textContent,/失败/);ui.update('B',{type:'status'});assert.equal(ui.element.querySelector('.task-current').textContent,'正在处理');ui.clear();assert.equal(ui.element.hidden,true);
});
test('normal completion and automatic invalidation hide activity while explicit stop, errors and previews remain distinct',t=>{
 const dom=new JSDOM('<main></main>');t.after(()=>dom.window.close());const ui=attachTaskActivity({document:dom.window.document,container:dom.window.document.querySelector('main')});
 ui.start('done');ui.element.open=true;ui.finish('done','completed');assert.equal(ui.element.hidden,true);assert.equal(ui.element.open,false);assert.doesNotMatch(ui.element.querySelector('.task-current').textContent,/已完成|已结束|已停止/);
 ui.start('invalid');ui.finish('invalid','invalidated');assert.equal(ui.element.hidden,true);assert.doesNotMatch(ui.element.textContent,/已停止/);
 ui.start('stop');ui.finish('stop','stopped');assert.equal(ui.element.hidden,false);assert.equal(ui.element.querySelector('.task-current').textContent,'已停止');
 ui.update('stop',{type:'status',status:'thinking'});assert.equal(ui.element.querySelector('.task-current').textContent,'已停止');
 ui.start('error');ui.finish('error','failed');assert.equal(ui.element.hidden,false);assert.match(ui.element.textContent,/任务失败/);
 ui.start('proposal');ui.finish('proposal','preview');assert.equal(ui.element.hidden,false);assert.match(ui.element.textContent,/等待采纳/);
});
test('native audit and page rendering report their actual tools without stale updates reviving hidden activity',t=>{
 const dom=new JSDOM('<main></main>');t.after(()=>dom.window.close());const ui=attachTaskActivity({document:dom.window.document,container:dom.window.document.querySelector('main')});
 ui.start('review');ui.update('review',{type:'tool-start',tool:'so_audit_document',callId:'audit'});assert.match(ui.element.querySelector('.task-current').textContent,/审计文档/);
 ui.update('review',{type:'tool-complete',tool:'so_audit_document',callId:'audit'});ui.update('review',{type:'tool-start',tool:'so_render_pages',callId:'pages'});assert.match(ui.element.querySelector('.task-current').textContent,/渲染并检查页面/);
 ui.finish('review');ui.update('review',{type:'tool-start',tool:'so_render_pages',callId:'late'});assert.equal(ui.element.hidden,true);
});
