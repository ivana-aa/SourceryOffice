import { closeHistory } from '@tiptap/pm/history';
import { paragraphProperties } from './format-adapter.js';

export function captureLayout(editor) {
  if (!editor?.state || editor.isDestroyed || editor.options?.editable === false || editor.options?.documentMode === 'viewing') throw new Error('当前文档不可编辑');
  const protection=editor.doc?.protection?.get?.();
  if(!protection||typeof protection!=='object')throw new Error('无法确认文档保护状态，已拒绝修改');
  if(protection?.editingRestriction?.enforced||protection?.editingRestriction?.formattingRestricted||protection?.writeProtection?.enabled)throw new Error('受保护文档不允许使用此格式工具');
  return { editor, doc: editor.state.doc, selection: editor.state.selection };
}
function transaction(editor, snapshot) {
  if (snapshot?.editor !== editor || snapshot.doc !== editor.state.doc) throw new Error('操作依据已过期，请重新打开面板');
  captureLayout(editor);
  const selection=snapshot.selection;
  for(let depth=selection.$from.depth;depth>0;depth--) if(['structuredContent','structuredContentBlock'].includes(selection.$from.node(depth).type.name))throw new Error('内容控件请使用内核原生编辑方式');
  if(!selection.empty)editor.state.doc.nodesBetween(selection.from,selection.to,node=>{if(['structuredContent','structuredContentBlock'].includes(node.type.name))throw new Error('选区包含内容控件，请使用内核原生编辑方式');});
  return editor.state.tr;
}
function finish(editor, tr) {
  if (!tr.docChanged || tr.doc.eq(editor.state.doc)) return false;
  const before = editor.state.doc;
  tr.setSelection(editor.state.selection.map(tr.doc, tr.mapping));
  editor.dispatch(closeHistory(tr));
  if (editor.state.doc === before || editor.state.doc.eq(before)) throw new Error('内核拒绝修改');
  return true;
}
function check(patch, allowed) {
  if (!patch || Object.getPrototypeOf(patch) !== Object.prototype || !Object.keys(patch).length || Object.keys(patch).some(k => !allowed.includes(k))) throw new Error('设置字段无效');
}
function number(value, min, max) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) throw new Error(`数值须在${min}～${max}之间`);
}
function paragraphs(state, selection) {
  const found = [];
  if (selection.empty) {
    for (let depth=selection.$from.depth;depth>0;depth--) if (selection.$from.node(depth).type.name==='paragraph') {
      found.push({ node:selection.$from.node(depth), pos:selection.$from.before(depth) });break;
    }
  } else state.doc.nodesBetween(selection.from,selection.to,(node,pos)=>{
    if(node.type.name==='paragraph') found.push({node,pos});
  });
  if (!found.length) throw new Error('请在正文或表格段落中定位');
  return found;
}
export function setParagraphLayout(editor, snapshot, patch) {
  check(patch,['leftCm','rightCm','firstLineCm','beforePt','afterPt','lineSpacing']);
  for(const [key,value] of Object.entries(patch)) number(value, key==='lineSpacing'?0.5:0,key.endsWith('Cm')?20:key==='lineSpacing'?4:144);
  const tr=transaction(editor,snapshot);
  for(const {node,pos} of paragraphs(editor.state,snapshot.selection)) {
    node.descendants(child=>{if(['structuredContent','structuredContentBlock'].includes(child.type.name))throw new Error('段落包含内容控件，已拒绝批量格式操作');});
    const props={...node.attrs.paragraphProperties}, resolved=paragraphProperties(editor,node);
    for(const [key,property] of [['leftCm','left'],['rightCm','right'],['firstLineCm','firstLine']]) if(key in patch) {
      props.indent={...props.indent,[property]:Math.round(patch[key]*1440/2.54)};
      if(property==='firstLine') delete props.indent.hanging;
      if(property==='left') delete props.indent.start;
      if(property==='right') delete props.indent.end;
    }
    for(const [key,property] of [['beforePt','before'],['afterPt','after']]) if(key in patch) {
      if(resolved.spacing?.[`${property}Lines`]!=null) throw new Error('当前段落使用行数段距，请先在原编辑器转换为点数段距');
      props.spacing={...props.spacing,[property]:patch[key]*20,[`${property}Autospacing`]:false};
    }
    if('lineSpacing' in patch) props.spacing={...props.spacing,line:patch.lineSpacing*240,lineRule:'auto'};
    tr.setNodeMarkup(pos,undefined,{...node.attrs,paragraphProperties:props});
  }
  return finish(editor,tr);
}
export function cellContext(editor, selection=editor.state.selection) {
  let cellDepth;
  for(let d=selection.$from.depth;d>0;d--) if(['tableCell','tableHeader'].includes(selection.$from.node(d).type.name)){cellDepth=d;break;}
  if(!cellDepth) throw new Error('请先将光标放入单元格');
  const tableDepth=cellDepth-2;
  if(selection.$from.node(tableDepth).type.name!=='table') throw new Error('无法定位简单表格');
  return { cell:selection.$from.node(cellDepth),cellPos:selection.$from.before(cellDepth),
    table:selection.$from.node(tableDepth),tablePos:selection.$from.before(tableDepth),column:selection.$from.index(cellDepth-1) };
}
export function setTableLayout(editor,snapshot,patch) {
  check(patch,['borders','columnWidthPx','vertical','horizontal']);
  if('borders'in patch&&!['grid','none'].includes(patch.borders))throw new Error('边框设置无效');
  if('columnWidthPx'in patch)number(patch.columnWidthPx,24,800);
  if('vertical'in patch&&!['top','center','bottom'].includes(patch.vertical))throw new Error('垂直对齐无效');
  if('horizontal'in patch&&!['left','center','right','justify'].includes(patch.horizontal))throw new Error('水平对齐无效');
  const tr=transaction(editor,snapshot),context=cellContext(editor,snapshot.selection),{table,tablePos,column}=context;
  table.descendants(node=>{if(['structuredContent','structuredContentBlock'].includes(node.type.name))throw new Error('表格包含内容控件，已拒绝表格格式操作');});
  if('columnWidthPx'in patch) table.descendants(node=>{
    if(['tableCell','tableHeader'].includes(node.type.name)&&(node.attrs.colspan!==1||node.attrs.rowspan!==1))throw new Error('合并单元格请使用内核原生尺寸手柄');
  });
  const border=patch.borders==='grid'?{val:'single',size:6,color:'000000'}:{val:'nil',size:0,color:'auto'};
  table.forEach((row,rowOffset)=>row.forEach((cell,cellOffset,c)=>{
    const pos=tablePos+2+rowOffset+cellOffset, attrs={...cell.attrs},props={...cell.attrs.tableCellProperties};
    const inline=new Set(attrs.tableCellPropertiesInlineKeys??[]);
    if('borders'in patch){props.borders={...props.borders,...Object.fromEntries(['top','bottom','left','right'].map(k=>[k,{...border}]))};inline.add('borders');}
    if('columnWidthPx'in patch&&c===column){attrs.colwidth=[patch.columnWidthPx];props.cellWidth={value:Math.round(patch.columnWidthPx*15),type:'dxa'};inline.add('cellWidth');}
    if(pos===context.cellPos&&'vertical'in patch){attrs.verticalAlign=patch.vertical;props.vAlign=patch.vertical;inline.add('vAlign');}
    if('borders'in patch||('columnWidthPx'in patch&&c===column)||(pos===context.cellPos&&'vertical'in patch)) tr.setNodeMarkup(pos,undefined,{...attrs,tableCellProperties:props,tableCellPropertiesInlineKeys:[...inline]});
    if(pos===context.cellPos&&'horizontal'in patch) cell.descendants((node,offset)=>{
      if(node.type.name!=='paragraph')return;
      const rtl=paragraphProperties(editor,node).rightToLeft===true;
      const justification=patch.horizontal==='justify'?'both':rtl?({left:'right',right:'left'}[patch.horizontal]??patch.horizontal):patch.horizontal;
      tr.setNodeMarkup(pos+1+offset,undefined,{...node.attrs,paragraphProperties:{...node.attrs.paragraphProperties,justification}});
    });
  }));
  if('columnWidthPx'in patch){
    const widths=Array.from({length:table.child(0).childCount},(_,c)=>c===column?patch.columnWidthPx:(table.child(0).child(c).attrs.colwidth?.[0]??120));
    tr.setNodeMarkup(tablePos,undefined,{...table.attrs,grid:widths.map(w=>({col:Math.round(w*15)})),tableProperties:{...table.attrs.tableProperties,tableWidth:{value:Math.round(widths.reduce((a,b)=>a+b,0)*15),type:'dxa'}}});
  }
  return finish(editor,tr);
}
