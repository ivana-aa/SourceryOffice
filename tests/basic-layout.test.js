import test from 'node:test';
import assert from 'node:assert/strict';
import { Editor, getStarterExtensions } from 'superdoc/super-editor';
import { TextSelection } from '@tiptap/pm/state';
import { captureLayout, setParagraphLayout, setTableLayout, cellContext } from '../src/basic-layout.js';

const p = text => ({ type: 'paragraph', content: [{ type: 'run', content: [{ type: 'text', text }] }] });
const clean = value => JSON.parse(JSON.stringify(value, (k,v) => k === 'sdBlockRev' ? undefined : v));
const create = content => new Editor({ isHeadless: true, extensions: getStarterExtensions(), loadFromSchema: true, content: { type: 'doc', content }, telemetry: { enabled: false } });
const select = (e,a,b=a) => e.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc,a,b)));

test('paragraph indent and spacing affect only selected paragraphs and undo together', () => {
  const e = create([p('ONE'),p('KEEP')]);
  try {
    select(e,3); const before = clean(e.state.doc.toJSON()), snapshot = captureLayout(e);
    setParagraphLayout(e,snapshot,{ leftCm:1, rightCm:0.5, firstLineCm:0.7, beforePt:6, afterPt:12, lineSpacing:1.5 });
    const props = e.state.doc.child(0).attrs.paragraphProperties;
    assert.deepEqual(props.indent,{ left:567, right:283, firstLine:397 });
    assert.equal(props.spacing.before,120); assert.equal(props.spacing.after,240); assert.equal(props.spacing.line,360);
    assert.equal(e.state.doc.child(1).textContent,'KEEP');
    e.commands.undo(); assert.deepEqual(clean(e.state.doc.toJSON()),before);
  } finally { e.destroy(); }
});
test('range selection spans paragraphs and a stale snapshot never applies', () => {
  const e=create([p('ONE'),p('TWO'),p('KEEP')]);
  try {
    select(e,3,e.state.doc.child(0).nodeSize+3); const s=captureLayout(e);
    setParagraphLayout(e,s,{beforePt:8}); assert.equal(e.state.doc.child(1).attrs.paragraphProperties.spacing.before,160);
    const before=e.state.doc; assert.throws(()=>setParagraphLayout(e,s,{afterPt:8}),/过期/); assert.equal(e.state.doc,before);
  }finally{e.destroy();}
});
test('invalid paragraph input is rejected before any partial change',()=>{
  const e=create([p('ONE')]);try{select(e,3);for(const patch of [{leftCm:-1},{lineSpacing:0},{beforePt:NaN},{firstLineCm:21},{text:'no'}]){
    const doc=e.state.doc;assert.throws(()=>setParagraphLayout(e,captureLayout(e),patch));assert.equal(e.state.doc,doc);
  }}finally{e.destroy();}
});
const table = {type:'table',content:Array.from({length:2},(_,r)=>({type:'tableRow',content:Array.from({length:2},(_,c)=>({type:'tableCell',content:[p(`${r}${c}`)]}))}))};
function atCell(e){let pos;e.state.doc.descendants((node,n)=>{if(node.isText&&node.text==='01')pos=n;});select(e,pos+1);}
test('cell context locates a real cell without relying on bundle class identity',()=>{
  const e=create([table,p('KEEP')]);try{atCell(e);const c=cellContext(e);assert.equal(c.column,1);assert.equal(c.cell.textContent,'01');assert.equal(c.table.childCount,2);}finally{e.destroy();}
});
test('simple table borders, selected column width and cell alignment preserve contents and undo',()=>{
  const e=create([table,p('KEEP')]);try{atCell(e);const before=clean(e.state.doc.toJSON());
    setTableLayout(e,captureLayout(e),{borders:'grid',columnWidthPx:135,vertical:'center',horizontal:'right'});
    const t=e.state.doc.child(0),cell=t.child(0).child(1);
    assert.equal(cell.attrs.verticalAlign,'center');assert.equal(cell.attrs.tableCellProperties.vAlign,'center');
    assert.equal(cell.child(0).attrs.paragraphProperties.justification,'right');
    assert.equal(t.child(1).child(1).attrs.colwidth[0],135);
    assert.equal(t.child(1).child(0).attrs.tableCellProperties.borders.top.val,'single');
    assert.equal(e.state.doc.textContent,'00011011KEEP');
    e.commands.undo();assert.deepEqual(clean(e.state.doc.toJSON()),before);
  }finally{e.destroy();}
});
test('no borders are explicit nil and malformed or outside-table requests are rejected',()=>{
  const e=create([table,p('KEEP')]);try{atCell(e);setTableLayout(e,captureLayout(e),{borders:'none'});
    assert.equal(e.state.doc.child(0).child(0).child(0).attrs.tableCellProperties.borders.left.val,'nil');
    for(const patch of [{columnWidthPx:0},{vertical:'bad'},{execute:'bad'}]){const doc=e.state.doc;assert.throws(()=>setTableLayout(e,captureLayout(e),patch));assert.equal(e.state.doc,doc);}
    select(e,e.state.doc.child(0).nodeSize+3);assert.throws(()=>setTableLayout(e,captureLayout(e),{borders:'grid'}),/单元格/);
  }finally{e.destroy();}
});
test('protection changing after a captured target rejects paragraph and table writes',()=>{
  const e=create([table,p('KEEP')]);try{atCell(e);const snapshot=captureLayout(e),doc=e.state.doc;
    const original=e.doc.protection.get;e.doc.protection.get=()=>({editingRestriction:{enforced:true}});
    assert.throws(()=>setParagraphLayout(e,snapshot,{beforePt:6}),/保护/);
    assert.throws(()=>setTableLayout(e,snapshot,{borders:'none'}),/保护/);
    assert.equal(e.state.doc,doc);e.doc.protection.get=original;
  }finally{e.destroy();}
});
