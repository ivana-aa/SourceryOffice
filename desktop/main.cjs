const { app, BrowserWindow, Menu, dialog, ipcMain, protocol, session, safeStorage, clipboard, ClipboardItem, nativeImage, screen, nativeTheme } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { createWorkspaceFiles } = require('./workspace-files.cjs');
const { createAssetHandler } = require('./assets.cjs');
const { createFormatModel } = require('./format-model.cjs');
const { createPrintService } = require('./print-service.cjs');
const {parseDocumentArguments,createExternalOpenQueue}=require('./external-open.cjs');
const {createFileDropReceiver}=require('./file-drop.cjs');
const {createImageClipboardWriter}=require('./image-clipboard.cjs');
const {createModelRouter}=require('./model-router.cjs');
const {createMemoryStore}=require('./memory-store.cjs');
const {createSkillLibrary}=require('./skill-library.cjs');
const {createSkillAgentTools}=require('./skill-agent-tools.cjs');
const {createChatStore}=require('./chat-store.cjs');
const {auditDocument}=require('./document-audit.cjs');
const {createDocumentRenderer}=require('./document-render.cjs');
const {windowChromeOptions,installWindowChrome}=require('./window-chrome.cjs');
const {installNativeFloatingChat}=require('./native-floating-chat.cjs');
const {createChatAttachmentStore}=require('./chat-attachments.cjs');
const {createStartupThemeStore}=require('./startup-theme.cjs');
const {createFormatLibraryStore}=require('./format-library-store.cjs');
const {createFormatLibraryAi}=require('./format-library-ai.cjs');
const root = path.resolve(__dirname, '..');
const configuredProfile = app.commandLine.getSwitchValue('user-data-dir');
const profile = path.isAbsolute(configuredProfile) ? configuredProfile
  : app.isPackaged ? path.join(app.getPath('appData'), 'SourceryOffice') : path.join(root, '.local/user-data');
fs.mkdirSync(profile, { recursive: true });
app.setPath('userData', profile);
app.setName('SourceryOffice');
if(process.platform==='win32')app.setAppUserModelId('SourceryOffice.Desktop');
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }]);
const log = text => fs.appendFileSync(path.join(profile, 'desktop.log'), `${new Date().toISOString()} ${text}\n`);
let window;
let allowClose = false;
let ready = false;
let workspaceFiles;
let documentAgent;
const externalFiles=createExternalOpenQueue({openPath:file=>workspaceFiles.openPath(file)});
externalFiles.add(parseDocumentArguments(process.argv,process.cwd()));

const inspectDocumentApi=app.commandLine.hasSwitch('inspect-document-api');
const hiddenInspection=inspectDocumentApi&&process.env.SO_TEST_HIDDEN==='1';
const development = process.env.OFFICELAB_DEV_URL;
if (development && development !== 'http://127.0.0.1:5198/'&&!(hiddenInspection&&development==='http://127.0.0.1:5202/')) throw new Error('开发地址必须是 http://127.0.0.1:5198/');
// 显式开发检查开关沿用 demo 的对象检查入口；普通启动不暴露。
const pageURL = (development??'app://officelab/index.html')+(inspectDocumentApi?'?test=1':'');
function trusted(event) {
  if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) return false;
  const actual = new URL(event.senderFrame.url);
  const expected = new URL(pageURL);
  return actual.protocol === expected.protocol && actual.host === expected.host && ['/', '/index.html'].includes(actual.pathname);
}
function command(name) { if (ready && !window?.isDestroyed()) window.webContents.send('office:command', name); }
function handle(channel, callback) {
  ipcMain.handle(channel, async (event, value) => {
    if (!trusted(event)) throw new Error('拒绝来自非主界面或非可信页面的文件请求');
    try { return await callback(value); }
    catch (error) { log(`${channel}: ${error.message}`); throw error; }
  });
}

function installMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: '文件', submenu: [
      { label: '新建 DOCX', accelerator: 'CommandOrControl+N', click: () => command('new') },
      { id: 'file-open', label: '打开 DOCX…', accelerator: 'CommandOrControl+O', click: () => command('open') },
      { id: 'file-save', label: '保存', accelerator: 'CommandOrControl+S', click: () => command('save') },
      { id: 'file-save-as', label: '另存为…', accelerator: 'CommandOrControl+Shift+S', click: () => command('save-as') },
      { label: '关闭当前文档', accelerator: 'CommandOrControl+W', click: () => command('close-tab') },
      { label: '打印 / 导出 PDF…', accelerator: 'CommandOrControl+P', click: () => command('print') },
      { label: '示例文档', submenu: [ {id:'file-sample-basic',label:'基础样本',click:()=>command('sample-basic')},{id:'file-sample-complex',label:'多页样本',click:()=>command('sample-complex')} ] },
      { type: 'separator' },
      { label: '退出', accelerator: 'Alt+F4', click: () => window.close() },
    ] },
    { label: '编辑', submenu: [
      { label: '撤销', accelerator: 'CommandOrControl+Z', click: () => command('undo') },
      { label: '重做', accelerator: 'CommandOrControl+Y', click: () => command('redo') }, { type: 'separator' },
      { role: 'cut', label: '剪切' }, { role: 'copy', label: '复制' }, { role: 'paste', label: '粘贴' }, { role: 'selectAll', label: '全选' },
      { type:'separator' },{label:'插入制表符',click:()=>command('insert-tab')}] },
    { label: '视图', submenu: [{ role: 'resetZoom', label: '实际大小' }, { role: 'zoomIn', label: '放大' }, { role: 'zoomOut', label: '缩小' },
      { role: 'togglefullscreen', label: '全屏' }, ...(development ? [{ role: 'toggleDevTools', label: '开发者工具' }] : [])] },
  ]));
}

