import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFileController } from '../src/file-controller.js';

function fixture() {
  const calls = [];
  let revision = 1;
  const choices = { prompt: 'cancel', cancelSave: false, failSave: false, failVerify: false, failLoad: false, exportWait: null, editDuringWrite: false };
  const host = {
    chooseOpen: async () => ({ ticket: 'open-ticket', name: 'opened.docx', bytes: new Uint8Array([1]) }),
    activate: async () => ({ token: 'opened-token', name: 'opened.docx', path: 'C:/opened.docx' }),
    unsaved: async name => ({ token: 'sample-token', name, path: null }),
    askUnsaved: async () => choices.prompt,
    verify: async request => {
      calls.push(['verify', request.token]);
      if (choices.failVerify) throw new Error('disk changed');
      return { canceled: false, token: request.token, name: 'opened.docx', path: 'C:/opened.docx' };
    },
    save: async request => {
      calls.push(['write', request.token]);
      if (choices.failSave) throw new Error('disk failure');
      if (choices.cancelSave) return { canceled: true };
      if (choices.editDuringWrite) revision++;
      return { canceled: false, token: request.token, name: 'saved.docx', path: 'C:/saved.docx' };
    },
    closeWindow: async () => { calls.push(['closed']); },
  };
  const editor = {
    revision: () => revision,
    isBusy: () => false,
    load: async (source, name, activate) => {
      calls.push(['load', name]);
      if (choices.failLoad) throw new Error('import failed');
      return await activate();
    },
    sample: async (name, activate) => { calls.push(['sample', name]); return await activate(); },
    export: async () => { if (choices.exportWait) await choices.exportWait; return new Uint8Array([2]); },
  };
  const controller = createFileController({ host, editor });
  return { controller, choices, calls, changed() { revision++; controller.changed(); } };
}

test('sample has no disk path; successful native save clears dirty', async () => {
  const f = fixture();
  await f.controller.sample('basic');
  assert.equal(f.controller.status().path, null);
  f.changed();
  assert.equal(f.controller.status().dirty, true);
  await f.controller.save();
  assert.equal(f.controller.status().dirty, false);
  assert.equal(f.controller.status().path, 'C:/saved.docx');
});

test('clean save verifies the disk baseline without re-exporting the document', async () => {
  const f = fixture(); await f.controller.open();
  assert.equal(await f.controller.save(), true);
  assert.deepEqual(f.calls, [['load', 'opened.docx'], ['verify', 'opened-token']]);
});

test('clean save reports an external disk change instead of false success', async () => {
  const f = fixture(); await f.controller.open(); f.choices.failVerify = true;
  await assert.rejects(() => f.controller.save(), /disk changed/);
  assert.equal(f.controller.status().busy, false);
});

test('cancel close retains dirty content and never closes window', async () => {
  const f = fixture();
  await f.controller.sample('basic'); f.changed();
  assert.equal(await f.controller.close(), false);
  assert.equal(f.controller.status().dirty, true);
  assert.deepEqual(f.calls, [['sample', 'basic']]);
});

test('discard close closes without saving; save close writes before closing', async () => {
  for (const choice of ['discard', 'save']) {
    const f = fixture();
    await f.controller.sample('basic'); f.changed(); f.choices.prompt = choice;
    assert.equal(await f.controller.close(), true);
    assert.deepEqual(f.calls.slice(1), choice === 'save' ? [['write', 'sample-token'], ['closed']] : [['closed']]);
  }
});

test('failed save and canceled save-as both retain dirty and current path', async () => {
  const f = fixture(); await f.controller.open(); f.changed();
  f.choices.failSave = true;
  await assert.rejects(() => f.controller.save(), /disk failure/);
  assert.equal(f.controller.status().path, 'C:/opened.docx');
  assert.equal(f.controller.status().dirty, true);
  f.choices.failSave = false; f.choices.cancelSave = true;
  assert.equal(await f.controller.save(true), false);
  assert.equal(f.controller.status().path, 'C:/opened.docx');
  assert.equal(f.controller.status().dirty, true);
});

test('save failure or cancel prevents close and document switch', async () => {
  const f = fixture(); await f.controller.sample('basic'); f.changed();
  f.choices.prompt = 'save'; f.choices.cancelSave = true;
  assert.equal(await f.controller.close(), false);
  assert.equal(await f.controller.open(), false);
  f.choices.failSave = true;
  await assert.rejects(() => f.controller.close(), /disk failure/);
  assert.ok(!f.calls.some(c => c[0] === 'closed' || c[0] === 'load'));
});

test('failed import retains the prior file identity', async () => {
  const f = fixture(); await f.controller.sample('basic');
  f.choices.failLoad = true;
  await assert.rejects(() => f.controller.open(), /import failed/);
  assert.equal(f.controller.status().token, 'sample-token');
  assert.equal(f.controller.status().name, 'basic.docx');
});

test('overlapping native operations are rejected until the export finishes', async () => {
  const f = fixture(); await f.controller.sample('basic');
  let finish;
  f.choices.exportWait = new Promise(resolve => { finish = resolve; });
  const saving = f.controller.save();
  assert.equal(f.controller.status().busy, true);
  await assert.rejects(() => f.controller.open(), /等待|执行/);
  finish(); await saving;
  assert.equal(f.controller.status().busy, false);
});

test('edits occurring during disk write are never marked saved and prevent close', async () => {
  const f = fixture(); await f.controller.sample('basic'); f.changed();
  f.choices.editDuringWrite = true; f.choices.prompt = 'save';
  assert.equal(await f.controller.close(), false);
  assert.equal(f.controller.status().dirty, true);
  assert.ok(!f.calls.some(c => c[0] === 'closed'));
});

test('adopted tab identity is used for saving and requestClose never closes the application',async()=>{
  const f=fixture();f.controller.adopt({token:'tab-token',name:'tab.docx',path:null});f.changed();
  f.choices.prompt='cancel';assert.equal(await f.controller.requestClose(),false);assert.equal(f.controller.status().dirty,true);
  f.choices.prompt='save';assert.equal(await f.controller.requestClose(),true);
  assert.deepEqual(f.calls,[['write','tab-token']]);assert.equal(f.controller.status().dirty,false);
});
