import {createAppearanceIconAnimator} from './reading-appearance.js';

/** Stable toolbar sibling: native selection updates can replace their own toolbar. */
const THEME_BG = Object.freeze({ light: '#f6f5f4', dark: '#191919' });
export function attachInterfaceThemeControl({document,preferences,toolbar=document.getElementById('toolbar-area'),host=null}){
 const win=document.defaultView,root=document.documentElement,media=win.matchMedia?.('(prefers-color-scheme: dark)');
 const slot=document.createElement('div');slot.id='so-interface-theme-slot';slot.dataset.officeUi='';
 const button=document.createElement('button');button.id='so-interface-theme';button.type='button';button.innerHTML='<span class="so-theme-icon-window" aria-hidden="true"></span>';slot.append(button);toolbar?.append(slot);if(toolbar)toolbar.dataset.soInterfaceThemeControl='';
 const animator=createAppearanceIconAnimator({document,iconWindow:button.firstElementChild});let state,lastSyncedTheme=null,destroyed=false;
 function sync(){
  if(destroyed)return;const prefs=preferences.get(),theme=prefs.theme,resolvedTheme=theme==='system'?(media?.matches?'dark':'light'):theme,previous=state?.resolvedTheme;
  state={theme,resolvedTheme};root.dataset.soTheme=resolvedTheme;
  root.style.colorScheme=resolvedTheme;root.style.backgroundColor=THEME_BG[resolvedTheme]??THEME_BG.light;
  if(host?.syncInterfaceTheme&&lastSyncedTheme!==theme){lastSyncedTheme=theme;Promise.resolve(host.syncInterfaceTheme(theme)).catch(()=>{});}
  const dark=resolvedTheme==='dark',english=prefs.locale==='en-US';
  button.title=english?(dark?'Interface dark · switch to light':'Interface light · switch to dark'):(dark?'界面深色 · 切换为浅色':'界面浅色 · 切换为深色');button.setAttribute('aria-label',button.title);button.setAttribute('aria-pressed',String(dark));
  const settings=document.getElementById('settings-theme');if(settings)settings.value=theme;
  for(const choice of document.querySelectorAll('[data-interface-theme]'))choice.setAttribute('aria-pressed',String(choice.dataset.interfaceTheme===theme));
  animator.render(resolvedTheme,previous!==undefined&&previous!==resolvedTheme);
  if(previous!==resolvedTheme)win.dispatchEvent(new win.CustomEvent('so-interface-theme-changed',{detail:{...state}}));
 }
 function set(theme){if(destroyed)throw new Error('界面外观已关闭');preferences.set({theme});sync();return{...state};}
 button.onclick=()=>set(state.resolvedTheme==='dark'?'light':'dark');
 const unsubscribe=preferences.subscribe?.(sync);media?.addEventListener?.('change',sync);sync();
 return{getState:()=>({...state}),set,refresh:sync,destroy(){if(destroyed)return;destroyed=true;unsubscribe?.();media?.removeEventListener?.('change',sync);animator.destroy();slot.remove();if(toolbar)delete toolbar.dataset.soInterfaceThemeControl;}};
}
