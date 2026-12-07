// 这是容器和关键 XML 的检查，不等于 Microsoft Word 的完整兼容性验收。
const path = require('node:path');
const yauzl = require('yauzl');
const { XMLParser, XMLValidator } = require('fast-xml-parser');
const MAX_FILE = 30 * 1024 * 1024;
const MAX_XML = 16 * 1024 * 1024;

function documentBytes(value) {
  if (!(value instanceof ArrayBuffer) && !ArrayBuffer.isView(value)) throw new Error('DOCX 数据必须是二进制');
  if (!value.byteLength || value.byteLength > MAX_FILE) throw new Error('DOCX 为空或超过 30 MiB');
  return value instanceof ArrayBuffer ? Buffer.from(value) : Buffer.from(value.buffer, value.byteOffset, value.byteLength);
}

function xml(bytes, name) {
  const text = bytes.toString('utf8');
  if (/<!DOCTYPE|<!ENTITY/i.test(text) || XMLValidator.validate(text) !== true) throw new Error(`${name} XML 无效或包含不支持的声明`);
  return new XMLParser({ ignoreAttributes: false, removeNSPrefix: true, processEntities: false }).parse(text);
}

function entriesOf(zip) {
  return new Promise((resolve, reject) => {
    const entries = new Map();
    let expanded = 0;
    zip.on('error', reject);
    zip.on('entry', entry => {
      try {
        const name = entry.fileName;
        if (entries.has(name) || name.includes('\\') || path.posix.normalize(name).startsWith('../') || name.startsWith('/')) throw new Error('DOCX ZIP 部件路径无效或重复');
        expanded += entry.uncompressedSize;
        if (entries.size >= 10000 || expanded > 256 * 1024 * 1024 || (entry.generalPurposeBitFlag & 1)) throw new Error('DOCX ZIP 超限或已加密');
        entries.set(name, entry);
        zip.readEntry();
      } catch (error) { reject(error); }
    });
    zip.once('end', () => resolve(entries));
    zip.readEntry();
  });
}

function readXml(zip, entry) {
  if (!entry || entry.uncompressedSize > MAX_XML) throw new Error('DOCX 关键 XML 缺失或超过 16 MiB');
  return new Promise((resolve, reject) => zip.openReadStream(entry, (error, stream) => {
    if (error) { reject(error); return; }
    const chunks = [];
    let size = 0;
    stream.on('error', reject);
    stream.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_XML) stream.destroy(new Error('DOCX XML 解压后超限'));
      else chunks.push(chunk);
    });
    stream.on('end', () => resolve(Buffer.concat(chunks)));
  }));
}

async function checkDocx(value) {
  const bytes = documentBytes(value);
  let zip;
  try {
    zip = await new Promise((resolve, reject) => yauzl.fromBuffer(bytes, { lazyEntries: true, autoClose: false, validateEntrySizes: true }, (error, result) => error ? reject(error) : resolve(result)));
    const entries = await entriesOf(zip);
    const types = xml(await readXml(zip, entries.get('[Content_Types].xml')), 'Content_Types');
    const rels = xml(await readXml(zip, entries.get('_rels/.rels')), 'relationships');
    const list = value => value === undefined ? [] : Array.isArray(value) ? value : [value];
    const main = list(rels.Relationships?.Relationship).filter(r => [
      'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument',
      'http://purl.oclc.org/ooxml/officeDocument/relationships/officeDocument',
    ].includes(r['@_Type']));
    if (main.length !== 1 || main[0]['@_TargetMode'] === 'External' || typeof main[0]['@_Target'] !== 'string') throw new Error('DOCX 正文关系无效');
    const target = main[0]['@_Target'].replace(/^\//, '');
    if (target.includes('\\') || path.posix.normalize(target) !== target || target.startsWith('../')) throw new Error('DOCX 正文路径无效');
    const overrides = list(types.Types?.Override);
    const bodyType = overrides.find(v => v['@_PartName'] === '/' + target)?.['@_ContentType'];
    if (bodyType !== 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml'
      || overrides.some(v => /macroEnabled|vbaProject/i.test(v['@_ContentType'] ?? ''))
      || [...entries.keys()].some(n => /vbaProject\.bin$/i.test(n))) throw new Error('仅支持无宏 DOCX 正文类型');
    const body = xml(await readXml(zip, entries.get(target)), 'document');
    if (!body.document || !Object.hasOwn(body.document, 'body')) throw new Error('DOCX 正文 XML 缺少 document/body');
    return { mainPart: target, parts: entries.size, size: bytes.length };
  } catch (error) {
    throw new Error(`DOCX ZIP/XML 检查失败：${error.message}`);
  } finally { zip?.close(); }
}

module.exports = { checkDocx, documentBytes, MAX_FILE };
