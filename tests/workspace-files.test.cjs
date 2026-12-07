const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {randomUUID}=require('node:crypto');
const {createWorkspaceFiles}=require('../desktop/workspace-files.cjs');
const root=path.resolve(__dirname,'..');
async function fixture(t){
  const dir=path.join(root,'.local/workspace-files',randomUUID());await fs.mkdir(dir,{recursive:true});t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const basic=await fs.readFile(path.join(root,'public/samples/basic.docx')),edited=await fs.readFile(path.join(root,'public/samples/complex.docx'));
  const a=path.join(dir,'a.docx'),b=path.join(dir,'b.docx');await fs.writeFile(a,basic);await fs.writeFile(b,basic);
  const choices={open:a,save:null};const service=createWorkspaceFiles({backupDir:path.join(dir,'backups'),dialogs:{open:async()=>choices.open,save:async()=>choices.save}});
  return {dir,a,b,basic,edited,choices,service,open:async file=>{choices.open=file;return service.activate((await service.chooseOpen()).ticket);}};
}
test('two authorized files retain independent save tokens and disk baselines',async t=>{
  const f=await fixture(t),a=await f.open(f.a),b=await f.open(f.b);
  assert.notEqual(a.token,b.token);await f.service.save({token:a.token,bytes:f.edited});
  assert.deepEqual(await fs.readFile(f.a),f.edited);assert.deepEqual(await fs.readFile(f.b),f.basic);
  assert.equal((await f.service.verify({token:b.token})).unchanged,true);
  await f.service.save({token:b.token,bytes:f.edited});assert.deepEqual(await fs.readFile(f.b),f.edited);
});
test('opening an existing path reuses identity; save-as cannot overwrite another open document',async t=>{
  const f=await fixture(t),a=await f.open(f.a),b=await f.open(f.b),again=await f.open(f.a);
  assert.equal(again.token,a.token);assert.equal(again.existing,true);
  f.choices.save=f.b;await assert.rejects(()=>f.service.save({token:a.token,bytes:f.edited,saveAs:true}),/另一标签/);
  assert.deepEqual(await fs.readFile(f.b),f.basic);assert.equal((await f.service.verify({token:a.token})).unchanged,true);
  await f.service.release({token:b.token});await f.service.save({token:a.token,bytes:f.edited,saveAs:true});assert.deepEqual(await fs.readFile(f.b),f.edited);
  await assert.rejects(()=>f.service.verify({token:b.token}),/失效/);
});
test('unsaved sessions, cancellation and failed open never invalidate existing documents',async t=>{
  const f=await fixture(t),a=await f.open(f.a),blank=await f.service.unsaved('blank.docx');
  f.choices.save=null;assert.equal((await f.service.save({token:blank.token,bytes:f.edited})).canceled,true);
  f.choices.open=null;assert.equal((await f.service.chooseOpen()).canceled,true);
  f.choices.open=f.b;const ticket=await f.service.chooseOpen();await fs.writeFile(f.b,f.edited);
  await assert.rejects(()=>f.service.activate(ticket.ticket),/修改/);assert.equal((await f.service.verify({token:a.token})).unchanged,true);
  f.choices.save=path.join(f.dir,'new.docx');await f.service.save({token:blank.token,bytes:f.edited});
  assert.deepEqual(await fs.readFile(f.choices.save),f.edited);
});

test('native launch path uses the same DOCX validation and ticket activation as the chooser',async t=>{
  const f=await fixture(t),a=await f.open(f.a),selected=await f.service.openPath(f.b);
  assert.deepEqual(Buffer.from(selected.bytes),f.basic);
  const b=await f.service.activate(selected.ticket);assert.notEqual(a.token,b.token);
  await fs.writeFile(f.b,'not a docx');await assert.rejects(f.service.openPath(f.b));
  assert.equal((await f.service.verify({token:a.token})).unchanged,true);
});