async function createWindow() {
  const formatModel = createFormatModel({ settingsPath: path.join(profile, 'format-model.json'),
    encrypt: text => {
      if (!safeStorage.isEncryptionAvailable()) throw new Error('当前系统无法安全保存密钥');
      return safeStorage.encryptString(text);
    },
    decrypt: bytes => {
      if (!safeStorage.isEncryptionAvailable()) throw new Error('当前系统无法解密模型密钥');
      return safeStorage.decryptString(bytes);
    },
  });
  const startupThemeStore = createStartupThemeStore({ filePath: path.join(profile, 'ui-theme.json'), nativeTheme });
  const initialTheme = startupThemeStore.read();
  protocol.handle('app', createAssetHandler(root));
  window = new BrowserWindow({
    title: 'SourceryOffice · DOCX', width: 1500, height: 1020, minWidth: 500, minHeight: 420,
    ...windowChromeOptions,
    backgroundColor: initialTheme.backgroundColor,
    show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), additionalArguments: startupThemeStore.additionalArguments(), contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: false,backgroundThrottling:!hiddenInspection },
  });
  installWindowChrome({window,ipcMain,isTrustedSender:trusted,getCursorPosition:()=>screen.getCursorScreenPoint()});
  const attachmentStore=createChatAttachmentStore({nativeImage});
  const fontOutlines=require('./font-outlines.cjs').createFontOutlinesService();
  const prepareFonts=require('./font-window.cjs').createFontWindowSetup(fontOutlines);
  handle('office:font-outlines',()=>fontOutlines.load());
  handle('office:interface-theme',value=>{
    if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(key=>key!=='theme')||!['system','light','dark'].includes(value.theme))throw new Error('界面主题参数无效');
    const next=startupThemeStore.write(value.theme);
    if(window&&!window.isDestroyed())window.setBackgroundColor(next.backgroundColor);
    return next;
  });
  const onSystemThemeUpdated=()=>{
    const current=startupThemeStore.current();
    if(current.theme==='system'&&window&&!window.isDestroyed())window.setBackgroundColor(current.backgroundColor);
  };
  nativeTheme.on('updated',onSystemThemeUpdated);
  installNativeFloatingChat({window,ipcMain,createWindow:options=>new BrowserWindow(options),preloadPath:path.join(__dirname,'native-floating-chat-preload.cjs'),pageURL:new URL('floating-chat.html',pageURL).href,isTrustedSender:trusted,getCursorPosition:()=>screen.getCursorScreenPoint(),getDisplayBounds:bounds=>screen.getDisplayMatching(bounds).workArea,getBackgroundColor:()=>startupThemeStore.current().backgroundColor,hiddenInspection,onAttachmentDrop:async value=>{window.webContents.send('office:chat-attachments',{scope:value.scope,batchId:value.batchId,pending:true,count:value.paths?.length??0});const result=value.clipboard?await attachmentStore.ingestClipboard({scope:value.scope,batchId:value.batchId},clipboard):await attachmentStore.ingest(value);window.webContents.send('office:chat-attachments',result);return{ok:true};}});
  const files = createWorkspaceFiles({ backupDir: path.join(profile, 'recovery'), dialogs: {
    open: async () => {
      const result = await dialog.showOpenDialog(window, { title: '打开 DOCX', filters: [{ name: 'Word 文档', extensions: ['docx'] }], properties: ['openFile'] });
      return result.canceled ? null : result.filePaths[0];
    },
    save: async ({ defaultPath }) => {
      const result = await dialog.showSaveDialog(window, { title: '保存 DOCX', defaultPath: path.isAbsolute(defaultPath) ? defaultPath : path.join(app.getPath('documents'), defaultPath), filters: [{ name: 'Word 文档', extensions: ['docx'] }] });
      return result.canceled ? null : result.filePath;
    },
  } });
  workspaceFiles=files;
  const codexHome=process.env.CODEX_HOME&&path.isAbsolute(process.env.CODEX_HOME)?process.env.CODEX_HOME:path.join(app.getPath('home'),'.codex');
  const skills=createSkillLibrary({codexRoots:[path.join(codexHome,'skills'),path.join(codexHome,'plugins','cache'),path.join(app.getPath('home'),'.agents','skills'),path.join(root,'.codex','skills'),path.join(root,'.agents','skills')],managedRoot:path.join(profile,'skills')});
  documentAgent=createModelRouter({runtimeDir:path.join(profile,'agent-runtime'),settingsPath:path.join(profile,'model-provider.json'),formatModel,serverTools:createSkillAgentTools({library:skills}),
    emit:value=>{if(!window.isDestroyed())window.webContents.send('office:agent-event',value);},
    sendTool:value=>{if(!window.isDestroyed())window.webContents.send('office:agent-tool',value);}});
  handle('office:agent-settings',value=>{if(value!==undefined&&(!value||Object.keys(value).some(key=>key!=='provider')||!['codex','http'].includes(value.provider)))throw new Error('模型来源无效');return documentAgent.settings(value?.provider);});
  const memory=createMemoryStore({root:path.join(profile,'memory')});
  const chatStore=createChatStore({file:path.join(profile,'conversations.json')});
  handle('office:chats-load',()=>chatStore.load());
  handle('office:chats-save',value=>chatStore.save(value));
  handle('office:memory-list',context=>memory.list(context));
  handle('office:memory-save',value=>memory.save(value));
  handle('office:memory-remove',value=>memory.remove(value));
  handle('office:memory-clear',value=>memory.clear(value));
  handle('office:skills-list',value=>skills.list(value));
  handle('office:skills-read',value=>skills.read(value));
  handle('office:skills-save',value=>{documentAgent.cancelAll();return skills.save(value);});
  handle('office:skills-remove',value=>{if(!value||typeof value!=='object'||Object.keys(value).some(key=>key!=='id'))throw new Error('技能参数无效');documentAgent.cancelAll();return skills.remove(value);});
  handle('office:skills-import',async value=>{if(value!==undefined)throw new Error('导入须使用目录选择器');const result=await dialog.showOpenDialog(window,{title:'导入 Sourcery 技能',properties:['openDirectory']});if(result.canceled)return{canceled:true};documentAgent.cancelAll();return skills.importDirectory(result.filePaths[0]);});
  handle('office:edit-command',value=>{
    const methods={'cut':'cut','copy':'copy','paste':'paste','select-all':'selectAll'};
    if(!Object.hasOwn(methods,value))throw new Error('未知编辑命令');
    window.webContents[methods[value]]();return{ok:true};
  });
  handle('office:agent-connect',value=>documentAgent.connect(value));
  function withAttachments(value){if(!value||typeof value!=='object'||Array.isArray(value)||Object.hasOwn(value,'attachments'))throw new Error('智能体附件参数无效');const {attachmentIds,...request}=value;if(attachmentIds!==undefined)request.attachments=attachmentStore.resolve(attachmentIds);return request;}
  handle('office:chat-attachment-drop',value=>attachmentStore.ingest(value));
  handle('office:chat-attachment-paste',value=>attachmentStore.ingestClipboard(value,clipboard));
  handle('office:agent-run',value=>documentAgent.run(withAttachments(value)));
  handle('office:agent-steer',value=>documentAgent.steer(withAttachments(value)));
  handle('office:agent-cancel',value=>documentAgent.cancel(value));
  handle('office:agent-reset',value=>documentAgent.reset(value));
  handle('office:agent-tool-result',value=>documentAgent.replyTool(value));
  const printer = createPrintService({ prepareFonts,createWindow: options => new BrowserWindow(options), dialogs: dialog,
    backupDir: path.join(profile, 'pdf-recovery') });
  const reviewer=createDocumentRenderer({prepareFonts,createWindow:options=>new BrowserWindow(options)});
  handle('office:audit-document',value=>{if(!value||Object.keys(value).some(key=>!['bytes','profile','maxIssues'].includes(key)))throw new Error('文档审计参数无效');return auditDocument(value.bytes,{profile:value.profile,maxIssues:value.maxIssues??80});});
  handle('office:render-pages',value=>reviewer.render(value));
  handle('office:clipboard', () => require('./clipboard-compat.cjs').readClipboardText(clipboard));
  handle('office:image-clipboard',createImageClipboardWriter({nativeImage,clipboard,ClipboardItem}));
  handle('office:external-pending',()=>externalFiles.size);
  handle('office:external-next',()=>externalFiles.next());
  handle('office:drop-docx',createFileDropReceiver({queue:externalFiles,notify:()=>command('external-open')}));
  handle('office:print-preview', snapshot => printer.preview(snapshot));
  handle('office:print', snapshot => printer.print(snapshot));
  handle('office:pdf', snapshot => printer.exportPdf(snapshot));
  handle('office:open', () => files.chooseOpen());
  handle('office:activate', ticket => files.activate(ticket));
  handle('office:unsaved', name => files.unsaved(name));
  handle('office:save', request => files.save(request));
  handle('office:verify', request => files.verify(request));
  handle('office:release', request => files.release(request));
  handle('office:format-settings', () => formatModel.getSettings());
  handle('office:format-configure', settings => {documentAgent.cancelAll();return formatModel.configure(settings);});
  handle('office:format-suggest', context => formatModel.suggest(context));
  handle('office:format-cancel', () => { formatModel.cancel(); return { ok: true }; });
  const formatLibraryStore = createFormatLibraryStore({ filePath: path.join(profile, 'format-library.json') });
  const formatLibraryAi = createFormatLibraryAi({ formatModel, getDocumentAgent: () => documentAgent });
  handle('office:format-library-list', () => formatLibraryStore.list());
  handle('office:format-library-save', value => formatLibraryStore.save(value));
  handle('office:format-library-remove', value => formatLibraryStore.remove(value));
  handle('office:format-library-generate', value => formatLibraryAi.generate(value));
  handle('office:unsaved-prompt', async context => {
    if (!context || typeof context.name !== 'string' || context.name.length > 200 || !['open', 'sample', 'close'].includes(context.reason)) throw new Error('未保存提示参数无效');
    const result = await dialog.showMessageBox(window, { type: 'question', title: '尚未保存',
      message: `是否保存对“${context.name}”的修改？`, detail: '选择“不保存”将放弃当前未保存修改。',
      buttons: ['保存', '不保存', '取消'], defaultId: 0, cancelId: 2, noLink: true });
    return ['save', 'discard', 'cancel'][result.response] ?? 'cancel';
  });
  handle('office:close', () => {
    // 协调器已完成保存/放弃/取消流程，避免浏览器再弹第二次 beforeunload。
    allowClose = true;
    setImmediate(() => window.close());
    return { ok: true };
  });
  ipcMain.on('office:state', (event, state) => {
    if (!trusted(event) || !state || typeof state.name !== 'string' || state.name.length > 200 || typeof state.dirty !== 'boolean') return;
    window.setTitle(`${state.dirty ? '● ' : ''}${state.name || 'DOCX'} — SourceryOffice`);
  });
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    const url = new URL(details.url);
    const allowed = (url.protocol === 'app:' && ['officelab', 'draft'].includes(url.host)) || ['blob:', 'data:'].includes(url.protocol)
      || (development && ['http:', 'ws:'].includes(url.protocol) && url.host === new URL(development).host);
    callback({ cancel: !allowed });
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  // 在同一入口处理硬件按键和 Chromium 输入事件，避免默认浏览器历史绕开编辑器。
  window.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || !(input.control || input.meta) || input.alt) return;
    const key = input.key.toLowerCase();
    const action = key === 'n' ? 'new' : key === 's' ? (input.shift ? 'save-as' : 'save') : key === 'o' ? 'open'
      : key === 'w' ? 'close-tab' : key === 'p' ? 'print' : key === 'z' ? (input.shift ? 'redo' : 'undo') : key === 'y' ? 'redo' : null;
    if (action) { event.preventDefault(); command(action); }
  });
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.on('will-attach-webview', event => event.preventDefault());
  window.webContents.on('will-prevent-unload', event => { if (allowClose) event.preventDefault(); });
  window.webContents.on('render-process-gone', (_event, details) => { formatModel.cancel(); documentAgent?.cancelAll(); log(`renderer gone: ${details.reason}`); allowClose = true; });
  let readyToShow = false;
  let uiReady = false;
  let windowShown = false;
  let showFallbackTimer = null;
  function revealWindow(reason) {
    if (windowShown || !window || window.isDestroyed()) return;
    windowShown = true;
    clearTimeout(showFallbackTimer);
    showFallbackTimer = null;
    const current = startupThemeStore.current();
    window.setBackgroundColor(current.backgroundColor);
    log(`startup-reveal reason=${reason} theme=${current.theme} resolved=${current.resolvedTheme} bg=${current.backgroundColor}`);
    if (!hiddenInspection) window.show();
  }
  const onUiReady = event => {
    if (!trusted(event)) return;
    uiReady = true;
    if (readyToShow) revealWindow('ui-ready');
  };
  ipcMain.on('office:ui-ready', onUiReady);
  window.on('closed', () => {
    clearTimeout(showFallbackTimer);
    ipcMain.removeListener('office:ui-ready', onUiReady);
    nativeTheme.off('updated', onSystemThemeUpdated);
    formatModel.cancel();
    documentAgent?.close();
  });
  window.on('close', event => { if (!allowClose) { event.preventDefault(); command('close'); } });
  window.once('ready-to-show', () => {
    readyToShow = true;
    if (uiReady) revealWindow('ready-to-show');
    else showFallbackTimer = setTimeout(() => revealWindow('ready-to-show-fallback'), 1500);
  });
  window.webContents.on('did-start-loading',()=>{ready=false;});
  window.webContents.on('did-finish-load', () => {
    ready = true;
    // A second-instance request can arrive after the renderer's first queue
    // query but before this ready event. Re-notify retained requests here.
    if(externalFiles.size)command('external-open');
  });
  installMenu();
  window.setMenuBarVisibility(false);
  await window.loadURL(pageURL);
  log(`started Electron ${process.versions.electron}; UI ${pageURL}`);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', (_event,argv,cwd) => {
    externalFiles.add(parseDocumentArguments(argv,cwd));
    if(window?.isMinimized())window.restore();window?.focus();
    command('external-open');
  });
  app.whenReady().then(createWindow).catch(error => { log(error.stack); if(!hiddenInspection)dialog.showErrorBox('SourceryOffice 启动失败', error.message); app.exit(1); });
  app.on('window-all-closed', () => app.quit());
}
