import projectLicense from '../LICENSE?raw';
import { SuperDoc } from 'superdoc';
import {installFontOutlines} from './font-outlines.js';
import 'superdoc/style.css';
import { createSession } from './session.js';
import { createFileController } from './file-controller.js';
import {saveWithReviewPrompt} from './save-flow.js';
import {attachDocumentTabReorder} from './document-tab-reorder.js';
import { attachImeAnchor } from './ime-anchor.js';
import { createTableDrawing } from './table-draw.js';
import { attachDocumentZoom } from './document-zoom.js';
import {attachStatusZoom} from './status-zoom.js';
import {selectDocumentBody} from './document-scope.js';
import { attachTableDiagonals } from './table-diagonals.js';
import { attachFormatPanel } from './format-panel.js';
import { attachDocumentCenter } from './document-center.js';
import { attachBasicWorkbench } from './basic-workbench.js';
import { attachPageSettings } from './basic-page.js';
import { attachProtectionGuard } from './protection-guard.js';
import { attachHighlightMemory } from './highlight-memory.js';
import { parkDocument, resumeDocument } from './document-activation.js';
import { attachPasteOptions } from './paste-options.js';
import {attachUiLanguage,toolbarTexts} from './ui-language.js';
import {attachImageContextMenu} from './image-context-menu.js';
import {attachImageResize} from './image-resize.js';
import {attachImageMove} from './image-move.js';
import {attachFileDrop} from './file-drop.js';
import {attachAgentPanel} from './agent-panel.js';
import * as fieldLayout from './field-layout.js';
import {attachShellUi} from './shell-ui.js';
import {attachWindowDrag} from './window-drag.js';
import {attachModuleToolbar} from './module-toolbar.js';
import {attachInterfaceThemeControl} from './interface-theme-control.js';
import {createDocumentReview} from './document-review.js';
import {attachTypographyUi} from './typography-ui.js';
import {attachFormatLibraryUi,REPLACED_TOOLBAR_ITEMS} from './format-library-ui.js';
import {attachSourceryShell} from './sourcery-shell.js';
import {createActionRegistry} from './action-registry.js';
import {attachTableEditing} from './table-editing.js';
import {attachTableResize} from './table-resize.js';
import {createSourceryPreferences} from './sourcery-preferences.js';
import {createLocalMemory} from './local-memory.js';
import {attachDocumentShortcuts,insertLiteralTab} from './document-shortcuts.js';
import {attachDocumentStatistics} from './document-statistics.js';
import './style.css';
import './document-tabs.css';
import './document-tab-reorder.css';
import './highlight-memory.css';
import './paste-options.css';
import './image-context-menu.css';
import './committed-table-controls.css';
import './field-layout.css';
import './shell-ui.css';
import './typography-ui.css';
import './image-resize.css';
import './image-move.css';
import './chat-navigation.css';
import './caret-appearance.css';
import './sourcery-shell.css';
import './sourcery-docking.css';
import './skill-library-ui.css';
import './table-editing.css';
import './table-resize.css';
import './document-statistics.css';
import './status-zoom.css';
import './module-toolbar.css';
import './interface-theme-control.css';
import './format-library-ui.css';

const $ = id => document.getElementById(id);
let engine = null;
let documentName = '';
let currentHost = null;
let currentToolbar = null;
let loading = false;
let dirty = false;
let pendingId = null;
let operationBusy = false;
let detachImeAnchor = () => {};
let tableDrawing = null;
let formatPanel = null;
let basicWorkbench = null;
let pasteOptions = null;
let highlightMemory = null;
let imageContext = null;
let imageResize = null;
let imageMove = null;
let tableEditing = null;
let tableResize = null;
let documentStatistics = null;
let statusZoom = null;
let agentPanel=null,typographyUi=null,formatLibraryUi=null,handleDesktopCommand=null,executeDesktopCommand=null,memoryStore=null,sourceryUi=null;
const sourceryPreferences=createSourceryPreferences(window.localStorage);
if(!window.localStorage.getItem('sourceryoffice.settings.v1')&&window.officeDesktop?.startupTheme?.persisted){
  try{sourceryPreferences.set({theme:window.officeDesktop.startupTheme.theme});}catch{}
}
const appSessionId=crypto.randomUUID();
function memoryContext(owner=activeRecord){const name=owner?.fileState?.path;return{projectId:name?name.replace(/[\\/][^\\/]+$/,''):'unsaved',sessionId:appSessionId,documentId:name??owner?.id??'none'};}
let memoryOwner='';
function syncMemory(){if(!memoryStore)return;const next=JSON.stringify(memoryContext());if(next!==memoryOwner){memoryOwner=next;void memoryStore.refresh().then(()=>memoryStore.migrateLegacy(window.localStorage)).catch(()=>{});}}
let workspaceReady=false,externalPending=false,externalRunning=false;
let activeRecord = null;
const documents = [];
let openingNew = false;
let closingWorkspace = false;
let closingRecord=false;
const desktop = window.officeDesktop ?? null;
const fontOutlinesReady=installFontOutlines({document,load:()=>desktop?.fontOutlines?.()}).catch(error=>{console.warn('本机标点轮廓字体未能加载：'+error.message);});
const draftOrigin = desktop ? 'app://draft' : location.origin;
$('draft-frame').src = desktop ? 'app://draft/draft.html' : '/draft.html';
let fileController = null;

