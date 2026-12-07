import { TableMap } from '@tiptap/pm/tables';
import { closeHistory } from '@tiptap/pm/history';
import { isProtected } from './protection-guard.js';

const TABLE = '.superdoc-table-fragment[data-table-boundaries]';
const EVENTS = ['transaction', 'protectionChanged', 'documentModeChange', 'destroy'];
const positive = value => Number.isFinite(value) && value > 0;
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const pixels = twips => Math.round(twips / 15 * 1000) / 1000;

function geometry(element) {
  try {
    const data = JSON.parse(element.dataset.tableBoundaries), rect = element.getBoundingClientRect();
    const width = Number.parseFloat(element.style.width), height = Number.parseFloat(element.style.height);
    if (!positive(rect.width) || !positive(rect.height) || !positive(width) || !positive(height) || !Array.isArray(data.columns) || !data.columns.length) return null;
    if (data.columns.some((c, i) => c.i !== i || !Number.isFinite(c.x) || !positive(c.w) || !positive(c.min) || c.r !== 0 && c.r !== 1)) return null;
    const rows = (data.rows ?? []).filter(r => Number.isInteger(r.i) && r.i >= 0 && Number.isFinite(r.y) && positive(r.h) && positive(r.min) && r.r === 1);
    return { element, data, rect, width, height, rows, scaleX: rect.width / width, scaleY: rect.height / height };
  } catch { return null; }
}

/** Native layout metadata already excludes dividers inside a merged cell and
 * marks repeated headers/partial page rows as non-resizable. Hit tolerance is
 * measured in screen pixels; authoring dimensions remain unscaled CSS pixels. */
export function hitTableResize(element, clientX, clientY, tolerance = 4) {
  const g = geometry(element);
  if (!g || !Number.isFinite(clientX) || !Number.isFinite(clientY) || clientX < g.rect.left - tolerance || clientX > g.rect.right + tolerance || clientY < g.rect.top - tolerance || clientY > g.rect.bottom + tolerance) return null;
  const x = (clientX - g.rect.left) / g.scaleX, y = (clientY - g.rect.top) / g.scaleY, hits = [];
  const columns = g.data.columns, left = columns[0].x, right = columns.at(-1).x + columns.at(-1).w;
  for (let index = 0; index < columns.length; index++) {
    if (columns[index].r !== 1) continue;
    const outer = index === columns.length - 1;
    // Keep the physical right edge and logical column order consistent in RTL.
    const at = outer ? right : g.data.rtl ? left + right - columns[index + 1].x : columns[index + 1].x;
    const logicalIndex = outer && g.data.rtl ? 0 : index;
    const distance = Math.abs(x - at) * g.scaleX;
    if (distance > tolerance) continue;
    const segments = outer ? [{ y:0, h:g.height }] : g.data.segments?.[index + 1] ?? [];
    const segment = segments.find(s => Number.isFinite(s.y) && y >= s.y && y <= (s.h == null ? g.height : s.y + s.h));
    if (segment) hits.push({ ...g, axis:'column', index:logicalIndex, at, outer, distance, segment });
  }
  for (const row of g.rows) {
    const at = row.y + row.h, distance = Math.abs(y - at) * g.scaleY;
    if (distance <= tolerance && x >= 0 && x <= g.width) hits.push({ ...g, axis:'row', index:row.i, at, row, distance });
  }
  return hits.sort((a,b) => a.distance - b.distance)[0] ?? null;
}

function directTables(node, start) {
  const result=[];
  node.descendants((child, offset) => { if (child.type.name !== 'table') return true; result.push({node:child,pos:start+offset});return false; });
  return result;
}

// Flow ids (e.g. "348-table") are NOT PM sdBlockId UUIDs. Pair the native
// conversion tree with the PM tree, stopping at every table. This retains the
// exact nested table path and works even for an empty cell without text runs.
function tableIdentities(editor) {
  const result = new Map(), rootTables = directTables(editor.state.doc, 0);
  const add = (key, value) => { if (key) {const previous=result.get(key);result.set(key,result.has(key)&&(!previous||previous.node!==value.node||previous.pos!==value.pos)?null:value);} };
  const visit = (table, block) => {
    add(table.node.attrs.sdBlockId, table);
    if (!block) return;
    add(block.id, table);
    let rowOffset=0;
    table.node.forEach((row, offset, r) => {
      rowOffset=table.pos+1+offset;
      row.forEach((cell, cellOffset, c) => {
        const nested=directTables(cell,rowOffset+1+cellOffset+1), flow=(block.rows?.[r]?.cells?.[c]?.blocks ?? []).filter(item=>item.kind==='table');
        if(nested.length!==flow.length) return;
        nested.forEach((item,index)=>visit(item,flow[index]));
      });
    });
  };
  const blocks=editor.presentationEditor?.getLayoutSnapshot?.().blocks?.filter(item=>item.kind==='table');
  if (blocks && blocks.length === rootTables.length) rootTables.forEach((item,index)=>visit(item,blocks[index]));
  else editor.state.doc.descendants((node,pos)=>{if(node.type.name==='table')add(node.attrs.sdBlockId,{node,pos});});
  return result;
}

