import test from 'node:test';import assert from 'node:assert/strict';
import {createSourceryPreferences} from '../src/sourcery-preferences.js';
test('startup defaults on and saved next-start settings remain separate from runtime toggles',()=>{
 let saved=null;const storage={getItem:()=>saved,setItem:(_,v)=>saved=v};const preferences=createSourceryPreferences(storage);
 assert.equal(preferences.get().startupEnabled,true);assert.equal(preferences.get().delayMs,1200);
 preferences.set({startupEnabled:false,delayMs:600,theme:'dark',locale:'en-US'});assert.equal(createSourceryPreferences(storage).get().startupEnabled,false);
 assert.throws(()=>preferences.set({delayMs:0}));assert.equal(preferences.get().delayMs,600);
});
test('corrupt preferences never prevent startup',()=>{assert.equal(createSourceryPreferences({getItem:()=>'{broken'}).get().startupEnabled,true);});
test('legacy preferences gain independent reading defaults and nested reads cannot change saved values',()=>{
 let saved=JSON.stringify({theme:'dark',startupEnabled:false,locale:'en-US',delayMs:900});const storage={getItem:()=>saved,setItem:(_key,value)=>saved=value};
 const preferences=createSourceryPreferences(storage);assert.deepEqual(preferences.get().reading,{documentTheme:'light',eyeComfort:false});
 preferences.set({reading:{eyeComfort:true}});assert.deepEqual(preferences.get().reading,{documentTheme:'light',eyeComfort:true});assert.equal(preferences.get().theme,'dark');
 const copy=preferences.get();copy.reading.documentTheme='dark';assert.equal(preferences.get().reading.documentTheme,'light');
 assert.deepEqual(createSourceryPreferences(storage).get().reading,{documentTheme:'light',eyeComfort:true});
 assert.throws(()=>preferences.set({reading:{documentTheme:'system'}}));assert.throws(()=>preferences.set({reading:{eyeComfort:'yes'}}));assert.throws(()=>preferences.set({reading:{unsupported:true}}));
});
test('review placement remembers a bounded choice independently of reading and can return to asking',()=>{
 let saved;const preferences=createSourceryPreferences({getItem:()=>saved,setItem:(_key,value)=>saved=value});assert.equal(preferences.get().reviewPlacement,'ask');
 preferences.set({reading:{eyeComfort:true},reviewPlacement:'left'});assert.equal(preferences.get().reviewPlacement,'left');preferences.set({reviewPlacement:'chat'});assert.equal(preferences.get().reading.eyeComfort,true);
 preferences.set({reviewPlacement:'ask'});assert.equal(preferences.get().reviewPlacement,'ask');assert.throws(()=>preferences.set({reviewPlacement:'always'}));
});

test('preference subscribers observe persisted changes without sharing mutable reading state',()=>{
 let saved;const preferences=createSourceryPreferences({getItem:()=>saved,setItem:(_key,value)=>saved=value}),seen=[];
 assert.equal(typeof preferences.subscribe,'function','UI settings expose a shared change signal');
 const unsubscribe=preferences.subscribe(next=>{seen.push(JSON.parse(saved).theme);next.reading.eyeComfort=true;});
 preferences.set({theme:'dark'});assert.deepEqual(seen,['dark']);assert.equal(preferences.get().reading.eyeComfort,false);
 assert.throws(()=>preferences.set({theme:'invalid'}));assert.deepEqual(seen,['dark']);
 unsubscribe();preferences.set({theme:'light'});assert.deepEqual(seen,['dark']);
});
