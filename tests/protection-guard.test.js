import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Editor, getStarterExtensions } from 'superdoc/super-editor';
import { TextSelection } from '@tiptap/pm/state';
import { attachProtectionGuard } from '../src/protection-guard.js';

const clear = () => ({editingRestriction:{enforced:false,formattingRestricted:false},writeProtection:{enabled:false}});
function create() {
  const editor = new Editor({isHeadless:true,loadFromSchema:true,extensions:getStarterExtensions(),telemetry:{enabled:false},
    content:{type:'doc',content:[{type:'paragraph',content:[{type:'run',content:[{type:'text',text:'KEEP'}]}]}]}});
  const host = new EventEmitter();host.activeEditor=editor;host.config={documentMode:'editing'};
  host.setDocumentMode = mode => {host.config.documentMode=mode;editor.setDocumentMode(mode);host.emit('document-mode-change',{documentMode:mode});};
  return {editor,host};
}

test('protected native mode switches cannot enable document-changing transactions, while selections remain usable',()=>{
  const {editor,host}=create();let guard;
  try {
    editor.doc.protection.get=()=>({...clear(),editingRestriction:{enforced:true,formattingRestricted:false}});
    guard=attachProtectionGuard(host);assert.equal(guard.initiallyProtected,true);assert.equal(host.config.documentMode,'viewing');
    for(const mode of ['editing','suggesting']) {
      host.setDocumentMode(mode);assert.equal(host.config.documentMode,'viewing');
      const before=editor.state.doc;editor.dispatch(editor.state.tr.insertText('NO',3));assert.equal(editor.state.doc,before);
    }
    editor.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc,3,5)));
    assert.equal(editor.state.selection.from,3);assert.equal(editor.state.selection.to,5);
  } finally {guard?.destroy();editor.destroy();}
});

test('fresh protection and unavailable state reject native writes; normal document changes and undo remain available',()=>{
  const {editor,host}=create();let guard;let protection=clear();
  try {
    editor.doc.protection.get=()=>protection;guard=attachProtectionGuard(host);
    editor.dispatch(editor.state.tr.insertText('YES',3));assert.match(editor.state.doc.textContent,/YES/);editor.commands.undo();assert.equal(editor.state.doc.textContent,'KEEP');
    protection={...clear(),writeProtection:{enabled:true}};editor.emit('protectionChanged',{editor,state:protection,source:'local'});
    assert.equal(host.config.documentMode,'viewing');
    const before=editor.state.doc;editor.dispatch(editor.state.tr.insertText('NO',3));assert.equal(editor.state.doc,before);
    editor.doc.protection.get=()=>{throw new Error('unavailable');};editor.dispatch(editor.state.tr.insertText('NO',3));assert.equal(editor.state.doc,before);
  } finally {guard?.destroy();editor.destroy();}
});
