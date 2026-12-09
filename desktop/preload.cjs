const { contextBridge, ipcRenderer, webUtils } = require('electron');

// 草稿 iframe 没有文件能力；页面看不到 ipcRenderer 或通用 invoke。
if (process.isMainFrame) {
  const startupArg = prefix => {
    const entry = process.argv?.find(item => typeof item === 'string' && item.startsWith(prefix));
    return entry ? entry.slice(prefix.length) : '';
  };
  const startupThemePref = ['system', 'light', 'dark'].includes(startupArg('--so-startup-theme-pref=')) ? startupArg('--so-startup-theme-pref=') : 'system';
  const startupThemeResolved = ['light', 'dark'].includes(startupArg('--so-startup-theme=')) ? startupArg('--so-startup-theme=') : 'light';
  const startupTheme = Object.freeze({
    theme: startupThemePref,
    resolvedTheme: startupThemeResolved,
    persisted: startupArg('--so-startup-theme-persisted=') === '1',
  });
  const dropSubscribers = new Set();
  const attachmentSubscribers=new Set();
  const reportAttachments=value=>{for(const callback of attachmentSubscribers)try{callback(value);}catch{}};
  ipcRenderer.on('office:chat-attachments',(_event,value)=>reportAttachments(value));
  window.addEventListener('paste',event=>{
    if(!event.isTrusted||!event.target?.closest?.('#agent-message')||!Array.from(event.clipboardData?.items??[]).some(item=>item.type.startsWith('image/')))return;
    event.preventDefault();event.stopImmediatePropagation();
    const scope=event.target.closest('[data-chat-attachment-scope]')?.dataset.chatAttachmentScope??'',batchId=crypto.randomUUID();
    reportAttachments({scope,batchId,pending:true});
    ipcRenderer.invoke('office:chat-attachment-paste',{scope,batchId}).then(reportAttachments,error=>reportAttachments({scope,batchId,attachments:[],errors:[{name:'剪贴板图片',message:error.message}]}));
  },true);
  let internalDrag = false;
  const reportDrop = result => {
    for (const callback of dropSubscribers) {
      try { callback(result); } catch { /* One UI subscriber must not interrupt a queued native drop. */ }
    }
  };
  window.addEventListener('dragstart', event => { if (event.isTrusted) internalDrag = true; }, true);
  window.addEventListener('dragend', event => { if (event.isTrusted) internalDrag = false; }, true);
  window.addEventListener('dragover', event => {
    // Chromium hides filenames before drop. Allow external files to reach the
    // window, while leaving propagation and non-DOCX drop handling to the editor.
    if (event.isTrusted && !internalDrag && Array.from(event.dataTransfer?.types ?? []).includes('Files')) event.preventDefault();
  }, true);
  window.addEventListener('drop', event => {
    if (!event.isTrusted || internalDrag) return;
    const files = Array.from(event.dataTransfer?.files ?? []);
    const chat=event.target?.closest?.('[data-chat-drop-target],.sourcery-chat,.sourcery-composer');
    if(files.length&&chat){
      event.preventDefault();event.stopImmediatePropagation();const scoped=chat.closest?.('[data-chat-attachment-scope]')??chat.querySelector?.('[data-chat-attachment-scope]')??chat;
      const scope=scoped.dataset?.chatAttachmentScope??'',batchId=globalThis.crypto?.randomUUID?.()??String(Date.now()),paths=[],errors=[];
      for(const file of files.slice(0,4))try{const filePath=webUtils.getPathForFile(file);if(filePath)paths.push(filePath);else errors.push({name:file.name,message:'无法取得本机路径，请从文件资源管理器拖入'});}catch{errors.push({name:file.name,message:'无法取得本机路径'});}
      if(files.length>4)errors.push({name:'附件',message:'每次最多 4 个文件，请分批拖入'});
      if(!paths.length){reportAttachments({scope,batchId,attachments:[],errors});return;}
      reportAttachments({scope,batchId,pending:true,count:paths.length});
      ipcRenderer.invoke('office:chat-attachment-drop',{paths,scope,batchId}).then(value=>reportAttachments({...value,errors:[...errors,...(value.errors??[])]}),error=>reportAttachments({scope,batchId,attachments:[],errors:[...errors,{name:'附件',message:error.message??String(error)}]}));return;
    }
    const documents = files.filter(file => /\.docx$/i.test(file.name));
    if (!documents.length) return;
    // Stop both browser navigation and the editor's generic text/file insertion
    // synchronously, before taking the asynchronous native queue route.
    event.preventDefault(); event.stopImmediatePropagation();
    const value = { paths: [], skipped: files.length - documents.length, unavailable: 0, overflow: Math.max(0, documents.length - 16) };
    for (const file of documents.slice(0, 16)) {
      try {
        const filePath = webUtils.getPathForFile(file);
        if (filePath) value.paths.push(filePath); else value.unavailable++;
      } catch { value.unavailable++; }
    }
    if (!value.paths.length) { reportDrop({ queued: 0, pending: 0, ...value, paths: undefined, notQueued: 0 }); return; }
    ipcRenderer.invoke('office:drop-docx', value).then(reportDrop, error => reportDrop({ error: error.message ?? String(error) }));
  }, true);
  contextBridge.exposeInMainWorld('officeDesktop', {
    startupTheme,
    syncInterfaceTheme: theme => ipcRenderer.invoke('office:interface-theme', { theme }),
    notifyUiReady: () => ipcRenderer.send('office:ui-ready'),
    fontOutlines:()=>ipcRenderer.invoke('office:font-outlines'),
    onChatAttachments:callback=>{if(typeof callback!=='function')throw new TypeError('附件事件回调必须是函数');attachmentSubscribers.add(callback);return()=>attachmentSubscribers.delete(callback);},
    onFileDrop: callback => {
      if (typeof callback !== 'function') throw new TypeError('拖入文档事件回调必须是函数');
      dropSubscribers.add(callback);
      return () => dropSubscribers.delete(callback);
    },
    chooseOpen: () => ipcRenderer.invoke('office:open'),
    activate: ticket => ipcRenderer.invoke('office:activate', ticket),
    unsaved: name => ipcRenderer.invoke('office:unsaved', name),
    save: request => ipcRenderer.invoke('office:save', request),
    verify: request => ipcRenderer.invoke('office:verify', request),
    release: request => ipcRenderer.invoke('office:release', request),
    formatSettings: () => ipcRenderer.invoke('office:format-settings'),
    configureFormatModel: settings => ipcRenderer.invoke('office:format-configure', settings),
    suggestFormat: context => ipcRenderer.invoke('office:format-suggest', context),
    cancelFormat: () => ipcRenderer.invoke('office:format-cancel'),
    listFormatLibrary: () => ipcRenderer.invoke('office:format-library-list'),
    saveFormatLibraryItem: value => ipcRenderer.invoke('office:format-library-save', value),
    removeFormatLibraryItem: value => ipcRenderer.invoke('office:format-library-remove', value),
    generateFormatTemplate: value => ipcRenderer.invoke('office:format-library-generate', value),
    agentSettings:value=>ipcRenderer.invoke('office:agent-settings',value),
    listMemory:context=>ipcRenderer.invoke('office:memory-list',context),
    saveMemory:value=>ipcRenderer.invoke('office:memory-save',value),
    removeMemory:value=>ipcRenderer.invoke('office:memory-remove',value),
    clearMemory:value=>ipcRenderer.invoke('office:memory-clear',value),
    loadChats:()=>ipcRenderer.invoke('office:chats-load'),
    saveChats:value=>ipcRenderer.invoke('office:chats-save',value),
    listSkills:value=>ipcRenderer.invoke('office:skills-list',value),
    readSkill:value=>ipcRenderer.invoke('office:skills-read',value),
    saveSkill:value=>ipcRenderer.invoke('office:skills-save',value),
    removeSkill:value=>ipcRenderer.invoke('office:skills-remove',value),
    importSkill:()=>ipcRenderer.invoke('office:skills-import'),
    editCommand:command=>ipcRenderer.invoke('office:edit-command',command),
    agentConnect:value=>ipcRenderer.invoke('office:agent-connect',value),
    agentRun:value=>ipcRenderer.invoke('office:agent-run',value),
    agentSteer:value=>ipcRenderer.invoke('office:agent-steer',value),
    agentCancel:value=>ipcRenderer.invoke('office:agent-cancel',value),
    agentReset:value=>ipcRenderer.invoke('office:agent-reset',value),
    replyAgentTool:value=>ipcRenderer.invoke('office:agent-tool-result',value),
    onAgentEvent:callback=>{
      if(typeof callback!=='function')throw new TypeError('智能体事件回调必须是函数');
      const listener=(_event,value)=>callback(value);ipcRenderer.on('office:agent-event',listener);
      return()=>ipcRenderer.removeListener('office:agent-event',listener);
    },
    onAgentTool:callback=>{
      if(typeof callback!=='function')throw new TypeError('文档工具回调必须是函数');
      const listener=(_event,value)=>callback(value);ipcRenderer.on('office:agent-tool',listener);
      return()=>ipcRenderer.removeListener('office:agent-tool',listener);
    },
    windowControl:action=>ipcRenderer.invoke('office:window-control',action),
    dragWindow:phase=>ipcRenderer.invoke('office:window-drag',phase),
    floatingChat:value=>ipcRenderer.invoke('office:floating-chat',value),
    onFloatingChatEvent:callback=>{if(typeof callback!=='function')throw new TypeError('悬浮聊天事件回调必须是函数');const listener=(_event,value)=>callback(value);ipcRenderer.on('office:floating-chat-event',listener);return()=>ipcRenderer.removeListener('office:floating-chat-event',listener);},
    getWindowState:()=>ipcRenderer.invoke('office:window-state'),
    onWindowState:callback=>{
      if(typeof callback!=='function')throw new TypeError('窗口状态回调必须是函数');
      const listener=(_event,value)=>callback(value);ipcRenderer.on('office:window-state',listener);
      return()=>ipcRenderer.removeListener('office:window-state',listener);
    },
    readClipboard: () => ipcRenderer.invoke('office:clipboard'),
    writeImageClipboard: request=>ipcRenderer.invoke('office:image-clipboard',request),
    pendingExternal:()=>ipcRenderer.invoke('office:external-pending'),
    takeExternalOpen:()=>ipcRenderer.invoke('office:external-next'),
    previewPrint: snapshot => ipcRenderer.invoke('office:print-preview', snapshot),
    printDocument: snapshot => ipcRenderer.invoke('office:print', snapshot),
    exportPdf: snapshot => ipcRenderer.invoke('office:pdf', snapshot),
    auditDocument:value=>ipcRenderer.invoke('office:audit-document',value),
    renderDocumentPages:value=>ipcRenderer.invoke('office:render-pages',value),
    askUnsaved: context => ipcRenderer.invoke('office:unsaved-prompt', context),
    closeWindow: () => ipcRenderer.invoke('office:close'),
    reportState: state => ipcRenderer.send('office:state', state),
    onCommand: callback => {
      if (typeof callback !== 'function') throw new TypeError('命令回调必须是函数');
      const listener = (_event, command) => callback(command);
      ipcRenderer.on('office:command', listener);
      return () => ipcRenderer.removeListener('office:command', listener);
    },
  });
}
