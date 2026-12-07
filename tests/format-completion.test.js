import test from 'node:test';
import assert from 'node:assert/strict';
import { createFormatCompletion } from '../src/format-completion.js';

const standard = { name: '示例', instructions: '正文 12 磅' };
const proposal = { suggestion: { summary: '字号改为 12 磅', format: { fontSize: 12 } } };
function setup(extra = {}) {
  let snapshot = { doc: {}, key: 'p1@5', payload: { text: '正文', format: { fontSize: 11 }, runs: [] } };
  const states = [], requests = [], applications = [];
  const c = createFormatCompletion({ capture: () => snapshot,
    request: async input => { requests.push(input); return proposal; },
    apply: (s, f) => { applications.push({ s, f }); return true; },
    validate: f => { if ('text' in f) throw new Error('禁止改写正文'); return f; },
    onState: state => states.push(state), delayMs: 10, ...extra });
  return { c, states, requests, applications, get snapshot() { return snapshot; }, set snapshot(value) { snapshot = value; } };
}
const tick = () => new Promise(resolve => setTimeout(resolve, 30));

test('does not call model without opt-in and selected standard', async () => {
  const s = setup(); await s.c.refresh({ immediate: true });
  s.c.setContext({ enabled: true, standard: null }); await s.c.refresh({ immediate: true });
  assert.equal(s.requests.length, 0); s.c.dispose();
});
test('model suggestion alone never edits; accept applies once to captured paragraph', async () => {
  const s = setup(); s.c.setContext({ enabled: true, standard }); await s.c.refresh({ immediate: true });
  assert.equal(s.applications.length, 0); assert.equal(s.c.hasSuggestion, true);
  assert.equal(s.c.accept(), true); assert.equal(s.applications.length, 1);
  assert.equal(s.c.accept(), false); assert.equal(s.applications.length, 1); s.c.dispose();
});
test('late response after document edit or caret move is discarded', async () => {
  let complete; const s = setup({ request: () => new Promise(resolve => complete = resolve) });
  s.c.setContext({ enabled: true, standard }); const pending = s.c.refresh({ immediate: true });
  s.snapshot = { ...s.snapshot, doc: {}, key: 'p1@6' };
  complete(proposal); await pending;
  assert.equal(s.c.hasSuggestion, false); assert.equal(s.c.accept(), false); s.c.dispose();
});
test('changing standard or disabling invalidates an in-flight response', async () => {
  let complete; const s = setup({ request: () => new Promise(resolve => complete = resolve) });
  s.c.setContext({ enabled: true, standard }); const pending = s.c.refresh({ immediate: true });
  s.c.setContext({ enabled: false, standard: { ...standard, instructions: '标题16磅' } });
  complete(proposal); await pending; assert.equal(s.c.hasSuggestion, false); s.c.dispose();
});
test('accept rechecks document identity and caret before calling formatter', async () => {
  const s = setup(); s.c.setContext({ enabled: true, standard }); await s.c.refresh({ immediate: true });
  s.snapshot = { ...s.snapshot, doc: {} };
  assert.equal(s.c.accept(), false); assert.equal(s.applications.length, 0); s.c.dispose();
});
test('unsupported context never requests and never steals Tab', async () => {
  const s = setup(); s.snapshot = null; s.c.setContext({ enabled: true, standard });
  await s.c.refresh({ immediate: true }); assert.equal(s.requests.length, 0); assert.equal(s.c.accept(), false); s.c.dispose();
});
test('dismiss prevents repeated requests for the same context', async () => {
  const s = setup(); s.c.setContext({ enabled: true, standard }); await s.c.refresh({ immediate: true });
  s.c.dismiss(); await s.c.refresh({ immediate: true }); assert.equal(s.requests.length, 1); assert.equal(s.c.hasSuggestion, false); s.c.dispose();
});
test('cache rebinds the suggestion to a fresh snapshot; old doc is never reused', async () => {
  const s = setup(); s.c.setContext({ enabled: true, standard }); await s.c.refresh({ immediate: true });
  s.c.invalidate(); s.snapshot = { ...s.snapshot, doc: {} };
  await s.c.refresh({ immediate: true }); assert.equal(s.requests.length, 1);
  s.c.accept(); assert.equal(s.applications[0].s.doc, s.snapshot.doc); s.c.dispose();
});
test('debounces rapid typing to the latest paragraph and validates output', async () => {
  const s = setup(); s.c.setContext({ enabled: true, standard }); s.c.refresh();
  s.snapshot = { ...s.snapshot, doc: {}, key: 'new', payload: { ...s.snapshot.payload, text: '新正文' } }; s.c.refresh();
  await tick(); assert.equal(s.requests.length, 1); assert.equal(s.requests[0].paragraph.text, '新正文'); s.c.dispose();
});
test('malformed model output and request errors remain visible and cannot mutate', async () => {
  const s = setup({ request: async () => ({ suggestion: { summary: 'bad', format: { text: 'overwrite' } } }) });
  s.c.setContext({ enabled: true, standard }); await s.c.refresh({ immediate: true });
  assert.equal(s.states.at(-1).phase, 'error'); assert.equal(s.c.accept(), false); assert.equal(s.applications.length, 0); s.c.dispose();
});
test('manual detection can run without continuous opt-in, but still needs a standard', async () => {
  const s = setup(); s.c.setContext({ enabled: false, standard }); await s.c.refresh({ immediate: true, manual: true });
  assert.equal(s.requests.length, 1); assert.equal(s.c.hasSuggestion, true); s.c.dispose();
});
test('model settings change can clear cache and forces a fresh request', async () => {
  const s = setup(); s.c.setContext({ enabled: true, standard }); await s.c.refresh({ immediate: true });
  s.c.clearCache(); await s.c.refresh({ immediate: true }); assert.equal(s.requests.length, 2); s.c.dispose();
});

test('explicit repeat inspection reports the cached result instead of silently doing nothing',async()=>{
  const s=setup();s.c.setContext({enabled:true,standard});await s.c.refresh({immediate:true});
  s.c.dismiss();await s.c.refresh({immediate:true,manual:true});
  assert.equal(s.c.hasSuggestion,true);assert.equal(s.requests.length,1);s.c.dispose();
});

test('snapshot failures are visible and never become unhandled background rejections',async()=>{
  const s=setup({capture:()=>{throw new Error('上下文不可用');}});s.c.setContext({enabled:true,standard});
  await s.c.refresh({immediate:true});assert.equal(s.states.at(-1).phase,'error');assert.match(s.states.at(-1).message,/上下文/);s.c.dispose();
});

test('a canceled request rejecting after caret movement is discarded without an error notice',async()=>{
 let reject;const s=setup({request:()=>new Promise((_done,fail)=>{reject=fail;})});s.c.setContext({enabled:true,standard});
 const run=s.c.refresh({immediate:true});assert.equal(s.states.at(-1).snapshot,s.snapshot);
 s.snapshot={...s.snapshot,key:'caret-moved'};reject(new Error('格式任务已取消'));await run;
 assert.equal(s.states.at(-1).phase,'idle');assert.ok(!s.states.some(item=>item.phase==='error'));s.c.dispose();
});