function notify(message, error = false) {
  $('status').textContent = message;
  $('status').classList.toggle('error', error);
  $('status').hidden = !error;
}
function record(message) {
  const li = document.createElement('li');
  li.textContent = `${new Date().toLocaleTimeString()} · ${message}`;
  $('log').prepend(li);
  while ($('log').children.length > 20) $('log').lastElementChild.remove();
}
function doc() {
  if (!engine?.activeEditor?.doc) throw new Error('文档尚未准备好');
  return engine.activeEditor.doc;
}

// 使用实际发布包的 Document API。直接修改结构，不把正文转成 HTML。
function newSession(getEditor=()=>engine?.activeEditor) { return createSession({
  readText: () => getEditor().doc.getText({}),
  async replaceExact(search, replacement) {
    const api = getEditor().doc;
    const found = await api.query.match({ select: { type: 'text', pattern: search, mode: 'contains', caseSensitive: true }, limit: 2 });
    if (found.total !== 1 || !found.items[0]?.target) throw new Error('内核未找到唯一可修改范围');
    const receipt = await api.replace({ target: found.items[0].target, text: replacement }, { expectedRevision: found.evaluatedRevision, changeMode: 'direct' });
    if (!receipt.success) throw new Error(receipt.failure?.message ?? '内核拒绝修改');
    record('内核已完成唯一范围替换');
  },
}); }
let session = newSession();

