import zh from './locales/sourcery-zh-CN.js';
import en from './locales/sourcery-en-US.js';
import {attachSkillLibraryUi} from './skill-library-ui.js';
import {attachSourceryDocking} from './sourcery-docking.js';
import {attachNativeFloatingChat} from './native-floating-chat.js';
import {attachReadingAppearance,appearanceIcon} from './reading-appearance.js';

export function attachSourceryShell({document,preferences,format,agent,memory,host,licenseText,onLocale=()=>{},notify=()=>{}}){
 const win=document.defaultView,$=id=>document.getElementById(id),prefs=preferences.get();
 let enabled=prefs.startupEnabled,locale=prefs.locale,editing=null,editingOwner=null,destroyed=false;
 const t=key=>(locale==='en-US'?en:zh)[key]??key;
 const label=(id,key,tag='label')=>`<${tag} ${tag==='label'?`for="${id}"`:''} data-so-label="${key}"></${tag}>`;
 const option=(value,key)=>`<option value="${value}" data-so-label="${key}"></option>`;
 const rail=$('office-actions'),drawer=$('workspace-drawer'),panel=$('agent-panel');
 const legacy=document.createElement('div');legacy.id='sourcery-legacy';legacy.hidden=true;document.body.append(legacy);
 while(rail.firstChild)legacy.append(rail.firstChild);
 for(const id of ['edit-panel','format-panel','draft-panel'])if($(id))legacy.append($(id));
 const attribution=drawer.querySelector('.attribution');if(attribution)legacy.append(attribution);
 rail.innerHTML='<button id="sourcery-toggle" type="button" aria-label="Sourcery" aria-pressed="true"><img src="/ui/document.svg" alt=""></button><button id="sourcery-settings" type="button"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9.5 3-.7 2.3-2 .9-2.2-.6-2.5 4.3 1.6 1.7v2.3L2.1 15l2.5 4.3 2.2-.6 2 .9.7 2.4h5l.7-2.4 2-.9 2.2.6 2.5-4.3-1.6-1.6v-2.3l1.6-1.7-2.5-4.3-2.2.6-2-.9-.7-2.3z"/><circle cx="12" cy="12.5" r="3.2"/></svg></button><button id="sourcery-add" type="button"><span aria-hidden="true">+</span></button>';
 drawer.classList.add('sourcery-chat');drawer.hidden=false;panel.hidden=false;
 $('workspace-drawer-title').textContent='Sourcery';
 const clear=$('agent-clear');drawer.querySelector('.aside-heading').insertBefore(clear,$('workspace-drawer-close'));clear.dataset.soLabel='clearChat';
 const settings=document.createElement('dialog');settings.id='sourcery-settings-dialog';settings.className='sourcery-settings';settings.setAttribute('aria-labelledby','sourcery-settings-title');
 settings.innerHTML=`<header><h2 id="sourcery-settings-title" data-so-label="settings"></h2><button id="settings-close" type="button" data-so-label="close"></button></header><div class="settings-layout"><nav aria-label="设置分类">${['model','suggestions','memory','appearance','language'].map((key,i)=>`<button type="button" data-settings-tab="${key}" aria-pressed="${i===0}" data-so-label="${key}"></button>`).join('')}</nav><div class="settings-content"><section id="settings-model"><h3 data-so-label="model"></h3>${label('settings-provider','provider')}<select id="settings-provider">${option('codex','codex')}${option('http','api')}</select><p class="hint" data-so-label="modelHelp"></p><div id="settings-codex"></div><div id="settings-api" hidden></div></section><section id="settings-suggestions" hidden><h3 data-so-label="suggestions"></h3><label class="settings-check"><input type="checkbox" id="settings-startup"><span data-so-label="startup"></span></label>${label('settings-delay','delay')}<input id="settings-delay" type="number" min="300" max="10000" step="100"><p class="hint" data-so-label="context"></p><p class="hint" data-so-label="keyboard"></p></section><section id="settings-memory" hidden><h3 data-so-label="memory"></h3><p class="hint" data-so-label="memoryHelp"></p><div class="memory-filters"><div>${label('memory-scope','scope')}<select id="memory-scope">${['user','project','session'].map(key=>option(key,key)).join('')}</select></div><div>${label('memory-kind','kind')}<select id="memory-kind">${['preference','standard','personal'].map(key=>option(key,key)).join('')}</select></div></div><div class="memory-actions"><button type="button" id="memory-new" data-so-label="new"></button><button type="button" id="memory-clear" data-so-label="clear"></button></div><div id="memory-list" role="list"></div><form id="memory-form">${label('memory-title','title')}<input id="memory-title" maxlength="160" required>${label('memory-content','content')}<textarea id="memory-content" rows="7" maxlength="16000" required></textarea><label class="settings-check"><input type="checkbox" id="memory-enabled" checked><span data-so-label="enabled"></span></label><details><summary data-so-label="format"></summary><textarea id="memory-format" rows="4" spellcheck="false"></textarea></details><div class="memory-actions"><button id="memory-save" class="primary" type="submit" data-so-label="save"></button><button id="memory-remove" type="button" data-so-label="remove" disabled></button></div></form></section><section id="settings-appearance" hidden><h3 data-so-label="appearance"></h3>${label('settings-theme','theme')}<select id="settings-theme">${['system','light','dark'].map(key=>option(key,key)).join('')}</select></section><section id="settings-language" hidden><h3 data-so-label="language"></h3>${label('settings-language-select','uiLanguage')}<select id="settings-language-select"><option value="zh-CN">简体中文</option><option value="en-US">English</option></select><p class="hint" data-so-label="languageHelp"></p></section><p id="settings-status" role="status" class="hint"></p></div></div>`;
 document.body.append(settings);
 const skillTab=document.createElement('button');skillTab.type='button';skillTab.dataset.settingsTab='skills';skillTab.dataset.soLabel='skills';skillTab.setAttribute('aria-pressed','false');settings.querySelector('nav').insertBefore(skillTab,settings.querySelector('[data-settings-tab="appearance"]'));
 const skillSection=document.createElement('section');skillSection.id='settings-skills';skillSection.hidden=true;settings.querySelector('.settings-content').insertBefore(skillSection,$('settings-appearance'));
 if(licenseText){
  const licenseTab=document.createElement('button');
  licenseTab.type='button';licenseTab.dataset.settingsTab='license';licenseTab.dataset.soLabel='projectLicense';
  licenseTab.setAttribute('aria-pressed','false');settings.querySelector('nav').append(licenseTab);
  const section=document.createElement('section');section.id='settings-license';section.hidden=true;
  section.innerHTML='<h3 data-so-label="projectLicense"></h3><p data-so-label="projectLicenseNotice"></p><p data-so-label="thirdPartyNotice"></p><p><span data-so-label="sourceCode"></span> <code></code></p><details><summary>GNU AGPL v3</summary><pre></pre></details>';
  const repository='https://github.com/ivana-aa/SourceryOffice';
  const releaseCommit=import.meta.env?.VITE_SOURCERYOFFICE_SOURCE_COMMIT;
  section.querySelector('code').textContent=/^[0-9a-f]{40}$/.test(releaseCommit) ? `${repository}/tree/${releaseCommit}` : repository;
  section.querySelector('pre').textContent=licenseText;
  settings.querySelector('.settings-content').insertBefore(section,$('settings-status'));
 }
 const skills=host?attachSkillLibraryUi({document,container:skillSection,host,notify:()=>{agent.cancel?.();format.invalidate?.();}}):null;
 // Keep task output and actual errors; omit fixed explanatory microcopy.
 for(const hint of settings.querySelectorAll('p.hint[data-so-label]'))if(hint.dataset.soLabel!=='memoryHelp')hint.remove();
 const codex=$('settings-codex'),api=$('settings-api');
 const connect=$('agent-connect');connect.dataset.soLabel='connect';codex.append(connect,$('agent-connection'));
 const codexModel=$('agent-model');const codexModelLabel=document.querySelector('label[for="agent-model"]');if(codexModelLabel){codexModelLabel.dataset.soLabel='codexModel';codex.append(codexModelLabel);}codex.append(codexModel);
 const oldDetails=panel.querySelector('details');if(oldDetails){oldDetails.querySelector('summary')?.remove();while(oldDetails.firstChild)codex.append(oldDetails.firstChild);oldDetails.remove();}
 const apiDetails=$('format-model-settings');if(apiDetails){apiDetails.querySelector('summary')?.remove();const section=document.createElement('div');section.id=apiDetails.id;while(apiDetails.firstChild)section.append(apiDetails.firstChild);apiDetails.replaceWith(section);api.append(section);}
 for(const hint of settings.querySelectorAll('p.hint:not([id])'))if(hint.dataset.soLabel!=='memoryHelp')hint.remove();
 for(const [id,key]of [['agent-executable','codexPath'],['format-endpoint','apiRoot'],['format-model','modelName'],['format-api-key','apiKey'],['format-context-window','contextBudget']]){const el=document.querySelector(`label[for="${id}"]`);if(el)el.dataset.soLabel=key;}
 for(const [id,key]of [['format-model-save','saveModel'],['format-key-clear','clearKey']])if($(id))$(id).dataset.soLabel=key;
 if($('agent-use-format'))legacy.append($('agent-use-format'));
 panel.querySelector('.agent-connect-row')?.remove();panel.querySelector('label[for="agent-message"]')?.remove();
 const composer=document.createElement('div');composer.className='sourcery-composer';
 const quoteDrafts=panel.querySelector('.chat-quote-drafts');if(quoteDrafts)composer.append(quoteDrafts);
 const attachments=panel.querySelector('.chat-attachments');if(attachments)composer.append(attachments);
 composer.append($('agent-message'));if($('agent-composer-model-slot'))composer.append($('agent-composer-model-slot'));composer.append($('agent-send'),$('agent-stop'));panel.append(composer,$('agent-status'));
 $('agent-send').innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5m-6 6 6-6 6 6"/></svg>';
 $('agent-stop').dataset.soLabel='stop';
 if(!$('agent-messages').childElementCount){const empty=document.createElement('div');empty.className='sourcery-empty';empty.innerHTML='<img src="/ui/document.svg" alt=""><span>Sourcery</span>';$('agent-messages').append(empty);}
 const add=document.createElement('section');add.id='sourcery-add-panel';add.hidden=true;add.innerHTML='<header><strong data-so-label="add"></strong><button id="sourcery-add-close" type="button" data-so-label="close"></button></header><p class="hint" data-so-label="addEmpty"></p>';document.body.append(add);
 function modalOpen(){if(typeof settings.showModal==='function')settings.showModal();else settings.setAttribute('open','');}
 function modalClose(){if(typeof settings.close==='function')settings.close();else settings.removeAttribute('open');$('sourcery-settings').focus();}
 const status=text=>{$('settings-status').textContent=text;};
 const safe=fn=>async()=>{try{status('');await fn();}catch(error){status(String(error.message??error).replace(/^Error invoking remote method '[^']+': (?:Error: )?/,''));}};
 function setEnabled(value){enabled=Boolean(value);format.setEnabled(enabled);if(!enabled)agent.cancel?.();const gem=$('sourcery-toggle');gem.classList.toggle('active',enabled);gem.setAttribute('aria-pressed',String(enabled));gem.title=t(enabled?'on':'off');}
 function showChat(){drawer.hidden=false;panel.hidden=false;}
 $('sourcery-toggle').onclick=()=>{setEnabled(!enabled);showChat();};
 if($('tab-agent'))$('tab-agent').onclick=showChat;
 $('workspace-drawer-close').onclick=()=>{drawer.hidden=true;};
 $('sourcery-settings').onclick=()=>{modalOpen();$('settings-provider').focus();};$('settings-close').onclick=modalClose;
 settings.addEventListener('click',event=>{if(event.target===settings)modalClose();});
 $('sourcery-add').onclick=()=>{add.hidden=!add.hidden;};$('sourcery-add-close').onclick=()=>{add.hidden=true;$('sourcery-add').focus();};
 function tab(name){for(const button of settings.querySelectorAll('[data-settings-tab]'))button.setAttribute('aria-pressed',String(button.dataset.settingsTab===name));for(const section of settings.querySelectorAll('.settings-content > section'))section.hidden=section.id!==`settings-${name}`;if(name==='suggestions')reviewChoice.value=preferences.get().reviewPlacement??'ask';if(name==='skills')void skills?.refresh();if(name==='memory'){editing=null;editingOwner=memory.owner?.();renderMemory();resetMemory();void memory.refresh();}}
 for(const button of settings.querySelectorAll('[data-settings-tab]'))button.onclick=()=>tab(button.dataset.settingsTab);
 if($('tab-format'))$('tab-format').onclick=()=>{modalOpen();tab('memory');};
 function syncProvider(){const value=agent.getProvider?.()??'codex';$('settings-provider').value=value;codex.hidden=value!=='codex';api.hidden=value!=='http';}
 $('settings-provider').onchange=safe(async()=>{format.refreshContext?.();format.invalidate?.();await agent.setProvider($('settings-provider').value);syncProvider();});
 $('settings-startup').checked=prefs.startupEnabled;$('settings-delay').value=String(prefs.delayMs);
 $('settings-startup').onchange=()=>{preferences.set({startupEnabled:$('settings-startup').checked});};
 $('settings-delay').onchange=safe(()=>{const value=Number($('settings-delay').value);preferences.set({delayMs:value});format.setDelay(value);status(t('saved'));});
 const reviewLabel=document.createElement('label');reviewLabel.htmlFor='settings-review-placement';
 const reviewChoice=document.createElement('select');reviewChoice.id='settings-review-placement';
 for(const value of ['ask','left','chat']){const entry=document.createElement('option');entry.value=value;reviewChoice.append(entry);}
 $('settings-suggestions').append(reviewLabel,reviewChoice);reviewChoice.value=prefs.reviewPlacement??'ask';
 reviewChoice.onchange=()=>{preferences.set({reviewPlacement:reviewChoice.value});};
 const reading=attachReadingAppearance({document,preferences,locale});
 const themeChoices=document.createElement('div');themeChoices.className='so-interface-themes';themeChoices.setAttribute('role','group');
 for(const key of ['system','light','dark']){const button=document.createElement('button');button.type='button';button.dataset.interfaceTheme=key;button.innerHTML=appearanceIcon(key);const text=document.createElement('span');text.dataset.soLabel=key;button.append(text);button.onclick=()=>{$('settings-theme').value=key;$('settings-theme').dispatchEvent(new win.Event('change'));};themeChoices.append(button);}
 $('settings-theme').after(themeChoices);
 const media=win.matchMedia?.('(prefers-color-scheme: dark)');
 function theme(){const value=preferences.get().theme;document.documentElement.dataset.soTheme=value==='system'?(media?.matches?'dark':'light'):value;for(const button of themeChoices.children){button.setAttribute('aria-pressed',String(button.dataset.interfaceTheme===value));button.title=t(button.dataset.interfaceTheme);button.setAttribute('aria-label',t(button.dataset.interfaceTheme));}}
 $('settings-theme').value=prefs.theme;$('settings-theme').onchange=()=>{preferences.set({theme:$('settings-theme').value});theme();};media?.addEventListener?.('change',theme);
 function applyLanguage(){
  for(const el of document.querySelectorAll('[data-so-label]'))el.textContent=t(el.dataset.soLabel);
  $('sourcery-settings').title=t('settings');$('sourcery-settings').setAttribute('aria-label',t('settings'));$('sourcery-add').title=t('add');$('sourcery-add').setAttribute('aria-label',t('add'));$('agent-send').title=t('send');$('agent-send').setAttribute('aria-label',t('send'));$('agent-message').placeholder=t('chatPlaceholder');$('agent-message').setAttribute('aria-label',t('chatPlaceholder'));
  $('sourcery-toggle').title=t(enabled?'on':'off');document.documentElement.lang=locale;skills?.setLocale(locale);
  reading.setLocale(locale);themeChoices.setAttribute('aria-label',t('theme'));theme();onLocale(locale);renderMemory();
  const interfaceThemeLabel=locale==='en-US'?'Interface theme':'界面主题';document.querySelector('label[for="settings-theme"]').textContent=interfaceThemeLabel;themeChoices.setAttribute('aria-label',interfaceThemeLabel);
  const reviewLabels=locale==='en-US'?['Review suggestions','Ask each time','Left side','In chat']:['待采纳建议显示位置','每次询问','左侧显示','在聊天中显示'];reviewLabel.textContent=reviewLabels[0];[...reviewChoice.options].forEach((item,index)=>{item.textContent=reviewLabels[index+1];});
  const menuLabels={'文件':'File','编辑':'Edit','视图':'View','新建文档':'New document','打开 DOCX…':'Open DOCX…','打开基础样本':'Open basic sample','打开多页样本':'Open multipage sample','保存':'Save','另存为…':'Save as…','关闭当前文档':'Close document','打印 / PDF…':'Print / PDF…','撤销':'Undo','重做':'Redo','剪切':'Cut','复制':'Copy','粘贴':'Paste','全选':'Select all','插入制表符':'Insert tab character','放大':'Zoom in','缩小':'Zoom out','重置缩放':'Reset zoom'};
  for(const el of document.querySelectorAll('.office-menubar button')){const node=[...el.childNodes].find(item=>item.nodeType===3&&item.nodeValue.trim());if(!node)continue;const original=el.dataset.soMenu??node.nodeValue.trim();el.dataset.soMenu=original;node.nodeValue=locale==='en-US'?(menuLabels[original]??original):original;}
 }
 $('settings-language-select').value=locale;$('settings-language-select').onchange=()=>{locale=$('settings-language-select').value;preferences.set({locale});status('');applyLanguage();};
 function resetMemory(item=null){editing=item;editingOwner=memory.owner?.();$('memory-title').value=item?.title??'';$('memory-content').value=item?.content??'';$('memory-enabled').checked=item?.enabled??true;$('memory-format').value=item?.format?JSON.stringify(item.format,null,2):'';$('memory-remove').disabled=!item;}
 function renderMemory(){if(destroyed)return;const list=memory.entries().filter(item=>item.scope===$('memory-scope').value&&item.kind===$('memory-kind').value);$('memory-list').replaceChildren(...list.map(item=>{const button=document.createElement('button');button.type='button';button.setAttribute('role','listitem');button.textContent=`${item.enabled?'●':'○'} ${item.title}`;button.dataset.memoryId=item.id;button.onclick=()=>resetMemory(item);return button;}));if(!list.length){const hint=document.createElement('p');hint.className='hint';hint.textContent=t('empty');$('memory-list').append(hint);}}
 function memoryMode(){const personal=$('memory-kind').value==='personal';if(personal)$('memory-scope').value='user';$('memory-scope').disabled=personal;$('memory-format').disabled=personal;if(personal)$('memory-format').value='';}
 for(const id of ['memory-scope','memory-kind'])$(id).onchange=()=>{memoryMode();resetMemory();renderMemory();};
 $('memory-new').onclick=()=>{resetMemory();$('memory-title').focus();};
 const checkOwner=()=>{if(editingOwner!==undefined&&editingOwner!==memory.owner?.())throw new Error(t('ownerChanged'));};
 $('memory-form').onsubmit=event=>{event.preventDefault();return safe(async()=>{checkOwner();memoryMode();const personal=$('memory-kind').value==='personal',raw=$('memory-format').value.trim(),structured=raw?JSON.parse(raw):null;await memory.save({...(editing?{id:editing.id}:{}),scope:personal?'user':$('memory-scope').value,kind:$('memory-kind').value,title:$('memory-title').value,content:$('memory-content').value,enabled:$('memory-enabled').checked,...(structured&&!personal?{format:structured}:{}),...(!personal&&editing?.styleId?{styleId:editing.styleId}:{})});resetMemory();renderMemory();status(t('saved'));})();};
 $('memory-remove').onclick=safe(async()=>{checkOwner();if(editing)await memory.remove(editing.id);resetMemory();renderMemory();status(t('deleted'));});
 $('memory-clear').onclick=safe(async()=>{checkOwner();await memory.clear({scope:$('memory-scope').value,kind:$('memory-kind').value});resetMemory();renderMemory();status(t('cleared'));});
 const providerChanged=()=>{syncProvider();format.refreshContext?.();format.invalidate?.();};win.addEventListener('so-model-provider-changed',providerChanged);
 const apiSaved=safe(async()=>{await agent.setProvider('http');syncProvider();});win.addEventListener('so-api-settings-saved',apiSaved);
 theme();syncProvider();applyLanguage();setEnabled(enabled);format.setDelay(prefs.delayMs);resetMemory();
 const docking=attachSourceryDocking({document,drawer,gemButton:$('sourcery-toggle'),canvas:document.querySelector('main'),storage:win.localStorage,nativeWindows:Boolean(host?.floatingChat)});
 const floatingChat=attachNativeFloatingChat({document,drawer,host,docking});
 return{renderMemory,showChat,docking,reading,floatingChat,openSettings(name='model'){modalOpen();tab(name);},get enabled(){return enabled;},destroy(){destroyed=true;floatingChat.destroy();reading.destroy();docking.destroy();skills?.destroy();media?.removeEventListener?.('change',theme);win.removeEventListener('so-model-provider-changed',providerChanged);win.removeEventListener('so-api-settings-saved',apiSaved);settings.remove();add.remove();}};
}