function writable(editor) {
  return Boolean(editor?.state?.doc && !editor.isDestroyed && editor.options?.editable !== false && (!editor.view || editor.isEditable !== false) && editor.options?.documentMode !== 'viewing' && !editor.view?.composing && !editor.presentationEditor?.isComposing && !isProtected(editor));
}

function capture(editor, hit) {
  const id=hit.element.dataset.sdBlockId || hit.element.dataset.blockId, table=tableIdentities(editor).get(id);
  if(!table) throw new Error('表格页面位置已更新，请等待重排后重试');
  const map=TableMap.get(table.node);
  if(map.width!==hit.data.columns.length || map.problems?.length || hit.axis==='row' && hit.index>=map.height) throw new Error('表格行列布局已更新，请等待重排后重试');
  return {...hit,...table,map,id,editor,doc:editor.state.doc,metadata:hit.element.dataset.tableBoundaries};
}

function columnMinimum(column) {
  // v1 supplies current width as min for short columns. Match its native
  // normalization so a 100px column can both grow and shrink.
  return column.min < column.w ? column.min : column.w <= 2 ? 1 : Math.min(column.w - 1, Math.max(25, Math.floor(column.w * .5)));
}

function resizeDelta(target, clientX, clientY) {
  if (target.axis==='row') return Math.max(target.row.min-target.row.h, (clientY-target.startY)/target.scaleY);
  const columns=target.data.columns, direction=target.data.rtl && !target.outer ? -1 : 1;
  const delta=(clientX-target.startX)/target.scaleX*direction, left=columns[target.index], right=target.outer?null:columns[target.index+1];
  return clamp(delta,columnMinimum(left)-left.w,right?right.w-columnMinimum(right):target.maxGrowth);
}

function commit(target, delta) {
  const editor=target.editor;
  if (!writable(editor) || editor.state.doc!==target.doc || editor.state.doc.nodeAt(target.pos)!==target.node) throw new Error('当前文档已变化，已取消表格缩放');
  const tr=closeHistory(editor.state.tr);
  if (target.axis==='row') {
    let offset=0;for(let r=0;r<target.index;r++)offset+=target.node.child(r).nodeSize;
    const row=target.node.child(target.index),twips=Math.max(1,Math.round((target.row.h+delta)*15));
    tr.setNodeMarkup(target.pos+1+offset,null,{...row.attrs,rowHeight:pixels(twips),tableRowProperties:{...row.attrs.tableRowProperties,rowHeight:{value:twips,rule:'atLeast'}}});
  } else {
    const widths=target.data.columns.map(c=>c.w);widths[target.index]+=delta;if(!target.outer)widths[target.index+1]-=delta;
    const twips=widths.map(width=>Math.max(1,Math.round(width*15))), nextWidths=twips.map(pixels), affected=target.outer?[target.index]:[target.index,target.index+1];
    // Use the engine's TableMap so rowspans/colspans retain logical indices.
    // Only direct cells are visited; nested table widths stay untouched.
    const visited=new Set();
    for(let r=0;r<target.map.height;r++)for(const col of affected){
      const offset=target.map.map[r*target.map.width+col];if(visited.has(offset))continue;visited.add(offset);
      const cell=target.node.nodeAt(offset),start=target.map.colCount(offset),span=cell.attrs.colspan??1,colwidth=nextWidths.slice(start,start+span);
      tr.setNodeMarkup(target.pos+1+offset,null,{...cell.attrs,colwidth,tableCellProperties:{...cell.attrs.tableCellProperties,cellWidth:{value:twips.slice(start,start+span).reduce((sum,w)=>sum+w,0),type:'dxa'}}});
    }
    tr.setNodeMarkup(target.pos,null,{...target.node.attrs,grid:twips.map(col=>({col})),tableLayout:'fixed',tableProperties:{...target.node.attrs.tableProperties,tableLayout:'fixed',tableWidth:{value:twips.reduce((sum,w)=>sum+w,0),type:'dxa'}},userEdited:true});
  }
  // This is the same native dimension authoring as TableResizeOverlay, with
  // one transaction for both adjacent columns and no cell-content replacement.
  tr.setMeta('table-resize',true);editor.dispatch(tr);
  if(editor.state.doc===target.doc)throw new Error('文档保护规则拒绝了表格缩放');
  editor.dispatch(closeHistory(editor.state.tr));
}

