import {AllSelection} from '@tiptap/pm/state';
import {isProtected} from './protection-guard.js';
import {prepareDocumentEditPlan} from './document-edit-plan.js';

/** Whole document means the active body story, including nested table text.
 * Resolve native edges directly; browser focus/selection is never a locator. */
export function documentScope(editor,{write=false}={}){
 if(!editor?.state?.doc||editor.isDestroyed)throw new Error('文档内核尚未就绪');
 if(editor.options?.isHeaderOrFooter||editor.options?.headerFooterType||editor.options?.isChildEditor||editor.options?.parentEditor)throw new Error('全文操作需要当前正文编辑器');
 const doc=editor.state.doc,scope={story:'body',paragraphs:0,tables:0,textCharacters:0,images:0,includes:['正文','所有层级表格内文字'],excludes:['页眉页脚','脚注尾注','图片内文字']};
 let control=false;
 doc.descendants(node=>{const name=node.type.name;if(name==='paragraph')scope.paragraphs++;if(name==='table')scope.tables++;if(node.isText)scope.textCharacters+=node.text.length;if(/image/i.test(name))scope.images++;if(['structuredContent','structuredContentBlock'].includes(name)||node.attrs?.cellSdt)control=true;});
 if(write){
  if(editor.view?.composing||editor.presentationEditor?.isComposing)throw new Error('请先完成当前输入');
  if(editor.options?.editable===false||editor.options?.documentMode==='viewing')throw new Error('当前正文只读');
  if(isProtected(editor))throw new Error('文档存在编辑或格式保护，已拒绝全文修改');
  if(control)throw new Error('全文含内容控件，请检查控件后使用明确范围修改');
 }
 return scope;
}
export function wholeDocumentTarget(editor){
 const scope=documentScope(editor,{write:true});
 const first=editor.doc.blocks.list({limit:1});
 if(!first.total||!first.blocks?.length)throw new Error('正文没有可定位的区块');
 const last=editor.doc.blocks.list({offset:first.total-1,limit:1});
 const point=(block,edge)=>({kind:'nodeEdge',node:{kind:'block',nodeType:block.nodeType,nodeId:block.nodeId},edge});
 return{scope,target:{kind:'selection',start:point(first.blocks[0],'before'),end:point(last.blocks[0],'after')}};
}
export function prepareWholeParagraphFormat(editor,format){
 const scope=documentScope(editor,{write:true}),ids=[];
 editor.state.doc.descendants((node,pos)=>{if(node.type.name==='paragraph')ids.push(`p-${pos}`);});
 if(ids.length>1000)throw new Error('全文超过一次1000个段落的上限，请按明确范围分批修改');
 const plan=prepareDocumentEditPlan(editor,{summary:`全文段落格式（${scope.paragraphs}段）`,groups:[{ids,format}]});
 return{scope,plan};
}
export function selectDocumentBody(editor){
 documentScope(editor);
 editor.dispatch(editor.state.tr.setSelection(new AllSelection(editor.state.doc)).setMeta('addToHistory',false));
 return{selected:true,scope:'document',story:'body',from:editor.state.selection.from,to:editor.state.selection.to};
}
