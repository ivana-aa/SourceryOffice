import catalogData from './native-action-catalog.json' with {type:'json'};
import {captureLayout,setParagraphLayout,setTableLayout} from './basic-layout.js';
import {readPageSettings,applyPageSettings} from './basic-page.js';
import {listImages,captureSelectedImage,resizeImage,cropImage,resetImageCrop,setImageInline} from './basic-image.js';
import {createUiControlActions} from './ui-control-actions.js';
import {documentScope,wholeDocumentTarget,prepareWholeParagraphFormat,selectDocumentBody} from './document-scope.js';
import {applyDocumentEditPlan} from './document-edit-plan.js';
import {captureEditingScope,findMatches,prepareReplaceMatches,applyReplaceMatches,prepareMatchedTextFormat,applyMatchedTextFormat} from './basic-editing.js';

const plain=value=>value&&Object.getPrototypeOf(value)===Object.prototype;
function data(value,depth=0){
 if(depth>35)throw new Error('操作参数过深');
 if(value===null||['string','number','boolean'].includes(typeof value))return;
 if(Array.isArray(value)){if(value.length>1000)throw new Error('操作参数过多');for(const item of value)data(item,depth+1);return;}
 if(!plain(value)||Object.keys(value).some(key=>['__proto__','constructor','prototype'].includes(key)))throw new Error('操作参数无效');
 for(const item of Object.values(value))data(item,depth+1);
}
function inputOf(value){if(typeof value!=='string'||value.length>50000)throw new Error('操作参数需要不超过50000字符的JSON');const input=JSON.parse(value);if(!plain(input))throw new Error('操作参数需要JSON对象');data(input);return input;}
function failed(result){return result?.success===false||result?.ok===false||result?.error||result?.failure;}
function identitySame(a,b){return a?.documentId===b?.documentId&&a?.revision===b?.revision;}
function wholeChangeDescription(input){
 const scope=input.coverage,labels={highlight:'文字高亮',color:'文字颜色',bold:'粗体',italic:'斜体',underline:'下划线',fontFamily:'字体',rFonts:'分语言字体',fontSize:'字号',alignment:'段落对齐',lineSpacing:'行距（倍）',spaceBefore:'段前（磅）',spaceAfter:'段后（磅）',firstLineChars:'首行缩进（字）',cjkFont:'中文字体',latinFont:'西文字体'},values={left:'左对齐',center:'居中',right:'右对齐',justify:'两端对齐','#FFFF00':'黄色'},patch=input.inline??input.format;
 const lines=[`范围：正文 ${scope.paragraphs} 段，含 ${scope.tables} 个各层级表格内文字`];
 if(patch)for(const[key,value]of Object.entries(patch)){const text=key==='fontSize'?`${input.inline?Number(value)/2:value} 磅`:value===true?'开启':value===false?'关闭':value===null?'清除':values[value]??(typeof value==='object'?JSON.stringify(value):String(value));lines.push(`${labels[key]??key}：${text}`);}
 if(Object.hasOwn(input,'search'))lines.push(`全部替换 ${input.count} 处：${input.search} → ${input.replacement||'（删除）'}`);
 lines.push('不含页眉页脚、脚注尾注、图片内文字');return lines.join('\n');
}

/** The pinned native API validates inputs and uses the same underlying commands
 * as the editor UI. No model-selected JavaScript, filesystem path or shell. */
