import test from 'node:test';
import assert from 'node:assert/strict';
import {Editor,getStarterExtensions} from 'superdoc/super-editor';
import {TextSelection} from '@tiptap/pm/state';
import {undoDepth} from '@tiptap/pm/history';
import {createDocumentTools,captureAgentContext} from '../src/agent-document-tools.js';
import * as fieldLayout from '../src/field-layout.js';
import {JSDOM} from 'jsdom';
function fixture(){
  const e=new Editor({isHeadless:true,extensions:getStarterExtensions(),loadFromSchema:true,telemetry:{enabled:false},content:{type:'doc',content:['原始正文 TOKEN','KEEP'].map(text=>({type:'paragraph',content:[{type:'run',content:[{type:'text',text}]}]}))}});
  e.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc,3)));let identity={documentId:'A',revision:1};
  const tools=createDocumentTools({getEditor:()=>e,getIdentity:()=>identity,isBusy:()=>false});
  return{e,tools,setIdentity:value=>{identity=value;}};
}
test('controlled quote navigation preserves the original format target until acceptance',async()=>{const{e,tools}=fixture();try{const first=e.state.doc.firstChild.toJSON(),last=e.state.doc.lastChild.toJSON();const value=await tools.call('so_preview_format',{format:{bold:true}});tools.navigate(()=>e.commands.setTextSelection({from:e.state.doc.firstChild.nodeSize+2,to:e.state.doc.firstChild.nodeSize+2}));tools.accept(value.proposalId);assert.notDeepEqual(e.state.doc.firstChild.toJSON(),first);assert.deepEqual(e.state.doc.lastChild.toJSON(),last);}finally{e.destroy();}});
test('caret-only review rebind retains target and uses native vertical center scrolling',async()=>{const{e,tools}=fixture();let shown,calls=[];const native=createDocumentTools({getEditor:()=>e,getIdentity:()=>({documentId:'A',revision:1}),onProposal:v=>shown=v});try{const p=await native.call('so_preview_text',{search:'TOKEN',replacement:'NEW'});e.commands.setTextSelection({from:e.state.doc.firstChild.nodeSize+2,to:e.state.doc.firstChild.nodeSize+2});assert.equal(native.rebindSelection(),true);e.presentationEditor={scrollToPositionAsync:async(pos,options)=>{calls.push({pos,options});return true;}};await native.locate(p.proposalId,shown.items[0].id);assert.equal(calls[0].options.block,'center');assert.equal(calls[0].options.ifNeeded,false);native.accept(p.proposalId);assert.match(e.state.doc.firstChild.textContent,/NEW/);}finally{e.presentationEditor=null;e.destroy();}});
test('model grouping is read-only and only a human batch acceptance applies selected native units',async()=>{const{e}=fixture();let shown;const tools=createDocumentTools({getEditor:()=>e,getIdentity:()=>({documentId:'A',revision:1}),onProposal:value=>shown=value});try{const paragraphs=await tools.call('so_read_document',{view:'paragraphs',count:2});const preview=await tools.call('so_preview_document',{summary:'分组',groups:[{ids:paragraphs.items.map(p=>p.id),format:{bold:true}}]});const before=e.state.doc;const read=await tools.call('so_read_review',{start:0,count:1});assert.equal(read.proposalId,preview.proposalId);assert.equal(read.nextStart,1);const ids=shown.items.map(item=>item.id);await assert.rejects(tools.call('so_group_review',{proposalId:preview.proposalId,groups:[{label:'文字修改',itemIds:ids}]}),/读完/);await tools.call('so_read_review',{start:1,count:1});await tools.call('so_group_review',{proposalId:preview.proposalId,groups:[{label:'文字修改',itemIds:ids}]});assert.equal(e.state.doc,before);assert.equal(shown.groups[0].label,'文字修改');await assert.rejects(tools.call('so_group_review',{proposalId:'stale',groups:[{label:'伪造',itemIds:ids}]}),/过期/);await assert.rejects(tools.call('so_group_review',{proposalId:preview.proposalId,groups:[{label:'伪造',itemIds:['missing']}]}),/无效|过期/);tools.accept(preview.proposalId,ids);assert.notEqual(e.state.doc,before);assert.equal(e.commands.undo(),true);assert.equal(undoDepth(e.state),0);const clean=doc=>JSON.parse(JSON.stringify(doc.toJSON(),(key,value)=>key==='sdBlockRev'?undefined:value));assert.deepEqual(clean(e.state.doc),clean(before));}finally{e.destroy();}});
test('document locate scrolls to an inline text position rather than a run wrapper boundary',async()=>{
 const{e}=fixture();let shown,scrolled;const tools=createDocumentTools({getEditor:()=>e,getIdentity:()=>({documentId:'A',revision:1}),onProposal:value=>shown=value});try{const read=await tools.call('so_read_document',{view:'paragraphs',count:1});const proposal=await tools.call('so_preview_document',{summary:'定位测试',groups:[{ids:[read.items[0].id],format:{bold:true}}]});e.presentationEditor={scrollToPositionAsync:async pos=>{scrolled=pos;return true;}};await tools.locate(proposal.proposalId,shown.items[0].id);assert.equal(e.state.doc.nodeAt(scrolled)?.isText,true);assert.equal(e.state.selection.from,scrolled);}finally{e.presentationEditor=null;e.destroy();}
});
test('document proposals expose deduplicated locations and partial acceptance publishes rebound revision',async t=>{
  const {e}=fixture();t.after(()=>e.destroy());let latest;const publications=[];
  const tools=createDocumentTools({getEditor:()=>e,getIdentity:()=>({documentId:'A',revision:e.state.doc.textContent.includes('NEW')?2:1}),onProposal:value=>{latest=value;publications.push(value);}});
  const proposal=await tools.call('so_preview_document',{summary:'两处',replacements:[{search:'TOKEN',replacement:'NEW LONGER'},{search:'KEEP',replacement:'保留修改'}]});
  assert.equal(latest.actualLocations,2);assert.equal(latest.items.length,2);
  const [first,last]=latest.items;
  publications.length=0;const receipt=tools.accept(proposal.proposalId,first.id);
  assert.equal(publications.includes(null),false,'a partial commit must not close and reopen the review panel');
  assert.equal(receipt.remainingCount,1);assert.equal(latest.revision,2);
  assert.equal(latest.items.find(item=>item.id===first.id).status,'accepted');
  assert.equal(latest.items.find(item=>item.id===last.id).status,'pending');
  tools.accept(proposal.proposalId,last.id);assert.equal(e.state.doc.textContent,'原始正文 NEW LONGER保留修改');
});
test('controlled proposal navigation preserves preview while subsequent native selection still expires it',async t=>{
  const {e}=fixture();t.after(()=>e.destroy());let latest,navigationObserved=false;
  const tools=createDocumentTools({getEditor:()=>e,getIdentity:()=>({documentId:'A',revision:1}),onProposal:value=>{latest=value;}});
  e.on('selectionUpdate',()=>{if(tools.isNavigating())navigationObserved=true;});
  const proposal=await tools.call('so_preview_document',{summary:'定位',replacements:[{search:'KEEP',replacement:'NEW'}]});
  tools.locate(proposal.proposalId,latest.items[0].id);
  assert.equal(e.state.doc.textBetween(e.state.selection.from,e.state.selection.to),'KEEP');
  assert.equal(navigationObserved,true);assert.equal(tools.isNavigating(),false);
  assert.equal(tools.accept(proposal.proposalId).changed,true);
  const next=await tools.call('so_preview_text',{search:'NEW',replacement:'NEXT'});
  tools.locate(next.proposalId,latest.items[0].id);
  assert.equal(e.state.doc.textBetween(e.state.selection.from,e.state.selection.to),'NEW');
  e.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc,3)));
  assert.throws(()=>tools.accept(next.proposalId),/过期/);
});
test('proposal location briefly highlights rendered model positions and clears on invalidation',async t=>{
  const {e}=fixture();t.after(()=>e.destroy());const dom=new JSDOM('<div id="root"><span data-pm-start="0" data-pm-end="20">正文</span></div>');t.after(()=>dom.window.close());
  const root=dom.window.document.querySelector('#root'),target=root.firstChild;let clear;
  dom.window.setTimeout=fn=>{clear=fn;return 1;};dom.window.clearTimeout=()=>{};e.presentationEditor={element:root};
  let latest;const tools=createDocumentTools({getEditor:()=>e,getIdentity:()=>({documentId:'A',revision:1}),onProposal:value=>{latest=value;}});
  const proposal=await tools.call('so_preview_text',{search:'TOKEN',replacement:'NEW'});
  tools.locate(proposal.proposalId,latest.items[0].id);assert.equal(target.classList.contains('so-proposal-target'),true);
  clear();assert.equal(target.classList.contains('so-proposal-target'),false);
  tools.locate(proposal.proposalId,latest.items[0].id);tools.invalidate();assert.equal(target.classList.contains('so-proposal-target'),false);
});
test('remaining ambiguous targets are visibly stale and cannot execute their original coordinates',async t=>{
  const {e}=fixture();t.after(()=>e.destroy());let latest;
  const tools=createDocumentTools({getEditor:()=>e,getIdentity:()=>({documentId:'A',revision:1}),onProposal:value=>{latest=value;}});
  const proposal=await tools.call('so_preview_document',{summary:'歧义',replacements:[{search:'TOKEN',replacement:'KEEP'},{search:'KEEP',replacement:'OTHER'}]});
  const [first,last]=latest.items;const result=tools.accept(proposal.proposalId,first.id);
  assert.equal(result.remainingCount,0);assert.ok(latest,'an invalidated target needs a visible explanation');
  assert.equal(latest.items.find(item=>item.id===last.id).status,'stale');
  assert.throws(()=>tools.accept(proposal.proposalId,last.id),/过期/);
  tools.dismiss(proposal.proposalId);assert.equal(latest,null);
});
test('ignoring one review item never writes and prevents that item from later acceptance',async t=>{
  const {e}=fixture();t.after(()=>e.destroy());let latest;
  const tools=createDocumentTools({getEditor:()=>e,getIdentity:()=>({documentId:'A',revision:1}),onProposal:value=>{latest=value;}});
  const proposal=await tools.call('so_preview_document',{summary:'两处',replacements:[{search:'TOKEN',replacement:'NEW'},{search:'KEEP',replacement:'OTHER'}]});
  const before=e.state.doc,[first,last]=latest.items;
  tools.dismiss(proposal.proposalId,first.id);assert.equal(e.state.doc,before);
  assert.equal(latest.items[0].status,'dismissed');assert.throws(()=>tools.accept(proposal.proposalId,first.id),/过期|项目/);
  tools.accept(proposal.proposalId,last.id);assert.equal(e.state.doc.textContent,'原始正文 TOKENOTHER');
});
test('native action preparation remains pending until trusted acceptance and checks the actual committed change',t=>{
  const {e}=fixture();t.after(()=>e.destroy());let latest;
  const tools=createDocumentTools({getEditor:()=>e,getIdentity:()=>({documentId:'A',revision:1}),onProposal:value=>{latest=value;}});
  const before=e.state.doc;
  const proposal=tools.publishAction({summary:'原生修改',before:'TOKEN',after:'NEW',apply(){e.dispatch(e.state.tr.insertText('X',3));return{ok:true,changed:true};}});
  assert.equal(e.state.doc,before);assert.equal(latest.kind,'action');
  assert.equal(tools.accept(proposal.proposalId).changed,true);
  const noop=tools.publishAction({summary:'无变化',before:'a',after:'b',apply(){return{ok:true,changed:true};}});
  const receipt=tools.accept(noop.proposalId);assert.equal(receipt.changed,false);assert.equal(receipt.actualLocations,0);
  const metadata=tools.publishAction({summary:'页面参数',before:'旧参数',after:'新参数',apply(){return{ok:true,changed:true,metadataChanged:true,actionId:'page-size',revision:2};}});
  const metadataReceipt=tools.accept(metadata.proposalId);assert.equal(metadataReceipt.changed,true);assert.equal(metadataReceipt.metadataChanged,true);assert.equal(metadataReceipt.actionId,'page-size');assert.equal(metadataReceipt.documentChanged,false);
});
test('trusted async native acceptance waits for the operation and returns its actual receipt',async t=>{
  const {e}=fixture();t.after(()=>e.destroy());
  const tools=createDocumentTools({getEditor:()=>e,getIdentity:()=>({documentId:'A',revision:1})});
  let finish;const proposal=tools.publishAction({summary:'异步插图',before:'无图',after:'图片',apply:()=>new Promise(resolve=>{finish=()=>{e.dispatch(e.state.tr.insertText('IMAGE',3));resolve({ok:true,actionId:'image.insert',imageCount:1});};})});
  const receiptPromise=tools.accept(proposal.proposalId);assert.equal(typeof receiptPromise.then,'function');
  assert.throws(()=>tools.accept(proposal.proposalId),/过期/);finish();
  const receipt=await receiptPromise;assert.equal(receipt.changed,true);assert.equal(receipt.documentChanged,true);assert.equal(receipt.imageCount,1);assert.equal(receipt.actionId,'image.insert');
  const failed=tools.publishAction({summary:'失败',before:'旧',after:'新',apply:async()=>{throw new Error('图片加载失败');}});
  await assert.rejects(tools.accept(failed.proposalId),/图片加载失败/);
});
test('context reads current unsaved content and bounded neighboring blocks',()=>{const{e}=fixture();try{e.dispatch(e.state.tr.insertText('未保存'));const context=captureAgentContext(e,{documentId:'A',revision:9});assert.match(context.nearby[0].text,/未保存/);assert.equal(context.revision,9);assert.equal(context.nearby.length,2);}finally{e.destroy();}});
test('model can read and preview but cannot forge GUI acceptance or directly write',async()=>{const{e,tools}=fixture();try{
  const before=e.state.doc;const read=await tools.call('so_read_document',{});assert.match(read.blocks[0].text,/TOKEN/);
  const p=await tools.call('so_preview_text',{search:'TOKEN',replacement:'REPLACED'});assert.equal(e.state.doc,before);assert.equal(p.requiresUserAcceptance,true);
  await assert.rejects(tools.call('so_apply_edit',{proposalId:p.proposalId}),/未开放/);
  const receipt=tools.accept(p.proposalId);assert.equal(receipt.ok,true);assert.match(e.state.doc.textContent,/REPLACED/);assert.match(e.state.doc.textContent,/KEEP/);
  assert.equal(e.commands.undo(),true);assert.equal(e.state.doc.textContent,before.textContent);
}finally{e.destroy();}});

