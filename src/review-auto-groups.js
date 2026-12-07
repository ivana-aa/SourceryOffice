/** Classify whole native suggestions from real change metadata, before display. */
export function autoGroupReview(items=[]){
 const grouped=new Map();
 for(const item of items){if(item.status!=='pending')continue;const types=[...new Set(item.changeTypes?.length?item.changeTypes:item.kind==='table'?['table']:['other'])].sort();const key=types.join('+');
  let label=types.length===1?({color:'文字颜色修改',font:'字体修改',paragraph:'段落排版修改',character:'文字样式修改',text:'正文内容修改',table:'表格修改'})[key]:null;
  if(!label)label=types.includes('table')?'表格及相关格式修改':types.includes('text')?'内容与格式修改':types.includes('paragraph')?(types.includes('color')&&types.length===2?'文字颜色与段落排版修改':'文字格式与段落排版修改'):types.every(type=>['font','color','character'].includes(type))?'文字格式修改':'其他修改';
  if(!grouped.has(key))grouped.set(key,{id:'auto-'+key,label,itemIds:[]});grouped.get(key).itemIds.push(item.id);
 }
 return[...grouped.values()].filter(group=>group.itemIds.length>=2);
}
