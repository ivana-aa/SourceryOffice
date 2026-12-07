import { captureParagraph, applyParagraphFormat, validateFormat } from './format-adapter.js';
import { captureEditingScope, findMatches, prepareTextReplacement, applyTextReplacement } from './basic-editing.js';
import { isProtected } from './protection-guard.js';
import { captureDocumentItems, prepareDocumentEditPlan, applyDocumentEditPlan, rebindDocumentEditPlanSelection, dismissDocumentEditPlanItem } from './document-edit-plan.js';

const plain=value=>value&&Object.getPrototypeOf(value)===Object.prototype;
const sameIdentity=(a,b)=>a?.documentId===b?.documentId&&a?.revision===b?.revision&&a?.epoch===b?.epoch;
function stateOf(editor){if(!editor?.state?.doc||editor.isDestroyed)throw new Error('文档内核尚未准备好');return editor.state;}
function writable(editor){
  if(editor.view?.composing||editor.presentationEditor?.isComposing)throw new Error('请先完成当前输入');
  if(isProtected(editor))throw new Error('文档存在编辑或格式保护，已拒绝修改');
  if(editor.options?.editable===false||editor.options?.documentMode==='viewing')throw new Error('当前文档只读');
}
function blocksOf(editor){
  const result=[];
  stateOf(editor).doc.forEach((node,pos,index)=>result.push({id:`block-${index}`,index,pos,node}));
  return result;
}
const FIELD_MARKER='SourceryOffice:fillable-fields:v1';
const textAttribute=value=>typeof value==='string'?value.slice(0,80):null;
function numberAttribute(value){
  const result=typeof value==='number'?value:typeof value==='string'&&/^\d+(?:\.\d+)?$/.test(value)?Number(value):NaN;
  return Number.isFinite(result)?result:null;
}
/** Read the committed native model, never the model's earlier intent/preview.
 * Only our explicitly marked tables expose this bounded structural summary. */
function describeFieldLayout(table){
  if(table.type.name!=='table'||table.attrs.tableProperties?.description!==FIELD_MARKER)return null;
  const rawGrid=table.attrs.grid,gridTwips=Array.isArray(rawGrid)?rawGrid.slice(0,8).map(column=>numberAttribute(column?.col)):[];
  const result={fixed:table.attrs.tableLayout==='fixed'&&table.attrs.tableProperties?.tableLayout==='fixed',
    gridTwips,rows:[],truncated:table.childCount>16||Array.isArray(rawGrid)&&rawGrid.length>8};
  const unsupported=reason=>({...result,rows:[],supported:false,reason});
  if(!Array.isArray(rawGrid)||!rawGrid.length||rawGrid.length>8||rawGrid.length%2||
    gridTwips.some(width=>width===null||width<=0)||gridTwips.reduce((sum,width)=>sum+width,0)>1000000)return unsupported('missing-or-invalid-grid');
  const offsets=[0];for(const width of gridTwips)offsets.push(offsets.at(-1)+width);
  let textRemaining=1800;
  function cellText(cell,name,field){
    const source=cell.textBetween(0,cell.content.size,'\n',node=>node.type.name==='tab'?'\t':'\uFFFC');
    field[name]=source.slice(0,textRemaining);textRemaining-=field[name].length;
    if(field[name].length<source.length){field[`${name}Truncated`]=true;result.truncated=true;}
  }
  for(let r=0;r<Math.min(table.childCount,16);r++){
    const row=table.child(r);
    if(row.type.name!=='tableRow'||row.childCount!==rawGrid.length)return unsupported('inconsistent-field-row');
    for(let c=0;c<row.childCount;c++){
      const cell=row.child(c);let complex=false;
      if(cell.type.name!=='tableCell'||(cell.attrs.colspan??1)!==1||(cell.attrs.rowspan??1)!==1)return unsupported('merged-or-invalid-cell');
      cell.descendants(node=>{if(!['paragraph','run','text','tab'].includes(node.type.name))complex=true;});
      if(complex)return unsupported('complex-field-cell');
    }
    const fields=[];
    for(let c=0;c<row.childCount;c+=2){
      const label=row.child(c),value=row.child(c+1),alignments=[];
      label.forEach(paragraph=>alignments.push(textAttribute(paragraph.attrs.paragraphProperties?.justification)));
      const border=value.attrs.tableCellProperties?.borders?.bottom;
      const field={label:'',value:'',startTwips:offsets[c+1],endTwips:offsets[c+2],
        labelAlignment:alignments.length&&alignments.every(item=>item===alignments[0])?alignments[0]:null,
        bottomBorder:border&&typeof border==='object'?{val:textAttribute(border.val),size:numberAttribute(border.size),color:textAttribute(border.color)}:null};
      cellText(label,'label',field);cellText(value,'value',field);fields.push(field);
    }
    result.rows.push({fields});
  }
  return result;
}
function describe(block){
  const result={id:block.id,index:block.index,type:block.node.type.name,text:block.node.textContent.slice(0,1800),truncated:block.node.textContent.length>1800};
  const fieldLayout=describeFieldLayout(block.node);if(fieldLayout)result.fieldLayout=fieldLayout;
  return result;
}
export function captureAgentContext(editor,identity={}){
  const state=stateOf(editor),blocks=blocksOf(editor),at=blocks.findIndex(block=>state.selection.from>=block.pos&&state.selection.from<=block.pos+block.node.nodeSize);
  let paragraph=null;try{paragraph=captureParagraph(editor)?.payload??null;}catch{/* A non-text selection has no current paragraph format. */}
  const from=Math.max(0,at-3),to=Math.min(blocks.length,Math.max(0,at)+7);
  return{...identity,selection:{from:state.selection.from,to:state.selection.to,type:state.selection.toJSON().type,text:state.doc.textBetween(state.selection.from,state.selection.to,'\n').slice(0,4000)},
    totalBlocks:blocks.length,nearby:blocks.slice(from,to).map(describe),paragraph};
}

