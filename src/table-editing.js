const GUIDES = '[data-office-table-guides]';
const EVENTS = ['documentModeChange', 'destroy'];
const EPSILON = .25;
const number = value => Number.parseFloat(value);

function visibleBorder(style, side) {
  const kind = style.getPropertyValue(`border-${side}-style`);
  const color = style.getPropertyValue(`border-${side}-color`);
  return kind && !['none', 'hidden'].includes(kind) && number(style.getPropertyValue(`border-${side}-width`)) > 0 &&
    color !== 'transparent' && !/rgba\([^)]*,\s*0(?:\.0+)?\s*\)/.test(color);
}

// Use painted cell rectangles rather than the logical grid: a merged cell has
// no internal row/column edge. Coordinates stay in the table's CSS space, so
// the painter's parent zoom/scroll transforms apply without another conversion.
function cellEdges(table, view) {
  const edges = [];
  for (const cell of table.children) {
    if (cell.matches(GUIDES) || cell.localName !== 'div' || cell.style.position !== 'absolute' || cell.style.overflow !== 'hidden' && !cell.style.paddingLeft) continue;
    const style = view.getComputedStyle(cell);
    // Compound borders are painted in the immediately following sibling; the
    // native cell's CSS color is made transparent to avoid a second rule.
    const compound = cell.nextElementSibling?.matches('.superdoc-compound-border-rect') ? view.getComputedStyle(cell.nextElementSibling) : null;
    if (style.display === 'none' || style.visibility === 'hidden') continue;
    const [x,y,w,h] = ['left','top','width','height'].map(key => number(cell.style[key]));
    if (![x,y,w,h].every(Number.isFinite) || w <= 0 || h <= 0) continue;
    for (const [side,axis,at,from,to] of [['top','h',y,x,x+w],['bottom','h',y+h,x,x+w],['left','v',x,y,y+h],['right','v',x+w,y,y+h]]) {
      edges.push({ axis,at,from,to,visible:visibleBorder(style,side) || Boolean(compound && visibleBorder(compound,side)) });
    }
  }
  return edges;
}

function guideSegments(edges) {
  const groups=[];
  for(const edge of edges) {
    let group=groups.find(item=>item.axis===edge.axis && Math.abs(item.at-edge.at)<EPSILON);
    if(!group) groups.push(group={axis:edge.axis,at:edge.at,edges:[]});
    group.edges.push(edge);
  }
  const result=[];
  for(const group of groups) {
    const points=[...new Set(group.edges.flatMap(edge=>[edge.from,edge.to]))].sort((a,b)=>a-b);
    let previous=null;
    for(let i=0;i<points.length-1;i++) {
      const from=points[i],to=points[i+1],mid=(from+to)/2;
      const owners=group.edges.filter(edge=>edge.from<=mid && edge.to>=mid);
      if(!owners.length || owners.some(edge=>edge.visible)) { previous=null;continue; }
      if(previous && Math.abs(previous.to-from)<EPSILON) previous.to=to;
      else { previous={axis:group.axis,at:group.at,from,to};result.push(previous); }
    }
  }
  return result;
}

/** View-only editing chrome. Native text selection, cell selection, resize and
 * drawing retain all pointer ownership; this adapter installs no input hooks. */
export function attachTableEditing({ getEditor, container }) {
  const document=container.ownerDocument, view=document.defaultView;
  let editor=null, frame=0, destroyed=false;
  const clear=()=>container.querySelectorAll(GUIDES).forEach(node=>node.remove());
  function paint() {
    frame=0;clear();
    if(destroyed || !editor || editor.isDestroyed || getEditor()!==editor || editor.options?.documentMode==='viewing') return;
    for(const table of container.querySelectorAll('.superdoc-table-fragment')) {
      if(table.closest('.staging,.table-preview-host,[inert]') || table.dataset.layoutStory && table.dataset.layoutStory!=='body') continue;
      const width=number(table.style.width),height=number(table.style.height);
      if(![width,height].every(value=>Number.isFinite(value)&&value>0)) continue;
      const segments=guideSegments(cellEdges(table,view));
      if(!segments.length) continue;
      const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
      svg.setAttribute('data-office-table-guides','');svg.setAttribute('data-office-ui','table-guides');svg.setAttribute('aria-hidden','true');
      svg.setAttribute('viewBox',`0 0 ${width} ${height}`);svg.setAttribute('preserveAspectRatio','none');
      Object.assign(svg.style,{position:'absolute',left:'0px',top:'0px',width:'100%',height:'100%',pointerEvents:'none',overflow:'visible'});
      for(const edge of segments) {
        const line=document.createElementNS(svg.namespaceURI,'line');
        const values=edge.axis==='h'?[edge.from,edge.at,edge.to,edge.at]:[edge.at,edge.from,edge.at,edge.to];
        ['x1','y1','x2','y2'].forEach((key,index)=>line.setAttribute(key,String(values[index])));
        line.setAttribute('vector-effect','non-scaling-stroke');line.setAttribute('stroke','rgba(122, 135, 151, 0.48)');
        line.setAttribute('stroke-width','1');line.setAttribute('stroke-dasharray','3 3');
        svg.append(line);
      }
      table.append(svg);
    }
  }
  const schedule=()=>{if(!destroyed&&!frame)frame=view.requestAnimationFrame(paint);};
  // Virtualization mounts pages on scroll without changing document layout.
  // Observe only native table mounts/changes and stage promotion. Ignoring our
  // SVG nodes keeps a paint from scheduling another paint of its own output.
  const observer=new view.MutationObserver(records=>{
    for(const record of records) {
      if(record.type==='attributes') {
        if(record.attributeName==='inert' || record.target.matches('.engine-stage,.parked-stage')) {schedule();return;}
        continue;
      }
      for(const node of [...record.addedNodes,...record.removedNodes]) {
        if(node.nodeType!==1 || node.matches(GUIDES) || node.closest(GUIDES)) continue;
        if(node.matches('.superdoc-table-fragment') || node.querySelector('.superdoc-table-fragment') || record.target.closest?.('.superdoc-table-fragment')) {schedule();return;}
      }
    }
  });
  observer.observe(container,{subtree:true,childList:true,attributes:true,attributeFilter:['class','inert']});
  // The workspace makes its viewport inert while opening. That viewport is
  // outside #documents; unlocking it must repaint even when layout is ready.
  for(let ancestor=container.parentElement;ancestor;ancestor=ancestor.parentElement) {
    observer.observe(ancestor,{attributes:true,attributeFilter:['inert']});
  }
  function setEditor(next) {
    if(frame)view.cancelAnimationFrame(frame);frame=0;clear();
    if(editor) {for(const event of EVENTS)editor.off?.(event,schedule);editor.presentationEditor?.off?.('layoutUpdated',schedule);}
    editor=next;
    if(editor&&!destroyed) {for(const event of EVENTS)editor.on?.(event,schedule);editor.presentationEditor?.on?.('layoutUpdated',schedule);schedule();}
  }
  setEditor(getEditor());
  return { setEditor, destroy() { if(destroyed)return;observer.disconnect();setEditor(null);destroyed=true; } };
}