function createRecord({external=false}={}) {
  const record = {id:crypto.randomUUID(),engine:null,host:null,toolbar:null,name:'',dirty:false,
    scrollTop:0,scrollLeft:0,zoom:100,log:[],dispose:()=>{}};
  record.session=newSession(()=>record.engine?.activeEditor);
  if (desktop) record.controller = createFileController({host:external?{...desktop,chooseOpen:()=>desktop.takeExternalOpen()}:desktop,editor:{
    revision:()=>record.session.status().revision,
    isBusy:()=>loading || operationBusy || Boolean(tableDrawing?.active),
    export:async()=>{
      if(activeRecord!==record)throw new Error('保存目标与当前标签不一致');
      return new Uint8Array(await (await exportDocument()).arrayBuffer());
    },
    load:(bytes,name,activate)=>openDocument(new Blob([bytes],{type:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'}),name,{activate,record}),
    sample:(name,activate)=>openDocument(async()=>{
      const response=await fetch(`/samples/${name}.docx`);if(!response.ok)throw new Error('样本读取失败');return response.blob();
    },`${name}.docx`,{activate,record}),
  },onState:state=>{
    const previousMemory=activeRecord===record?memoryContext(record):null;
    const previousFileState=record.fileState,previousHistoryKey=previousFileState?.path??record.id;
    record.fileState=state;record.dirty=state.dirty;if(state.name)record.name=state.name;
    if(previousFileState?.token&&state.path&&previousHistoryKey!==state.path)void agentPanel?.carryHistory?.({documentId:record.id,previousKey:previousHistoryKey,nextKey:state.path,move:!previousFileState.path}).catch(error=>notify('文档已保存，但聊天复制失败：'+error.message,true));
    if(previousMemory&&previousMemory.documentId!==memoryContext(record).documentId)void memoryStore?.carryStandards(previousMemory,memoryContext(record)).catch(error=>notify('文档已保存，但规范复制失败：'+error.message,true));
    if(activeRecord===record){dirty=state.dirty;documentName=record.name;$('filename').textContent=record.name;$('filename').title=state.path??'未命名文档';publishState();}
    refresh();
  }});
  return record;
}
function publishState() {
  desktop?.reportState({name:documentName,dirty:documents.some(value=>value.dirty),busy:openingNew||closingWorkspace||closingRecord||loading||operationBusy});
}
function renderTabs() {
  const tabs=$('document-tabs');if(!tabs)return;
  tabs.replaceChildren(...documents.map(record=>{
    const item=document.createElement('div');item.className='document-tab';item.dataset.documentId=record.id;
    const select=document.createElement('button');select.type='button';select.setAttribute('role','tab');select.setAttribute('aria-selected',String(record===activeRecord));
    select.textContent=`${record.dirty?'● ':''}${record.name}`;select.title=record.fileState?.path??record.name;
    select.onclick=()=>run(()=>activateRecord(record));
    const close=document.createElement('button');close.type='button';close.className='document-tab-close';close.textContent='×';close.setAttribute('aria-label',`关闭 ${record.name}`);
    close.onclick=()=>run(()=>closeRecord(record));item.append(select,close);return item;
  }));
  const add=document.createElement('button');add.id='document-tab-new';add.textContent='+';add.title='新建 DOCX (Ctrl+N)';add.onclick=()=>run(()=>loadSample('blank'));tabs.append(add);
}
function assertCanSwitch() {
  if(loading||operationBusy||openingNew||closingWorkspace||closingRecord||tableDrawing?.active||fileController?.status().busy)throw new Error('请等待当前操作完成，或先取消绘表');
}
function activateRecord(record,{internal=false}={}) {
  if(!internal)assertCanSwitch();if(activeRecord===record)return;
  if(activeRecord){
    activeRecord.scrollTop=$('viewport').scrollTop;activeRecord.scrollLeft=$('viewport').scrollLeft;
    activeRecord.log=[...$('log').children].map(item=>item.textContent);
    // The pinned kernel has window-level stale-editor keyboard forwarding.
    // Inactive views must stop forwarding before a second editor receives input.
    activeRecord.activation=parkDocument(engine);
    activeRecord.host.hidden=true;activeRecord.host.classList.replace('engine-stage','parked-stage');activeRecord.toolbar.hidden=true;
  }
  detachImeAnchor();formatPanel?.setEditor(null);
  activeRecord=record;engine=record.engine;currentHost=record.host;currentToolbar=record.toolbar;
  engine.setZoom(record.zoom);
  session=record.session;fileController=record.controller??null;documentName=record.name;dirty=record.dirty;pendingId=null;
  resumeDocument(engine,record.activation);
  currentHost.classList.replace('parked-stage','engine-stage');currentHost.hidden=false;currentToolbar.hidden=false;
  $('filename').textContent=record.name;$('filename').title=record.fileState?.path??record.name;
  $('preview-card').hidden=true;$('structure').textContent='读取的是当前标签内容，包括未保存修改。';
  $('log').replaceChildren(...record.log.map(text=>{const item=document.createElement('li');item.textContent=text;return item;}));
  detachImeAnchor=attachImeAnchor(engine.activeEditor);formatPanel?.setEditor(engine.activeEditor);
  basicWorkbench?.setEditor(engine.activeEditor);pasteOptions?.setEditor(engine.activeEditor);highlightMemory?.setEditor(engine.activeEditor);
  tableDrawing?.setEditor(engine.activeEditor);imageContext?.setEditor(engine.activeEditor);imageResize?.setEditor(engine.activeEditor);imageMove?.setEditor(engine.activeEditor);tableEditing?.setEditor(engine.activeEditor);tableResize?.setEditor(engine.activeEditor);
  agentPanel?.setEditor(engine.activeEditor);typographyUi?.setEditor(engine.activeEditor);formatLibraryUi?.setEditor(engine.activeEditor);
  syncMemory();
  requestAnimationFrame(()=>{if(activeRecord===record){if(!closingWorkspace)engine.activeEditor.presentationEditor.focus();$('viewport').scrollTo(record.scrollLeft,record.scrollTop);}});
  publishState();refresh();
}
async function openNew(kind,name,{internal=false}={}) {
  if(!internal)assertCanSwitch();openingNew=true;refresh();
  const record=createRecord({external:kind==='external'});
  try{return ['open','external'].includes(kind)?await record.controller.open():await record.controller.sample(name);}
  finally{openingNew=false;refresh();}
}
async function closeRecord(record) {
  assertCanSwitch();activateRecord(record);
  closingRecord=true;refresh();
  try{
  if(desktop ? !await record.controller.requestClose() : record.dirty&&!confirm('放弃本标签未保存的修改？'))return false;
  if(desktop)await desktop.release({token:record.controller.status().token});
  const index=documents.indexOf(record);documents.splice(index,1);detachImeAnchor();formatPanel?.setEditor(null);pasteOptions?.setEditor(null);highlightMemory?.setEditor(null);basicWorkbench?.setEditor(null);
  tableDrawing?.setEditor(null);imageContext?.setEditor(null);imageResize?.setEditor(null);imageMove?.setEditor(null);tableEditing?.setEditor(null);tableResize?.setEditor(null);
  agentPanel?.setEditor(null);typographyUi?.setEditor(null);formatLibraryUi?.setEditor(null);
  record.dispose();record.engine.destroy();record.host.remove();record.toolbar.remove();
  activeRecord=null;engine=null;currentHost=null;currentToolbar=null;fileController=null;dirty=false;pendingId=null;
  if(documents.length)activateRecord(documents[Math.min(index,documents.length-1)],{internal:true});
  else await loadSample('blank',{internal:true});
  publishState();refresh();return true;
  }finally{closingRecord=false;refresh();}
}
async function closeWorkspace() {
  assertCanSwitch();closingWorkspace=true;refresh();
  try{
    for(const record of [...documents]){activateRecord(record,{internal:true});if(!await record.controller.requestClose())return false;}
    await desktop.closeWindow();return true;
  }finally{closingWorkspace=false;refresh();}
}

function refresh() {
  if(typeof syncMemory==='function')syncMemory();
  if(typeof documentStatistics!=='undefined')documentStatistics?.setEditor(engine?.activeEditor??null);
  if(typeof statusZoom!=='undefined')statusZoom?.setEditor(engine?.activeEditor??null);
  const s = session.status();
  const locked = loading || operationBusy || openingNew || closingWorkspace || closingRecord || Boolean(fileController?.status().busy);
  const busy = locked || Boolean(tableDrawing?.active);
  $('revision').textContent = `修订 ${s.revision}${dirty ? ' · 未保存' : ''}`;
  for (const id of ['save', 'save-as', 'preview', 'read']) $(id).disabled = !engine || busy;
  for (const id of ['open', 'basic', 'complex']) $(id).disabled = busy;
  $('viewport').inert = locked;
  $('toolbar-area').inert = busy;
  if ($('office-actions')) $('office-actions').inert = busy;
  $('commit').disabled = busy || !pendingId;
  renderTabs();
  if(workspaceReady&&externalPending&&!externalRunning&&!busy)queueMicrotask(()=>drainExternal());
}
async function drainExternal() {
  if(!desktop||!workspaceReady||externalRunning||loading||operationBusy||openingNew||closingWorkspace||closingRecord||tableDrawing?.active||fileController?.status().busy)return;
  externalRunning=true;externalPending=false;
  try{
    for(let index=0;index<16;index++) {
      try{if(!await openNew('external'))break;}
      catch(error){notify(`无法打开外部文档：${error.message}`,true);record(`外部打开失败：${error.message}`);}
    }
  }finally{externalRunning=false;refresh();}
}
function invalidate() {
  session.changed();
  dirty = true;
  if(activeRecord)activeRecord.dirty=true;
  fileController?.changed();
  pendingId = null;
  $('preview-card').hidden = true;
  refresh();
}

async function openDocument(file, name, { activate, record: recordValue } = {}) {
  if (loading || operationBusy || tableDrawing?.active) throw new Error('请等待当前操作完成，或先取消绘表');
  loading = true;
  $('opening').hidden = false;
  $('opening').textContent = '正在打开文档…';
  refresh();
  let host;
  let toolbar;
  let candidate;
  let candidateGuard;
  const recordValueOrNew=recordValue??createRecord();
  const previousRecord=activeRecord;
  let adopted=null, ownsIdentity=false, candidateClosed=false, bindingsClosed=false;
  const bindings=[];
  const disposeBindings=()=>{if(bindingsClosed)return;bindingsClosed=true;for(const dispose of bindings.reverse())try{dispose();}catch{/* Remaining owned bindings still need cleanup. */}};
  let timer;
  try {
    // 先锁定，再取文件字节；样本下载也属于同一个打开事务。
    if(typeof fontOutlinesReady!=='undefined')await fontOutlinesReady;
    const source = typeof file === 'function' ? await file() : file;
    const signature = new Uint8Array(await source.slice(0, 4).arrayBuffer());
    if (signature[0] !== 80 || signature[1] !== 75) throw new Error('该文件不是有效的 DOCX ZIP 包');
    host = document.createElement('div');
    host.className = 'engine-stage staging';
    host.id = `doc-${crypto.randomUUID()}`;
    $('documents').append(host);
    toolbar = document.createElement('div');
    toolbar.id = `toolbar-${crypto.randomUUID()}`;
    toolbar.style.visibility = 'hidden';
    $('toolbar-area').append(toolbar);
    await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('打开超时，原文档保留')), 45000);
      candidate = new SuperDoc({
        selector: `#${host.id}`, toolbar: `#${toolbar.id}`, document: source,
        documentMode: 'editing', telemetry: { enabled: false },
        // 当前锁定版本的导入批注富文本存在旧缓存优先导出问题。
        // 本轮保留原有批注，禁用尚未可靠验收的批注编辑界面。
        modules: { comments: false,toolbar:{excludeItems:['documentMode',...REPLACED_TOOLBAR_ITEMS],texts:toolbarTexts('zh-CN')} },
        user: { name: 'SourceryOffice 用户' },
        onReady: () => resolve(),
        onContentError: ({ error }) => reject(error instanceof Error ? error : new Error(String(error))),
        onException: value => { if (loading) reject(value.error ?? new Error(value.message ?? '打开异常')); else record('内核异常：' + (value.message ?? value.error ?? '请检查文档')); },
        onEditorUpdate: () => {
          if(candidate===engine)invalidate();
          else if(documents.includes(recordValueOrNew)){recordValueOrNew.session.changed();recordValueOrNew.dirty=true;recordValueOrNew.controller?.changed();renderTabs();publishState();}
        },
        // 批注文本独立于正文模型，正文 update 不会覆盖这类持久修改。
        onCommentsUpdate: value => {
          if (candidate === engine && !['pending', 'selected', 'comments-list'].includes(value?.type)) invalidate();
        },
      });
    });
    candidateGuard = attachProtectionGuard(candidate);
    bindings.push(()=>candidateGuard.destroy());
    const protectedDocument = candidateGuard.initiallyProtected;
    adopted = activate ? await activate() : desktop ? await desktop.unsaved(name) : {token:recordValueOrNew.id,name,path:null};
    const existing=documents.find(value=>value.controller?.status().token===adopted.token);
    if(existing){disposeBindings();candidate.destroy();candidateClosed=true;host.remove();toolbar.remove();activateRecord(existing,{internal:true});notify(`已切换到 ${existing.name}`);return adopted;}
    ownsIdentity=Boolean(desktop);
    bindings.push(attachTableDiagonals(candidate.activeEditor.presentationEditor,host));
    bindings.push(attachPageSettings(candidate.activeEditor));
    bindings.push(fieldLayout.attachFieldLayoutInput(candidate.activeEditor));
    recordValueOrNew.engine=candidate;recordValueOrNew.host=host;recordValueOrNew.toolbar=toolbar;recordValueOrNew.name=name;
    const rememberZoom=()=>{if(activeRecord===recordValueOrNew&&!loading)recordValueOrNew.zoom=candidate.getZoom();};
    candidate.on?.('zoomChange',rememberZoom);bindings.push(()=>candidate.off?.('zoomChange',rememberZoom));
    recordValueOrNew.dispose=disposeBindings;
    recordValueOrNew.controller?.adopt(adopted);
    documents.push(recordValueOrNew);
    host.classList.remove('staging');
    toolbar.style.visibility = '';
    activateRecord(recordValueOrNew,{internal:true});
    notify(protectedDocument ? `已只读打开 ${name}：文档包含编辑保护` : `已打开 ${name}`);
    record(`打开 ${name}`);
    return adopted;
  } catch (error) {
    const registered=documents.indexOf(recordValueOrNew);if(registered!==-1)documents.splice(registered,1);
    if(activeRecord!==previousRecord || previousRecord?.host.hidden){
      detachImeAnchor();activeRecord=null;engine=null;currentHost=null;currentToolbar=null;fileController=null;
      for(const value of documents){value.host.hidden=true;value.host.classList.replace('engine-stage','parked-stage');value.toolbar.hidden=true;}
      if(previousRecord){
        try{activateRecord(previousRecord,{internal:true});}
        catch{
          // A failing optional UI adapter must not leave the document pointer
          // attached to the candidate that is about to be destroyed.
          activeRecord=previousRecord;engine=previousRecord.engine;currentHost=previousRecord.host;currentToolbar=previousRecord.toolbar;
          session=previousRecord.session;fileController=previousRecord.controller??null;documentName=previousRecord.name;dirty=previousRecord.dirty;
          currentHost.hidden=false;currentHost.classList.replace('parked-stage','engine-stage');currentToolbar.hidden=false;
          $('filename').textContent=documentName;
          try{resumeDocument(engine,previousRecord.activation);}catch{/* Original content remains retained. */}
        }
      }
    }
    disposeBindings();if(!candidateClosed)candidate?.destroy();host?.remove();toolbar?.remove();
    if(ownsIdentity&&adopted?.token)await desktop.release({token:adopted.token}).catch(()=>record('失败候选的文件授权未释放，请重启后再试'));
    throw error;
  } finally {
    clearTimeout(timer); loading = false; $('opening').hidden = true; refresh();
  }
}