/** Model calls can read or prepare. Only the returned accept() closure is wired
 * to trusted UI; there is deliberately no model-callable commit function. */
export function createDocumentTools({getEditor,getIdentity,isBusy=()=>false,fields,review,actions,onProposal=()=>{}}){
  let pending=null,navigating=false,highlighted=[],highlightTimer=null,highlightWindow=null;
  function clearHighlight(){if(highlightTimer!==null)highlightWindow?.clearTimeout(highlightTimer);for(const node of highlighted)node.classList.remove('so-proposal-target');highlighted=[];highlightTimer=null;highlightWindow=null;}
  function highlight(editor,item){
    clearHighlight();const root=editor.presentationEditor?.element??editor.view?.dom;if(!root?.querySelectorAll)return;
    for(const node of root.querySelectorAll('[data-pm-start]')){
      const from=Number(node.dataset.pmStart),to=node.hasAttribute('data-pm-end')?Number(node.dataset.pmEnd):from+1;
      if(Number.isFinite(from)&&Number.isFinite(to)&&from<item.to&&to>item.from){node.classList.add('so-proposal-target');highlighted.push(node);}
    }
    highlightWindow=root.ownerDocument?.defaultView;if(highlightWindow)highlightTimer=highlightWindow.setTimeout(clearHighlight,1100);
  }
  function current(){if(isBusy())throw new Error('当前文档正忙');return{editor:getEditor(),identity:getIdentity()};}
  function publish(value){pending=value;if(!value)clearHighlight();onProposal(value?{id:value.id,kind:value.kind,summary:value.summary,before:value.before,after:value.after,
    ...value.identity,items:value.items,groups:value.reviewGroups??[],actualLocations:value.items.filter(item=>item.status==='pending').length,stats:value.stats,directEligible:value.kind!=='action'||value.directEligible===true}:null);}
  function proposal(kind,details){
    const{editor,identity}=current();if(!(kind==='action'&&details.allowProtected===true))writable(editor);
    const state=stateOf(editor);
    const items=details.prepared?.items??details.items??[{id:'item-1',kind,label:'当前修改',before:details.before??'',after:details.after??'',status:'pending',
      from:details.prepared?.result?.matches?.[0]?.from??details.snapshot?.from??state.selection.from,
      to:details.prepared?.result?.matches?.[0]?.to??details.snapshot?.to??state.selection.to}];
    const value={id:crypto.randomUUID(),kind,editor,identity:{...identity},doc:state.doc,selection:state.selection,originalSelection:state.selection,...details,items:items.map(item=>({...item}))};publish(items.length?value:null);
    return{proposalId:value.id,kind,summary:value.summary,...(kind==='document'?{stats:value.stats}:{before:value.before,after:value.after}),
      actualLocations:items.length,requiresUserAcceptance:items.length>0};
  }
  function publishAction(details){
    if(!plain(details)||typeof details.apply!=='function'||typeof details.summary!=='string')throw new Error('原生操作预览无效');
    publish(null);return proposal('action',details);
  }
  function assertCurrent(value){
    const{editor,identity}=current();
    if(!value||value!==pending||editor!==value.editor||editor?.state.doc!==value.doc||editor.state.selection!==value.selection||!sameIdentity(identity,value.identity))throw new Error('修改预览已过期，请重新生成');
    if(!(value.kind==='action'&&value.allowProtected===true))writable(editor);return editor;
  }
  function rebindSelection(){
    if(!pending)return false;const value=pending,{editor,identity}=current();
    if(editor!==value.editor||editor.state.doc!==value.doc||!sameIdentity(identity,value.identity)){publish(null);return false;}
    value.selection=editor.state.selection;
    if(value.kind==='document'&&value.prepared)rebindDocumentEditPlanSelection(editor,value.prepared);
    else if(value.kind==='text')value.prepared=prepareTextReplacement(editor,findMatches(editor,value.before,captureEditingScope(editor),{overlapping:true}),value.after);
    else if(value.kind==='action')value.rebindSelection?.();
    return true;
  }
  return{
    context:()=>{const{editor,identity}=current();return captureAgentContext(editor,identity);},
    async call(name,args={}){
      // A replacement preview attempt supersedes the previous candidate even
      // when its validation fails. Read-only tools may keep a valid preview.
      if(['so_preview_document','so_preview_text','so_preview_format','so_preview_fields'].includes(name))publish(null);
      if(!plain(args))throw new Error('工具参数必须为对象');
      const{editor,identity}=current();stateOf(editor);
      if(name==='so_read_review'){
        if(Object.keys(args).some(key=>!['start','count'].includes(key)))throw new Error('建议读取参数无效');const start=args.start??0,count=args.count??20;if(!Number.isInteger(start)||start<0||!Number.isInteger(count)||count<1||count>30)throw new Error('建议读取范围无效');if(!pending)return{proposalId:null,total:0,items:[],nextStart:null};assertCurrent(pending);const items=pending.items.filter(item=>item.status==='pending'),slice=items.slice(start,start+count);pending.reviewReadIds??=new Set();for(const item of slice)pending.reviewReadIds.add(item.id);return{proposalId:pending.id,total:items.length,items:slice.map(({id,kind,label,after})=>({id,kind,label,changes:String(after??'').slice(0,4000),changesTruncated:String(after??'').length>4000})),nextStart:start+count<items.length?start+count:null,groups:pending.reviewGroups??[]};
      }
      if(name==='so_group_review'){
        if(Object.keys(args).some(key=>!['proposalId','groups'].includes(key))||!pending||args.proposalId!==pending.id)throw new Error('建议分组依据已过期');assertCurrent(pending);if(pending.items.some(item=>item.status==='pending'&&!pending.reviewReadIds?.has(item.id)))throw new Error('请先分段读完全部待采纳建议');if(!Array.isArray(args.groups)||args.groups.length>20)throw new Error('建议分组无效');const groups=args.groups.map((group,index)=>{if(!plain(group)||Object.keys(group).some(key=>!['label','itemIds'].includes(key))||typeof group.label!=='string'||!group.label.trim()||group.label.length>40||/[\x00-\x1f\x7f]/.test(group.label)||!Array.isArray(group.itemIds)||group.itemIds.length<2||group.itemIds.length>1000||new Set(group.itemIds).size!==group.itemIds.length||group.itemIds.some(id=>!pending.items.some(item=>item.id===id&&item.status==='pending')))throw new Error('建议分组项目无效或过期');return{id:`group-${index+1}`,label:group.label.trim(),itemIds:[...group.itemIds]};});pending.reviewGroups=groups;publish(pending);return{ok:true,groups,applied:false,requiresUserAcceptance:true};
      }
      const actionTools=typeof actions==='function'?actions():actions;
      if(name==='so_list_actions'){
        if(!actionTools?.list)throw new Error('功能目录尚未连接');return actionTools.list(args);
      }
      if(name==='so_action'){
        if(!actionTools?.execute)throw new Error('原生功能尚未连接');
        const result=await actionTools.execute(args);
        return typeof result?.apply==='function'?publishAction(result):result;
      }
      if(name==='so_audit_document'){
        if(Object.keys(args).some(key=>!['profileJson','maxIssues'].includes(key))||args.profileJson!==undefined&&(typeof args.profileJson!=='string'||args.profileJson.length>10000)||args.maxIssues!==undefined&&(!Number.isInteger(args.maxIssues)||args.maxIssues<1||args.maxIssues>80))throw new Error('审计参数无效');
        if(!review?.audit)throw new Error('文档审计工具尚未连接');return review.audit(args);
      }
      if(name==='so_render_pages'){
        if(Object.keys(args).some(key=>!['start','count'].includes(key)))throw new Error('页面参数无效');if(!review?.render)throw new Error('页面渲染工具尚未连接');return review.render(args);
      }
      if(name==='so_read_document'){
        const keys=Object.keys(args);if(keys.some(key=>!['view','start','count','find','offset','limit'].includes(key)))throw new Error('读取参数无效');
        if(args.view!==undefined&&!['blocks','paragraphs','tables'].includes(args.view))throw new Error('读取视图无效');
        if(args.view==='paragraphs'||args.view==='tables'){
          const {view,...options}=args;
          return{...identity,...captureDocumentItems(editor,{kind:view,...options})};
        }
        if(args.offset!==undefined||args.limit!==undefined)throw new Error('文字续读需要段落或表格视图');
        const start=args.start??0,count=args.count??20;
        if(!Number.isInteger(start)||start<0||!Number.isInteger(count)||count<1||count>30||(args.find!==undefined&&(typeof args.find!=='string'||args.find.length>1000)))throw new Error('读取范围无效');
        const blocks=blocksOf(editor),filtered=args.find?blocks.filter(block=>block.node.textContent.includes(args.find)):blocks;
        let fieldRegion=null;if(fields)try{fieldRegion=fields.captureFieldRegion(editor).payload;}catch{/* This region is not an eligible field block. */}
        return{...identity,totalBlocks:blocks.length,totalPages:editor.presentationEditor?.getLayoutSnapshot?.().layout?.pages?.length??null,blocks:filtered.slice(start,start+count).map(describe),fieldRegion};
      }
      writable(editor);
      if(name==='so_preview_document'){
        const prepared=prepareDocumentEditPlan(editor,args);
        return proposal('document',{prepared,summary:prepared.summary,before:prepared.before,after:prepared.after,stats:prepared.stats});
      }
      if(name==='so_preview_text'){
        if(Object.keys(args).some(key=>!['search','replacement'].includes(key))||typeof args.search!=='string'||!args.search||args.search.length>10000)throw new Error('定位原文为空或过长');
        if(typeof args.replacement!=='string'||args.replacement.length>12000||args.search===args.replacement)throw new Error('替换文字无效或无需修改');
        const matches=findMatches(editor,args.search,captureEditingScope(editor),{overlapping:true});
        if(matches.matches.length!==1)throw new Error('原文必须唯一匹配，请扩大定位范围');
        const prepared=prepareTextReplacement(editor,matches,args.replacement);
        return proposal('text',{prepared,before:args.search,after:args.replacement,summary:'替换唯一匹配的文字，保留其他内容'});
      }
      if(name==='so_preview_format'){
        if(Object.keys(args).some(key=>key!=='format'))throw new Error('格式参数无效');
        const snapshot=captureParagraph(editor);if(!snapshot)throw new Error('请把光标放入要修改的正文段落');
        const format=validateFormat(args.format);
        if(Object.entries(format).every(([key,value])=>snapshot.payload.format[key]===value))return{changed:false,actualLocations:0,requiresUserAcceptance:false,summary:'格式已经符合要求，无需修改'};
        return proposal('format',{snapshot,format,before:JSON.stringify(snapshot.payload.format),after:JSON.stringify(format),summary:'调整当前段落格式，正文不变'});
      }
      if(name==='so_preview_fields'){
        if(!fields)throw new Error('字段布局工具尚未就绪');
        const snapshot=fields.captureFieldRegion(editor),plan=fields.fieldLayoutPlanFromIntent(snapshot,args);
        const prepared=fields.prepareFieldLayout(editor,snapshot,plan);
        if(fields.prepareFieldLayoutReview){
          const documentPlan=fields.prepareFieldLayoutReview(editor,snapshot,plan);
          return proposal('document',{prepared:documentPlan,summary:documentPlan.summary,before:documentPlan.before,after:documentPlan.after,stats:documentPlan.stats});
        }
        return proposal('fields',{snapshot,plan,before:snapshot.payload.paragraphs?.map(item=>item.text).join('\n')??JSON.stringify(snapshot.payload),after:JSON.stringify(args),summary:prepared.summary??'整理选中填写区域，补齐稳定长度的横线并保留填写内容'});
      }
      throw new Error('未开放此文档工具');
    },
    publishAction,
    canDirectAccept(id){return pending?.id===id&&(pending.kind!=='action'||pending.directEligible===true);},
    acceptDirect(id){if(!this.canDirectAccept(id))throw new Error('此操作仍需要单独确认');return this.accept(id);},
    accept(id,itemId){
      const value=pending;if(value?.id!==id)throw new Error('修改预览已过期');
      const editor=assertCurrent(value);let changed;
      if(['format','fields'].includes(value.kind)&&value.originalSelection&&!editor.state.selection.eq(value.originalSelection)){
        navigating=true;try{editor.dispatch(editor.state.tr.setSelection(value.originalSelection).setMeta('addToHistory',false));}finally{navigating=false;}
      }
      const ids=itemId===undefined?null:Array.isArray(itemId)?itemId:[itemId];if(ids&&(!ids.length||ids.some(id=>!value.items.some(item=>item.id===id&&item.status==='pending'))))throw new Error('修改项目已过期');
      // Invalidate the proposal before dispatch so synchronous native updates
      // can never make this approval reusable by another action.
      if(value.kind==='document')pending=null;else publish(null);
      if(value.kind==='text'){
        changed=applyTextReplacement(editor,value.prepared);
      }
      else if(value.kind==='document'){
        let receipt;try{receipt=applyDocumentEditPlan(editor,value.prepared,itemId);}catch(error){publish(null);throw error;}changed=receipt.changed;
        const statuses=new Map([...(receipt.stale??[]).map(item=>[item.id,item]),...value.items.filter(item=>item.status==='pending'&&(ids===null||ids.includes(item.id))).map(item=>[item.id,{status:'accepted'}])]);
        const items=value.items.map(item=>({...item,...statuses.get(item.id),...receipt.remaining?.items.find(next=>next.id===item.id)}));
        if(receipt.remaining||receipt.stale?.length)publish({...value,prepared:receipt.remaining,stats:receipt.remaining?.stats??receipt.stats,items,doc:editor.state.doc,selection:editor.state.selection,identity:{...getIdentity()}});
        else publish(null);
        return{ok:true,changed:Boolean(changed),kind:value.kind,summary:value.summary,stats:receipt.stats,actualLocations:changed?receipt.stats.actualLocations:0,
          remainingCount:receipt.remaining?.actualLocations??0,items,context:captureAgentContext(editor,getIdentity())};
      }
      else if(value.kind==='format')changed=applyParagraphFormat(editor,value.snapshot,value.format);
      else if(value.kind==='fields')changed=fields.applyFieldLayout(editor,value.snapshot,value.plan);
      else if(value.kind==='action'){
        const before=editor.state.doc,result=value.apply(itemId);
        function finish(receipt){
          const documentChanged=!editor.state.doc.eq(before),changed=documentChanged||receipt?.metadataChanged===true;
          if(receipt?.ok===false)throw new Error(receipt.error??'原生操作未完成');
          const sameDocument=getEditor()===editor&&getIdentity().documentId===value.identity.documentId;
          return{...receipt,ok:true,changed,documentChanged,kind:'action',summary:value.summary,
            actualLocations:changed?(receipt?.actualLocations??value.items.filter(item=>item.status==='pending').length):0,remainingCount:0,
            ...(sameDocument?{context:captureAgentContext(editor,getIdentity())}:{documentId:value.identity.documentId,sourceChanged:true})};
        }
        return result?.then?Promise.resolve(result).then(finish):finish(result);
      }
      const after=captureAgentContext(editor,getIdentity());
      return{ok:true,changed:Boolean(changed),kind:value.kind,summary:value.summary,actualLocations:changed?value.items.filter(item=>item.status==='pending').length:0,remainingCount:0,...(value.stats?{stats:value.stats}:{}),context:after};
    },
    dismiss(id,itemId){
      const value=pending;if(value?.id!==id)throw new Error('修改预览已过期');
      if(itemId===undefined){publish(null);return{ok:true,remainingCount:0};}
      const editor=assertCurrent(value),item=value.items.find(item=>item.id===itemId&&item.status==='pending');
      if(!item)throw new Error('修改项目已过期');
      if(value.kind!=='document'){publish(null);return{ok:true,remainingCount:0};}
      const prepared=dismissDocumentEditPlanItem(editor,value.prepared,itemId);
      item.status='dismissed';
      publish(prepared?{...value,prepared,stats:prepared.stats}:null);
      return{ok:true,remainingCount:prepared?.actualLocations??0};
    },
    isNavigating:()=>navigating,
    rebindSelection,
    navigate(callback){
      const editor=getEditor(),doc=editor?.state.doc;navigating=true;
      try{const result=callback();if(editor!==getEditor()||editor.state.doc!==doc)throw new Error('定位期间文档已变化');
        rebindSelection();return result;
      }finally{navigating=false;}
    },
    locate(id,itemId){
      const value=pending;if(value?.id!==id)throw new Error('修改预览已过期');
      const editor=assertCurrent(value),item=value.items.find(item=>item.id===itemId&&item.status==='pending');
      if(!item)throw new Error('修改项目已过期或无法定位');
      let target=value.kind==='format'?value.snapshot.selection:item.from;
      if(!['format','text'].includes(value.kind)){
        let inline=null;editor.state.doc.nodesBetween(item.from,item.to,(node,pos)=>{if(inline!==null)return false;if(node.isText||node.isInline&&node.isAtom){inline=pos;return false;}});
        target=inline??Math.min(item.to,item.from+1);
      }
      navigating=true;
      try{
        if(value.kind==='fields')editor.commands.scrollIntoView?.();
        else if(value.kind==='action'&&typeof value.locate==='function')value.locate(itemId);
        else{
          const from=target,
            to=value.kind==='format'?from:value.kind==='text'?item.to:Math.max(from,item.to-1);
          editor.commands.setTextSelection({from,to});editor.commands.scrollIntoView?.();
        }
        value.selection=editor.state.selection;
        if(value.kind==='document')rebindDocumentEditPlanSelection(editor,value.prepared);
        else if(value.kind==='text')value.prepared=prepareTextReplacement(editor,findMatches(editor,value.before,captureEditingScope(editor),{overlapping:true}),value.after);
        else if(value.kind==='format')value.snapshot=captureParagraph(editor);
        const presentation=editor.presentationEditor;
        const result={ok:true,from:item.from,to:item.to},selection=editor.state.selection;
        const valid=()=>pending===value&&getEditor()===editor&&editor.state.doc===value.doc&&editor.state.selection===selection;
        const options={block:'center',behavior:'auto',ifNeeded:false,suppressSelectionSyncScroll:true,shouldContinue:valid};
        if(typeof presentation?.scrollToPositionAsync==='function')return Promise.resolve(presentation.scrollToPositionAsync(target,options)).then(scrolled=>{if(valid())highlight(editor,item);return{...result,scrolled:Boolean(scrolled)};});
        presentation?.scrollToPosition?.(target,options);highlight(editor,item);return result;
      }finally{navigating=false;}
    },
    invalidate(){publish(null);},
  };
}
