import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const api = await import('../src/proposal-review.js').catch(() => ({}));
const proposal = (count=3,id='p1') => ({id,summary:'文档修改',actualLocations:count,items:Array.from({length:count},(_,index)=>({id:`i${index}`,label:`段落 ${index+1}`,before:`原文${index}`,after:`修改${index}`,status:'pending'}))});
test('compact header and model groups expose explicit human batch acceptance',t=>{const accepted=[],f=fixture(t,{getPreference:()=> 'left',onAcceptGroup:ids=>accepted.push(ids)}),p=proposal();p.groups=[{id:'g1',label:'表格修改',itemIds:['i0','i2']}];f.ui.show(p);const close=f.document.querySelector('[data-action=close]');assert.equal(close.textContent,'×');assert.equal(close.getAttribute('aria-label'),'关闭建议');const bulk=f.document.querySelector('.proposal-review-bulk');assert.equal(bulk.querySelectorAll('[data-action]').length,3);const group=f.document.querySelector('[data-action=accept-group]');assert.ok(group);group.click();assert.deepEqual(accepted,[['i0','i2']]);assert.equal(f.document.querySelector('.proposal-review-remember'),null);});
test('review can switch location both ways at any time, follow opposite chat side and show ordinal counts',t=>{const f=fixture(t);f.ui.show(proposal());f.click('在聊天中显示');f.click('移到左侧');assert.ok(f.document.querySelector('#left .proposal-review-card'));assert.equal(f.document.querySelector('.proposal-review-counter').textContent,'1/3');f.click('移到聊天');assert.ok(f.document.querySelector('#chat .proposal-review-details'));f.ui.setSidebarSide('right');f.click('移到右侧');assert.equal(f.placements.at(-1).side,'right');assert.equal(f.document.querySelector('.proposal-review-state').textContent,'待采纳');});
function fixture(t,options={}){
  const dom=new JSDOM('<main><div id="chat"></div><div id="left"></div></main>'),document=dom.window.document,placements=[],accepts=[],dismisses=[],located=[];
  const ui=api.createProposalReview({chatContainer:document.querySelector('#chat'),leftContainer:document.querySelector('#left'),
    onAccept:id=>accepts.push(id),onDismiss:id=>dismisses.push(id),onLocate:id=>located.push(id),onPlacementChange:value=>placements.push(value),...options});
  t.after(()=>{ui.destroy();dom.window.close();});
  const click=text=>{const button=[...document.querySelectorAll('button')].find(item=>item.textContent===text);assert.ok(button,`missing ${text}`);button.click();};
  return{ui,document,placements,accepts,dismisses,located,click};
}
test('three locations ask before expanding either list and can remember left placement',t=>{
  const saved=[],f=fixture(t,{getPreference:()=> 'ask',setPreference:value=>saved.push(value)});f.ui.show(proposal());
  assert.match(f.document.querySelector('#chat').textContent,/检测到 3 处修改/);
  assert.equal(f.document.querySelectorAll('.proposal-review-card').length,0);
  const remember=f.document.querySelector('input[type=checkbox]');assert.equal(remember.checked,false);remember.checked=true;f.click('左侧显示');
  assert.deepEqual(saved,['left']);assert.equal(f.document.querySelector('#left .proposal-review-card').textContent.includes('原文0'),true);
  assert.match(f.document.querySelector('#chat').textContent,/已确认：左侧显示/);
  assert.equal(f.placements.at(-1).placement,'left');
});
test('chat choice yields a collapsible list and distinct per item and bulk actions',t=>{
  const f=fixture(t);f.ui.show(proposal());f.click('在聊天中显示');
  assert.match(f.document.querySelector('#chat').textContent,/已选择：聊天中显示/);
  const details=f.document.querySelector('details');assert.equal(details.open,false);details.open=true;
  f.document.querySelector('.proposal-review-locate').click();f.document.querySelector('[data-action=accept]').click();
  f.document.querySelector('[data-action=dismiss]').click();f.click('全部采纳');f.click('全部忽略');
  assert.deepEqual(f.located,['i0']);assert.deepEqual(f.accepts,['i0',undefined]);assert.deepEqual(f.dismisses,['i0',undefined]);
});
test('two locations use chat immediately and resolved cards cannot execute stale positions',t=>{
  const f=fixture(t);const value=proposal(2);value.items[0].status='stale';value.items[0].reason='目标已变化';f.ui.show(value);
  assert.equal(f.document.querySelector('details').open,true);assert.equal(f.document.querySelector('input[type=checkbox]'),null);
  const card=f.document.querySelector('.proposal-review-card');assert.match(card.textContent,/目标已变化/);
  assert.ok([...card.querySelectorAll('button')].every(button=>button.disabled));
  f.document.querySelector('[data-action=close]').click();assert.deepEqual(f.dismisses,[undefined]);
});
test('remembered left placement falls back to chat in a narrow window and restores when widened',t=>{
  const f=fixture(t,{getPreference:()=> 'left'});f.ui.setNarrow(true);f.ui.show(proposal());
  assert.equal(f.document.querySelector('#left .proposal-review-card'),null);assert.match(f.document.querySelector('#chat').textContent,/窗口较窄/);
  f.ui.setNarrow(false);assert.ok(f.document.querySelector('#left .proposal-review-card'));
  f.ui.show(null);assert.equal(f.document.querySelectorAll('.proposal-review-card').length,0);assert.equal(f.placements.at(-1).placement,null);
});
test('rebound proposal keeps the original placement without asking again and reset affects future proposals',t=>{
  let preference='ask';const f=fixture(t,{getPreference:()=>preference,setPreference:value=>{preference=value;}});f.ui.show(proposal());f.click('左侧显示');
  const next=proposal();next.items[0].status='accepted';next.actualLocations=2;f.ui.show(next);
  assert.ok(f.document.querySelector('#left .proposal-review-card'));assert.match(f.document.querySelector('#left').textContent,/已采纳/);
  f.ui.resetPreference();assert.equal(preference,'ask');f.ui.show(proposal(3,'next'));assert.ok(f.document.querySelector('input[type=checkbox]'));
});
test('untrusted proposal text is rendered literally and failing callbacks leave a useful status',async t=>{
  const f=fixture(t,{onAccept:()=>{throw new Error('目标已过期');}}),value=proposal(1);value.items[0].after='<img src=x onerror=alert(1)>';f.ui.show(value);
  assert.equal(f.document.querySelector('img'),null);f.document.querySelector('[data-action=accept]').click();
  assert.match(f.document.querySelector('[role=status]').textContent,/目标已过期/);
});
test('groups are ready on first display without an analyze control and their arrival is not reset by rerender',t=>{const f=fixture(t,{getPreference:()=> 'left'}),p=proposal();p.items.forEach(item=>item.changeTypes=['color']);let now=0;Object.defineProperty(f.document.defaultView.performance,'now',{value:()=>now});f.ui.show(p);assert.equal(f.document.querySelector('[data-action=analyze-groups]'),null);let group=f.document.querySelector('[data-action=accept-group]');assert.match(group.textContent,/文字颜色修改（3）/);assert.equal(group.classList.contains('is-new'),true);now=200;f.ui.show({...p});group=f.document.querySelector('[data-action=accept-group]');assert.equal(group.classList.contains('is-new'),true);assert.equal(group.style.animationDelay,'-200ms');now=800;f.ui.show({...p});assert.equal(f.document.querySelector('[data-action=accept-group]').classList.contains('is-new'),false);});