async function run(action) {
  try { await action(); } catch (error) { notify(error.message ?? String(error), true); record(`失败：${error.message ?? error}`); }
  finally { refresh(); }
}
async function loadSample(name,options) {
  if (desktop) return await openNew('sample',name,options);
  await openDocument(async () => {
    const response = await fetch(`/samples/${name}.docx`);
    if (!response.ok) throw new Error('样本读取失败');
    return response.blob();
  }, `${name}.docx`);
}
function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a'); link.href = url; link.download = name; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

$('open').onclick = () => desktop ? run(() => openNew('open')) : $('file').click();
$('file').onchange = () => run(async () => {
  if (desktop) throw new Error('请通过“打开 DOCX”选择本机文件');
  const file = $('file').files[0]; $('file').value = '';
  if (!file) return;
  await openDocument(file, file.name);
});
$('basic').onclick = () => run(() => loadSample('basic'));
$('complex').onclick = () => run(() => loadSample('complex'));
async function exportDocument() {
  if (!engine?.activeEditor) throw new Error('文档尚未准备好，不能导出');
  const exporting = engine;
  let failure = null;
  const capture = value => { failure = value?.error ?? new Error(value?.message ?? '编辑内核导出异常'); };
  exporting.on('exception', capture);
  try {
    const blob = await exporting.export({ exportType: ['docx'], triggerDownload: false });
    // 上游可能吞掉导出错误并返回原始文件，不能把那个 fallback 当作新内容。
    if (failure) throw new Error(`DOCX 导出失败，未保存：${failure.message ?? failure}`);
    if (!(blob instanceof Blob) || !blob.size) throw new Error('导出未产生 DOCX');
    return blob;
  } finally { exporting.off('exception', capture); }
}
async function saveNative(saveAs = false) {
  const saved = await saveWithReviewPrompt({document,saveAs,getIdentity:()=>activeRecord?.id,
    pendingCount:(agentPanel?.pendingReviewCount?.()??0)+(pendingId?1:0)+(!$('preview-card').hidden&&!pendingId?1:0)+($('format-suggestion')&&!$('format-suggestion').hidden?1:0),
    save:as=>fileController.save(as)});
  if (saved) { notify('已保存并核对磁盘文件'); record(`保存 ${documentName}`); }
  else notify('保存已取消；当前文档保留');
  return saved;
}
$('save').onclick = () => run(async () => {
  if (desktop) return await saveNative();
  const revision = session.status().revision;
  operationBusy = true; refresh();
  try {
    const blob = await exportDocument();
    const name = documentName.replace(/\.docx$/i, '') + '-edited.docx';
    download(blob, name);
    // 浏览器下载不是磁盘写入回执，因此保持“未保存”提示，避免虚报落盘成功。
    notify('已生成 DOCX 副本，请在下载位置确认文件');
    record(`导出 ${name}（修订 ${revision}）`);
  } finally { operationBusy = false; }
});
$('save-as').onclick = () => run(() => saveNative(true));
$('read').onclick = () => run(async () => {
  const info = await doc().info({});
  const read = await session.read();
  $('structure').textContent = JSON.stringify({ revision: read.revision, info, bodyText: read.text }, null, 2);
  notify('已读取当前内存文档');
});
$('preview').onclick = () => run(async () => {
  const p = await session.preview({ search: $('search').value, replacement: $('replacement').value });
  pendingId = p.id;
  $('before').textContent = p.before; $('after').textContent = p.after;
  $('preview-revision').textContent = `依据修订 ${p.revision}；尚未修改正文。`;
  $('preview-card').hidden = false;
  notify('预览已准备，请核对并确认');
});
for (const id of ['search', 'replacement']) $(id).oninput = () => { pendingId = null; $('preview-card').hidden = true; refresh(); };
$('commit').onclick = () => run(async () => {
  if (loading || operationBusy) throw new Error('请等待当前操作完成');
  operationBusy = true; refresh();
  try { await session.commit(pendingId); dirty = true; pendingId = null; $('preview-card').hidden = true; notify('修改完成，尚未保存到磁盘'); }
  finally { operationBusy = false; }
});