export function createActionRegistry({getEditor,getIdentity,isBusy=()=>false,getUi=()=>null,onAppCommand,onMetadataChanged=()=>{},document}={}){
 const registered=new Map();
 const controls=document?createUiControlActions({document}):null;
 function register(id,definition){if(registered.has(id))throw new Error('重复操作ID');registered.set(id,definition);}
 const current=()=>{if(isBusy())throw new Error('当前文档正忙');const editor=getEditor();if(!editor?.state?.doc||editor.isDestroyed)throw new Error('当前文档尚未就绪');return editor;};
 function descriptor(id,entry,capabilities){const editor=getEditor();let capability;try{capability=(capabilities??editor?.doc?.capabilities.get().operations)[id];}catch{}
  return{id:'native.'+id,description:entry.description,changesDocument:entry.mutates,available:Boolean(capability?.available),reasons:capability?.reasons??[],requiresAcceptance:entry.mutates,undoable:!entry.historyUnsafe,contract:(/^format\.[^.]+$/.test(id)?'SO extension: scope:"document" replaces target/ref/in with the complete active body including nested tables. It never relies on UI select-all. Other stories are excluded. ':'')+(catalogData.contracts[entry.group==='core'?id.split('.')[0]:entry.group.split('.')[0]]||`Native ${id}: input is validated by the current kernel. ${entry.result}`)};
 }
 function bound(summary,input,apply,{external=false,allowProtected=false,undoable=true}={}){
  const editor=current(),before=editor.state.doc,selection=editor.state.selection,identity={...getIdentity()},nativeRevision=editor.doc.info().revision,after=input.coverage?.story==='body'?wholeChangeDescription(input):JSON.stringify(input,(key,value)=>/password|apiKey|secret/i.test(key)?'••••':value);let used=false,allowedSelection=selection;
  function finish(result){
   if(failed(result))throw new Error(JSON.stringify(result));
   if(getEditor()!==editor||editor.isDestroyed)return{result,changed:false,sourceChanged:true,canceled:result?.canceled??false,waitingForUser:result?.waitingForUser??false,undoable:false};
   const changed=!editor.state.doc.eq(before),metadataChanged=!changed&&editor.doc.info().revision!==nativeRevision;
   if(metadataChanged)onMetadataChanged({editor,input,result});
   return{result,changed,metadataChanged,undoable:changed&&undoable,...(result?.canceled!==undefined?{canceled:result.canceled}:{}),waitingForUser:result?.waitingForUser??(external&&result?.saved===undefined&&result?.opened===undefined)};
  }
  return{summary,before:before.textContent.slice(0,300),after,allowProtected,directEligible:!external&&!allowProtected&&undoable,...(input.coverage?.story==='body'?{items:[{id:'document-body',kind:'document',label:summary,before:before.textContent.slice(0,300),after,from:0,to:before.content.size,status:'pending'}]}:{}),
   rebindSelection(){allowedSelection=editor.state.selection;},
   locate(){if(!editor.state.selection.eq(selection))editor.dispatch(editor.state.tr.setSelection(selection).setMeta('addToHistory',false));allowedSelection=editor.state.selection;editor.commands.scrollIntoView?.();},apply(){
   if(used||getEditor()!==editor||!identitySame(identity,getIdentity())||editor.state.doc!==before||editor.state.selection!==allowedSelection)throw new Error('操作依据已过期或已经使用');
   if(!editor.state.selection.eq(selection))editor.dispatch(editor.state.tr.setSelection(selection).setMeta('addToHistory',false));
   used=true;const result=apply(editor);
   if(result&&typeof result.then==='function')return result.then(finish);
   return finish(result);
  }};
 }
 // Existing UI helpers are reused verbatim for its stricter geometry and image
 // preservation behavior, including unsupported/locked target diagnostics.
 register('document.textFormat',{description:'按精确原文定位局部文字格式，无需用户先选中。参数{searches:[唯一的已填写值,...],format:{underline:true|false,bold:true|false,italic:true|false}}，仅填要修改的格式。正文含表格，每个值必须唯一匹配，最多40项，一次采纳一次撤销。读取原文后复制实际值；重复值需缩小到原生精确范围，不猜测。',mutates:true,prepare:(e,input)=>{if(Object.keys(input).some(key=>!['searches','format'].includes(key)))throw new Error('文字格式参数无效');const prepared=prepareMatchedTextFormat(e,input);return bound(`局部文字格式（${prepared.count}处）`,input,editor=>applyMatchedTextFormat(editor,input));}});
 register('document.scope',{description:'只读：全文范围与覆盖统计。参数{}。正文及所有层级表格内文字；不含页眉页脚、脚注尾注和图片内文字。与当前光标无关。',run:(e,input)=>{if(Object.keys(input).length)throw new Error('全文范围参数必须为空');return documentScope(e);}});
 register('document.format',{description:'全文文字格式，参数{inline:{...}}。支持与native.format.apply相同的字体、字号、颜色color、高亮highlight、粗斜体、下划线、语言等原生字段；一次组合多个属性。fontSize为半磅（12pt写24），color用#RRGGBB，highlight可用#FFFF00。其他字段先查native.format.apply契约。正文含嵌套表格，不含其他story。无需先全选。人类采纳后生效，一次撤销。',mutates:true});
 register('document.paragraphFormat',{description:'全文段落格式，参数{format:{fontFamily,cjkFont,latinFont,fontSize,bold,italic,underline,alignment,lineSpacing,spaceBefore,spaceAfter,firstLineChars}}，仅填写要改的字段。含嵌套表格段落，保留文字媒体；最多1000段，超限明确拒绝。无需全选，人类采纳后生效。',mutates:true,prepare:(e,input)=>{if(Object.keys(input).some(k=>k!=='format'))throw new Error('全文段落格式字段无效');const{scope,plan}=prepareWholeParagraphFormat(e,input.format);return bound(`全文段落格式（${scope.paragraphs}段；${scope.tables}表）`,{...input,coverage:scope,changes:plan.actualLocations},editor=>{documentScope(editor,{write:true});return applyDocumentEditPlan(editor,prepareWholeParagraphFormat(editor,input.format).plan);});}});
 register('document.replaceAll',{description:'全文全部替换，参数{search:string,replacement:string}。精确区分大小写，跨run匹配、正文含嵌套表格；不跨段/图片/字段边界。保留替换位置的格式和非目标内容，最多10000处；不支持换行替换，需so_preview_document。预检后人类采纳，一次撤销。',mutates:true,prepare:(e,input)=>{if(Object.keys(input).some(k=>!['search','replacement'].includes(k)))throw new Error('全文替换字段无效');const scope=documentScope(e,{write:true}),result=findMatches(e,input.search,captureEditingScope(e));if(!result.matches.length)throw new Error('全文没有匹配文字');const prepared=prepareReplaceMatches(e,result,input.replacement);return bound(`全文全部替换（${prepared.count}处）`,{...input,count:prepared.count,coverage:scope},editor=>{documentScope(editor,{write:true});return{count:applyReplaceMatches(editor,prepareReplaceMatches(editor,findMatches(editor,input.search,captureEditingScope(editor)),input.replacement))};});}});
 register('paragraph.layout',{description:'当前选区段落缩进/段距/行距。参数leftCm,rightCm,firstLineCm,beforePt,afterPt,lineSpacing',mutates:true,run:(e,input)=>setParagraphLayout(e,captureLayout(e),input)});
 register('table.layout',{description:'当前表格布局。参数borders:grid|none,columnWidthPx,vertical:top|center|bottom,horizontal:left|center|right|justify',mutates:true,run:(e,input)=>setTableLayout(e,captureLayout(e),input)});
 register('page.read',{description:'读取当前节纸张和页边距',run:e=>readPageSettings(e)});
 register('page.layout',{description:'设置当前节。参数paper:A4|Letter,orientation:portrait|landscape,marginsCm:{top,right,bottom,left}',mutates:true,run:(e,input)=>applyPageSettings(e,input)});
 register('image.list',{description:'读取文档图片及其稳定ID',run:e=>listImages(e)});
 register('image.resize',{description:'调整选中图片尺寸。参数width,height,keepAspectRatio:true|false',mutates:true,run:(e,input)=>resizeImage(e,captureSelectedImage(e),input)});
 register('image.crop',{description:'裁剪选中图片。参数top,right,bottom,left百分比',mutates:true,run:(e,input)=>cropImage(e,captureSelectedImage(e),input)});
 register('image.resetCrop',{description:'重置选中图片裁剪',mutates:true,run:e=>resetImageCrop(e,captureSelectedImage(e))});
 register('image.inline',{description:'选中图片随文字排列',mutates:true,run:e=>setImageInline(e,captureSelectedImage(e))});
 register('view.document',{description:'独立文档阅读外观。参数documentTheme:light|dark,eyeComfort:boolean',available:()=>Boolean(getUi()?.reading),run:(_e,input)=>getUi().reading.set(input)});
 register('view.interface',{description:'界面主题。参数theme:system|light|dark',available:()=>Boolean(document?.getElementById('settings-theme')),run:(_e,input)=>{if(Object.keys(input).some(k=>k!=='theme')||!['system','light','dark'].includes(input.theme))throw new Error('界面主题无效');const control=document.getElementById('settings-theme');control.value=input.theme;control.dispatchEvent(new document.defaultView.Event('change'));return{theme:input.theme};}});
 register('app.select-all',{description:'原生正文全选（含所有表格）。直接建立内核AllSelection，不选择软件界面。全文操作优先用document.*，无需先全选。',run:(e,input)=>{if(Object.keys(input).length)throw new Error('全选参数必须为空');return selectDocumentBody(e);}});
 for(const command of ['new','open','save','save-as','close-tab','print','undo','redo','copy','cut','paste','insert-tab','zoom-in','zoom-out','zoom-reset'])register('app.'+command,{description:'执行与界面菜单相同的 '+command,mutates:!['copy','zoom-in','zoom-out','zoom-reset'].includes(command),external:['new','open','save','save-as','close-tab','print','paste'].includes(command),available:()=>typeof onAppCommand==='function',run:()=>onAppCommand(command)});
 register('view.settings',{description:'打开SO设置。参数tab:model|suggestions|memory|skills|appearance|language',available:()=>Boolean(getUi()),run:(_e,input)=>{if(Object.keys(input).some(k=>k!=='tab')||!['model','suggestions','memory','skills','appearance','language'].includes(input.tab))throw new Error('设置分类无效');getUi().openSettings(input.tab);return{opened:input.tab};}});
 register('view.modules',{description:'读取/移动真实工具模块。空对象列出当前工具id与slot。参数toolId为已发现的工具id，slot为0到4的槽位或null（返回右栏）。不修改文档。',available:()=>Boolean(getUi()?.modules),run:(_e,input)=>{if(Object.keys(input).some(key=>!['toolId','slot'].includes(key)))throw new Error('工具模块参数无效');if(Object.keys(input).length){if(typeof input.toolId!=='string'||!Object.hasOwn(input,'slot'))throw new Error('工具模块参数无效');getUi().modules.place(input.toolId,input.slot);}return{tools:getUi().modules.list()};}});
 register('ui.controls',{description:'发现实际UI控件，覆盖语言/建议偏好、聊天、记忆、技能管理等。参数query,start,count。只读，密码不返回。取得id后用ui.interact。',available:()=>Boolean(controls),run:(_e,input)=>controls.list(input)});
 register('ui.interact',{description:'执行已发现UI控件。参数steps:[{id,kind:"set",value:string|boolean}|{id,kind:"click"}]，最多20步。与手动操作走相同事件；回执dispatched仅表示已触发，verified:false，须查看states/feedback实际状态，不得宣称保存或变更成功。不能点击模型自身采纳/发送按钮。',mutates:true,allowProtected:true,available:()=>Boolean(controls),run:(_e,input)=>controls.execute(input)});
 return{
  list({id,query='',start=0,count=25,contractOffset=0,targetContractOffset=0}={}){
   if(typeof query!=='string'||query.length>200||!Number.isInteger(start)||start<0||!Number.isInteger(count)||count<1||count>40||!Number.isInteger(contractOffset)||contractOffset<0||!Number.isInteger(targetContractOffset)||targetContractOffset<0)throw new Error('操作查询参数无效');
   let capabilities={};try{capabilities=getEditor()?.doc?.capabilities.get().operations??{};}catch{}
   const all=[...Object.entries(catalogData.catalog).map(([key,entry])=>descriptor(key,entry,capabilities)),...Array.from(registered,([key,entry])=>({id:key,description:entry.description,available:entry.available?.()??Boolean(getEditor()),changesDocument:entry.mutates===true,requiresAcceptance:entry.mutates===true,contract:entry.description}))];
   const matches=id?all.filter(item=>item.id===id):all.filter(item=>!query||(item.id+' '+item.description).toLowerCase().includes(query.toLowerCase()));
   // Both providers bound tool results. Keep each contract page small enough to
   // remain structured JSON instead of becoming an unusable truncated preview.
   const actions=matches.slice(start,start+count).map(item=>{const{contract,...rest}=item;return id?{...rest,contract:contract.slice(contractOffset,contractOffset+4000),nextContractOffset:contract.length>contractOffset+4000?contractOffset+4000:null,...(id.startsWith('native.')?{targetContract:catalogData.common.slice(targetContractOffset,targetContractOffset+4000),nextTargetContractOffset:catalogData.common.length>targetContractOffset+4000?targetContractOffset+4000:null}:{})}:rest;});
   return{version:catalogData.version,total:matches.length,actions,nextStart:start+actions.length<matches.length?start+actions.length:null};
  },
  async execute(args){
   if(!plain(args)||Object.keys(args).some(key=>!['id','inputJson'].includes(key))||typeof args.id!=='string')throw new Error('操作请求无效');
   let input=inputOf(args.inputJson??'{}');const editor=current();
   if(args.id==='document.format'){if(Object.keys(input).some(k=>k!=='inline')||!plain(input.inline)||!Object.keys(input.inline).length)throw new Error('全文文字格式字段无效');return this.execute({id:'native.format.apply',inputJson:JSON.stringify({...input,scope:'document'})});}
   if(args.id.startsWith('native.')){
    const id=args.id.slice(7),entry=catalogData.catalog[id];let coverage;
    if(!Object.hasOwn(catalogData.catalog,id)||!entry)throw new Error('未登记此操作');
    if(Object.hasOwn(input,'scope')){if(input.scope!=='document'||!/^format\.[^.]+$/.test(id)||['target','ref','in'].some(k=>Object.hasOwn(input,k)))throw new Error('scope全文范围不支持此操作或与target/ref/in冲突');const resolved=wholeDocumentTarget(editor);coverage=resolved.scope;const{scope,...rest}=input;input={...rest,target:resolved.target};}
    const item=descriptor(id,entry);if(!item.available)throw new Error('当前内核不支持此操作：'+item.reasons.join(','));
    const invoke=options=>editor.doc.invoke({operationId:id,input,...(options?{options}:{})});
    if(!entry.mutates){const value=await invoke();if(failed(value))throw new Error(JSON.stringify(value));return{ok:true,result:value};}
    // Dry-run only when the pinned API declares support. APIs lacking dry-run
    // remain deferred and their native validation runs on human acceptance.
    if(entry.dryRun){const before=editor.state.doc;const preview=await invoke({dryRun:true});if(!editor.state.doc.eq(before))throw new Error('内核试运行意外改变文档');if(failed(preview))throw new Error(JSON.stringify(preview));}
    const expectedRevision=editor.doc.info().revision;
    return bound(coverage?`全文文字格式（${coverage.paragraphs}段；${coverage.tables}表）`:entry.description,coverage?{...input,coverage}:input,()=>{if(coverage)documentScope(editor,{write:true});return invoke({expectedRevision});},{allowProtected:id==='protection.clearEditingRestriction',undoable:!entry.historyUnsafe});
   }
   const entry=registered.get(args.id);if(!entry)throw new Error('未登记此操作');if(entry.available&& !entry.available())throw new Error('当前操作不可用');
   if(entry.prepare)return entry.prepare(editor,input);
   if(entry.mutates)return bound(entry.description,input,e=>entry.run(e,input),{external:entry.external,allowProtected:entry.allowProtected});
   return{ok:true,result:await entry.run(editor,input)};
  },
 };
}
