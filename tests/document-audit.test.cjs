const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),crypto=require('node:crypto');
const JSZip=require('jszip');
let api;try{api=require('../desktop/document-audit.cjs');}catch(error){if(error.code!=='MODULE_NOT_FOUND')throw error;}
const W='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const styleXml=content=>`<w:styles xmlns:w="${W}">${content}</w:styles>`;
const defaults='<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:eastAsia="宋体" w:ascii="Times New Roman" w:hAnsi="Times New Roman"/><w:sz w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults>';
const styles=styleXml(defaults+'<w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Body"><w:basedOn w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Code"><w:basedOn w:val="Normal"/><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/></w:rPr></w:style>');
const p=(text,rPr='',style='Body')=>`<w:p><w:pPr><w:pStyle w:val="${style}"/></w:pPr><w:r>${rPr?`<w:rPr>${rPr}</w:rPr>`:''}<w:t>${text}</w:t></w:r></w:p>`;
async function fixture(body,{style=styles,extra={}}={}){
 const zip=new JSZip();zip.file('[Content_Types].xml','<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
 zip.file('_rels/.rels','<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
 zip.file('word/document.xml',`<w:document xmlns:w="${W}" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${body}</w:body></w:document>`);
 if(style!==null){zip.file('word/styles.xml',style);zip.file('word/_rels/document.xml.rels','<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="styles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>');}
 for(const[name,value]of Object.entries(extra))zip.file(name,value);
 return zip.generateAsync({type:'nodebuffer',compression:'DEFLATE'});
}
const profile={cjkFont:'宋体',latinFont:'Times New Roman',bodyFontSize:12,bodyStyleIds:['Body']};

test('real basic DOCX audit is read-only, bounded, and records actual media hashes without claiming visual verification',async()=>{
 assert.equal(typeof api?.auditDocument,'function');
 const bytes=await fs.readFile(new URL('../public/samples/basic.docx',`file://${__filename.replaceAll('\\','/')}`)),before=Buffer.from(bytes);
 const report=await api.auditDocument(bytes);assert.equal(report.kind,'structure');assert.equal(report.sha256,crypto.createHash('sha256').update(bytes).digest('hex'));assert.deepEqual(bytes,before);
 assert.ok(report.counts.paragraphs>0);assert.ok(report.counts.tables>0);assert.ok(report.counts.images>0);
 const zip=await JSZip.loadAsync(bytes),media=Object.keys(zip.files).filter(name=>name.startsWith('word/media/')&&!zip.files[name].dir);
 assert.ok(report.media.total>=media.length,'declared image parts can include the package thumbnail');for(const name of media)assert.ok(report.media.items.some(item=>item.part===name));for(const item of report.media.items)assert.equal(item.sha256,crypto.createHash('sha256').update(await zip.file(item.part).async('nodebuffer')).digest('hex'));
 assert.equal(report.checks.find(check=>check.id==='visualLayout').status,'not_checked');assert.ok(Buffer.byteLength(JSON.stringify(report))<=96*1024);
});

test('font and size audit resolves docDefaults, paragraph basedOn and direct run overrides per CJK/ascii/hAnsi slot',async()=>{
 assert.equal(typeof api?.auditDocument,'function');const bytes=await fixture(p('中文 ABC é'));
 const good=await api.auditDocument(bytes,{profile});assert.deepEqual(good.issues,[]);assert.equal(good.checks.find(c=>c.id==='fonts').status,'no_mismatch_found');
 const bad=await api.auditDocument(await fixture(p('中文 ABC é','<w:rFonts w:eastAsia="黑体" w:ascii="Arial" w:hAnsi="Calibri"/><w:sz w:val="20"/>')),{profile});
 assert.ok(bad.issues.some(i=>i.code==='FONT_CJK_MISMATCH'&&i.actual.font==='黑体'&&i.expected==='宋体'));
 assert.ok(bad.issues.some(i=>i.code==='FONT_ASCII_MISMATCH'&&i.actual.font==='Arial'));
 assert.ok(bad.issues.some(i=>i.code==='FONT_LATIN_MISMATCH'&&i.actual.font==='Calibri'));
 assert.ok(bad.issues.some(i=>i.code==='FONT_SIZE_MISMATCH'&&i.actual===10&&i.expected===12));
 assert.equal(bad.issues[0].location.paragraph,1);assert.equal(bad.issues[0].location.style,'Body');
});

test('character styles override paragraph styles and code checks use explicit code styles without imposing body size',async()=>{
 assert.equal(typeof api?.auditDocument,'function');const style=styles.replace('</w:styles>','<w:style w:type="character" w:styleId="Emphasis"><w:rPr><w:rFonts w:ascii="Arial"/></w:rPr></w:style></w:styles>');
 const report=await api.auditDocument(await fixture(p('ABC','<w:rStyle w:val="Emphasis"/>')+p('print(x)','<w:sz w:val="20"/>','Code'),{style}),{profile:{...profile,codeFont:'Consolas',codeStyleIds:['Code']}});
 assert.equal(report.issues.filter(i=>i.code==='FONT_ASCII_MISMATCH').length,1);assert.equal(report.issues[0].actual.font,'Arial');assert.equal(report.issues.some(i=>i.code==='FONT_SIZE_MISMATCH'),false);
});

test('theme fonts and cyclic/missing style inheritance are reported unknown rather than falsely passing',async()=>{
 assert.equal(typeof api?.auditDocument,'function');
 const theme=await api.auditDocument(await fixture(p('ABC','<w:rFonts w:ascii="Arial" w:asciiTheme="minorHAnsi"/>')),{profile});
 assert.ok(theme.issues.some(i=>i.code==='FONT_UNRESOLVED'&&i.severity==='unknown'));assert.equal(theme.issues.some(i=>i.code==='FONT_ASCII_MISMATCH'),false);
 const cyclic=styleXml('<w:style w:type="paragraph" w:styleId="A"><w:basedOn w:val="B"/></w:style><w:style w:type="paragraph" w:styleId="B"><w:basedOn w:val="A"/></w:style>');
 const cycle=await api.auditDocument(await fixture(p('ABC','','A'),{style:cyclic}),{profile:{bodyFont:'Arial',bodyStyleIds:['A']}});
 assert.ok(cycle.issues.some(i=>i.code==='STYLE_CYCLE'));assert.ok(cycle.issues.some(i=>i.code==='FONT_UNRESOLVED'));
 const missing=await api.auditDocument(await fixture(p('ABC','','Missing')),{profile:{bodyFont:'Arial',bodyStyleIds:['Missing']}});assert.ok(missing.issues.some(i=>i.code==='STYLE_NOT_FOUND'));
});

test('structure counts native formulas, simple/complex fields, nested table paragraphs and image references; media hashing is independent',async()=>{
 assert.equal(typeof api?.auditDocument,'function');
 const body=p('正文')+'<w:tbl><w:tr><w:tc>'+p('表格')+'</w:tc></w:tr></w:tbl><w:p><m:oMath><m:r><m:t>x</m:t></m:r></m:oMath><w:fldSimple w:instr="PAGE"><w:r><w:t>1</w:t></w:r></w:fldSimple><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>REF marker</w:instrText></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r><w:r><w:drawing><a:blip r:embed="image1"/></w:drawing></w:r></w:p><w:sectPr/>';
 const bytes=await fixture(body,{extra:{'word/media/image1.png':Buffer.from('original-media')}}),report=await api.auditDocument(bytes);
 assert.equal(report.counts.paragraphs,3);assert.equal(report.counts.tables,1);assert.equal(report.counts.formulas,1);assert.equal(report.counts.fields,2);assert.equal(report.counts.images,1);assert.equal(report.counts.sections,1);assert.equal(report.media.total,1);
 assert.equal(report.media.items[0].sha256,crypto.createHash('sha256').update('original-media').digest('hex'));
});

test('issue limit and profile validation bound output without inventing default formatting rules',async()=>{
 assert.equal(typeof api?.auditDocument,'function');const bytes=await fixture(Array.from({length:30},()=>p('中文 ABC','<w:rFonts w:eastAsia="黑体" w:ascii="Arial"/>')).join(''));
 const report=await api.auditDocument(bytes,{profile,maxIssues:2});assert.equal(report.issues.length,2);assert.equal(report.truncated,true);assert.equal(report.counts.paragraphs,30);
 const none=await api.auditDocument(bytes);assert.deepEqual(none.issues,[]);assert.equal(none.checks.find(c=>c.id==='fonts').status,'not_requested');
 for(const invalid of [{path:'C:/private'},{bodyFontSize:NaN},{bodyFont:'x'.repeat(101)},{bodyStyleIds:Array(33).fill('Body')},{bodyFontSize:{nested:{more:{value:12}}}}])await assert.rejects(api.auditDocument(bytes,{profile:invalid}),/profile|配置|规范|字体|字号|样式/i);
 await assert.rejects(api.auditDocument(bytes,{maxIssues:81}),/80|问题|limit/i);
});

test('malformed ZIP, unsafe XML in styles/custom parts, excessive XML depth and over-limit bytes fail closed',async()=>{
 assert.equal(typeof api?.auditDocument,'function');
 await assert.rejects(api.auditDocument(Buffer.from('not a zip')),/ZIP|DOCX/i);await assert.rejects(api.auditDocument('C:/anything.docx'),/二进制|binary/i);
 await assert.rejects(api.auditDocument(Buffer.alloc(30*1024*1024+1)),/30 MiB|30MiB|30 MB/i);
 await assert.rejects(api.auditDocument(await fixture(p('ABC'),{style:'<!DOCTYPE styles [<!ENTITY x "x">]>'+styles})),/声明|DOCTYPE|ENTITY|unsafe/i);
 await assert.rejects(api.auditDocument(await fixture(p('ABC'),{extra:{'customXml/item1.xml':'<!DOCTYPE x [<!ENTITY y "x">]><x/>'}})),/声明|DOCTYPE|ENTITY|unsafe/i);
 await assert.rejects(api.auditDocument(await fixture('<w:sdt>'.repeat(70)+p('ABC')+'</w:sdt>'.repeat(70))),/深度|depth/i);
});

test('undefined entities and invalid XML character references fail closed while CDATA and valid escaped CJK stay distinct',async()=>{
 for(const text of ['&undefined;','&#0;','&#xD800;','&#x110000;','&AMP;'])await assert.rejects(api.auditDocument(await fixture(p(text))),/XML|实体|字符/i);
 const numeric=await api.auditDocument(await fixture(p('&#x4E2D;','<w:rFonts w:eastAsia="黑体"/>')),{profile});assert.ok(numeric.issues.some(i=>i.code==='FONT_CJK_MISMATCH'));
 const literal=await api.auditDocument(await fixture(p('<![CDATA[&#x4E2D;]]>')),{profile:{...profile,cjkFont:'黑体'}});assert.equal(literal.issues.some(i=>i.code==='FONT_CJK_MISMATCH'),false);
});

test('unsupported conditional table defaults never claim a confirmed size or font match',async()=>{
 const report=await api.auditDocument(await fixture('<w:tbl><w:tr><w:tc>'+p('中文 ABC')+'</w:tc></w:tr></w:tbl>'),{profile});
 assert.ok(report.issues.some(i=>i.code==='FONT_UNRESOLVED'));assert.ok(report.issues.some(i=>i.code==='FONT_SIZE_UNRESOLVED'));
 assert.equal(report.checks.find(c=>c.id==='fontSize').status,'unknown');
});

test('media detail truncation retains complete counters and aggregate identity; maxIssues zero does not imply a pass',async()=>{
 const extra=Object.fromEntries(Array.from({length:70},(_,i)=>['word/media/image'+i+'.png',Buffer.from('media-'+i)]));
 const report=await api.auditDocument(await fixture(p('ABC','<w:rFonts w:ascii="Arial"/>'),{extra}),{profile,maxIssues:0});
 assert.equal(report.counts.mediaFiles,70);assert.equal(report.media.total,70);assert.equal(report.media.items.length,64);assert.equal(report.media.truncated,true);assert.equal(report.truncated,true);
 assert.match(report.media.aggregateSha256,/^[a-f0-9]{64}$/);assert.deepEqual(report.issues,[]);assert.equal(report.checks.find(c=>c.id==='fonts').status,'issues');
});

test('wrong main namespace, unsafe relationship traversal and duplicate ZIP parts are rejected',async()=>{
 const wrong=await fixture(p('ABC'));const zip=await JSZip.loadAsync(wrong);zip.file('word/document.xml',(await zip.file('word/document.xml').async('string')).replaceAll(W,'urn:not-wordprocessingml'));
 await assert.rejects(api.auditDocument(await zip.generateAsync({type:'nodebuffer'})),/命名空间|namespace/i);
 const escaped=await JSZip.loadAsync(await fixture(p('ABC')));escaped.file('word/_rels/document.xml.rels','<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="s" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="../../outside.xml"/></Relationships>');
 await assert.rejects(api.auditDocument(await escaped.generateAsync({type:'nodebuffer'})),/越界|路径|target/i);
 const duplicate=await fixture(p('ABC'),{extra:{'customXml/a.xml':'<x/>','customXml/b.xml':'<x/>'}}),from=Buffer.from('customXml/b.xml'),to=Buffer.from('customXml/a.xml');
 for(let at=duplicate.indexOf(from);at>=0;at=duplicate.indexOf(from,at+to.length))to.copy(duplicate,at);
 await assert.rejects(api.auditDocument(duplicate),/重复|duplicate/i);
});
