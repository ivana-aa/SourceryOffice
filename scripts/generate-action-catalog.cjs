// Build metadata from the pinned, installed SuperDoc package, never user input.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.resolve(__dirname,'..'),dist=path.join(root,'node_modules/superdoc/dist');
const {version}=JSON.parse(fs.readFileSync(path.join(dist,'../package.json'),'utf8'));
const chunks=fs.readdirSync(path.join(dist,'chunks')).filter(name=>name.endsWith('.es.js'));
const source=chunks.map(name=>fs.readFileSync(path.join(dist,'chunks',name),'utf8')).find(text=>text.includes('const OPERATION_DEFINITIONS ='));
if(!source)throw new Error('Pinned native API catalog not found');
const start=source.indexOf('var FOOTNOTE_STRUCTURED_BODY_V1_NOTE ='),end=source.indexOf('const OPERATION_IDS =',start);
if(start<0||end<start)throw new Error('Native API metadata boundaries changed');
const {Editor,getStarterExtensions}=require('superdoc/super-editor');
const editor=new Editor({isHeadless:true,extensions:getStarterExtensions(),loadFromSchema:true,telemetry:{enabled:false},content:{type:'doc',content:[{type:'paragraph'}]}});
const inline=Object.entries(editor.doc.capabilities.get().format.supportedInlineProperties).map(([key,value])=>({key,...value}));editor.destroy();
const entries=vm.runInNewContext(source.slice(start,end)+'; OPERATION_DEFINITIONS',{INLINE_PROPERTY_REGISTRY:inline,camelToKebab:value=>value.replace(/[A-Z]/g,m=>'-'+m.toLowerCase()),formatInlineAliasDescription:key=>'Set inline '+key,formatInlineAliasExpectedResult:key=>'Returns a native receipt for '+key},{timeout:1000});
const types=path.join(dist,'document-api/src');
const common=['types/address.d.ts','types/base.d.ts','types/story.types.d.ts'].map(file=>fs.readFileSync(path.join(types,file),'utf8')).join('\n');
const contracts={};
for(const [id,entry] of Object.entries(entries)){
 const group=entry.referenceGroup==='core'?id.split('.')[0]:entry.referenceGroup.split('.')[0],folder=path.join(types,group.replace(/[A-Z]/g,m=>'-'+m.toLowerCase()));
 if(contracts[group]!==undefined)continue;
 contracts[group]=fs.existsSync(folder)?fs.readdirSync(folder).filter(name=>name.endsWith('.d.ts')).map(name=>fs.readFileSync(path.join(folder,name),'utf8')).join('\n'):'';
}
const catalog=Object.fromEntries(Object.entries(entries).map(([id,entry])=>[id,{description:entry.description,result:entry.expectedResult,group:entry.referenceGroup,mutates:entry.metadata.mutates,dryRun:entry.metadata.supportsDryRun,historyUnsafe:entry.metadata.historyUnsafe===true,async:entry.metadata.returnsPromise===true}]));
fs.writeFileSync(path.join(root,'src/native-action-catalog.json'),JSON.stringify({version,catalog,contracts,common}));
console.log('Native action definitions:',Object.keys(catalog).length);
