import { captureLayout, setParagraphLayout, setTableLayout } from './basic-layout.js';
import { captureEditingScope, findMatches, navigateMatch, replaceMatches } from './basic-editing.js';
import { listImages, captureSelectedImage, selectImage, insertImage, resizeImage, cropImage, resetImageCrop, setImageInline, validateImageSource } from './basic-image.js';
import { readPageSettings, applyPageSettings, capturePrintSnapshot } from './basic-page.js';
import { createFloatingPanel } from './floating-panel.js';
import './basic-workbench.css';

// The controls delegate to bounded document operations; no HTML-to-DOCX rewrite.
export function attachBasicWorkbench({ container, getEditor, getEngine, host, isBusy, onNew, notify, record }) {
  const document=container.ownerDocument,$=id=>document.getElementById(id);
  const bar=$('office-actions');
  if(!bar)throw new Error('常用工具栏未初始化');
  const tools=document.createElement('div');tools.className='workspace-basic-tools';
  tools.innerHTML=[['find','⌕','查找','查找与替换'],['paragraph','¶','段落','段落设置'],['table','▦','表格','表格设置'],['image','▧','图片','图片设置'],['page','▤','页面','页面设置'],['print','⎙','打印','打印与PDF']].map(([id,symbol,label,title])=>`<button id="office-${id}" title="${title}" type="button"><span class="rail-symbol" aria-hidden="true">${symbol}</span><span>${label}</span></button>`).join('')+'<button id="office-find-restore" type="button" title="恢复查找与替换" aria-label="恢复查找与替换" hidden><span class="rail-symbol" aria-hidden="true">⌕</span><span>恢复</span></button>';
  bar.append(tools);
  // Keep the native document caret when a toolbar button is pressed.
  const keepCaret=event=>{if(event.target.closest('button'))event.preventDefault();};
  bar.addEventListener('mousedown',keepCaret);
  const drawer=$('workspace-drawer'),panelNames={...($('agent-panel')?{agent:'AI 文档助手'}:{}),edit:'结构化修改',format:'格式偏好',draft:'规范与草稿'};
  function closeDrawer(){drawer.hidden=true;for(const name of Object.keys(panelNames)){$(`tab-${name}`).classList.remove('active');$(`tab-${name}`).setAttribute('aria-selected','false');}}
  function openDrawer(name){if(!panelNames[name])throw new Error('未知工具面板');drawer.hidden=false;$('workspace-drawer-title').textContent=panelNames[name];for(const other of Object.keys(panelNames)){$(`${other}-panel`).hidden=other!==name;$(`tab-${other}`).classList.toggle('active',other===name);$(`tab-${other}`).setAttribute('aria-selected',String(other===name));}}
  for(const name of Object.keys(panelNames))$(`tab-${name}`).onclick=()=>{if(!drawer.hidden&&$(`tab-${name}`).getAttribute('aria-selected')==='true')closeDrawer();else openDrawer(name);};
  $('workspace-drawer-close').onclick=closeDrawer;
  const dialogs=[];
  function dialog(id,title,html){const el=document.createElement('dialog');el.id=id;el.className='basic-dialog';el.innerHTML=`<div class="basic-dialog-title"><strong>${title}</strong><button type="button" data-close>关闭</button></div>${html}`;el.querySelector('[data-close]').onclick=()=>el.close();document.body.append(el);dialogs.push(el);return el;}
  const field=(id,label,type='number',extra='')=>`<label for="${id}">${label}</label><input id="${id}" type="${type}" ${extra}>`;
  const select=(id,label,values)=>`<label for="${id}">${label}</label><select id="${id}">${values.map(([v,t])=>`<option value="${v}">${t}</option>`).join('')}</select>`;
  const safe=action=>async(...args)=>{try{if(isBusy())throw new Error('请等待当前操作完成');await action(...args);}catch(error){notify(error.message,true);}};
  let activeEditor=getEditor(),generation=0;
  const editor=()=>{const e=getEditor();if(!e)throw new Error('文档尚未准备好');if(e!==activeEditor){setEditor(e);throw new Error('文档已切换，旧操作已过期，请重新打开工具');}return e;};
  const done=(text,el)=>{el?.close();notify(text);record(text);};
  let scopes, found=null, index=0;
  const findHint='按字面匹配，不使用正则表达式；不跨段落。正文修改后请重新打开查找。';
  const clearFind=()=>{scopes=null;found=null;index=0;};
  const findPanel=createFloatingPanel({document,id:'office-find-dialog',title:'查找与替换',dock:$('office-find-restore'),onClose:clearFind,html:field('find-needle','查找文字','text','maxlength="500"')+field('find-replacement','替换为','text','maxlength="10000"')+select('find-scope','范围',[['document','全文正文（含表格）'],['selection','打开面板时的选区']])+'<div class="basic-buttons"><button id="find-run">查找</button><button id="find-previous">上一个</button><button id="find-next">下一个</button><button id="find-replace">替换当前</button><button id="find-replace-all">全部替换</button></div><p id="find-status" class="hint" role="status"></p>'});
  const openFind=()=>{const e=editor();scopes={document:captureEditingScope(e,'document')};try{scopes.selection=captureEditingScope(e,'selection');}catch{}found=null;index=0;$('find-scope').value='document';$('find-status').textContent=findHint;findPanel.show();$('find-needle').focus();};
  $('office-find').onclick=safe(openFind);
  function search(){if(!scopes)throw new Error('查找范围已过期，请重新打开查找');const scope=scopes[$('find-scope').value];if(!scope)throw new Error('打开面板前请先选中文字');found=findMatches(editor(),$('find-needle').value,scope);index=0;$('find-status').textContent=`找到 ${found.matches.length} 处`;return found;}
  function go(){if(!found?.matches.length)return;navigateMatch(editor(),found,index);$('find-status').textContent=`第 ${index+1} / ${found.matches.length} 处`;}
  $('find-run').onclick=safe(()=>{search();go();});
  for(const [id,offset] of [['find-next',1],['find-previous',-1]])$(id).onclick=safe(()=>{if(!found)search();if(found.matches.length){index=(index+offset+found.matches.length)%found.matches.length;go();}});
  for(const [id,all]of[['find-replace',false],['find-replace-all',true]])$(id).onclick=safe(()=>{if(!found)search();const count=replaceMatches(editor(),found,$('find-replacement').value,all?null:index);found=null;scopes.document=captureEditingScope(editor(),'document');delete scopes.selection;$('find-status').textContent=`已替换 ${count} 处；可撤销。选区范围修改后需重新打开面板。`;record(`替换${count}处文字`);});
  for(const id of ['find-needle','find-scope'])$(id).addEventListener('input',()=>{found=null;});

  const paragraphDialog=dialog('office-paragraph-dialog','段落设置','<p class="hint">应用于光标段落或打开面板时选中的段落。留空表示不修改；缩进单位厘米，段距单位磅。</p><div class="basic-grid">'+field('paragraph-left','左缩进 (cm)','number','min="0" max="20" step="0.1"')+field('paragraph-right','右缩进 (cm)','number','min="0" max="20" step="0.1"')+field('paragraph-first','首行缩进 (cm)','number','min="0" max="20" step="0.1"')+field('paragraph-before','段前 (pt)','number','min="0" max="144" step="1"')+field('paragraph-after','段后 (pt)','number','min="0" max="144" step="1"')+field('paragraph-line','行距 (倍)','number','min="0.5" max="4" step="0.1"')+'</div><button id="paragraph-apply" class="primary">应用到所选段落</button>');
  let layoutSnapshot;
  $('office-paragraph').onclick=safe(()=>{layoutSnapshot=captureLayout(editor());paragraphDialog.querySelectorAll('input').forEach(el=>el.value='');paragraphDialog.showModal();});
  $('paragraph-apply').onclick=safe(()=>{const patch={};for(const[id,key]of[['left','leftCm'],['right','rightCm'],['first','firstLineCm'],['before','beforePt'],['after','afterPt'],['line','lineSpacing']])if($(`paragraph-${id}`).value!=='')patch[key]=Number($(`paragraph-${id}`).value);setParagraphLayout(editor(),layoutSnapshot,patch);done('已设置段落，可撤销',paragraphDialog);});

  const tableDialog=dialog('office-table-dialog','简单表格','<p class="hint">先在单元格内定位。增删行列由内核执行；边框作用于整表，对齐作用于当前单元格，列宽作用于当前列。删除内容可撤销。</p><div class="basic-buttons"><button id="table-add-row">增一行</button><button id="table-delete-row">删本行</button><button id="table-add-column">增一列</button><button id="table-delete-column">删本列</button></div>'+select('table-border','整表边框',[['','不修改'],['grid','完整网格'],['none','无边框']])+field('table-column-width','当前列宽 (px)','number','min="24" max="800"')+select('table-horizontal','当前单元格水平对齐',[['','不修改'],['left','左'],['center','居中'],['right','右'],['justify','两端']])+select('table-vertical','当前单元格垂直对齐',[['','不修改'],['top','上'],['center','居中'],['bottom','下']])+'<button id="table-apply" class="primary">应用表格设置</button>');
  let tableSnapshot;
  $('office-table').onclick=safe(()=>{tableSnapshot=captureLayout(editor());tableDialog.querySelectorAll('input,select').forEach(el=>el.value='');tableDialog.showModal();});
  for(const[id,command]of[['add-row','addRowAfter'],['delete-row','deleteRow'],['add-column','addColumnAfter'],['delete-column','deleteColumn']])$(`table-${id}`).onclick=safe(()=>{const e=editor();captureLayout(e);if(tableSnapshot?.editor!==e||e.state.doc!==tableSnapshot.doc)throw new Error('操作已过期，请重新打开表格面板');if(!e.commands[command]())throw new Error('请先在可编辑表格中定位');done('已修改表格，可撤销',tableDialog);});
  $('table-apply').onclick=safe(()=>{const patch={};for(const[id,key]of[['border','borders'],['horizontal','horizontal'],['vertical','vertical']])if($(`table-${id}`).value)patch[key]=$(`table-${id}`).value;if($('table-column-width').value)patch.columnWidthPx=Number($('table-column-width').value);setTableLayout(editor(),tableSnapshot,patch);done('已设置表格，可撤销',tableDialog);});

  const pageDialog=dialog('office-page-dialog','页面设置',select('page-paper','纸张',[['A4','A4'],['Letter','Letter'],['Custom','保持当前自定义尺寸']])+select('page-orientation','方向',[['portrait','纵向'],['landscape','横向']])+'<div class="basic-grid">'+['top','right','bottom','left'].map((k,i)=>field(`page-${k}`,['上边距','右边距','下边距','左边距'][i]+' (cm)','number','min="0" max="15" step="0.1"')).join('')+'</div><p class="hint">应用于光标所在节；不改变正文。多节文档各节设置独立。</p><button id="page-apply" class="primary">应用页面设置</button>');
  let pageSnapshot;
  $('office-page').onclick=safe(()=>{const e=editor(),value=readPageSettings(e);if(!value)throw new Error('请将光标放在单一正文节中');pageSnapshot={editor:e,doc:e.state.doc};$('page-paper').value=value.paper;$('page-orientation').value=value.orientation;for(const[k,v]of Object.entries(value.marginsCm))$(`page-${k}`).value=Number(v.toFixed(2));pageDialog.showModal();});
  $('page-apply').onclick=safe(()=>{const e=editor();if(pageSnapshot?.editor!==e||e.state.doc!==pageSnapshot.doc)throw new Error('页面设置已过期，请重新打开');applyPageSettings(e,{...($('page-paper').value!=='Custom'?{paper:$('page-paper').value}:{}),orientation:$('page-orientation').value,marginsCm:Object.fromEntries(['top','right','bottom','left'].map(k=>[k,Number($(`page-${k}`).value)]))});done('已设置页面，可撤销',pageDialog);});

  const printDialog=dialog('office-print-dialog','DOCX 页面交付','<p class="hint">使用当前含未保存修改的排版页面；不打印工具栏和侧栏。预览不会保存DOCX，取消打印或PDF另存也不会清除“未保存”。混合纸张的系统打印如不支持会明确提示。</p><div class="basic-buttons"><button id="print-preview">打印预览</button><button id="print-native">打印…</button><button id="print-pdf">导出 PDF…</button></div>');
  let printContext;
  const openPrint=()=>{printContext={editor:editor(),generation};printDialog.showModal();};
  $('office-print').onclick=safe(openPrint);
  for(const[id,method]of[['preview','previewPrint'],['native','printDocument'],['pdf','exportPdf']])$(`print-${id}`).onclick=safe(async()=>{
    if(!host?.[method])throw new Error('请在桌面版使用打印和PDF交付');
    const sourceEditor=editor(),sourceGeneration=generation;
    if(printContext?.editor!==sourceEditor||printContext.generation!==generation)throw new Error('打印目标已过期，请重新打开');
    const sourceEngine=getEngine(),sourceDoc=sourceEditor.state.doc,source=container.querySelector('.engine-stage:not(.staging):not([hidden])');
    const buttons=[...printDialog.querySelectorAll('.basic-buttons button')];buttons.forEach(button=>button.disabled=true);notify('正在准备当前页面…');
    try{
      const snapshot=await capturePrintSnapshot(source,{title:$('filename').textContent});
      if(generation!==sourceGeneration||editor()!==sourceEditor||getEngine()!==sourceEngine||sourceEditor.state.doc!==sourceDoc||!source?.isConnected)throw new Error('文档在准备页面期间发生变化，请重新打印');
      const result=await host[method](snapshot);notify(result?.canceled?'已取消；文档未改变':'页面交付操作已完成；DOCX保存状态保持');
    }finally{buttons.forEach(button=>button.disabled=false);}
  });

  // S07 image controls are wired after the adapter API is initialized below.
  const imageDialog=dialog('office-image-dialog','图片',select('image-select','文档图片',[])+'<div class="basic-buttons"><button id="image-locate">定位图片</button><button id="image-insert">插入 PNG / JPEG…</button></div><input type="file" id="image-file" accept="image/png,image/jpeg" hidden><div class="basic-grid">'+field('image-width','宽度 (px)','number','min="1" max="5000"')+field('image-height','高度 (px)','number','min="1" max="5000"')+'</div><label class="basic-checkbox"><input id="image-aspect" type="checkbox" checked>保持宽高比（以宽度为准）</label><button id="image-resize">设置尺寸</button><div class="basic-grid">'+['top','right','bottom','left'].map((k,i)=>field(`crop-${k}`,['上','右','下','左'][i]+'裁剪 (%)','number','min="0" max="90" value="0"')).join('')+'</div><div class="basic-buttons"><button id="image-crop">应用可编辑裁剪</button><button id="image-reset">重置裁剪</button><button id="image-inline">随文字排列</button></div><p id="image-status" class="hint">保留原图资源，裁剪保存为DOCX图片属性。</p>');
  let imageSnapshot;
  function imageFields(){if(!imageSnapshot)return;$('image-select').value=imageSnapshot.id;$('image-width').value=imageSnapshot.width;$('image-height').value=imageSnapshot.height;$('image-aspect').checked=imageSnapshot.lockAspectRatio;for(const side of ['top','right','bottom','left'])$(`crop-${side}`).value=imageSnapshot.crop?.[side]??0;}
  function updateImages(){const images=listImages(editor());$('image-select').replaceChildren(...images.map((image,i)=>new Option(`图片 ${i+1}`,image.id)));return images;}
  $('office-image').onclick=safe(()=>{updateImages();try{imageSnapshot=captureSelectedImage(editor());imageFields();}catch{imageSnapshot=null;}imageDialog.showModal();});
  $('image-locate').onclick=safe(()=>{selectImage(editor(),$('image-select').value);imageSnapshot=captureSelectedImage(editor());imageFields();});
  $('image-insert').onclick=()=>$('image-file').click();
  $('image-file').onchange=safe(async()=>{const file=$('image-file').files[0];$('image-file').value='';if(!file)return;
    const insertionEditor=editor(),insertionDoc=insertionEditor.state.doc,insertionSelection=insertionEditor.state.selection,insertionGeneration=generation;
    if(file.size>8*1024*1024||!['image/png','image/jpeg'].includes(file.type))throw new Error('请选择8MiB以内的PNG或JPEG');
    const src=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(new Error('读取图片失败'));reader.readAsDataURL(file);});
    validateImageSource(src);const bitmap=new Image();bitmap.src=src;await bitmap.decode();
    if(generation!==insertionGeneration||editor()!==insertionEditor||insertionEditor.state.doc!==insertionDoc||!insertionEditor.state.selection.eq(insertionSelection))throw new Error('插入位置已过期，请重新选择图片');
    await insertImage(insertionEditor,src,{width:Math.min(bitmap.naturalWidth,500),height:Math.min(bitmap.naturalWidth,500)*bitmap.naturalHeight/bitmap.naturalWidth});updateImages();done('已插入图片，可撤销',imageDialog);});
  $('image-resize').onclick=safe(()=>{const keepAspectRatio=$('image-aspect').checked;resizeImage(editor(),imageSnapshot,{width:Number($('image-width').value),...(!keepAspectRatio?{height:Number($('image-height').value)}:{}),keepAspectRatio});done('已调整图片尺寸，可撤销',imageDialog);});
  $('image-crop').onclick=safe(()=>{cropImage(editor(),imageSnapshot,Object.fromEntries(['top','right','bottom','left'].map(k=>[k,Number($(`crop-${k}`).value)])));done('已裁剪图片，可重置并撤销',imageDialog);});
  $('image-reset').onclick=safe(()=>{resetImageCrop(editor(),imageSnapshot);done('已重置裁剪',imageDialog);});
  $('image-inline').onclick=safe(()=>{setImageInline(editor(),imageSnapshot);done('图片已随文字排列',imageDialog);});

  function setEditor(next=getEditor()){
    activeEditor=next;generation++;
    layoutSnapshot=null;tableSnapshot=null;pageSnapshot=null;imageSnapshot=null;printContext=null;
    findPanel.close();$('find-needle').value='';$('find-replacement').value='';$('find-scope').value='document';$('find-status').textContent=findHint;
    for(const el of dialogs)if(el.open)el.close();
    $('image-file').value='';
  }
  const openTool=name=>{if(panelNames[name]){openDrawer(name);return;}if(name==='find')return openFind();if(name==='new')return onNew();const button=$(`office-${name}`);if(!button||!tools.contains(button))throw new Error('未知文档工具');return button.onclick();};
  const keydown=event=>{if(!(event.ctrlKey||event.metaKey)||event.altKey||event.isComposing||!getEditor()?.view.dom.contains(event.target))return;const key=event.key.toLowerCase();if(key==='f'||key==='h'){event.preventDefault();safe(openFind)();}else if(key==='p'){event.preventDefault();safe(openPrint)();}};
  document.addEventListener('keydown',keydown,true);
  return {setEditor,openFind:safe(openFind),openTool:safe(openTool),closeDrawer,destroy(){generation++;document.removeEventListener('keydown',keydown,true);bar.removeEventListener('mousedown',keepCaret);tools.remove();findPanel.destroy();dialogs.forEach(el=>el.remove());closeDrawer();for(const name of Object.keys(panelNames))$(`tab-${name}`).onclick=null;$('workspace-drawer-close').onclick=null;}};
}