function fieldFixture(t,texts=['课程名称：自然语言处理____','报告人：张三____  学号：20260001____']){
  const p=text=>({type:'paragraph',content:[{type:'run',content:[{type:'text',text}]}]});
  const e=new Editor({isHeadless:true,extensions:getStarterExtensions(),loadFromSchema:true,telemetry:{enabled:false},
    content:{type:'doc',content:[...texts.map(p),p('保留正文')]}});t.after(()=>e.destroy());
  const end=texts.reduce((sum,_text,index)=>sum+e.state.doc.child(index).nodeSize,0);
  e.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc,1,end-1)));
  const snapshot=fieldLayout.captureFieldRegion(e);
  const fields=[
    [{label:'课程名称：',value:'自然语言处理',startTwips:1600,endTwips:7000,labelAlignment:'distribute'}],
    [{label:'报告人：',value:'张三',startTwips:1200,endTwips:3600,labelAlignment:'distribute'},
      {label:'学号：',value:'20260001',startTwips:4700,endTwips:7200,labelAlignment:'distribute'}],
  ];
  const tools=createDocumentTools({getEditor:()=>e,getIdentity:()=>({documentId:'fields-A',revision:1}),fields:fieldLayout});
  const intent={version:1,rows:snapshot.payload.paragraphs.map((item,index)=>({paragraphId:item.paragraphId,fields:fields[index]??fields[0]}))};
  return{e,tools,intent,p};
}
const nativeFields=e=>{const tables=[];e.state.doc.descendants((node,pos)=>{if(node.type.name==='table'&&node.attrs.tableProperties?.description==='SourceryOffice:fillable-fields:v1')tables.push({node,pos});});return tables;};