/** Caller imports table-resize.css and calls setEditor on every activation.
 * Native layout is the only geometry source. Hover/preview are view-only;
 * pointerup authors attributes once; Escape/cancel/blur never write to PM. */
export function attachTableResize({getEditor,container,isBusy=()=>false,notify=()=>{},record=()=>{}}={}) {
  if(!container?.ownerDocument)throw new Error('表格缩放需要文档容器');
  const document=container.ownerDocument,window=document.defaultView;
  let editor=null,presentation=null,scope=null,drag=null,destroyed=false;
  const guide=document.createElement('div');guide.dataset.officeTableResizeGuide='';guide.dataset.officeUi='table-resize';guide.setAttribute('aria-hidden','true');guide.hidden=true;guide.style.pointerEvents='none';document.body.append(guide);
  function cursor(axis){if(axis)container.dataset.officeTableResizeCursor=axis;else delete container.dataset.officeTableResizeCursor;}
  function clear(){drag=null;guide.hidden=true;guide.remove();cursor(null);document.body.classList.remove('office-table-resizing','office-table-resizing-column','office-table-resizing-row');}
  function available(){try{return !destroyed&&getEditor?.()===editor&&!isBusy()&&writable(editor);}catch{return false;}}
  function nativeHost(){return presentation?.visibleHost??presentation?.element;}
  function eligible(element){const host=nativeHost();return Boolean(host?.contains(element)&&container.contains(host)&&!element.closest('[inert],[hidden],.staging,.parked-stage,.table-preview-host')&&(!element.dataset.layoutStory||element.dataset.layoutStory==='body'));}
  function hit(event){
    if(!available())return null;
    const host=nativeHost();if(!host)return null;
    // Check the innermost painted table first. Do not claim an outer table's
    // divider through an unrelated text/image object on top of it.
    const nearest=event.target?.closest?.('.superdoc-table-fragment');
    // A nested table whose current page has not published boundaries must
    // never fall back to the enclosing table's divider.
    if(nearest&&!nearest.matches(TABLE))return null;
    const origin=nearest;
    const tables=origin?[origin,...[...host.querySelectorAll(TABLE)].filter(t=>t!==origin&&t.contains(origin))]:[];
    for(const table of tables){if(!eligible(table))continue;const found=hitTableResize(table,event.clientX,event.clientY);if(found){try{return capture(editor,found);}catch{return null;}}}
    return null;
  }
  function valid(){
    if(!drag||!available()||drag.editor!==editor||drag.doc!==editor.state.doc||!eligible(drag.element)||drag.element.dataset.tableBoundaries!==drag.metadata)return false;
    const rect=drag.element.getBoundingClientRect();return ['left','top','width','height'].every(key=>Math.abs(rect[key]-drag.rect[key])<.5);
  }
  function paint(event){
    if(!valid()){clear();return;}
    const delta=resizeDelta(drag,event.clientX,event.clientY),visual=drag.data.rtl&&drag.axis==='column'&&!drag.outer?-delta:delta;drag.delta=delta;
    guide.hidden=false;if(!guide.isConnected)document.body.append(guide);
    Object.assign(guide.style,{position:'fixed',left:`${drag.axis==='column'?drag.rect.left+(drag.at+visual)*drag.scaleX:drag.rect.left}px`,top:`${drag.axis==='row'?drag.rect.top+(drag.at+delta)*drag.scaleY:drag.rect.top}px`,width:drag.axis==='column'?'2px':`${drag.rect.width}px`,height:drag.axis==='row'?'2px':`${drag.rect.height}px`});
  }
  function move(event){if(drag){if(event.type.startsWith('mouse')&&drag.pointer||drag.pointerId!=null&&event.pointerId!==drag.pointerId)return;paint(event);event.preventDefault();return;}const found=hit(event);cursor(found?.axis);}
  function down(event){
    if(event.button!==0||event.ctrlKey||event.metaKey||event.altKey)return;
    if(drag){event.preventDefault();event.stopImmediatePropagation();return;}
    const found=hit(event);if(!found)return;
    const page=found.element.closest('.superdoc-page'),parent=found.element.parentElement?.closest(TABLE);
    let cell=found.element.parentElement;while(parent&&cell&&cell.parentElement!==parent)cell=cell.parentElement;
    const bounds=(parent?cell:null)?.getBoundingClientRect()??page?.getBoundingClientRect();
    let right=bounds?.right;
    if(!parent&&page){
      const pageModel=presentation.getPages?.()[Number(page.dataset.pageIndex)],layout=presentation.getLayoutSnapshot?.().layout;
      const width=pageModel?.size?.w??layout?.pageSize?.w;
      if(positive(width)&&Number.isFinite(pageModel?.margins?.right))right-=pageModel.margins.right*bounds.width/width;
    }
    const maxGrowth=Number.isFinite(right)?Math.max(0,(right-found.rect.right)/found.scaleX):8192-found.width;
    drag={...found,startX:event.clientX,startY:event.clientY,delta:0,maxGrowth,pointer:event.type==='pointerdown',pointerId:event.pointerId};
    cursor(found.axis);document.body.classList.add('office-table-resizing',`office-table-resizing-${found.axis}`);paint(event);
    event.preventDefault();event.stopImmediatePropagation();
  }
  function up(event){
    if(!drag||event.type.startsWith('mouse')&&drag.pointer||drag.pointerId!=null&&event.pointerId!==drag.pointerId)return;
    event.preventDefault();event.stopImmediatePropagation();
    if(!valid()){clear();return;}paint(event);const previous=drag,delta=drag?.delta;clear();
    if(previous&&Math.abs(delta)>.5){try{commit(previous,delta);notify(previous.axis==='column'?'已调整列宽；可撤销，尚未保存':'已调整行高；可撤销，尚未保存');record(previous.axis==='column'?'拖动调整表格列宽':'拖动调整表格行高');}catch(error){notify(error.message??String(error),true);}}
  }
  const cancel=()=>clear();
  const key=event=>{if(drag&&event.key==='Escape'){event.preventDefault();event.stopImmediatePropagation();clear();}};
  const visibility=()=>{if(document.visibilityState==='hidden')clear();};
  const changed=()=>{if(drag&&!valid())clear();else if(!available())cursor(null);};
  function setEditor(next){
    clear();for(const event of EVENTS)editor?.off?.(event,changed);for(const event of ['layoutUpdated','zoomChange'])presentation?.off?.(event,cancel);scope?.classList.remove('office-table-resize-owned');
    editor=next;presentation=editor?.presentationEditor;scope=null;
    if(editor&&!destroyed){for(const event of EVENTS)editor.on?.(event,changed);for(const event of ['layoutUpdated','zoomChange'])presentation?.on?.(event,cancel);const host=nativeHost();if(host&&container.contains(host)){scope=host.closest('.super-editor');scope?.classList.add('office-table-resize-owned');}}
  }
  for(const type of ['pointermove','mousemove'])document.addEventListener(type,move,true);
  for(const type of ['pointerdown','mousedown'])document.addEventListener(type,down,true);
  for(const type of ['pointerup','mouseup'])document.addEventListener(type,up,true);
  document.addEventListener('pointercancel',cancel,true);document.addEventListener('keydown',key,true);document.addEventListener('visibilitychange',visibility);window.addEventListener('blur',cancel);window.addEventListener('resize',cancel);document.addEventListener('scroll',cancel,true);
  setEditor(getEditor?.());
  return{setEditor,cancel,destroy(){if(destroyed)return;setEditor(null);destroyed=true;guide.remove();for(const type of ['pointermove','mousemove'])document.removeEventListener(type,move,true);for(const type of ['pointerdown','mousedown'])document.removeEventListener(type,down,true);for(const type of ['pointerup','mouseup'])document.removeEventListener(type,up,true);document.removeEventListener('pointercancel',cancel,true);document.removeEventListener('keydown',key,true);document.removeEventListener('visibilitychange',visibility);window.removeEventListener('blur',cancel);window.removeEventListener('resize',cancel);document.removeEventListener('scroll',cancel,true);}};
}
