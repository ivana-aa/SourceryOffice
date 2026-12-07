import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {JSDOM} from 'jsdom';
import {createSourceryPreferences} from '../src/sourcery-preferences.js';
import {attachReadingAppearance} from '../src/reading-appearance.js';
import {createUiControlActions} from '../src/ui-control-actions.js';
const theme=await import('../src/interface-theme-control.js').catch(()=>({}));

async function fixture(t,{systemDark=false,reduced=false}={}){
 assert.equal(typeof theme.attachInterfaceThemeControl,'function','interface toolbar switch is available');
 const dom=new JSDOM('<!doctype html><html><body><div id="toolbar-area"><div class="superdoc-toolbar">Native controls</div></div><div id="viewport"><div id="documents"><div class="super-editor"><div class="superdoc-page">Document</div></div></div></div><footer class="statusbar"></footer><select id="settings-theme"><option>system</option><option>light</option><option>dark</option></select><div class="so-interface-themes"><button data-interface-theme="system"></button><button data-interface-theme="light"></button><button data-interface-theme="dark"></button></div></body></html>',{url:'https://test.local',pretendToBeVisual:true});
 const document=dom.window.document,listeners=new Map();
 dom.window.matchMedia=query=>({matches:query.includes('reduced-motion')?reduced:systemDark,addEventListener(_kind,handler){listeners.set(query,handler);},removeEventListener(){listeners.delete(query);}});
 const preferences=createSourceryPreferences(dom.window.localStorage),reading=attachReadingAppearance({document,preferences}),controller=theme.attachInterfaceThemeControl({document,preferences});
 t.after(()=>{controller.destroy();reading.destroy();dom.window.close();});
 return{dom,document,preferences,reading,controller,listeners};
}

test('toolbar interface toggle persists through settings, leaves document theme independent and survives native toolbar replacement',async t=>{
 const f=await fixture(t),button=f.document.querySelector('#so-interface-theme');
 assert.equal(button.parentElement.parentElement.id,'toolbar-area');assert.equal(f.document.querySelector('#toolbar-area').lastElementChild,button.parentElement);
 button.click();assert.equal(f.preferences.get().theme,'dark');assert.equal(f.document.documentElement.dataset.soTheme,'dark');assert.equal(f.document.querySelector('#settings-theme').value,'dark');assert.equal(f.document.querySelector('[data-interface-theme="dark"]').getAttribute('aria-pressed'),'true');assert.equal(button.getAttribute('aria-pressed'),'true');assert.match(button.getAttribute('aria-label'),/界面/);
 assert.deepEqual(f.preferences.get().reading,{documentTheme:'light',eyeComfort:false});
 f.document.querySelector('.superdoc-toolbar').replaceWith(f.document.createElement('div'));assert.equal(button.isConnected,true);
 f.preferences.set({theme:'light'});assert.equal(button.getAttribute('aria-pressed'),'false');assert.equal(f.document.documentElement.dataset.soTheme,'light');
 f.preferences.set({reading:{documentTheme:'dark'}});assert.equal(f.reading.getState().documentTheme,'dark');assert.equal(f.document.documentElement.dataset.soTheme,'light');
});

test('discovered model UI click uses the same interface preference and returns a visible state',async t=>{
 const f=await fixture(t),actions=createUiControlActions({document:f.document});
 const controls=actions.list({query:'界面'}).controls;assert.ok(controls.some(control=>control.id==='so-interface-theme'&&control.available));
 const result=await actions.execute({steps:[{id:'so-interface-theme',kind:'click'}]});
 assert.equal(result.completedCount,1);assert.equal(result.error,undefined);assert.equal(f.preferences.get().theme,'dark');assert.equal(f.document.querySelector('#settings-theme').value,'dark');
 assert.ok(result.states.some(state=>state.id==='so-interface-theme'&&state.pressed==='true'));
});

test('system dark resolves the moon then an explicit light click persists; locale changes update the accessible label',async t=>{
 const f=await fixture(t,{systemDark:true}),button=f.document.querySelector('#so-interface-theme');
 assert.equal(f.preferences.get().theme,'system');assert.equal(f.document.documentElement.dataset.soTheme,'dark');assert.equal(button.getAttribute('aria-pressed'),'true');
 button.click();assert.equal(f.preferences.get().theme,'light');assert.equal(f.document.documentElement.dataset.soTheme,'light');
 f.preferences.set({locale:'en-US'});assert.match(button.getAttribute('aria-label'),/Interface light/);
});

test('both theme controls share vertical icon motion, cancel rapid toggles, and respect reduced motion',async t=>{
 const f=await fixture(t),calls=[];f.dom.window.Element.prototype.animate=function(frames,options){const call={frames,options,cancelled:false};calls.push(call);return{cancel(){call.cancelled=true;},finished:new Promise(()=>{})};};
 const button=f.document.querySelector('#so-interface-theme');button.click();assert.equal(calls.length,2);assert.equal(calls[0].frames[0].transform,'translateY(24px)');assert.equal(calls[1].frames[1].transform,'translateY(-24px)');assert.equal(calls[0].options.easing,'cubic-bezier(0.05, 0.7, 0.1, 1)');button.click();assert.equal(calls[0].cancelled,true);assert.equal(calls[1].cancelled,true);
 const reduced=await fixture(t,{reduced:true});let count=0;reduced.dom.window.Element.prototype.animate=()=>{count++;};reduced.document.querySelector('#so-interface-theme').click();assert.equal(count,0);
 f.controller.destroy();assert.equal(f.document.querySelector('#so-interface-theme-slot'),null);f.preferences.set({theme:'dark'});assert.equal(f.document.querySelector('#so-interface-theme'),null);
});