test('three field rows are three review locations and partial conversion rebinds unchanged rows',async t=>{
  const {e,intent}=fieldFixture(t,['课程名称：自然语言处理____','报告人：张三____  学号：20260001____','课程名称：自然语言处理____']);let latest;
  const tools=createDocumentTools({getEditor:()=>e,getIdentity:()=>({documentId:'fields',revision:1}),fields:fieldLayout,onProposal:value=>{latest=value;}});
  const proposal=await tools.call('so_preview_fields',intent);
  assert.equal(proposal.actualLocations,3);assert.equal(latest.items.length,3);
  const [first,middle,last]=latest.items;
  tools.locate(proposal.proposalId,middle.id);
  const receipt=tools.accept(proposal.proposalId,middle.id);
  assert.equal(nativeFields(e).length,1);assert.equal(receipt.remainingCount,2);
  tools.accept(proposal.proposalId,first.id);assert.equal(nativeFields(e).length,2);
  tools.accept(proposal.proposalId,last.id);assert.equal(nativeFields(e).length,3);
  assert.equal(undoDepth(e.state),3);assert.equal(e.commands.undo(),true);assert.equal(nativeFields(e).length,2);
});

test('after native field acceptance the read tool and chat context expose actual geometry, alignment and value borders',async t=>{
  const{e,tools,intent}=fieldFixture(t),proposal=await tools.call('so_preview_fields',intent);
  tools.accept(proposal.proposalId);const before=e.state.doc,depth=undoDepth(e.state);
  const read=await tools.call('so_read_document',{}),blocks=read.blocks.filter(item=>item.fieldLayout);
  assert.equal(blocks.length,2);
  assert.equal(blocks[0].fieldLayout.fixed,true);assert.deepEqual(blocks[0].fieldLayout.gridTwips,[1600,5400]);
  assert.deepEqual(blocks[0].fieldLayout.rows[0].fields,[{label:'课程名称：',value:'自然语言处理',startTwips:1600,endTwips:7000,
    labelAlignment:'distribute',bottomBorder:{val:'single',size:6,color:'000000'}}]);
  assert.deepEqual(blocks[1].fieldLayout.gridTwips,[1200,2400,1100,2500]);
  assert.deepEqual(blocks[1].fieldLayout.rows[0].fields.map(item=>[item.label,item.value,item.startTwips,item.endTwips]),
    [['报告人：','张三',1200,3600],['  学号：','20260001',4700,7200]]);
  assert.equal(blocks[1].fieldLayout.rows[0].fields[1].labelAlignment,'distribute');
  assert.equal(blocks[1].fieldLayout.rows[0].fields[1].bottomBorder.val,'single');
  assert.deepEqual(captureAgentContext(e).nearby.filter(item=>item.fieldLayout).map(item=>item.fieldLayout),blocks.map(item=>item.fieldLayout));
  assert.equal(e.state.doc,before);assert.equal(undoDepth(e.state),depth);
});

