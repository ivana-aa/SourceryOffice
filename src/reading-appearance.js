// Reading colors belong to the display DOM, never to the editor model or DOCX.
const suspensionCounts=new WeakMap();
export function suspendReadingAppearance(document){
 const root=document.documentElement;
 suspensionCounts.set(document,(suspensionCounts.get(document)??0)+1);
 root.setAttribute('data-so-reading-suspended','');
 let released=false;
 return()=>{if(released)return;released=true;const count=(suspensionCounts.get(document)??1)-1;if(count)suspensionCounts.set(document,count);else{suspensionCounts.delete(document);root.removeAttribute('data-so-reading-suspended');}};
}
export const appearanceIcon=kind=>`<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">${kind==='dark'?'<path d="M20.3 15.2A8.7 8.7 0 0 1 8.8 3.7 8.8 8.8 0 1 0 20.3 15.2Z"/>':kind==='light'?'<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4m0-14.2-1.4 1.4M6.3 17.7l-1.4 1.4"/>':kind==='eye'?'<path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>':'<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8m-4-4v4"/>'}</svg>`;
// Both interface and document switches use one animation and reduced-motion lifecycle.
export function createAppearanceIconAnimator({document,iconWindow}){
 const reduced=document.defaultView.matchMedia?.('(prefers-reduced-motion: reduce)');
 let animations=[],generation=0,kind;
 function cancel(){generation++;for(const animation of animations)animation.cancel();animations=[];iconWindow.querySelectorAll('[data-exiting]').forEach(node=>node.remove());}
 function render(next,animate=false){
  if(next===kind)return;kind=next;const outgoing=iconWindow.querySelector('[data-current]');cancel();
  const incoming=document.createElement('span');incoming.className='so-theme-icon';incoming.dataset.current='';incoming.innerHTML=appearanceIcon(next);iconWindow.append(incoming);
  if(!outgoing)return;outgoing.removeAttribute('data-current');outgoing.dataset.exiting='';
  if(!animate||reduced?.matches||typeof incoming.animate!=='function'){outgoing.remove();return;}
  const options={duration:220,easing:'cubic-bezier(0.05, 0.7, 0.1, 1)',fill:'both'},version=generation;
  animations=[incoming.animate([{transform:'translateY(24px)',opacity:0},{transform:'translateY(0)',opacity:1}],options),outgoing.animate([{transform:'translateY(0)',opacity:1},{transform:'translateY(-24px)',opacity:0}],options)];
  Promise.allSettled(animations.map(animation=>animation.finished)).then(()=>{if(version!==generation)return;for(const animation of animations)animation.cancel();animations=[];outgoing.remove();});
 }
 const motionChanged=()=>{if(reduced.matches)cancel();};reduced?.addEventListener?.('change',motionChanged);
 return{render,destroy(){cancel();reduced?.removeEventListener?.('change',motionChanged);}};
}
const rgb=value=>{const match=/^rgba?\(\s*([\d.]+)[, ]+([\d.]+)[, ]+([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)$/.exec(value);return match&&(!match[4]||Number(match[4])>.95)?match.slice(1,4).map(Number):null;};
const darkNeutral=value=>{const c=rgb(value);return c&&Math.max(...c)<85&&Math.max(...c)-Math.min(...c)<12;};
const whiteNeutral=value=>{const c=rgb(value);return c&&Math.min(...c)>245&&Math.max(...c)-Math.min(...c)<9;};
const markers=['ink','paper','border-top','border-right','border-bottom','border-left'];
const pageSelector='.superdoc-page,.super-editor,.ProseMirror';
const contentSelector='.superdoc-page,.ProseMirror';
// Native selection, resize handles and ARIA announcements live beside pages.
// Repainting those surfaces changes no source document colors. In particular,
// the image adapter repeatedly toggles ownership on the enclosing editor.
const transientClasses=new Set(['ProseMirror-focused','office-image-native-resize-owned']);
const sourceClasses=value=>(value??'').split(/\s+/).filter(name=>name&&!transientClasses.has(name)).sort().join(' ');
export function attachReadingAppearance({document,preferences,locale=preferences.get().locale??'zh-CN'}){
 const win=document.defaultView,root=document.documentElement,container=document.getElementById('documents');
 const requestFrame=win.requestAnimationFrame?.bind(win)??(callback=>win.setTimeout(callback,0));
 const cancelFrame=win.cancelAnimationFrame?.bind(win)??win.clearTimeout.bind(win);
 let state={documentTheme:'light',eyeComfort:false,...preferences.get().reading},destroyed=false,frame=null;
 const controls=document.createElement('div');controls.id='so-reading-controls';controls.dataset.officeUi='';controls.setAttribute('role','group');
 controls.innerHTML='<button id="so-document-theme" type="button"><span class="so-theme-icon-window" aria-hidden="true"></span></button><button id="so-eye-comfort" type="button"></button>';
 // Keep the controller outside document toolbars: tab activation hides those.
 const toolbar=document.getElementById('toolbar-area');if(toolbar)toolbar.after(controls);else document.body.append(controls);
 const themeButton=controls.querySelector('#so-document-theme'),eyeButton=controls.querySelector('#so-eye-comfort'),iconWindow=themeButton.firstElementChild;
 eyeButton.innerHTML=appearanceIcon('eye');
 const iconAnimator=createAppearanceIconAnimator({document,iconWindow});
 function labels(){
  const english=locale==='en-US',dark=state.documentTheme==='dark',active=!dark&&state.eyeComfort;
  controls.setAttribute('aria-label',english?'Document appearance':'文档阅读外观');
  themeButton.title=english?(dark?'Document dark · switch to light':'Document light · switch to dark'):(dark?'文档深色 · 切换为浅色':'文档浅色 · 切换为深色');themeButton.setAttribute('aria-label',themeButton.title);themeButton.setAttribute('aria-pressed',String(dark));
  eyeButton.disabled=dark;eyeButton.title=english?(dark?'Eye comfort is available in document light mode':'Eye comfort'):(dark?'护眼模式仅在文档浅色下可用':'护眼模式');eyeButton.setAttribute('aria-label',eyeButton.title);eyeButton.setAttribute('aria-pressed',String(active));
 }
 function display(animate=false){root.dataset.soDocumentTheme=state.documentTheme;root.dataset.soEyeComfort=String(state.documentTheme==='light'&&state.eyeComfort);labels();iconAnimator.render(state.documentTheme,animate);}
 function mark(node){
  if(node.matches('img,svg,canvas')||node.closest('svg,[data-office-ui]'))return;
  const css=win.getComputedStyle(node);
  const values={ink:darkNeutral(css.color),paper:whiteNeutral(css.backgroundColor)};
  for(const side of ['top','right','bottom','left'])values[`border-${side}`]=darkNeutral(css.getPropertyValue(`border-${side}-color`));
  for(const name of markers){const attr=`data-so-reading-${name}`;if(values[name]){if(!node.hasAttribute(attr))node.setAttribute(attr,'');}else node.removeAttribute(attr);}
 }
 function refresh(){
  if(destroyed||!container)return;
  const restore=suspendReadingAppearance(document);
  try{for(const node of container.querySelectorAll('*'))if(node.matches(pageSelector)||node.closest(pageSelector))mark(node);}
  finally{restore();observer?.takeRecords();}
 }
 function schedule(){if(destroyed||frame!==null)return;frame=requestFrame(()=>{frame=null;refresh();});}
 function containsSource(node){
  return node.nodeType===1&&!node.matches('img,svg,canvas')&&!node.closest('svg,[data-office-ui]')&&Boolean(node.closest(contentSelector)||node.querySelector(contentSelector));
 }
 function sourceMutation(record){
  if(record.type==='attributes'){
   if(record.attributeName==='class'&&sourceClasses(record.oldValue)===sourceClasses(record.target.getAttribute('class')))return false;
   return containsSource(record.target);
  }
  if(record.target.nodeType===1&&record.target.closest(contentSelector))return true;
  return [...record.addedNodes,...record.removedNodes].some(containsSource);
 }
 const observer=container&&win.MutationObserver?new win.MutationObserver(records=>{if(records.some(sourceMutation))schedule();}):null;
 observer?.observe(container,{subtree:true,childList:true,attributes:true,attributeOldValue:true,attributeFilter:['style','class','color','bgcolor']});
 function sync(next){
  const previous=state,readingChanged=previous.documentTheme!==next.reading.documentTheme||previous.eyeComfort!==next.reading.eyeComfort;
  state={...next.reading};locale=next.locale??locale;if(!readingChanged){labels();return;}
  display(previous.documentTheme!==state.documentTheme);refresh();win.dispatchEvent(new win.CustomEvent('so-reading-appearance-changed',{detail:{...state}}));
 }
 const unsubscribe=preferences.subscribe?.(sync);
 function set(patch){
  if(destroyed)throw new Error('阅读外观已关闭');
  if(!patch||typeof patch!=='object'||Array.isArray(patch)||Object.keys(patch).some(key=>!['documentTheme','eyeComfort'].includes(key)))throw new Error('阅读外观参数无效');
  const next=preferences.set({reading:patch});if(!unsubscribe)sync(next);return {...state};
 }
 themeButton.onclick=()=>set({documentTheme:state.documentTheme==='light'?'dark':'light'});eyeButton.onclick=()=>{if(!eyeButton.disabled)set({eyeComfort:!state.eyeComfort});};
 display();refresh();
 return{getState:()=>({...state}),set,refresh,setLocale(value){locale=value;labels();},destroy(){if(destroyed)return;destroyed=true;unsubscribe?.();observer?.disconnect();if(frame!==null)cancelFrame(frame);iconAnimator.destroy();controls.remove();delete root.dataset.soDocumentTheme;delete root.dataset.soEyeComfort;for(const node of container?.querySelectorAll('*')??[])for(const name of markers)node.removeAttribute(`data-so-reading-${name}`);}};
}