// 桌面退出由宿主 close + 三选项协调器统一处理，避免重复的浏览器确认。
window.addEventListener('beforeunload', event => { if (documents.some(value=>value.dirty) && !desktop) { event.preventDefault(); event.returnValue = ''; } });

if (desktop) {
  // Desktop already has the native File menu; the inline one is web fallback.
  document.title = 'SourceryOffice · DOCX';
  $('save').textContent = '保存'; $('save').title = 'Ctrl+S';
  $('open').title = 'Ctrl+O';
  $('save-as').hidden = false;
  $('project-help').textContent = '桌面使用与架构说明';
  $('project-help').onclick = event => {
    event.preventDefault();
    run(async () => {
      const response = await fetch('/docs/DESKTOP.md');
      if (!response.ok) throw new Error('说明读取失败');
      $('help-text').textContent = await response.text();
      $('help-dialog').showModal();
    });
  };
  $('help-close').onclick = () => $('help-dialog').close();
  executeDesktopCommand = async command => {
    if(command==='insert-tab'){assertCanSwitch();if(!insertLiteralTab(engine?.activeEditor))throw new Error('此处无法插入制表符');return;}
    if(command==='external-open'){externalPending=true;await drainExternal();return;}
    if (command === 'new')return{opened:Boolean(await loadSample('blank')),waitingForUser:false};
    if (command === 'open'){const opened=Boolean(await openNew('open'));return{opened,canceled:!opened,waitingForUser:false};}
    if (command === 'save'||command==='save-as'){const saved=await saveNative(command==='save-as');return{saved:Boolean(saved),canceled:!saved,waitingForUser:false};}
    if (command === 'close') await closeWorkspace();
    if (command === 'close-tab' && activeRecord){const closed=await closeRecord(activeRecord);return{closed,canceled:!closed,waitingForUser:false};}
    if (command === 'print') basicWorkbench?.openTool('print');
    if (command === 'sample-basic') await loadSample('basic');
    if (command === 'sample-complex') await loadSample('complex');
    if(command==='select-all'&&!document.activeElement?.matches('textarea,input,[contenteditable=true]'))selectDocumentBody(engine?.activeEditor);
    else if(['cut','copy','paste','select-all'].includes(command))await desktop.editCommand(command);
    if(['zoom-in','zoom-out','zoom-reset'].includes(command)&&engine){assertCanSwitch();engine.setZoom(command==='zoom-reset'?100:Math.max(25,Math.min(400,engine.getZoom()+(command==='zoom-in'?10:-10))));}
    if (command === 'undo' || command === 'redo') {
      assertCanSwitch();
      if (document.activeElement === $('draft-frame')) $('draft-frame').contentWindow.postMessage({ type: 'office-editor-command', command }, draftOrigin);
      else if (document.activeElement?.matches('textarea,input')) document.execCommand(command);
      else if (engine?.activeEditor) engine.activeEditor.commands[command]();
    }
    return{ok:true,command,waitingForUser:command==='print'};
  };
  handleDesktopCommand=command=>run(()=>executeDesktopCommand(command));
  desktop.onCommand(handleDesktopCommand);
  // CDP、辅助输入和网页事件也走同一组命令。原生 before-input-event
  // 拦截的按键不会再触发这里，因此不会重复执行。
  document.addEventListener('keydown', event => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
    const key = event.key.toLowerCase();
    const action = key === 'n' ? 'new' : key === 's' ? (event.shiftKey ? 'save-as' : 'save') : key === 'o' ? 'open'
      : key === 'w' ? 'close-tab' : key === 'p' ? 'print' : key === 'z' ? (event.shiftKey ? 'redo' : 'undo') : key === 'y' ? 'redo' : null;
    if (!action) return;
    event.preventDefault(); event.stopPropagation(); handleDesktopCommand(action);
  }, true);
}

