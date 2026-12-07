const KEY='sourceryoffice.settings.v1';
const READING_DEFAULTS=Object.freeze({documentTheme:'light',eyeComfort:false});
export const DEFAULT_PREFERENCES=Object.freeze({startupEnabled:true,delayMs:1200,theme:'system',locale:'zh-CN',reading:READING_DEFAULTS,reviewPlacement:'ask'});
const copy=value=>({...value,reading:{...value.reading}});
export function createSourceryPreferences(storage){
 let value=copy(DEFAULT_PREFERENCES);const listeners=new Set();
 const checked=input=>{
  if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(key=>!Object.hasOwn(DEFAULT_PREFERENCES,key)))throw new Error('设置无效');
  if(Object.hasOwn(input,'reading')&&(!input.reading||typeof input.reading!=='object'||Array.isArray(input.reading)||Object.keys(input.reading).some(key=>!Object.hasOwn(READING_DEFAULTS,key))))throw new Error('设置无效');
  const next={...value,...input,reading:{...value.reading,...input.reading}};
  if(typeof next.startupEnabled!=='boolean'||!Number.isInteger(next.delayMs)||next.delayMs<300||next.delayMs>10000||!['system','light','dark'].includes(next.theme)||!['zh-CN','en-US'].includes(next.locale)||!['light','dark'].includes(next.reading.documentTheme)||typeof next.reading.eyeComfort!=='boolean'||!['ask','left','chat'].includes(next.reviewPlacement))throw new Error('设置无效');
  return next;
 };
 try{const saved=storage?.getItem(KEY);if(saved)value=checked(JSON.parse(saved));}catch{/* Invalid UI settings fall back to safe defaults. */}
 return{get:()=>copy(value),set(patch){const next=checked(patch);storage?.setItem(KEY,JSON.stringify(next));value=next;for(const listener of [...listeners])listener(copy(value));return copy(value);},subscribe(listener){if(typeof listener!=='function')throw new TypeError('设置监听器无效');listeners.add(listener);return()=>listeners.delete(listener);}};
}
