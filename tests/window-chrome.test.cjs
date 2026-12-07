const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
let chrome; try { chrome = require('../desktop/window-chrome.cjs'); } catch { chrome = {}; }

function fixture() {
  assert.equal(typeof chrome.installWindowChrome, 'function');
  const window = new EventEmitter(), handlers = new Map(), sent = [];
  window.webContents = new EventEmitter(); window.webContents.send = (...args) => sent.push(args); window.webContents.isDestroyed = () => false;
  let maximized = false, minimized = 0, closed = 0;
  window.isDestroyed = () => false; window.isMaximized = () => maximized;
  window.minimize = () => minimized++; window.maximize = () => { maximized = true; window.emit('maximize'); }; window.unmaximize = () => { maximized = false; window.emit('unmaximize'); }; window.close = () => closed++;
  const ipcMain = { handle: (channel, fn) => handlers.set(channel, fn), removeHandler: channel => handlers.delete(channel) };
  const dispose = chrome.installWindowChrome({ window, ipcMain });
  return { window, handlers, sent, dispose, invoke: (channel, value, sender = window.webContents) => handlers.get(channel)({ sender, senderFrame: window.webContents.mainFrame }, value), counts: () => ({ minimized, closed }) };
}

test('held title gesture moves only the trusted window by native cursor delta and ends its authority',()=>{
 const window=new EventEmitter(),handlers=new Map();window.webContents=new EventEmitter();window.webContents.send=()=>{};window.isDestroyed=()=>false;window.isMaximized=()=>false;window.isFullScreen=()=>false;let position=[100,80],cursor={x:300,y:200};window.getPosition=()=>position;window.setPosition=(x,y)=>{position=[x,y];};
 const dispose=chrome.installWindowChrome({window,ipcMain:{handle:(key,fn)=>handlers.set(key,fn),removeHandler:key=>handlers.delete(key)},getCursorPosition:()=>cursor});const invoke=(phase,sender=window.webContents)=>handlers.get('office:window-drag')({sender},phase);
 assert.equal(typeof handlers.get('office:window-drag'),'function');assert.throws(()=>invoke('start',{}),/可信|窗口/);invoke('move');assert.deepEqual(position,[100,80]);invoke('start');cursor={x:345,y:225};invoke('move');assert.deepEqual(position,[145,105]);invoke('end');cursor={x:400,y:300};invoke('move');assert.deepEqual(position,[145,105]);assert.throws(()=>invoke({x:1000,y:1000}),/操作|拖动/);window.emit('blur');dispose();assert.equal(handlers.size,0);
});
test('window chrome toggles maximize, routes close through the existing guarded window close event and rejects other senders/actions', async () => {
  const f = fixture();
  assert.equal(chrome.windowChromeOptions.frame, false);
  await f.invoke('office:window-control', 'minimize');
  assert.equal((await f.invoke('office:window-control', 'maximize')).maximized, true);
  assert.equal((await f.invoke('office:window-control', 'maximize')).maximized, false);
  await f.invoke('office:window-control', 'close'); assert.deepEqual(f.counts(), { minimized: 1, closed: 1 });
  await assert.rejects(async () => f.invoke('office:window-control', 'close', {}), /可信|窗口/);
  await assert.rejects(async () => f.invoke('office:window-control', 'execute'), /操作/);
  assert.deepEqual(f.counts(), { minimized: 1, closed: 1 });
  assert.deepEqual(f.sent.map(item => item[1].maximized), [true, false]);
  f.dispose(); assert.equal(f.handlers.size, 0);
});

test('closed cleanup does not reread native webContents after BrowserWindow destruction',()=>{
  const window=new EventEmitter(),contents=new EventEmitter(),handlers=new Map();let destroyed=false;
  Object.defineProperty(window,'webContents',{get(){if(destroyed)throw new TypeError('Object has been destroyed');return contents;}});
  window.isDestroyed=()=>destroyed;window.setMenuBarVisibility=()=>{};
  const dispose=chrome.installWindowChrome({window,ipcMain:{handle:(key,value)=>handlers.set(key,value),removeHandler:key=>handlers.delete(key)}});
  assert.equal(contents.listenerCount('did-finish-load'),1);destroyed=true;
  assert.doesNotThrow(()=>window.emit('closed'));assert.equal(handlers.size,0);assert.equal(contents.listenerCount('did-finish-load'),0);
  assert.doesNotThrow(dispose);
});

test('pressing a maximized title is inert until real movement restores its grab offset',()=>{const window=new EventEmitter(),handlers=new Map();window.webContents=new EventEmitter();window.webContents.send=()=>{};window.isDestroyed=()=>false;window.isFullScreen=()=>false;let maximized=true,cursor={x:600,y:20},bounds={x:0,y:0,width:1200,height:850};window.isMaximized=()=>maximized;window.getBounds=()=>({...bounds});window.getPosition=()=>[bounds.x,bounds.y];window.setPosition=(x,y)=>{bounds={...bounds,x,y};};window.unmaximize=()=>{maximized=false;bounds={x:100,y:80,width:800,height:600};};const dispose=chrome.installWindowChrome({window,ipcMain:{handle:(key,fn)=>handlers.set(key,fn),removeHandler:key=>handlers.delete(key)},getCursorPosition:()=>({...cursor})});const invoke=phase=>handlers.get('office:window-drag')({sender:window.webContents},phase);invoke('start');assert.equal(maximized,true);invoke('end');assert.equal(maximized,true);invoke('start');cursor={x:620,y:35};invoke('move');assert.equal(maximized,false);assert.deepEqual([bounds.x,bounds.y],[220,15]);invoke('end');dispose();});
