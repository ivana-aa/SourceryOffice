import {validateFormat} from './format-adapter.js';
const KEY='sourceryoffice.format-habits.v1';
const object=value=>value&&Object.getPrototypeOf(value)===Object.prototype;
function compactFormat(format){
  if(format?.kind!=='fields')return validateFormat(format);
  if(!Array.isArray(format.intent?.rows)||format.intent.rows.length>16)throw new Error('字段习惯无效');
  return{kind:'fields',rows:format.intent.rows.map(row=>{
    if(!Array.isArray(row.fields)||!row.fields.length||row.fields.length>4)throw new Error('字段习惯无效');
    return{fields:row.fields.map(field=>{
      if(typeof field.label!=='string'||field.label.length>120||!Number.isInteger(field.startTwips)||!Number.isInteger(field.endTwips)||field.startTwips<0||field.endTwips<=field.startTwips||field.endTwips>24000||!['left','distribute'].includes(field.labelAlignment))throw new Error('字段习惯无效');
      return{label:field.label,startTwips:field.startTwips,endTwips:field.endTwips,labelAlignment:field.labelAlignment};
    })};
  })};
}
/** Observations are model context only; they cannot execute an edit or retain field values. */
export function createFormatHabits(storage){
  let entries=[];
  try{
    const saved=JSON.parse(storage?.getItem(KEY)??'null');
    if(saved?.version===1&&Array.isArray(saved.entries))entries=saved.entries.slice(-64).filter(item=>object(item)&&['accepted','manual'].includes(item.source)&&typeof item.styleId==='string'&&item.styleId.length<=80&&Number.isInteger(item.uses)&&item.uses>0&&Number.isFinite(item.at)).filter(item=>{
      try{return JSON.stringify(item.format.kind==='fields'?compactFormat({kind:'fields',intent:{rows:item.format.rows}}):compactFormat(item.format))===JSON.stringify(item.format);}catch{return false;}
    });
  }catch{/* Corrupt local preferences never become executable policy. */}
  function persist(){try{storage?.setItem(KEY,JSON.stringify({version:1,entries}));}catch{/* Preferences cannot prevent document editing. */}}
  return{
    remember({source,styleId='',format}){
      if(!['accepted','manual'].includes(source))throw new Error('习惯来源必须是实际采纳或手动格式操作');
      const value=compactFormat(format),style=String(styleId??'').slice(0,80),key=JSON.stringify([style,value]);
      const previous=entries.find(item=>JSON.stringify([item.styleId,item.format])===key);
      entries=entries.filter(item=>item!==previous);entries.push({source,styleId:style,format:value,uses:Math.min(999,(previous?.uses??0)+1),at:Date.now()});entries=entries.slice(-64);persist();
    },
    profile(styleId=''){return structuredClone([...entries].sort((a,b)=>Number(b.styleId===styleId)-Number(a.styleId===styleId)||b.uses-a.uses||b.at-a.at).slice(0,8));},
    clear(){entries=[];persist();},
  };
}
