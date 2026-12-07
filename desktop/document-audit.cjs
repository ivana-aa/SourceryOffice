'use strict';

// Read-only current-byte audit. No file paths, extraction, shell, rendering or
// edits. Profiles have NO school/template defaults. Allowed optional fields:
// cjkFont, latinFont, bodyFont, bodyFontSize (points, half-point increments),
// codeFont, bodyStyleIds[], codeStyleIds[]. A font is one literal family name.
// Explicit bodyStyleIds select exact paragraph style IDs, including tables.
// Otherwise body means non-table, non-outline-heading, non-code paragraphs.
// Code IDs default to Code/SourceCode; codeFont checks ASCII/Latin, while an
// explicitly supplied cjkFont also checks CJK comments in those code styles.
const path = require('node:path');
const { createHash } = require('node:crypto');
const yauzl = require('yauzl');
const { XMLParser, XMLValidator } = require('fast-xml-parser');
const { checkDocx, MAX_FILE } = require('./docx-check.cjs');

const PROFILE_FIELDS = Object.freeze(['cjkFont','latinFont','bodyFont','bodyFontSize','codeFont','bodyStyleIds','codeStyleIds']);
const LIMITS = Object.freeze({ maxBytes: MAX_FILE, xmlPartBytes: 16*1024*1024, xmlTotalBytes: 32*1024*1024, xmlDepth: 64, xmlNodes: 250000, zipParts: 10000, expandedBytes: 256*1024*1024, reportBytes: 96*1024, maxIssues: 80 });
const WORD = new Set(['http://schemas.openxmlformats.org/wordprocessingml/2006/main','http://purl.oclc.org/ooxml/wordprocessingml/main']);
const MATH = new Set(['http://schemas.openxmlformats.org/officeDocument/2006/math','http://purl.oclc.org/ooxml/officeDocument/math']);
const DRAWING = new Set(['http://schemas.openxmlformats.org/drawingml/2006/main','http://purl.oclc.org/ooxml/drawingml/main']);
const SLOTS = ['eastAsia','ascii','hAnsi'];
const plain = value => value && typeof value === 'object' && !Array.isArray(value) && [null,Object.prototype].includes(Object.getPrototypeOf(value));
const clipped = (value, length=120) => String(value ?? '').replace(/[\u0000-\u001f\u007f]/g,' ').slice(0,length);
const hash = value => createHash('sha256').update(value).digest('hex');
const error = message => new Error(`DOCX 结构审计失败：${message}`);

