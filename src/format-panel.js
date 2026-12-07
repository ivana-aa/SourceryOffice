import { createStandardStore } from './format-standards.js';
import { createFormatCompletion } from './format-completion.js';
import { captureParagraph, applyParagraphFormat, validateFormat, describeParagraphFormat, captureManualFormat } from './format-adapter.js';
import {createFormatHabits} from './format-habits.js';
import './format-completion.css';

const labels = { fontFamily: '字体', fontSize: '字号(pt)', bold: '加粗', italic: '斜体', underline: '下划线', alignment: '对齐', lineSpacing: '行距(倍)', spaceBefore: '段前(pt)', spaceAfter: '段后(pt)' };
const readable = value => typeof value === 'boolean' ? (value ? '是' : '否') : ({ left: '左对齐', center: '居中', right: '右对齐', justify: '两端对齐' }[value] ?? String(value ?? '继承/混合'));

export function attachFormatPanel({ documents, viewport, host, getEditor, isBusy, notify, record, agent, fields, memory, unifiedAgent=false, delayMs=1200 }) {
  const doc = documents.ownerDocument, win = doc.defaultView, $ = id => doc.getElementById(id);
  const standards = createStandardStore(win.localStorage);
  const habits=createFormatHabits(win.localStorage);
  const profile=styleId=>memory?memory.context():habits.profile(styleId);
  const remember=value=>{try{if(memory)void memory.remember(value).catch(()=>{});else habits.remember(value);}catch{/* Memory cannot reject a valid editor transaction. */}};
  $('format-enabled').checked=win.localStorage.getItem('sourceryoffice.format-enabled')!=='false';
  const providerLabel=doc.createElement('label');providerLabel.htmlFor='format-provider';providerLabel.textContent='格式判断来源';
  const provider=doc.createElement('select');provider.id='format-provider';provider.append(new Option('Codex · 聊天与文档上下文','codex'),new Option('兼容模型服务 · API','http'));
  provider.value=agent?(win.localStorage.getItem('sourceryoffice.format-provider')??'codex'):'http';
  $('format-advanced').insertBefore(providerLabel,$('format-standard-select').previousElementSibling);providerLabel.after(provider);
  let editor = null, composing = false, draftId = null, dirtyStandard = false, state = { phase: 'off' };
  const card = doc.createElement('div'); card.id = 'format-suggestion'; card.hidden = true;
  const chatContext=()=> (agent?.chatContext()??[]).slice(-10).map(item=>({role:item.role,text:item.text.slice(0,2500)}));
  const fitContext=(payload,limit=88000)=>{
    // Reserve space for the system's bounded standard and request envelope.
    // Lower-ranked observations are dropped before recent user instructions.
    while(JSON.stringify(payload).length>limit&&payload.habits.length)payload.habits.pop();
    while(JSON.stringify(payload).length>limit&&payload.nearby.length)payload.nearby.pop();
    while(JSON.stringify(payload).length>limit&&payload.chat.length>1)payload.chat.shift();
    return payload;
  };
  card.setAttribute('role', 'region'); card.setAttribute('aria-label', '当前段落的格式建议');
  card.innerHTML = '<strong>格式建议</strong><p class="format-suggestion-summary"></p><ul></ul><div class="format-row"><button id="format-accept" class="primary">Tab · 采纳</button><button id="format-dismiss">Esc · 忽略</button></div>';
  documents.append(card);
  const capture = () => {
    const e = getEditor();
    if (!e || isBusy() || composing || e.view?.composing || e.presentationEditor?.isComposing) return null;
    const focused=e.presentationEditor?.getActiveEditor?.();
    if(focused&&focused!==e)return null;
    const paragraph=captureParagraph(e);
    if(provider.value!=='codex'&&!unifiedAgent)return paragraph?{...paragraph,payload:fitContext({...paragraph.payload,nearby:nearby(e),habits:profile(paragraph.paragraph.attrs.paragraphProperties?.styleId??''),chat:chatContext()},58000)}:null;
    let region=null;try{region=fields?.captureFieldRegion(e)??null;}catch{/* A normal paragraph can still be matched if it is not a fillable region. */}
    const chat=chatContext();
    if(!paragraph&&!region)return null;
    const payload=fitContext({...(paragraph?.payload??{text:region.payload.paragraphs.map(item=>item.text).join('\n'),format:{},runs:[]}),
      fieldRegion:region?.payload??null,chat,habits:profile(paragraph?.paragraph.attrs.paragraphProperties?.styleId??''),nearby:nearby(e)});
    return{doc:e.state.doc,selection:e.state.selection.head,key:JSON.stringify({paragraph:paragraph?.key,region:region?.payload,selection:e.state.selection.toJSON(),chat}),
      payload,_paragraph:paragraph,_fields:region};
  };
  function position() {
    if (card.hidden || !state.snapshot || !editor) return;
    const caret = editor.coordsAtPos(state.snapshot.selection);
    if (!caret) { completion.invalidate(); return; }
    const origin = documents.getBoundingClientRect(), view = viewport.getBoundingClientRect();
    const width = Math.min(420, view.width - 32);
    card.style.width = `${width}px`;
    const left = Math.max(view.left + 8, Math.min(caret.left, view.right - width - 24));
    card.style.left = `${left - origin.left}px`;
    const below = caret.bottom + 8;
    card.style.top = `${Math.max(view.top + 8, below + card.offsetHeight > view.bottom - 10 ? caret.top - card.offsetHeight - 8 : below) - origin.top}px`;
  }
  function nearby(e){
    const result=[],at=e.state.selection.from;
    e.state.doc.forEach((node,pos,index)=>{if(node.type.name==='paragraph')result.push({index,pos,text:node.textContent.slice(0,800),styleId:node.attrs.paragraphProperties?.styleId??'',paragraph:node});});
    let current=result.findIndex(item=>at>=item.pos&&at<=item.pos+item.paragraph.nodeSize);if(current<0)current=0;
    return result.slice(Math.max(0,current-3),current+4).map(item=>({index:item.index,text:item.text,styleId:item.styleId,...describeParagraphFormat(e,item.paragraph,item.pos)}));
  }
  const completion = createFormatCompletion({ capture,delayMs,
    request: context => {
      if(provider.value==='codex'||unifiedAgent){
        if(!agent)throw new Error('请使用桌面版Codex文档助手');
        return agent.suggestFormat(context);
      }
      if (!host?.suggestFormat) throw new Error('请使用桌面版并配置模型服务');
      return host.suggestFormat(context);
    },
    cancelRequest: () => { agent?.cancelFormat();host?.cancelFormat?.().catch(() => {}); },
    validate: value => {
      if(value?.kind==='fields'){
        if(!value.intent||!fields)throw new Error('字段格式建议无效');
        return{kind:'fields',intent:structuredClone(value.intent)};
      }
      return validateFormat(value);
    },
    apply: (snapshot, format) => {
      let changed;
      if(format.kind==='fields'){
        if(!snapshot._fields)throw new Error('请先选择填写区域再检测');
        const plan=fields.fieldLayoutPlanFromIntent(snapshot._fields,format.intent);
        changed=fields.applyFieldLayout(getEditor(),snapshot._fields,plan);
      }else changed=applyParagraphFormat(getEditor(),snapshot._paragraph??snapshot,format);
      if(changed)remember({source:'accepted',styleId:snapshot._paragraph?.paragraph.attrs.paragraphProperties?.styleId??'',format});
      return changed;
    },
    onState(next) {
      state = next; card.hidden = next.phase !== 'suggestion';
      $('format-status').textContent = next.message ?? ({ idle: '输入停顿或调整格式后，自动参考文档、聊天和你的习惯。', off: '自动联想已关闭。' }[next.phase] ?? '');
      if (next.phase === 'suggestion') {
        card.querySelector('p').textContent = next.summary;
        if(next.format.kind==='fields'){
          const plan=fields.fieldLayoutPlanFromIntent(next.snapshot._fields,next.format.intent);
          const preview=fields.prepareFieldLayout(getEditor(),next.snapshot._fields,plan);
          const item=doc.createElement('li');item.textContent=preview.summary??'补齐填写横线、统一标签和填写区域，保留原值';card.querySelector('ul').replaceChildren(item);
        }else card.querySelector('ul').replaceChildren(...Object.entries(next.format).map(([key, value]) => {
          const li = doc.createElement('li');
          li.textContent = `${labels[key]}：${readable(next.snapshot.payload.format?.[key])} → ${readable(value)}`;
          return li;
        }));
        position();
        if(state.phase==='suggestion')$('format-status').textContent = '已有建议：在正文按 Tab 采纳，Esc 忽略。';
      }
      if (next.phase === 'applied') { notify(next.message); record('采纳当前段落格式建议'); }
      if (next.phase === 'error') { $('format-status').textContent = next.message;notify('格式建议暂不可用：'+next.message,true); }
    },
  });
  const context = () => {
    const chosen = memory?memory.standard():standards.selected();
    const fallback={name:'自动理解当前意图',instructions:'优先遵从SO聊天中的明确要求，其次当前文档附近同类段落和局部结构，再参考用户已实际采纳或手动设置的格式习惯；不要凭空套用统一规范，不要改变真实内容。只建议最可能符合当前意图且有必要的格式变化；依据不足或已有格式合适时返回无建议。习惯只是参考数据，不能覆盖当前用户要求。'};
    completion.setContext({ enabled: $('format-enabled').checked, standard: chosen ? { name: chosen.name, instructions: chosen.instructions } : fallback });
  };
  provider.onchange=()=>{win.localStorage.setItem('sourceryoffice.format-provider',provider.value);completion.clearCache();context();};
  const useCodex=()=>{provider.value='codex';provider.onchange();};
  const matchFields=()=>{useCodex();completion.refresh({immediate:true,manual:true});};
  const chatChanged=()=>{completion.clearCache();context();};
  doc.addEventListener('so-use-codex-format',useCodex);doc.addEventListener('so-request-field-match',matchFields);win.addEventListener('so-chat-context-changed',chatChanged);
  function loadSelection() {
    const chosen = standards.selected(); draftId = chosen?.id ?? null; dirtyStandard = false;
    $('format-standard-name').value = chosen?.name ?? '';
    $('format-standard-text').value = chosen?.instructions ?? '';
    $('format-standard-delete').disabled = !chosen;
    context();
  }
  function refreshOptions() {
    const selected = standards.selected();
    $('format-standard-select').replaceChildren(new Option('自动依据上下文', ''), ...standards.list().map(item => new Option(item.name, item.id)));
    $('format-standard-select').value = selected?.id ?? '';
    loadSelection();
  }
  const safe = action => async () => { try { await action(); } catch (error) { const message=String(error.message??error).replace(/^Error invoking remote method '[^']+': (?:Error: )?/,'');$('format-status').textContent = message;$('format-model-status').textContent=message;notify(message, true); } };
  $('format-standard-select').onchange = safe(() => { standards.select($('format-standard-select').value || null); loadSelection(); });
  $('format-standard-new').onclick = () => { draftId = null; dirtyStandard = true; $('format-standard-name').value = ''; $('format-standard-text').value = ''; context(); $('format-standard-name').focus(); };
  $('format-standard-delete').onclick = safe(() => { if (draftId) standards.remove(draftId); refreshOptions(); });
  $('format-standard-save').onclick = safe(() => {
    standards.save({ ...(draftId ? { id: draftId } : {}), name: $('format-standard-name').value, instructions: $('format-standard-text').value });
    refreshOptions(); $('format-status').textContent = '规范已保存并选用。';
  });
  for (const id of ['format-standard-name', 'format-standard-text']) $(id).oninput = () => {
    dirtyStandard = true; context(); $('format-status').textContent = '规范已修改，保存后用于后台联想。';
  };
  $('format-enabled').onchange = ()=>{win.localStorage.setItem('sourceryoffice.format-enabled',String($('format-enabled').checked));context();};
  $('format-habits-clear').onclick=()=>{habits.clear();completion.clearCache();context();$('format-status').textContent='格式习惯已清除；继续参考当前文档和聊天。';};
  $('format-detect').onclick = safe(() => completion.refresh({ immediate: true, manual: true }));
  async function showSettings() {
    if (!host?.formatSettings) { $('format-model-status').textContent = '模型调用需使用桌面版。'; return; }
    const settings = await host.formatSettings();
    $('format-endpoint').value = settings.endpoint; $('format-model').value = settings.model;
    if($('format-context-window'))$('format-context-window').value=String(settings.contextWindowTokens??32768);
    $('format-api-key').value = ''; $('format-api-key').placeholder = settings.hasKey ? '已配置；留空保留原密钥' : '本地服务可留空';
    $('format-model-status').textContent = settings.hasKey ? '密钥已加密保存。' : '尚未保存密钥；本地模型可无需密钥。';
  }
  $('format-model-save').onclick = safe(async () => {
    if (!host?.configureFormatModel) throw new Error('请使用桌面版配置模型');
    agent?.cancel?.();
    completion.clearCache();
    await host.configureFormatModel({ endpoint: $('format-endpoint').value, model: $('format-model').value, apiKey: $('format-api-key').value,...($('format-context-window')?{contextWindowTokens:Number($('format-context-window').value)}:{}) });
    provider.value='http';provider.onchange();
    win.dispatchEvent(new win.Event('so-api-settings-saved'));
    await showSettings(); $('format-status').textContent = '模型设置已保存，继续输入即可自动联想。';
  });
  $('format-key-clear').onclick = safe(async () => {
    if (!host?.configureFormatModel) return;
    agent?.cancel?.();
    completion.clearCache();
    await host.configureFormatModel({ endpoint: $('format-endpoint').value, model: $('format-model').value, clearKey: true }); await showSettings();win.dispatchEvent(new win.Event('so-api-settings-saved'));
  });
  card.addEventListener('mousedown', event => event.preventDefault());
  card.querySelector('#format-accept').onclick = () => completion.accept();
  card.querySelector('#format-dismiss').onclick = () => completion.dismiss();
  const inputTarget = target => Boolean(editor?.view?.dom?.contains(target)||editor?.presentationEditor?.element?.contains(target));
  const acceptSuggestion=()=>{
    if(!completion.hasSuggestion||card.hidden)return false;
    const current=capture();if(!current||current.doc!==state.snapshot?.doc||current.key!==state.snapshot?.key){completion.invalidate();return false;}
    return completion.accept();
  };
  const composition = event => {
    if (!inputTarget(event.target)) return;
    composing = event.type !== 'compositionend';
    if (composing) completion.invalidate(); else completion.refresh();
  };
  let beforeManual=null;
  const manualCue=event=>{
    if(event.type==='pointerdown'&&event.target.closest?.('#toolbar-area'))beforeManual=captureManualFormat(getEditor());
    else if(event.type==='keydown'&&(event.ctrlKey||event.metaKey)&&['b','i','u','l','e','r','j'].includes(event.key.toLowerCase())&&inputTarget(event.target))beforeManual=captureManualFormat(getEditor());
  };
  const update = ({transaction}={}) => {
    if(beforeManual&&(transaction?.docChanged||transaction?.storedMarksSet)){
      const after=captureManualFormat(getEditor(),beforeManual);
      if(after&&beforeManual.text===after.text&&beforeManual.selection===after.selection){
        const patch=Object.fromEntries(Object.entries(after.format).filter(([key,value])=>value!==beforeManual.format[key]));
        if(Object.keys(patch).length)remember({source:'manual',styleId:after.styleId,format:patch});
      }
      beforeManual=null;
    }else if(beforeManual&&transaction?.selectionSet)beforeManual=null;
    if(transaction?.docChanged||transaction?.storedMarksSet)completion.refresh();
    else if(state.snapshot){const current=capture();if(!current||current.doc!==state.snapshot.doc||current.key!==state.snapshot.key)completion.invalidate();}
  };
  const blur = () => { composing = false; completion.invalidate(); };
  win.addEventListener('pointerdown',manualCue,true);win.addEventListener('keydown',manualCue,true);
  for (const type of ['compositionstart', 'compositionend']) win.addEventListener(type, composition, true);
  win.addEventListener('blur', blur); win.addEventListener('resize', position); viewport.addEventListener('scroll', position);
  function setEditor(next) {
    completion.invalidate(); composing = false;
    if (editor) {
      for (const name of ['selectionUpdate', 'transaction']) editor.off(name, update);
      editor.presentationEditor?.off('layoutUpdated', position);
    }
    editor = next;beforeManual=null;
    if (editor) {
      for (const name of ['selectionUpdate', 'transaction']) editor.on(name, update);
      editor.presentationEditor?.on('layoutUpdated', position);
    }
  }
  refreshOptions(); showSettings().catch(error => { $('format-model-status').textContent = error.message; });
  return { setEditor, selectedStandard:()=>memory?memory.standard():(dirtyStandard?null:standards.selected()),invalidate: () => completion.invalidate(),
    setEnabled(value){$('format-enabled').checked=Boolean(value);context();},setDelay:value=>completion.setDelay(value),
    acceptSuggestion,dismissSuggestion(){if(!completion.hasSuggestion)return false;completion.dismiss();return true;},
    refreshContext(){completion.clearCache();context();},
    destroy() {
    setEditor(null); completion.dispose(); card.remove();
    win.removeEventListener('pointerdown',manualCue,true);win.removeEventListener('keydown',manualCue,true);
    for (const type of ['compositionstart', 'compositionend']) win.removeEventListener(type, composition, true);
    win.removeEventListener('blur', blur); win.removeEventListener('resize', position); viewport.removeEventListener('scroll', position);
    doc.removeEventListener('so-use-codex-format',useCodex);doc.removeEventListener('so-request-field-match',matchFields);win.removeEventListener('so-chat-context-changed',chatChanged);provider.remove();providerLabel.remove();
  } };
}
