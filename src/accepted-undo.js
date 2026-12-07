import {undoDepth} from '@tiptap/pm/history';
import {isProtected} from './protection-guard.js';
/** Session-only controls for the exact latest accepted native history event. */
export function createAcceptedUndo({getEditor,getScope}){
 const records=new Map();
 const canUndo=record=>!record.undone&&getScope()===record.scope&&getEditor()===record.editor&&!record.editor.isDestroyed&&!isProtected(record.editor)&&record.editor.state.doc===record.after&&undoDepth(record.editor.state)===record.depth&&record.editor.options?.editable!==false&&record.editor.options?.documentMode!=='viewing';
 return{depth:editor=>undoDepth(editor.state),register({editor,scope,messageId,before,beforeDepth,receipt}){
  if(!messageId||!receipt.changed||receipt.undoable===false||receipt.metadataChanged||editor.state.doc===before||undoDepth(editor.state)!==beforeDepth+1)return null;
  const token=crypto.randomUUID();records.set(token,{token,editor,scope,messageId,after:editor.state.doc,depth:undoDepth(editor.state),undone:false});
  if(records.size>100)records.delete(records.keys().next().value);return token;
 },actions(messageId){return[...records.values()].filter(record=>record.scope===getScope()&&record.messageId===messageId).slice(-1).map(record=>({id:record.token,label:record.undone?'已撤回':'撤回本次采纳',disabled:!canUndo(record),title:record.undone?'已撤回本次采纳':canUndo(record)?'撤回本次采纳':'文档已继续修改或切换，使用编辑菜单中的撤销'}));},undo(token){const record=records.get(token);if(!record||!canUndo(record))throw new Error('这次采纳之后文档已变化，不能撤回其他操作');const before=record.editor.state.doc;if(!record.editor.commands.undo()||record.editor.state.doc===before)throw new Error('内核未能撤回本次采纳');record.undone=true;return{undone:true};},destroy(){records.clear();}};
}
