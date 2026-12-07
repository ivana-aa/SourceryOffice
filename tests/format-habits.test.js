import test from 'node:test';
import assert from 'node:assert/strict';
const api=await import('../src/format-habits.js').catch(()=>({}));
const storage=()=>{const values=new Map();return{getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value)};};
test('format habits record accepted actions without retaining document text or field values',()=>{
  const disk=storage(),store=api.createFormatHabits(disk);
  store.remember({source:'accepted',styleId:'Normal',format:{fontSize:12,alignment:'justify'}});
  store.remember({source:'accepted',styleId:'Normal',format:{fontSize:12,alignment:'justify'}});
  store.remember({source:'accepted',styleId:'Normal',format:{kind:'fields',intent:{version:1,rows:[{fields:[{label:'学号：',value:'PRIVATE_20260001',startTwips:1200,endTwips:3600,labelAlignment:'distribute'}]}]}}});
  const profile=api.createFormatHabits(disk).profile('Normal');
  assert.equal(profile.length,2);assert.equal(profile[0].uses,2);
  assert.equal(JSON.stringify(profile).includes('PRIVATE_20260001'),false);
  assert.equal(profile[1].format.rows[0].fields[0].label,'学号：');
});
test('only actual manual or accepted formatting becomes bounded advisory context',()=>{
  const store=api.createFormatHabits(storage());
  assert.throws(()=>store.remember({source:'model',format:{fontSize:12}}),/来源/);
  for(let i=0;i<90;i++)store.remember({source:'manual',styleId:'S'+i,format:{fontSize:12+(i%8)}});
  assert.ok(store.profile('S89').length<=8);assert.equal(store.profile('S89')[0].styleId,'S89');
  store.clear();assert.deepEqual(store.profile(),[]);
});
