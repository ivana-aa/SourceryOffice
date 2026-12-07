import en from './locales/en-US.js';
import zh from './locales/zh-CN.js';

const catalogs = {'en-US':en,'zh-CN':zh};
export const toolbarTexts = (locale='zh-CN') => ({...(catalogs[locale]??zh).toolbar});
const popupSelector='.sd-tooltip,.sd-tooltip-content,.sd-toolbar-tooltip,.toolbar-dropdown-menu,.sd-toolbar-dropdown-menu,.sd-font-combobox__listbox,.sd-popover,.sd-dropdown,.sd-dropdown-menu,.context-menu,.sd-context-menu,.superdoc-context-menu,[data-editor-ui-surface]';
const hintSelector='[data-node-type="image"][data-pm-start][title]';
const excluded='.superdoc-page,.superdoc-text-run,.ProseMirror,script,style,svg';
const fontLabels='.sd-font-combobox,.sd-font-combobox__listbox,[data-item="btn-fontFamily"],[data-item="btn-fontFamily-option"]';

/** Presentation-only fallback for pinned native strings without an override.
 * Never operates on editor model text or document/style identifiers. */
export function attachUiLanguage({document=globalThis.document,toolbar,locale='zh-CN'}) {
  const attrs=['title','aria-label','arialabel','placeholder'];
  const originals=new Map();let current=locale,stopped=false;
  const phrases=new Map([...Object.entries(en.toolbar).map(([key,value])=>[value,zh.toolbar[key]]),...Object.entries(zh.labels)]);
  const englishPhrases=new Map([...phrases].map(([english,chinese])=>[chinese,english]));
  function translate(value) {
    const trimmed=value.trim();
    let result=current==='en-US'?(englishPhrases.get(trimmed)??trimmed):(phrases.get(trimmed)??trimmed);
    if(current!=='en-US') {
      if(/^Font family options$/.test(trimmed))result='字体选项';
      else if(/^Font family - /.test(trimmed))result='字体 - '+trimmed.slice(14);
      else if(/^Linked style - /.test(trimmed)){const name=trimmed.slice(15);result='段落样式 - '+(phrases.get(name)??name);}
      else if(/^Go to /.test(trimmed))result='前往 '+trimmed.slice(6);
    }
    return value.replace(trimmed,result);
  }
  function ui(element) {
    if(!element || element.closest(excluded))return false;
    return toolbar?.contains(element)||Boolean(element.closest(popupSelector));
  }
  function patchElement(element) {
    // Painter-generated image tooltips are UI hints even though the image is
    // inside the page. No alt text, image name, user text or model attr changes.
    const imageHint=element.matches?.(hintSelector)&&(element.getAttribute('title')==='Image'||originals.get(element)?.get?.('title')==='Image');
    if(!ui(element)&&!imageHint)return;
    let stored=originals.get(element);
    for(const attr of attrs) {
      if(imageHint&&!ui(element)&&attr!=='title')continue;
      const value=element.getAttribute(attr);if(value==null)continue;
      const old=stored?.get(attr);
      // A Vue update may supply a new source label. Remember that source too.
      const source=old&&value===translate(old)?old:value;
      const next=translate(source);
      if(old!==undefined&&source!==old)stored.set(attr,source);
      if(next!==value){if(!stored){stored=new Map();originals.set(element,stored);}stored.set(attr,source);element.setAttribute(attr,next);}
    }
  }
  function patchText(node) {
    if(!ui(node.parentElement)||node.parentElement.closest(fontLabels)||!node.nodeValue?.trim())return;
    const old=originals.get(node),value=node.nodeValue;
    const source=typeof old==='string'&&value===translate(old)?old:value;
    const next=translate(source);
    if(typeof old==='string'&&source!==old)originals.set(node,source);
    if(next!==value){originals.set(node,source);node.nodeValue=next;}
  }
  function scan(root) {
    if(stopped||!root)return;
    if(root.nodeType===3){patchText(root);return;}
    if(root.nodeType!==1)return;
    patchElement(root);
    for(const element of root.querySelectorAll('*'))patchElement(element);
    const walker=document.createTreeWalker(root,4);
    while(walker.nextNode())patchText(walker.currentNode);
  }
  function scanUi() {if(toolbar)scan(toolbar);for(const popup of document.querySelectorAll(popupSelector))scan(popup);for(const image of document.querySelectorAll(hintSelector))patchElement(image);}
  const observer=new document.defaultView.MutationObserver(records=>{
    for(const record of records) {
      if(record.type==='attributes')patchElement(record.target);
      else if(record.type==='characterData')patchText(record.target);
      else for(const node of record.addedNodes) {
        if(node.nodeType===1 && !ui(node)) {patchElement(node);for(const popup of node.querySelectorAll(popupSelector))scan(popup);for(const image of node.querySelectorAll(hintSelector))patchElement(image);}
        else scan(node);
      }
    }
    for(const node of originals.keys())if(!node.isConnected)originals.delete(node);
  });
  scanUi();observer.observe(document.body,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:attrs});
  return {setLocale(next){
    if(!catalogs[next])throw new Error('不支持的界面语言');current=next;
    for(const [node,source] of originals) {
      if(!node.isConnected){originals.delete(node);continue;}
      if(typeof source==='string')node.nodeValue=translate(source);
      else for(const [attr,value]of source)node.setAttribute(attr,translate(value));
    }
    scanUi();
  },destroy(){stopped=true;observer.disconnect();originals.clear();}};
}