test('field readback comes from changed native nodes rather than the original model plan and omits ordinary table details',async t=>{
  const{e,tools,intent}=fieldFixture(t,['课程名称：自然语言处理____']);
  tools.accept((await tools.call('so_preview_fields',intent)).proposalId);
  const{node:table,pos}=nativeFields(e)[0],label=table.firstChild.firstChild.firstChild,value=table.firstChild.child(1);
  const valuePos=pos+2+table.firstChild.firstChild.nodeSize;
  e.dispatch(e.state.tr.setNodeMarkup(pos,undefined,{...table.attrs,grid:[{col:2000},{col:3000}],tableLayout:'autofit',
    tableProperties:{...table.attrs.tableProperties,tableLayout:'autofit'}})
    .setNodeMarkup(pos+3,undefined,{...label.attrs,paragraphProperties:{...label.attrs.paragraphProperties,justification:'left'}})
    .setNodeMarkup(valuePos,undefined,{...value.attrs,tableCellProperties:{...value.attrs.tableCellProperties,
      borders:{...value.attrs.tableCellProperties.borders,bottom:{val:'dashed',size:8,color:'123456'}}}}));
  const described=(await tools.call('so_read_document',{})).blocks.find(item=>item.fieldLayout);
  assert.ok(described,'native field geometry must be readable');const layout=described.fieldLayout;
  assert.equal(layout.fixed,false);assert.deepEqual(layout.gridTwips,[2000,3000]);
  assert.deepEqual(layout.rows[0].fields[0],{label:'课程名称：',value:'自然语言处理',startTwips:2000,endTwips:5000,
    labelAlignment:'left',bottomBorder:{val:'dashed',size:8,color:'123456'}});
  const current=e.state.doc.nodeAt(pos);
  e.dispatch(e.state.tr.setNodeMarkup(pos,undefined,{...current.attrs,tableProperties:{...current.attrs.tableProperties,description:null}}));
  assert.equal(Object.hasOwn((await tools.call('so_read_document',{})).blocks.find(item=>item.type==='table'),'fieldLayout'),false);
});

