const windowChromeOptions = Object.freeze({ frame: false, backgroundColor: '#f8fafc', autoHideMenuBar: true });
const CHANNELS = ['office:window-control', 'office:window-state','office:window-drag'];

/** Close uses BrowserWindow.close so the existing unsaved-document guard owns
 * the decision. No renderer flag can bypass that guard through this module. */
function installWindowChrome({ window, ipcMain, isTrustedSender,getCursorPosition } = {}) {
  if (!window?.webContents || !ipcMain?.handle) throw new TypeError('窗口栏需要有效窗口与 IPC');
  // BrowserWindow.webContents is a native getter and throws after destruction.
  // Capture the JS EventEmitter while the window is alive for later cleanup.
  const contents=window.webContents;
  let disposed = false;
  let dragging=null;
  const alive = () => !disposed && !window.isDestroyed?.();
  const state = () => ({ maximized: Boolean(alive() && window.isMaximized()), fullscreen: Boolean(alive() && window.isFullScreen?.()), minimized: Boolean(alive() && window.isMinimized?.()) });
  function trusted(event) {
    if (!alive() || event?.sender !== contents || (event.senderFrame && event.senderFrame !== contents.mainFrame) || (isTrustedSender && !isTrustedSender(event))) throw new Error('只允许可信主窗口操作窗口栏');
  }
  function publish() { if (alive() && !contents.isDestroyed?.()) contents.send('office:window-state', state()); }
  ipcMain.handle('office:window-state', event => { trusted(event); return state(); });
  // Explicit fallback/inspection only. setPosition is not a native caption
  // move loop; normal titlebar dragging uses Electron app-region: drag.
  const stopDrag=()=>{dragging=null;};
  ipcMain.handle('office:window-drag',(event,phase)=>{
    trusted(event);if(!['start','move','end'].includes(phase))throw new Error('窗口拖动操作无效');
    if(phase==='end'){stopDrag();return{dragging:false};}
    if(typeof getCursorPosition!=='function'||window.isFullScreen?.())return{dragging:false};
    const cursor=getCursorPosition();if(!cursor||![cursor.x,cursor.y].every(Number.isFinite))throw new Error('窗口拖动位置无效');
    if(phase==='start')dragging={cursor,position:window.getPosition(),maximized:window.isMaximized?.(),bounds:window.isMaximized?.()?window.getBounds():null};
    else if(dragging){
      if(dragging.maximized){
        const old=dragging.bounds,fraction=Math.max(0,Math.min(1,(dragging.cursor.x-old.x)/old.width));window.unmaximize();const restored=window.getBounds();dragging.position=[Math.round(dragging.cursor.x-restored.width*fraction),Math.round(dragging.cursor.y-Math.min(30,dragging.cursor.y-old.y))];dragging.maximized=false;
      }
      window.setPosition(Math.round(dragging.position[0]+cursor.x-dragging.cursor.x),Math.round(dragging.position[1]+cursor.y-dragging.cursor.y));
    }
    return{dragging:Boolean(dragging)};
  });
  ipcMain.handle('office:window-control', (event, action) => {
    trusted(event);
    if (!['minimize', 'maximize', 'close'].includes(action)) throw new Error('未知窗口操作');
    if (action === 'minimize') window.minimize();
    if (action === 'maximize') { if (window.isMaximized()) window.unmaximize(); else window.maximize(); }
    if (action === 'close') window.close();
    return state();
  });
  const events = ['maximize', 'unmaximize', 'minimize', 'restore', 'enter-full-screen', 'leave-full-screen'];
  for (const event of events) window.on(event, publish);
  contents.on('did-finish-load', publish);
  window.on('blur',stopDrag);contents.on('render-process-gone',stopDrag);
  window.setMenuBarVisibility?.(false);
  function dispose() {
    if (disposed) return; disposed = true;
    for (const channel of CHANNELS) ipcMain.removeHandler(channel);
    for (const event of events) window.off(event, publish);
    contents.off('did-finish-load', publish); window.off('closed', dispose);
    window.off('blur',stopDrag);contents.off('render-process-gone',stopDrag);stopDrag();
  }
  window.once('closed', dispose);
  return dispose;
}
module.exports = { windowChromeOptions, installWindowChrome };