// 仅开发验收模式暴露实际对象；正式构建默认没有测试入口。
if (new URLSearchParams(location.search).has('test')) window.officeDemo = {
  get engine() { return engine; },get session(){return session;},openDocument,
  get documents(){return documents.map(value=>({id:value.id,name:value.name,dirty:value.dirty,active:value===activeRecord,token:value.controller?.status().token}));},
  activate:id=>activateRecord(documents.find(value=>value.id===id)),closeTab:id=>closeRecord(documents.find(value=>value.id===id)),
};
tableDrawing = createTableDrawing({
  viewport: $('viewport'), documents: $('documents'), toolbar: $('toolbar-area'),
  getEngine: () => engine,
  revision: () => session.status().revision,
  isBusy: () => loading || operationBusy || Boolean(fileController?.status().busy),
  onState: () => refresh(), notify, record,
});
attachDocumentZoom($('viewport'), () => engine, () => loading || operationBusy || Boolean(tableDrawing?.active) || Boolean(fileController?.status().busy));
statusZoom=attachStatusZoom({viewport:$('viewport'),container:$('documents'),statusbar:document.querySelector('.statusbar'),getEngine:()=>engine,onWindowState:desktop?.onWindowState,isBusy:()=>loading||operationBusy||openingNew||closingWorkspace||closingRecord||Boolean(tableDrawing?.active)||Boolean(fileController?.status().busy)});
memoryStore=createLocalMemory({host:desktop,getContext:memoryContext,onChange:()=>{formatPanel?.refreshContext();sourceryUi?.renderMemory();},onError:error=>notify('本地记忆：'+error.message,true)});
const documentReview=createDocumentReview({getEngine:()=>engine,getIdentity:()=>({documentId:activeRecord?.id??'none',revision:session.status().revision,name:documentName}),host:desktop,isBusy:()=>loading||operationBusy||openingNew||closingWorkspace||closingRecord||Boolean(fileController?.status().busy)});
const actionRegistry=createActionRegistry({document,getEditor:()=>engine?.activeEditor,getIdentity:()=>({documentId:activeRecord?.id??'none',revision:session.status().revision}),isBusy:()=>loading||operationBusy||openingNew||closingWorkspace||closingRecord||Boolean(fileController?.status().busy),getUi:()=>sourceryUi,onMetadataChanged:({editor})=>{invalidate();if(!editor.doc.protection.get().editingRestriction.enforced&&engine?.config.documentMode==='viewing')engine.setDocumentMode('editing');},onAppCommand:command=>{if(!executeDesktopCommand)throw new Error('该操作需要桌面版');return executeDesktopCommand(command);}});
agentPanel=attachAgentPanel({document,host:desktop,review:documentReview,actions:actionRegistry,preferences:sourceryPreferences,onReviewPlacement:({placement})=>{
  const workspace=document.querySelector('main');workspace.classList.toggle('so-has-review',placement==='left');
  workspace.dataset.reviewSide=workspace.dataset.sourceryDock==='left'?'right':'left';
},getEditor:()=>engine?.activeEditor,
  getIdentity:()=>({documentId:activeRecord?.id??'none',revision:session.status().revision,name:documentName}),
  getHistoryKey:()=>activeRecord?.fileState?.path??activeRecord?.id??'none',getStandard:()=>formatPanel?.selectedStandard(),getMemory:()=>memoryStore.context(),memory:memoryStore,
  isBusy:()=>loading||operationBusy||openingNew||closingWorkspace||closingRecord||Boolean(tableDrawing?.active)||Boolean(fileController?.status().busy),fields:fieldLayout,notify,record});