test('marked table readback caps rows, fields and total field text instead of serializing native node JSON',async t=>{
  const{e,tools,intent,p}=fieldFixture(t,['课程名称：自然语言处理____']);tools.accept((await tools.call('so_preview_fields',intent)).proposalId);
  const{node:table,pos}=nativeFields(e)[0],row=table.firstChild,label=row.firstChild,value=row.child(1),schema=e.state.schema;
  const cells=Array.from({length:8},(_,index)=>{const template=index%2?value:label;return template.type.create(template.attrs,schema.nodeFromJSON(p((index%2?'V':'L').repeat(2000))));});
  const many=table.type.create({...table.attrs,grid:Array.from({length:8},()=>({col:800}))},Array.from({length:17},()=>row.type.create(row.attrs,cells)));
  e.dispatch(e.state.tr.replaceWith(pos,pos+table.nodeSize,many));
  const described=(await tools.call('so_read_document',{})).blocks.find(item=>item.fieldLayout);
  assert.ok(described,'bounded native field geometry must be readable');const layout=described.fieldLayout;
  assert.equal(layout.rows.length,16);assert.ok(layout.rows.every(item=>item.fields.length===4));assert.equal(layout.gridTwips.length,8);
  assert.equal(layout.truncated,true);assert.equal(layout.rows.flatMap(item=>item.fields).reduce((sum,item)=>sum+item.label.length+item.value.length,0),1800);
  assert.ok(JSON.stringify(layout).length<20000);assert.ok(!JSON.stringify(layout).includes('paragraphProperties'));
});

