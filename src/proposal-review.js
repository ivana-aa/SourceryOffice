/** Proposal presentation only. Every write remains behind the caller's trusted
 * acceptance callback; labels and document text are always inserted as text. */
import {autoGroupReview} from './review-auto-groups.js';
export function createProposalReview({chatContainer,leftContainer,onAccept=()=>{},onAcceptGroup=()=>{},onAnalyze=()=>{},onDismiss=()=>{},onLocate=()=>{},
  getPreference=()=> 'ask',setPreference=()=>{},onPlacementChange=()=>{}}){
  if(!chatContainer?.ownerDocument)throw new Error('建议显示容器尚未准备好');
  const document=chatContainer.ownerDocument;
  const element=document.createElement('section'),notice=document.createElement('div'),status=document.createElement('p');
  element.className='proposal-review';element.setAttribute('aria-label','待采纳修改');element.hidden=true;
  notice.className='proposal-review-notice';notice.hidden=true;chatContainer.append(notice,element);
  status.className='proposal-review-status';status.setAttribute('role','status');
  let value=null,placement=null,placedSide=null,sidebarSide='left',chosen=null,narrow=false,decision='',busy=false,destroyed=false,expanded=false;const announcedGroups=new Map();
  function node(tag,text,className){const item=document.createElement(tag);if(text!==undefined)item.textContent=String(text);if(className)item.className=className;return item;}
  function report(error){status.textContent=error?.message??String(error);if(!status.isConnected)element.append(status);}
  function invoke(callback,id){
    if(busy||destroyed)return;
    try{
      const result=callback(id);
      if(result?.then){busy=true;disable();Promise.resolve(result).catch(report).finally(()=>{busy=false;if(!destroyed)disable();});}
    }catch(error){report(error);}
  }
  function disable(){for(const button of element.querySelectorAll('button'))button.disabled=busy||button.dataset.unavailable==='true';}
  function button(text,callback,id,action,unavailable=false){
    const result=node('button',text);result.type='button';if(action)result.dataset.action=action;
    result.dataset.unavailable=String(unavailable);result.disabled=busy||unavailable;result.addEventListener('click',()=>invoke(callback,id));return result;
  }
  function placed(next,reason){
    if(placement!==next||placedSide!==sidebarSide){placement=next;placedSide=sidebarSide;onPlacementChange({placement:next,side:sidebarSide,...(reason?{reason}:{})});}
  }
  function choose(next,remember){chosen=next;decision=next==='left'?`已确认：${sidebarSide==='right'?'右':'左'}侧显示`:'已选择：聊天中显示';if(remember)setPreference(next);render();}
  function render(){
    if(destroyed)return;
    element.replaceChildren();notice.replaceChildren();notice.hidden=true;status.textContent='';
    if(!value){element.hidden=true;placed(null);return;}
    element.hidden=false;
    const items=value.items??[{id:'item-1',label:'当前修改',before:value.before,after:value.after,status:'pending'}];
    const count=value.actualLocations??items.filter(item=>item.status==='pending').length;
    const effective=narrow?'chat':chosen;
    chatContainer.append(notice);
    if(!effective&&count>=3){
      chatContainer.append(element);placed('choice');
      element.append(node('p',`检测到 ${count} 处修改，要在${sidebarSide==='right'?'右':'左'}侧显示待采纳建议吗？`,'proposal-review-question'));
      const remember=node('input');remember.type='checkbox';
      const label=node('label',undefined,'proposal-review-remember');label.append(remember,document.createTextNode('记住此选择'));
      const actions=node('div',undefined,'proposal-review-actions');
      actions.append(button(`${sidebarSide==='right'?'右':'左'}侧显示`,()=>choose('left',remember.checked)),button('在聊天中显示',()=>choose('chat',remember.checked)));
      element.append(actions,label,status);return;
    }
    const actual=effective==='left'&&leftContainer?'left':'chat';
    const reason=narrow?'窗口较窄，建议暂时在聊天中显示。':effective==='left'&&!leftContainer?'左侧面板不可用，建议在聊天中显示。':'';
    (actual==='left'?leftContainer:chatContainer).append(element);placed(actual,reason);
    if(reason||decision){notice.hidden=false;notice.textContent=[decision,reason].filter(Boolean).join('；');}
    const header=node('div',undefined,'proposal-review-header'),title=node('strong',`文档修改建议（${count} 处）`,'proposal-review-title'),close=button('×',onDismiss,undefined,'close');title.title=value.summary??'';close.setAttribute('aria-label','关闭建议');header.append(title,close);element.append(header);
    const bulk=node('div',undefined,'proposal-review-actions proposal-review-bulk');
    const pending=items.some(item=>item.status==='pending');bulk.append(button('全部采纳',onAccept,undefined,'accept-all',!pending),button('全部忽略',onDismiss,undefined,'dismiss-all',!pending));element.append(bulk);
    bulk.append(button(actual==='left'?'移到聊天':`移到${sidebarSide==='right'?'右':'左'}侧`,()=>choose(actual==='left'?'chat':'left',false),undefined,'switch-placement',actual!=='left'&&narrow));
    const classified=value.groups?.length?value.groups:autoGroupReview(items);
    if(classified.length){const groups=node('div',undefined,'proposal-review-groups');for(const group of classified){const ids=group.itemIds.filter(id=>items.some(item=>item.id===id&&item.status==='pending'));if(!ids.length)continue;const accept=button(`采纳全部${group.label}（${ids.length}）`,()=>onAcceptGroup(ids),undefined,'accept-group');accept.title=ids.map(id=>items.find(item=>item.id===id)?.label??id).join('、');accept.classList.add('proposal-review-group');const announcement=`${value.id}:${group.id}`,now=document.defaultView.performance.now();if(!announcedGroups.has(announcement))announcedGroups.set(announcement,now);const elapsed=Math.max(0,now-announcedGroups.get(announcement));if(elapsed<620){accept.classList.add('is-new');accept.style.animationDelay=`-${Math.floor(elapsed)}ms`;}groups.append(accept);}element.append(groups);element.append(node('p','按整条建议采纳，复合修改会一并应用。','proposal-review-group-hint'));}
    const list=node('div',undefined,'proposal-review-list');
    for(const [index,item] of items.entries()){
      const available=item.status==='pending',card=node('article',undefined,'proposal-review-card');card.dataset.itemId=item.id;card.dataset.status=item.status??'pending';
      const heading=node('div',undefined,'proposal-review-card-heading');const locate=button(item.label??'定位修改',onLocate,item.id,'locate',!available);locate.className='proposal-review-locate';locate.title='定位并突出正文位置';heading.append(locate);
      const states={pending:'待采纳',accepted:'已采纳',dismissed:'已忽略',stale:'已失效'};
      heading.append(node('span',states[item.status]??'待采纳','proposal-review-state'),node('span',`${index+1}/${items.length}`,'proposal-review-counter'));card.append(heading);
      if(item.before!==undefined){card.append(node('span','原文 / 原格式','proposal-review-label'),node('pre',item.before,'proposal-review-before'));}
      if(item.after!==undefined){card.append(node('span','结果 / 格式变化','proposal-review-label'),node('pre',item.after,'proposal-review-after'));}
      if(item.reason)card.append(node('p',item.reason,'proposal-review-reason'));
      const actions=node('div',undefined,'proposal-review-actions');actions.append(button('采纳',onAccept,item.id,'accept',!available),button('忽略',onDismiss,item.id,'dismiss',!available));card.append(actions);list.append(card);
    }
    if(actual==='chat'){
      const details=node('details',undefined,'proposal-review-details');details.open=expanded||items.length<=2;
      details.append(node('summary',`${count} 处待采纳修改`),list);details.addEventListener('toggle',()=>{expanded=details.open;});element.append(details);
    }else element.append(list);
    element.append(status);
  }
  return{element,
    show(next){
      if(next?.id!==value?.id){chosen=null;decision='';expanded=false;announcedGroups.clear();const preference=getPreference();if(['left','chat'].includes(preference))chosen=preference;}
      value=next;if(value&&(value.actualLocations??value.items?.length??1)<3&&!chosen)chosen='chat';render();
    },
    setNarrow(next){narrow=Boolean(next);render();},
    setSidebarSide(side){if(!['left','right'].includes(side))throw new Error('建议栏位置无效');if(side===sidebarSide)return;sidebarSide=side;if(chosen==='left'&&decision)decision=`已确认：${side==='right'?'右':'左'}侧显示`;render();},
    resetPreference(){setPreference('ask');},
    destroy(){if(destroyed)return;value=null;placed(null);destroyed=true;element.remove();notice.remove();},
  };
}