formatPanel = attachFormatPanel({ documents: $('documents'), viewport: $('viewport'), host: desktop,
  getEditor: () => engine?.activeEditor,
    isBusy: () => loading || operationBusy || openingNew || closingWorkspace || closingRecord || Boolean(tableDrawing?.active) || Boolean(fileController?.status().busy), notify, record,agent:agentPanel,fields:fieldLayout,memory:memoryStore,unifiedAgent:true });
attachDocumentCenter($('viewport'), $('documents'));
basicWorkbench=attachBasicWorkbench({ container: $('toolbar-area').parentElement, getEditor: () => engine?.activeEditor,
  getEngine: () => engine, host: desktop,
  isBusy: () => loading || operationBusy || Boolean(tableDrawing?.active) || Boolean(fileController?.status().busy),
  onNew: () => loadSample('blank'), notify, record });
highlightMemory=attachHighlightMemory({getEditor:()=>engine?.activeEditor,toolbarArea:$('toolbar-area'),notify});
pasteOptions=attachPasteOptions({getEditor:()=>engine?.activeEditor,container:document,notify,
  isBusy:()=>loading||operationBusy||openingNew||closingWorkspace||closingRecord||Boolean(tableDrawing?.active)||Boolean(fileController?.status().busy)});
imageContext=attachImageContextMenu({getEditor:()=>engine?.activeEditor,container:$('documents'),host:desktop,notify,
  isBusy:()=>loading||operationBusy||openingNew||closingWorkspace||closingRecord||Boolean(tableDrawing?.active)||Boolean(fileController?.status().busy)});
imageResize=attachImageResize({getEditor:()=>engine?.activeEditor,container:$('documents'),notify,
  isBusy:()=>loading||operationBusy||openingNew||closingWorkspace||closingRecord||Boolean(tableDrawing?.active)||Boolean(fileController?.status().busy)});