test('a marked table with merged cells reports unsupported geometry instead of guessing field positions',async t=>{
  const{e,tools,intent}=fieldFixture(t,['课程名称：自然语言处理____']);tools.accept((await tools.call('so_preview_fields',intent)).proposalId);
  const{node:table,pos}=nativeFields(e)[0],label=table.firstChild.firstChild;
  e.dispatch(e.state.tr.setNodeMarkup(pos+2,undefined,{...label.attrs,colspan:2}));
  const described=(await tools.call('so_read_document',{})).blocks.find(item=>item.fieldLayout);
  assert.ok(described,'unsupported marked geometry must be reported');const layout=described.fieldLayout;
  assert.equal(layout.supported,false);assert.match(layout.reason,/merged|cell/);assert.deepEqual(layout.rows,[]);
});

test('text proposals expire after a selection change even when the document and revision stay the same',async()=>{
  const{e,tools}=fixture();try{
    const before=e.state.doc,p=await tools.call('so_preview_text',{search:'TOKEN',replacement:'NEW'});
    e.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc,e.state.doc.firstChild.nodeSize+2)));
    assert.throws(()=>tools.accept(p.proposalId),/过期|选区/);assert.equal(e.state.doc,before);
  }finally{e.destroy();}
});

test('moving away and back cannot revive a text proposal with the same visible caret position',async()=>{
  const{e,tools}=fixture();try{
    const from=e.state.selection.from,p=await tools.call('so_preview_text',{search:'TOKEN',replacement:'NEW'}),before=e.state.doc;
    e.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc,from+1)));
    e.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc,from)));
    assert.throws(()=>tools.accept(p.proposalId),/过期|选区/);assert.equal(e.state.doc,before);
  }finally{e.destroy();}
});

