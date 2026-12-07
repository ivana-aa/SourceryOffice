// One main-process-owned file contains full chat history. Document keys and chat
// IDs are data; neither can choose a filesystem path or authorize document edits.
const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const { isUtf8 } = require('node:buffer');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const MAX_BYTES = 32 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const forbidden = new Set(['__proto__', 'constructor', 'prototype']);
const queues = new Map();
const invalid = (message, code = 'CHAT_INVALID') => Object.assign(new Error(message), { code });
const plain = value => value !== null && typeof value === 'object' &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));
function exact(value, expected, label) {
  if (!plain(value)) throw invalid(`Invalid chat ${label}`);
  const keys = Reflect.ownKeys(value);
  if (keys.length !== expected.length || keys.some(key => !expected.includes(key))) throw invalid(`Invalid chat ${label} fields`);
}
function dictionary(value, label, limit) {
  if (!plain(value)) throw invalid(`Invalid chat ${label}`);
  const keys = Reflect.ownKeys(value);
  if (keys.length > limit || keys.some(key => typeof key !== 'string' || forbidden.has(key))) throw invalid(`Invalid chat ${label} keys or limit`);
  return keys;
}
function string(value, max, label, min = 0) {
  if (typeof value !== 'string' || value.length < min || value.length > max) throw invalid(`Invalid chat ${label}`);
  return value;
}
const chatId = value => typeof value === 'string' && (value === 'main' || UUID.test(value));
// Main-process allowlist mirrors src/chat-metadata.js; unknown fields,
// including private reasoning and executable operations, remain invalid.
const shape=(value,required,optional=[])=>plain(value)&&required.every(key=>Object.hasOwn(value,key))&&Reflect.ownKeys(value).every(key=>typeof key==='string'&&[...required,...optional].includes(key));
const boundedText=(value,max,min=0)=>typeof value==='string'&&value.length>=min&&value.length<=max;
const milliseconds=value=>Number.isFinite(value)&&value>=0&&value<=31536000000;
function validQuote(value){
 if(!shape(value,['id','kind','text','source'])||!boundedText(value.id,160,1)||!boundedText(value.text,12000,1))return false;
 const source=value.source;
 if(value.kind==='document')return shape(source,['documentId','name','revision','from','to'],['targetId'])&&boundedText(source.documentId,1000,1)&&boundedText(source.name,1000)&&Number.isInteger(source.revision)&&source.revision>=0&&Number.isInteger(source.from)&&source.from>=0&&Number.isInteger(source.to)&&source.to>source.from&&(!Object.hasOwn(source,'targetId')||boundedText(source.targetId,500,1));
 return value.kind==='chat'&&shape(source,['documentId','conversationId','messageId','role'])&&boundedText(source.documentId,1000,1)&&boundedText(source.conversationId,160,1)&&boundedText(source.messageId,160,1)&&['user','assistant'].includes(source.role);
}
function validMetadata(value){
 if(!shape(value,[],['id','quotes','durationMs','status','phases','reasoningMs']))return false;
 if(Object.hasOwn(value,'id')&&!boundedText(value.id,160,1))return false;
 if(Object.hasOwn(value,'quotes')&&(!Array.isArray(value.quotes)||value.quotes.length>10||!value.quotes.every(validQuote)||new Set(value.quotes.map(item=>item.id)).size!==value.quotes.length||value.quotes.reduce((sum,item)=>sum+item.text.length,0)>12000))return false;
 if(Object.hasOwn(value,'durationMs')&&!milliseconds(value.durationMs)||Object.hasOwn(value,'reasoningMs')&&!milliseconds(value.reasoningMs))return false;
 if(Object.hasOwn(value,'status')&&!['completed','preview','stopped','failed','invalidated'].includes(value.status))return false;
 return !Object.hasOwn(value,'phases')||shape(value.phases,['connecting','processing','tools','compacting'])&&Object.values(value.phases).every(milliseconds);
}

/** Capture a fresh plain snapshot before queueing. There is no pruning or
 * summary substitution: every original message must fit the bounded file. */