imageMove=attachImageMove({getEditor:()=>engine?.activeEditor,container:$('documents'),notify,
  isBusy:()=>loading||operationBusy||openingNew||closingWorkspace||closingRecord||Boolean(tableDrawing?.active)||Boolean(fileController?.status().busy)});
attachFileDrop({host:desktop,notify:(message,error)=>{notify(message,error);record(message);},
  onQueued:()=>{externalPending=true;return drainExternal();}});
const uiLanguage=attachUiLanguage({document,toolbar:$('toolbar-area')});
typographyUi=attachTypographyUi({document,toolbar:$('toolbar-area'),getEditor:()=>engine?.activeEditor,getToolbar:()=>engine?.toolbar});
formatLibraryUi=attachFormatLibraryUi({document,toolbar:$('toolbar-area'),getEditor:()=>engine?.activeEditor,getToolbar:()=>engine?.toolbar,host:desktop,storage:window.localStorage,
  isBusy:()=>loading||operationBusy||openingNew||closingWorkspace||closingRecord||Boolean(tableDrawing?.active)||Boolean(fileController?.status().busy),
  notify,record,locale:sourceryPreferences.get().locale});
attachWindowDrag({document,host:desktop});
attachDocumentTabReorder({container:$('document-tabs'),onReorder(ids){
  const byId=new Map(documents.map(item=>[item.id,item]));
  if(ids.length!==documents.length||new Set(ids).size!==ids.length||ids.some(id=>!byId.has(id)))throw new Error('文档标签已变化，请重新拖动');
  documents.splice(0,documents.length,...ids.map(id=>byId.get(id)));
}});
attachShellUi({document,host:desktop,onCommand:command=>{
  if(desktop)return handleDesktopCommand(command);
  if(command==='insert-tab'){insertLiteralTab(engine?.activeEditor);return;}
  if(command==='open')$('file').click();
  else if(command==='sample-basic')$('basic').click();else if(command==='sample-complex')$('complex').click();
  else if(command==='save'||command==='save-as')$('save').click();
  else run(async()=>{if(command==='new')await loadSample('blank');else if(command==='close-tab'&&activeRecord)await closeRecord(activeRecord);else if(command==='print')basicWorkbench.openTool('print');else if(['undo','redo'].includes(command))engine?.activeEditor.commands[command]();else if(command==='select-all')selectDocumentBody(engine?.activeEditor);else if(['copy','cut','paste'].includes(command))document.execCommand(command);else if(['zoom-in','zoom-out','zoom-reset'].includes(command)&&engine)engine.setZoom(command==='zoom-reset'?100:Math.max(25,Math.min(400,engine.getZoom()+(command==='zoom-in'?10:-10))));});
}});
tableEditing=attachTableEditing({getEditor:()=>engine?.activeEditor,container:$('documents')});
tableResize=attachTableResize({getEditor:()=>engine?.activeEditor,container:$('documents'),notify,record,
  isBusy:()=>loading||operationBusy||openingNew||closingWorkspace||closingRecord||Boolean(tableDrawing?.active)||Boolean(imageResize?.active)||Boolean(imageMove?.active)||Boolean(fileController?.status().busy)});
documentStatistics=attachDocumentStatistics({getEditor:()=>engine?.activeEditor,viewport:$('viewport'),container:$('documents'),pageLabel:$('page-statistics'),wordLabel:$('word-statistics')});
sourceryUi=attachSourceryShell({document,preferences:sourceryPreferences,format:formatPanel,agent:agentPanel,memory:memoryStore,host:desktop,licenseText:projectLicense,onLocale:locale=>{uiLanguage.setLocale(locale);formatLibraryUi?.setLocale(locale);},notify});
attachInterfaceThemeControl({document,preferences:sourceryPreferences,host:desktop});
sourceryUi.modules=attachModuleToolbar({document});
$('office-actions').append($('office-find-restore'));
if(desktop?.notifyUiReady)requestAnimationFrame(()=>desktop.notifyUiReady());
window.addEventListener('so-chat-dock-changed',event=>{document.querySelector('main').dataset.reviewSide=event.detail?.mode==='left'?'right':'left';});
if(new URLSearchParams(location.search).has('test')){Object.defineProperty(window.officeDemo,'actions',{value:actionRegistry});Object.defineProperty(window.officeDemo,'formatLibrary',{value:formatLibraryUi});}
attachDocumentShortcuts({document,getEditor:()=>engine?.activeEditor,acceptSuggestion:()=>formatPanel.acceptSuggestion(),dismissSuggestion:()=>formatPanel.dismissSuggestion(),
  isBusy:()=>loading||operationBusy||openingNew||closingWorkspace||closingRecord||Boolean(tableDrawing?.active)||Boolean(fileController?.status().busy)});
Promise.resolve(agentPanel.ready).then(()=>{if(sourceryUi.enabled&&desktop)void agentPanel.connect().catch(error=>notify(error.message,true));});
run(async()=>{
  workspaceReady=true;
  if(desktop&&await desktop.pendingExternal()){externalPending=true;await drainExternal();}
  if(!documents.length)await loadSample('basic');
});