test('composition blocks proposal creation and acceptance without changing text or history',async()=>{
  const{e,tools}=fixture();try{
    const p=await tools.call('so_preview_text',{search:'TOKEN',replacement:'NEW'}),before=e.state.doc;
    e.presentationEditor={isComposing:true};
    assert.throws(()=>tools.accept(p.proposalId),/输入/);
    await assert.rejects(tools.call('so_preview_format',{format:{bold:true}}),/输入/);
    assert.throws(()=>tools.accept(p.proposalId),/过期/);assert.equal(e.state.doc,before);assert.equal(undoDepth(e.state),0);
  }finally{e.destroy();}
});

test('a text acceptance ends its undo group before immediately following native typing',async()=>{
  const{e,tools}=fixture();try{
    let end;e.state.doc.descendants((node,pos)=>{if(node.isText&&node.text.includes('TOKEN'))end=pos+node.text.length;});
    e.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc,end)));
    const p=await tools.call('so_preview_text',{search:'TOKEN',replacement:'NEW'});tools.accept(p.proposalId);
    const accepted=e.state.doc.textContent;e.commands.insertContent('X');assert.equal(undoDepth(e.state),2);
    assert.equal(e.commands.undo(),true);assert.equal(e.state.doc.textContent,accepted);
    assert.equal(e.commands.undo(),true);assert.equal(e.state.doc.textContent,'原始正文 TOKENKEEP');
  }finally{e.destroy();}
});
test('typing or away-and-back document activation invalidates a proposal',async()=>{const{e,tools,setIdentity}=fixture();try{
  const p=await tools.call('so_preview_text',{search:'TOKEN',replacement:'A'});e.dispatch(e.state.tr.insertText('X'));assert.throws(()=>tools.accept(p.proposalId),/过期/);
  const next=await tools.call('so_preview_text',{search:'TOKEN',replacement:'A'});setIdentity({documentId:'A',revision:1,epoch:2});assert.throws(()=>tools.accept(next.proposalId),/过期/);
}finally{e.destroy();}});
test('duplicate text and protected documents cannot be modified by the agent tools',async()=>{const{e,tools}=fixture();try{
  await assert.rejects(tools.call('so_preview_text',{search:'',replacement:'x'}),/原文/);
  const get=e.doc.protection.get;e.doc.protection.get=()=>({editingRestriction:{enforced:true,formattingRestricted:false},writeProtection:{enabled:false}});
  try{assert.ok((await tools.call('so_read_document',{})).blocks.length);await assert.rejects(tools.call('so_preview_text',{search:'TOKEN',replacement:'x'}),/保护/);}finally{e.doc.protection.get=get;}
}finally{e.destroy();}});