function encode(snapshot) {
  exact(snapshot, ['version', 'documents'], 'snapshot');
  if (snapshot.version !== 2) throw invalid('Invalid chat snapshot version');
  const documentKeys = dictionary(snapshot.documents, 'documents', 256), documents = {};
  let knownBytes = 0;
  function charge(value) {
    knownBytes += Buffer.byteLength(JSON.stringify(value), 'utf8');
    if (knownBytes > MAX_BYTES) throw invalid('Chat history exceeds byte size limit');
    return value;
  }
  for (const key of documentKeys) {
    charge(string(key, 1000, 'document key', 1));
    const document = snapshot.documents[key];
    exact(document, ['active', 'chats'], 'document');
    const ids = dictionary(document.chats, 'chat IDs', 256);
    if (!chatId(document.active) || !Object.hasOwn(document.chats, document.active)) throw invalid('Invalid chat active ID');
    const chats = {};
    for (const key of ids) {
      if (!chatId(key)) throw invalid('Invalid chat ID');
      const source = document.chats[key];
      exact(source, ['id', 'title', 'messages', 'summary', 'usage'], 'record');
      if (source.id !== key) throw invalid('Invalid chat record identity');
      const title = charge(string(source.title, 160, 'title', 1));
      // Even an empty valid message needs more than twenty JSON bytes. This
      // lower bound rejects impossible arrays before walking their elements.
      if (!Array.isArray(source.messages) || source.messages.length > MAX_BYTES / 20) throw invalid('Invalid chat messages or byte size limit');
      const messages = [];
      for (const message of source.messages) {
        if(!shape(message,['role','text'],['metadata'])||Object.hasOwn(message,'metadata')&&!validMetadata(message.metadata))throw invalid('Invalid chat message metadata or fields');
        if (!['user', 'assistant'].includes(message.role)) throw invalid('Invalid chat message role');
        messages.push(charge({ role: message.role, text: string(message.text, 40000, 'message text'),...(Object.hasOwn(message,'metadata')?{metadata:structuredClone(message.metadata)}:{}) }));
      }
      let summary = null, usage = null;
      if (source.summary !== null) {
        exact(source.summary, ['text', 'through'], 'summary');
        if (!Number.isInteger(source.summary.through) || source.summary.through < 0 || source.summary.through > messages.length) throw invalid('Invalid chat summary position');
        summary = charge({ text: string(source.summary.text, 16000, 'summary text'), through: source.summary.through });
      }
      if (source.usage !== null) {
        exact(source.usage, ['used', 'limit', 'estimated', 'model', 'provider'], 'usage');
        const { used, limit, estimated, model, provider } = source.usage;
        if (typeof used !== 'number' || !Number.isFinite(used) || used < 0 || typeof limit !== 'number' ||
            !Number.isFinite(limit) || limit < 4096 || limit > 2000000 || typeof estimated !== 'boolean' ||
            typeof model !== 'string' || !['codex', 'http'].includes(provider)) throw invalid('Invalid chat usage');
        usage = charge({ used, limit, estimated, model, provider });
      }
      chats[key] = { id: key, title, messages, summary, usage };
    }
    documents[key] = { active: document.active, chats };
  }
  const bytes = Buffer.from(JSON.stringify({ version: 2, documents }), 'utf8');
  if (bytes.length > MAX_BYTES) throw invalid('Chat history exceeds byte size limit');
  return bytes;
}
function decode(bytes) {
  if (!isUtf8(bytes)) throw invalid('Invalid chat UTF-8 encoding');
  let value;
  try { value = JSON.parse(bytes.toString('utf8')); }
  catch { throw invalid('Invalid chat history JSON'); }
  // Reuse exactly the save schema, returning an independent plain snapshot.
  return JSON.parse(encode(value).toString('utf8'));
}
async function missingOrStat(file) {
  try { return await fs.lstat(file); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
function ordinary(stat) {
  if (stat.isSymbolicLink()) throw invalid('Refusing symbolic link in chat store', 'CHAT_UNSAFE');
  if (!stat.isFile() || stat.nlink !== 1) throw invalid('Chat target must be an ordinary file without other hard links', 'CHAT_UNSAFE');
}
function sameFile(a, b) { return a.ino === b.ino && a.dev === b.dev; }

function createChatStore({ file }) {
  if (typeof file !== 'string' || !file || file.includes('\0') || !path.isAbsolute(file)) throw invalid('Chat file must be an absolute main-process path');
  file = path.resolve(file);
  const parent = path.dirname(file), queueKey = process.platform === 'win32' ? file.toLowerCase() : file;
  async function safeParents() {
    const ancestors = [];
    for (let directory = parent; ; directory = path.dirname(directory)) {
      ancestors.push(directory);
      if (path.dirname(directory) === directory) break;
    }
    for (const directory of ancestors.reverse()) {
      const stat = await fs.lstat(directory);
      if (stat.isSymbolicLink()) throw invalid('Refusing symbolic link chat parent directory', 'CHAT_UNSAFE');
      if (!stat.isDirectory()) throw invalid('Unsafe chat parent directory', 'CHAT_UNSAFE');
    }
  }
  function exclusive(action) {
    const result = (queues.get(queueKey) ?? Promise.resolve()).then(action), tail = result.catch(() => {});
    queues.set(queueKey, tail);
    void tail.then(() => { if (queues.get(queueKey) === tail) queues.delete(queueKey); });
    return result;
  }
  async function readBytes() {
    await safeParents();
    const initial = await missingOrStat(file);
    if (!initial) return null;
    ordinary(initial);
    if (initial.size > MAX_BYTES) throw invalid('Chat history exceeds byte size limit');
    const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    let failure;
    try {
      const opened = await handle.stat(); ordinary(opened);
      if (!sameFile(initial, opened) || opened.size !== initial.size) throw invalid('Chat file changed during read', 'CHAT_CONFLICT');
      const buffer = Buffer.alloc(opened.size + 1);
      let length = 0;
      while (length < buffer.length) {
        const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
        if (!bytesRead) break;
        length += bytesRead;
      }
      await safeParents();
      const current = await fs.lstat(file), final = await handle.stat(); ordinary(current); ordinary(final);
      if (!sameFile(opened, current) || length !== opened.size || final.size !== opened.size ||
          final.mtimeMs !== opened.mtimeMs || final.ctimeMs !== opened.ctimeMs) throw invalid('Chat file changed during read', 'CHAT_CONFLICT');
      return buffer.subarray(0, length);
    } catch (error) { failure = error; throw error; }
    finally { try { await handle.close(); } catch (error) { if (!failure) throw error; } }
  }
  return {
    load() { return exclusive(async () => { const bytes = await readBytes(); return bytes === null ? null : decode(bytes); }); },
    async save(snapshot) {
      const bytes = encode(snapshot);
      return exclusive(async () => {
        const previous = await readBytes();
        if (previous !== null) decode(previous); // Preserve a corrupt/unknown store for explicit recovery.
        const temporary = path.join(parent, `.chats-${randomUUID()}.tmp`);
        let created = false, failure;
        try {
          const handle = await fs.open(temporary, 'wx', 0o600); created = true;
          let writeFailure;
          try { await handle.writeFile(bytes); await handle.sync(); }
          catch (error) { writeFailure = error; throw error; }
          finally { try { await handle.close(); } catch (error) { if (!writeFailure) throw error; } }
          const latest = await readBytes();
          if ((previous === null) !== (latest === null) || previous && !previous.equals(latest)) throw invalid('Chat file changed externally; reload before saving', 'CHAT_CONFLICT');
          await fs.rename(temporary, file); created = false;
          return { ok: true };
        } catch (error) { failure = error; throw error; }
        finally {
          if (created) {
            try { await safeParents(); await fs.unlink(temporary); }
            catch (error) { if (!failure && error.code !== 'ENOENT') throw error; }
          }
        }
      });
    },
  };
}

module.exports = { createChatStore };
