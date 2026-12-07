const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const {parseDocumentArguments,createExternalOpenQueue}=require('../desktop/external-open.cjs');

test('Explorer arguments are document paths, never flags, URLs or executable strings',()=>{
  const cwd=path.resolve('.local/args-test');
  assert.deepEqual(parseDocumentArguments(['electron.exe','app','--inspect-document-api','--user-data-dir=x.docx','--open-docx','中文 & sample.docx','--open-docx','bad.pdf','other.DOCX'],cwd),[path.resolve(cwd,'中文 & sample.docx'),path.resolve(cwd,'other.DOCX')]);
  assert.deepEqual(parseDocumentArguments(['--open-docx','https://example.test/x.docx','--bad.docx',''],cwd),[]);
  assert.deepEqual(parseDocumentArguments(['x.docx','x.docx'],cwd),[path.resolve(cwd,'x.docx')]);
});

test('private external queue grants each native requested path once and survives failed imports',async()=>{
  const calls=[],queue=createExternalOpenQueue({openPath:async file=>{calls.push(file);if(file.endsWith('bad.docx'))throw new Error('bad zip');return {ticket:file};}});
  queue.add(['a.docx','bad.docx','b.docx']);
  assert.deepEqual(await queue.next(),{ticket:'a.docx'});
  await assert.rejects(queue.next(),/bad zip/);
  assert.deepEqual(await queue.next(),{ticket:'b.docx'});assert.deepEqual(await queue.next(),{canceled:true});
  assert.deepEqual(calls,['a.docx','bad.docx','b.docx']);
});

test('external requests are bounded, serialized and cannot consume a path twice',async()=>{
  let release;const queue=createExternalOpenQueue({openPath:file=>new Promise(resolve=>{release=()=>resolve({ticket:file});})});
  queue.add(Array.from({length:30},(_,i)=>i+'.docx'));assert.equal(queue.size,16);
  const result=queue.next();await assert.rejects(queue.next(),/正在/);release();assert.deepEqual(await result,{ticket:'0.docx'});assert.equal(queue.size,15);
});