function checkedProfile(value) {
  if (value === undefined) return {};
  if (!plain(value) || Object.keys(value).some(key => !PROFILE_FIELDS.includes(key))) throw error('profile 配置无效或超限');
  const result = {};
  for (const [key,item] of Object.entries(value)) {
    if (key.endsWith('StyleIds')) {
      if (!Array.isArray(item) || item.length > 32 || item.some(id => typeof id !== 'string' || !id || id.length > 100 || /[\u0000-\u001f\u007f]/.test(id)) || new Set(item).size !== item.length) throw error('profile 样式 ID 列表无效');
      result[key] = [...item];
    } else if (key === 'bodyFontSize') {
      if (typeof item !== 'number' || !Number.isFinite(item) || item < 1 || item > 400 || !Number.isInteger(item*2)) throw error('profile 正文字号须为 1–400 磅的半磅增量');
      result[key] = item;
    } else {
      if (typeof item !== 'string' || !item.trim() || item.length > 100 || /[\u0000-\u001f\u007f]/.test(item)) throw error('profile 字体名称无效');
      result[key] = item.trim();
    }
  }
  if(Buffer.byteLength(JSON.stringify(result))>8192)throw error('profile 配置超过 8 KiB');
  return result;
}
function bytesOf(value) {
  if (!(value instanceof ArrayBuffer) && !ArrayBuffer.isView(value)) throw error('DOCX 数据必须是二进制');
  if (!value.byteLength || value.byteLength > MAX_FILE) throw error('DOCX 为空或超过 30 MiB');
  const view = value instanceof ArrayBuffer ? Buffer.from(value) : Buffer.from(value.buffer,value.byteOffset,value.byteLength);
  return Buffer.from(view); // Do not observe caller mutations across async reads.
}
function openZip(bytes) {
  return new Promise((resolve,reject) => yauzl.fromBuffer(bytes,{lazyEntries:true,autoClose:false,validateEntrySizes:true},(failure,zip) => failure ? reject(error(`ZIP 无效：${failure.message}`)) : resolve(zip)));
}
function entriesOf(zip) {
  return new Promise((resolve,reject) => {
    const entries = new Map(); let expanded = 0, failed = false;
    const fail = cause => { if (!failed) { failed = true; reject(cause); } };
    zip.on('error',fail);
    zip.on('entry',entry => {
      if (failed) return;
      const name = entry.fileName;
      if (typeof name !== 'string' || !name || name.length > 1024 || name.includes('\\') || name.includes('\0') || name.startsWith('/') || path.posix.normalize(name) !== name || name.startsWith('../') || entries.has(name)) { fail(error('ZIP 部件路径无效或重复')); return; }
      expanded += entry.uncompressedSize;
      if (entries.size >= LIMITS.zipParts || expanded > LIMITS.expandedBytes || entry.generalPurposeBitFlag & 1) { fail(error('ZIP 已加密或解压规模超限')); return; }
      entries.set(name,entry); zip.readEntry();
    });
    zip.once('end',() => { if (!failed) resolve(entries); }); zip.readEntry();
  });
}
function readEntry(zip, entry, { limit=LIMITS.xmlPartBytes, digest=false }={}) {
  if (!entry || entry.uncompressedSize > limit) return Promise.reject(error('XML/媒体部件缺失或大小超限'));
  return new Promise((resolve,reject) => zip.openReadStream(entry,(failure,stream) => {
    if (failure) { reject(error(`ZIP 部件读取失败：${failure.message}`)); return; }
    let size = 0; const chunks = [], sha = digest ? createHash('sha256') : null;
    stream.on('error',cause => reject(error(`ZIP 部件解压失败：${cause.message}`)));
    stream.on('data',chunk => { size += chunk.length; if (size > limit) stream.destroy(error('部件解压后超限')); else if (sha) sha.update(chunk); else chunks.push(chunk); });
    stream.on('end',() => resolve(sha ? {sha256:sha.digest('hex'),bytes:size} : Buffer.concat(chunks,size)));
  }));
}
function preflightXml(bytes, part) {
  let text;
  try { text = new TextDecoder('utf-8',{fatal:true}).decode(bytes); } catch { throw error(`${clipped(part)} 不是受支持的 UTF-8 XML`); }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/.test(text) || /<!DOCTYPE|<!ENTITY/i.test(text) || /<\?xml[^?]*encoding\s*=\s*['"](?!utf-8['"])[^'"]+['"]/i.test(text)) throw error(`${clipped(part)} XML 含不支持的编码、字符或声明`);
  // fast-xml-parser's validator accepts undefined entities and invalid numeric
  // references. Check them explicitly without interpreting literal CDATA.
  const entityText=text.replace(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>/g,'');
  for(let at=entityText.indexOf('&');at>=0;at=entityText.indexOf('&',at+1)){
    const end=entityText.indexOf(';',at+1),name=end>=0&&end-at<=32?entityText.slice(at+1,end):'';
    if(['amp','lt','gt','quot','apos'].includes(name)){at=end;continue;}
    const numeric=/^#(?:\d+|x[\da-fA-F]+)$/.test(name),code=numeric?(name.startsWith('#x')?parseInt(name.slice(2),16):Number(name.slice(1))):NaN;
    if(!numeric||![9,10,13].includes(code)&&!(code>=0x20&&code<=0xd7ff||code>=0xe000&&code<=0xfffd||code>=0x10000&&code<=0x10ffff))throw error(`${clipped(part)} XML 实体或字符引用无效`);
    at=end;
  }
  let cursor = 0, depth = 0, nodes = 0;
  while ((cursor = text.indexOf('<',cursor)) >= 0) {
    let end;
    if (text.startsWith('<!--',cursor)) end = text.indexOf('-->',cursor+4) + 3;
    else if (text.startsWith('<![CDATA[',cursor)) end = text.indexOf(']]>',cursor+9) + 3;
    else if (text.startsWith('<?',cursor)) end = text.indexOf('?>',cursor+2) + 2;
    else {
      let quote = null; end = cursor + 1;
      for (;end < text.length;end++) { const character = text[end]; if (quote) { if (character === quote) quote = null; } else if (character === '"' || character === "'") quote = character; else if (character === '>') break; }
      const tag = text.slice(cursor+1,end).trim();
      if (tag.startsWith('/')) depth--; else if (!tag.startsWith('!')) { nodes++; if (!tag.endsWith('/')) depth++; }
      if (depth > LIMITS.xmlDepth || nodes > LIMITS.xmlNodes) throw error(`${clipped(part)} XML 深度或节点数超限`);
      end++;
    }
    if (end <= cursor || end > text.length) throw error(`${clipped(part)} XML 不完整`);
    cursor = end;
  }
  if (XMLValidator.validate(text) !== true) throw error(`${clipped(part)} XML 无效`);
  return {text,nodes};
}
function ast(text) {
  const ordered = new XMLParser({ignoreAttributes:false,preserveOrder:true,cdataPropName:'#cdata',processEntities:false,parseTagValue:false,trimValues:false}).parse(text);
  function build(items, inherited) {
    const result = [];
    for (const item of items) for (const [name,children] of Object.entries(item)) {
      if (name === ':@' || name.startsWith('?') || name.startsWith('#comment')) continue;
      if (name === '#text') { result.push(decoded(String(children))); continue; }
      if (name === '#cdata') { result.push(Array.isArray(children)?children.map(value=>String(value['#text']??'')).join(''):String(children)); continue; }
      const raw = item[':@'] ?? {}, ns = Object.create(inherited ?? null);
      for (const [key,value] of Object.entries(raw)) { if (key === '@_xmlns') ns[''] = decoded(String(value)); else if (key.startsWith('@_xmlns:')) ns[key.slice(8)] = decoded(String(value)); }
      const split = name.indexOf(':'), prefix = split < 0 ? '' : name.slice(0,split), local = split < 0 ? name : name.slice(split+1);
      const attrs = [];
      for (const [key,value] of Object.entries(raw)) {
        if (!key.startsWith('@_') || key.startsWith('@_xmlns')) continue;
        const attr = key.slice(2), at = attr.indexOf(':');
        attrs.push({name:at < 0 ? attr : attr.slice(at+1),uri:at < 0 ? '' : ns[attr.slice(0,at)] ?? '',value:decoded(String(value))});
      }
      result.push({name:local,uri:ns[prefix] ?? '',attrs,children:build(Array.isArray(children) ? children : [],ns)});
    }
    return result;
  }
  return build(ordered,null).find(node => typeof node !== 'string');
}
const isWord = (node,name) => node && typeof node !== 'string' && WORD.has(node.uri) && node.name === name;
const child = (node,name) => node?.children?.find(value => isWord(value,name));
const attr = (node,name,word=true) => node?.attrs?.find(value => value.name === name && (word ? WORD.has(value.uri) : !value.uri))?.value;
const on = value => value !== undefined && !['0','false','off'].includes(String(value).toLowerCase());
function decoded(text) { return text.replace(/&(?:amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);/gi,entity => { const name=entity.slice(1,-1),known={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'"}; if (Object.hasOwn(known,name)) return known[name]; const code=name[1]?.toLowerCase()==='x' ? parseInt(name.slice(2),16) : Number(name.slice(1)); return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : entity; }); }
function nodeText(node) { return node.children.map(value => typeof value === 'string' ? value : nodeText(value)).join(''); }
function internalTarget(mainPart,target) {
  if (typeof target !== 'string' || !target || target.length > 1024 || /[\\\u0000-\u001f?#]/.test(target) || /^[a-z][a-z\d+.-]*:/i.test(target)) throw error('关系目标路径无效');
  let decodedTarget; try { decodedTarget=decodeURIComponent(target); } catch { throw error('关系目标路径编码无效'); }
  if (/[\\\u0000-\u001f?#]/.test(decodedTarget)) throw error('关系目标路径无效');
  const name = path.posix.normalize(decodedTarget.startsWith('/') ? decodedTarget.slice(1) : path.posix.join(path.posix.dirname(mainPart),decodedTarget));
  if (!name || name.startsWith('../') || name.startsWith('/')) throw error('关系目标越界');
  return name;
}

async function auditDocument(value,{profile,maxIssues=80}={}) {
  const rules=checkedProfile(profile);
  if (!Number.isInteger(maxIssues) || maxIssues < 0 || maxIssues > 80) throw error('问题数量上限须为 0–80');
  const bytes=bytesOf(value); let zip;
  try {
    zip=await openZip(bytes); const entries=await entriesOf(zip), texts=new Map(); let xmlBytes=0,nodes=0;
    // Scan all XML, including custom parts, before handing key XML to the
    // shared trusted checker. DTD/encoding/depth limits cannot be bypassed by
    // placing declarations in a styles or otherwise uninspected part.
    for (const [name,entry] of entries) if (/\.(?:xml|rels)$/i.test(name)) {
      xmlBytes += entry.uncompressedSize; if (xmlBytes > LIMITS.xmlTotalBytes) throw error('XML 总大小超限');
      const checked=preflightXml(await readEntry(zip,entry),name); nodes+=checked.nodes; if(nodes>LIMITS.xmlNodes)throw error('XML 总节点数超限'); texts.set(name,checked.text);
    }
    const verified=await checkDocx(bytes),mainPart=verified.mainPart,cache=new Map();
    const parse=name => { if (!texts.has(name)) return null; if(!cache.has(name))cache.set(name,ast(texts.get(name))); return cache.get(name); };
    const document=parse(mainPart),body=child(document,'body'); if(!isWord(document,'document')||!body)throw error('正文命名空间或 document/body 无效');
    const issues=[],seen=new Set(); let issueTotal=0,truncated=false;
    const add=(code,severity,location,message,actual,expected) => {
      const key=JSON.stringify([code,location.part,location.paragraph,location.style,actual?.slot ?? '',actual?.font ?? actual ?? '',expected]);
      if(seen.has(key))return;seen.add(key);issueTotal++;
      if(issues.length>=maxIssues){truncated=true;return;}
      issues.push({code,severity,location,message:clipped(message,240),...(actual!==undefined?{actual}:{}),...(expected!==undefined?{expected}:{})});
    };
    const relsPart=path.posix.join(path.posix.dirname(mainPart),'_rels',path.posix.basename(mainPart)+'.rels'),rels=parse(relsPart);
    const relationships=(rels?.children ?? []).filter(item=>typeof item!=='string'&&item.name==='Relationship');
    let stylesPart=null; const styleRels=relationships.filter(item=>/\/styles$/.test(attr(item,'Type',false)??''));
    if(styleRels.length===1&&attr(styleRels[0],'TargetMode',false)!=='External')stylesPart=internalTarget(mainPart,attr(styleRels[0],'Target',false));
    const stylesRoot=stylesPart?parse(stylesPart):null,styles=new Map(); let unknownStyles=0;
    if(styleRels.length>1||styleRels.length===1&&!stylesRoot)add('STYLES_PART_UNRESOLVED','unknown',{part:clipped(relsPart)},'无法唯一读取文档的样式关系');
    if(stylesRoot&&!isWord(stylesRoot,'styles'))throw error('样式命名空间无效');
    for(const node of stylesRoot?.children ?? [])if(isWord(node,'style')){
      const id=attr(node,'styleId');if(!id||id.length>256||styles.has(id))throw error('样式 ID 缺失、重复或超限');styles.set(id,node);
      if(styles.size>4096)throw error('样式数量超限');
    }
    const unresolved=reason=>({fonts:Object.fromEntries(SLOTS.map(slot=>[slot,{font:null,source:'unknown',reason}])),size:{value:null,source:'unknown',reason}});
    function properties(rPr,source){
      const result={fonts:{}};const fonts=child(rPr,'rFonts');
      for(const slot of SLOTS){const theme=attr(fonts,slot+'Theme'),font=attr(fonts,slot);if(theme!==undefined)result.fonts[slot]={font:null,source,reason:'theme:'+clipped(theme,80)};else if(font!==undefined)result.fonts[slot]=font.length<=256&&!/[\u0000-\u001f]/.test(font)?{font:clipped(font),source}:{font:null,source,reason:'invalid-font-name'};}
      const size=attr(child(rPr,'sz'),'val');if(size!==undefined)result.size=/^\d+$/.test(size)&&Number(size)>0&&Number(size)<=1638?{value:Number(size)/2,source}:{value:null,source,reason:'invalid-size'};
      for(const name of ['cs','rtl']){const node=child(rPr,name);if(node)result.complex=attr(node,'val')===undefined||on(attr(node,'val'));}
      return result;
    }
    const merge=(base,extra)=>({...base,...extra,fonts:{...base.fonts,...extra.fonts}});
    const defaults=properties(child(child(child(stylesRoot,'docDefaults'),'rPrDefault'),'rPr'),'docDefaults');
    const defaultIds=[...styles].filter(([,node])=>attr(node,'type')==='paragraph'&&on(attr(node,'default'))).map(([id])=>id);
    const defaultStyle=defaultIds.length===1?defaultIds[0]:styles.has('Normal')?'Normal':null;
    if(defaultIds.length>1)add('STYLE_DEFAULT_AMBIGUOUS','unknown',{part:clipped(stylesPart)},'存在多个默认段落样式');
    const resolvedStyles=new Map(),styleProblems=new Set();
    function resolveStyle(id,chain=[]){
      if(!id)return{};if(resolvedStyles.has(id))return resolvedStyles.get(id);
      let problem;if(chain.includes(id))problem='STYLE_CYCLE';else if(chain.length>=32)problem='STYLE_INHERITANCE_DEPTH';else if(!styles.has(id))problem='STYLE_NOT_FOUND';
      if(problem){const problemKey=problem+':'+id;if(!styleProblems.has(problemKey)){styleProblems.add(problemKey);unknownStyles++;add(problem,'unknown',{part:clipped(stylesPart??mainPart),style:clipped(id,80)},'样式继承无法解析，相关属性按未知处理',clipped([...chain,id].join(' → ')), '可解析的样式继承链');}return unresolved(problem);}
      const node=styles.get(id),parent=attr(child(node,'basedOn'),'val');
      let result=merge(parent?resolveStyle(parent,[...chain,id]):{},properties(child(node,'rPr'),'style:'+clipped(id,80)));
      const outline=attr(child(child(node,'pPr'),'outlineLvl'),'val');if(outline!==undefined)result.outline=Number(outline);
      resolvedStyles.set(id,result);return result;
    }
    const counts={paragraphs:0,tables:0,images:0,formulas:0,fields:0,sections:0,textRuns:0,bodyParagraphs:0,codeParagraphs:0,mediaFiles:0,styles:styles.size,headers:0,footers:0};
    const metrics={fonts:{checked:0,mismatch:0,unknown:0},fontSize:{checked:0,mismatch:0,unknown:0}},fontUsage=new Map();let unknownFontSlots=0;
    const fontRequested=['cjkFont','latinFont','bodyFont','codeFont'].some(key=>rules[key]!==undefined),sizeRequested=rules.bodyFontSize!==undefined;
    const sameFont=(a,b)=>a.normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase()===b.normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase();
    function auditRun(run,info){
      const text=run.children.filter(node=>isWord(node,'t')).map(nodeText).join('');if(!text.trim())return;
      counts.textRuns++;info.run++;
      const rPr=child(run,'rPr'),characterStyle=attr(child(rPr,'rStyle'),'val');
      let props=merge(merge(defaults,info.props),characterStyle?resolveStyle(characterStyle):{});props=merge(props,properties(rPr,'direct'));
      const scripts=[];if(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff00-\uffef]/u.test(text))scripts.push(['eastAsia','CJK']);
      if(/[\x21-\x7e]/.test(text))scripts.push(['ascii','ASCII']);if(/\p{Script=Latin}/u.test(text.replace(/[\u0000-\u007f]/g,'')))scripts.push(['hAnsi','LATIN']);
      const location={part:clipped(mainPart),paragraph:info.index,run:info.run,style:clipped(info.style??'(default)',80)};
      for(const[slot,label]of scripts){
        let effective=props.fonts[slot];if(info.inTable&&effective?.source==='docDefaults')effective={font:null,reason:'table-style-inheritance'};
        const known=effective?.font&&!props.complex;
        if(known){const key=slot+'\0'+effective.font;fontUsage.set(key,(fontUsage.get(key)??0)+1);}else unknownFontSlots++;
        const expected=slot==='eastAsia'?(info.body||info.code?rules.cjkFont??(info.body?rules.bodyFont:undefined):undefined):info.code?rules.codeFont:info.body?rules.latinFont??rules.bodyFont:undefined;
        if(expected===undefined)continue;
        if(!known){metrics.fonts.unknown++;add('FONT_UNRESOLVED','unknown',location,`${label} 字体无法从受支持的显式格式与样式继承中确认`,{slot,reason:clipped(props.complex?'complex-script':effective?.reason??'not-declared'),style:location.style},expected);}
        else{metrics.fonts.checked++;if(!sameFont(effective.font,expected)){metrics.fonts.mismatch++;add(`FONT_${label}_MISMATCH`,'warning',location,`${label} 字体与显式规范不一致`,{slot,font:clipped(effective.font),source:clipped(effective.source)},expected);}}
      }
      if(info.body&&sizeRequested){const size=info.inTable&&props.size?.source==='docDefaults'?{value:null,reason:'table-style-inheritance'}:props.size;if(!size||size.value==null||props.complex){metrics.fontSize.unknown++;add('FONT_SIZE_UNRESOLVED','unknown',location,'正文字号无法确认',size?.reason??'not-declared',rules.bodyFontSize);}else{metrics.fontSize.checked++;if(size.value!==rules.bodyFontSize){metrics.fontSize.mismatch++;add('FONT_SIZE_MISMATCH','warning',location,'正文字号与显式规范不一致',size.value,rules.bodyFontSize);}}}
    }
    function visit(node,context={inTable:false,math:false,paragraph:null}){
      if(typeof node==='string')return;let scope=context;
      if(isWord(node,'tbl')){counts.tables++;scope={...scope,inTable:true};}
      if(MATH.has(node.uri)&&node.name==='oMath'){counts.formulas++;scope={...scope,math:true};}
      if(DRAWING.has(node.uri)&&node.name==='blip'||node.uri==='urn:schemas-microsoft-com:vml'&&node.name==='imagedata')counts.images++;
      if(isWord(node,'fldSimple')||isWord(node,'fldChar')&&attr(node,'fldCharType')==='begin')counts.fields++;
      if(isWord(node,'sectPr'))counts.sections++;
      if(isWord(node,'p')){
        const pPr=child(node,'pPr'),style=attr(child(pPr,'pStyle'),'val')??defaultStyle,props=resolveStyle(style),outline=attr(child(pPr,'outlineLvl'),'val');
        const code=(rules.codeStyleIds??['Code','SourceCode']).includes(style),heading=Number.isFinite(Number(outline??props.outline))&&Number(outline??props.outline)<9;
        const bodyScope=!code&&(rules.bodyStyleIds?rules.bodyStyleIds.includes(style):!scope.inTable&&!heading);
        const info={index:++counts.paragraphs,run:0,style,props,code,body:bodyScope,inTable:scope.inTable};if(code)counts.codeParagraphs++;if(bodyScope)counts.bodyParagraphs++;scope={...scope,paragraph:info};
      }
      if(isWord(node,'r')&&scope.paragraph&&!scope.math)auditRun(node,scope.paragraph);
      for(const next of node.children)visit(next,scope);
    }
    visit(body);
    for(const type of ['header','footer']){const parts=new Set();for(const relationship of relationships)if((attr(relationship,'Type',false)??'').endsWith('/'+type)&&attr(relationship,'TargetMode',false)!=='External'){const target=internalTarget(mainPart,attr(relationship,'Target',false));if(entries.has(target))parts.add(target);}counts[type+'s']=parts.size;}
    const contentTypes=parse('[Content_Types].xml'),imageExtensions=new Set(),imageParts=new Set();
    for(const item of contentTypes?.children??[])if(typeof item!=='string'&&(attr(item,'ContentType',false)??'').startsWith('image/')){if(item.name==='Default')imageExtensions.add((attr(item,'Extension',false)??'').toLowerCase());else if(item.name==='Override')imageParts.add((attr(item,'PartName',false)??'').replace(/^\//,''));}
    const mediaEntries=[...entries].filter(([name])=>!name.endsWith('/')&&(/(^|\/)media\//i.test(name)||imageExtensions.has(path.posix.extname(name).slice(1).toLowerCase())||imageParts.has(name))).sort(([a],[b])=>a.localeCompare(b,'en'));
    const media={total:mediaEntries.length,items:[],truncated:false,aggregateSha256:''},aggregate=createHash('sha256');
    for(const[name,entry]of mediaEntries){const digest=await readEntry(zip,entry,{limit:LIMITS.expandedBytes,digest:true});aggregate.update(name+'\0'+digest.bytes+'\0'+digest.sha256+'\n');if(media.items.length<64)media.items.push({part:name,...digest});else media.truncated=true;}
    media.aggregateSha256=aggregate.digest('hex');counts.mediaFiles=media.total;
    const status=(metric,requested)=>!requested?'not_requested':metric.mismatch?'issues':metric.unknown?'unknown':metric.checked?'no_mismatch_found':'not_applicable';
    const fonts=[...fontUsage].slice(0,64).map(([key,runs])=>{const[slot,font]=key.split('\0');return{slot,font,runs};});
    const report={kind:'structure',sha256:hash(bytes),scope:{mainPart,profile:rules},counts,issues,truncated:truncated||media.truncated||fontUsage.size>64,media,fontUsage:{items:fonts,unknownSlots:unknownFontSlots},checks:[
      {id:'container',status:'checked',parts:entries.size,maxBytes:MAX_FILE},
      {id:'structure',status:'checked',scope:'main document including nested tables/text boxes'},
      {id:'styleInheritance',status:unknownStyles||unknownFontSlots?'partial':'checked',scope:'referenced paragraph/character styles',styleProblems:unknownStyles},
      {id:'fonts',status:status(metrics.fonts,fontRequested),...metrics.fonts},
      {id:'fontSize',status:status(metrics.fontSize,sizeRequested),...metrics.fontSize},
      {id:'mediaHashes',status:'checked',count:media.total},
      {id:'visualLayout',status:'not_checked',reason:'未渲染页面；结构审计不能证明分页、三线表显示、公式字形或实际字体回退正确'}
    ],limitations:[
      '结构计数限定正文（含嵌套表格和文本框）；页眉页脚仅列部件数量。媒体哈希覆盖整个包内 media 与声明的 image 部件。',
      '字体核查支持 docDefaults、段落/字符样式 basedOn 链与运行直接格式；主题字体、复杂文字 shaping 和字体安装/替代结果按未知处理。',
      '默认正文范围不含表格、带大纲级别标题及代码样式；显式 bodyStyleIds 可缩小或覆盖该范围，不根据正文文字猜测封面/标题/代码。',
      '不完整解释条件表格样式、编号字体、段落标记字体或字段重新计算结果；公式仅盘点原生 OMML，不把图片或普通文字识别为已验证公式。',
      '只读 UTF-8 OpenXML 检查；不解码媒体，不访问外部关系，不执行代码，不读写源文件。'
    ]};
    // Retain complete counts/aggregate hashes even if detailed evidence is cut.
    while(Buffer.byteLength(JSON.stringify(report))>LIMITS.reportBytes){report.truncated=true;if(report.media.items.length){report.media.items.pop();report.media.truncated=true;}else if(report.fontUsage.items.length)report.fontUsage.items.pop();else if(report.issues.length)report.issues.pop();else throw error('审计报告元数据超限');}
    return report;
  } catch(cause) { if(cause.message?.startsWith('DOCX 结构审计失败：'))throw cause;throw error(cause.message??'未知容器错误'); }
  finally { zip?.close(); }
}
module.exports={auditDocument,PROFILE_FIELDS,LIMITS};
