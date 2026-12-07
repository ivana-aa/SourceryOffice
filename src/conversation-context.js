import {validChatMessage,validQuotes} from './chat-metadata.js';
const encoder = new TextEncoder();
const OPTIONAL = ['habits', 'memory', 'fieldRegion', 'nearby'];
const TRANSPORT_CHARACTERS = 100000, SUMMARY_CHARACTERS = 90000;
const failure = (message, code = 'CONVERSATION_CONTEXT') => Object.assign(new Error(message), { code });

/** A tokenizer is not available in the renderer. One estimated token per UTF-8
 * byte is intentionally conservative; this is never reported as measured use. */
export function estimateContextTokens(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  if (typeof text !== 'string') throw failure('无法估算无效上下文');
  return encoder.encode(text).length;
}

/** Prepare only model context. Full messages and the caller's summary/context
 * are never mutated. The caller persists a returned summary only while the
 * bound document, chat, revision and request are still current. */
export async function prepareConversationContext({ request, quotes = [], messages = [], summary = null, context = null,
  standard = null, budget = 32768, summarize, isCurrent = () => true }) {
  const current = () => { if (!isCurrent()) throw failure('聊天或文档已切换，旧上下文任务已过期', 'CONVERSATION_STALE'); };
  current();
  if (!Number.isInteger(budget) || budget < 4096 || budget > 2000000) throw failure('上下文容量无效');
  if (typeof request !== 'string' || (!request.trim()&&!quotes.length)||!validQuotes(quotes)) throw failure('当前请求或引用为空或无效');
  if (!Array.isArray(messages) || messages.some(message => !validChatMessage(message))) throw failure('聊天历史内容无效');
  if (summary !== null && (!summary || typeof summary.text !== 'string' || !summary.text.trim() || summary.text.length > 16000 || !Number.isInteger(summary.through) || summary.through < 0 || summary.through > messages.length)) throw failure('已有聊天摘要无效');
  const history = structuredClone(messages), quoted=structuredClone(quotes);
  let prefix = summary ? { text: summary.text, through: summary.through } : null;
  let scoped, selectedStandard;
  try { scoped = structuredClone(context); selectedStandard = structuredClone(standard); }
  catch { throw failure('文档上下文无效'); }
  const reserved = Math.ceil(Math.min(8000, budget * 0.4));
  const inputLimit = Math.floor(Math.min(budget * 0.8, budget - reserved));
  function encode({ through = prefix?.through ?? 0, value = prefix, document = scoped } = {}) {
    return JSON.stringify({ request, history: history.slice(through), ...(quoted.length?{quotes:quoted}:{}), ...(value ? { conversationSummary: value } : {}), context: document, standard: selectedStandard });
  }
  const fits = input => input.length < TRANSPORT_CHARACTERS && estimateContextTokens(input) <= inputLimit;
  function result() {
    current();
    const input = encode();
    if (!fits(input)) return null;
    return { input, summary: prefix ? { ...prefix } : null, used: estimateContextTokens(input) + reserved, limit: budget, estimated: true };
  }
  function withoutOptional(document) {
    if (!document || typeof document !== 'object' || Array.isArray(document)) return document;
    const essential = { ...document };
    for (const key of OPTIONAL) delete essential[key];
    return essential;
  }
  // No history summary can repair an overlarge exact request or live paragraph.
  // Detect that before invoking a model, while retaining every original byte.
  if (!fits(encode({ through: history.length, value: null, document: withoutOptional(scoped) })))
    throw failure('当前请求或必要文档上下文过长，请缩小请求或选区后重试');
  const initial = result(); if (initial) return initial;

  // A failed/canceled run can leave user,user,assistant; a trusted acceptance
  // verification can append assistant,assistant. Keep each contiguous user-led
  // group intact through all its assistant replies. A leading assistant after
  // an existing prefix extends that already summarized group rather than being
  // skipped. An unmatched trailing user is retained as raw history.
  function conversationGroups(from) {
    const groups = [];
    let cursor = from;
    if (cursor > 0 && history[cursor]?.role === 'assistant') {
      const start = cursor;
      while (history[cursor]?.role === 'assistant') cursor++;
      groups.push({ start, end: cursor });
    }
    while (cursor < history.length && history[cursor].role === 'user') {
      const start = cursor++;
      let answered = false;
      while (cursor < history.length) {
        if (history[cursor].role === 'assistant') answered = true;
        else if (answered) break;
        cursor++;
      }
      if (!answered) break;
      groups.push({ start, end: cursor });
    }
    return groups;
  }
  let groups = conversationGroups(prefix?.through ?? 0);
  const summaryFits = payload => JSON.stringify(payload).length < SUMMARY_CHARACTERS && estimateContextTokens(payload) <= inputLimit;
  function nextChunk(end) {
    const start = prefix?.through ?? 0, chunk = [];
    let through = start;
    for (const group of groups) {
      if (group.end <= start) continue;
      if (group.start !== through || group.end > end) break;
      const messages = history.slice(group.start, group.end), candidate = [...chunk, ...messages];
      const payload = { previousSummary: prefix?.text ?? null, messages: candidate };
      if (!summaryFits(payload)) break;
      chunk.push(...messages); through = group.end;
    }
    return chunk.length ? { payload: { previousSummary: prefix?.text ?? null, messages: chunk }, through } : null;
  }
  async function summarizeData(payload) {
    if (typeof summarize !== 'function') throw failure('聊天历史需要自动摘要，但当前模型摘要服务不可用');
    current();
    let response;
    try { response = await summarize(structuredClone(payload)); }
    catch (error) {
      current();
      throw failure('聊天自动摘要失败，完整历史已保留，请重试', 'CONVERSATION_SUMMARY_FAILED');
    }
    current();
    const text = typeof response === 'string' ? response : response?.text;
    if (typeof text !== 'string' || !text.trim() || text.length > 16000) throw failure('模型返回的聊天摘要为空或过长，完整历史已保留');
    return text;
  }
  async function compact(chunk) {
    const text = await summarizeData(chunk.payload); current();
    // through always advances by whole contiguous groups. There is no recursive
    // summarization of the same range or silent dropping of an unmatched turn.
    prefix = { text, through: chunk.through };
  }

  async function foldSummary(text) {
    const whole = { previousSummary: text, messages: [] };
    if (summaryFits(whole)) { const compacted = await summarizeData(whole); current(); return compacted; }
    let offset = 0, accumulated = null;
    const payload = end => ({ previousSummary: JSON.stringify({ previousSummary: accumulated,
      nextSummaryFragment: text.slice(offset, end) }), messages: [] });
    while (offset < text.length) {
      let low = offset + 1, high = text.length, end = offset;
      while (low <= high) {
        const middle = Math.floor((low + high) / 2);
        if (summaryFits(payload(middle))) { end = middle; low = middle + 1; }
        else high = middle - 1;
      }
      // Keep each Unicode code point intact at the fragment boundary.
      if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1] ?? '') && /[\uDC00-\uDFFF]/.test(text[end] ?? '')) end--;
      if (end === offset) throw failure('已有摘要无法在当前容量内继续压缩，完整历史与原摘要已保留');
      accumulated = await summarizeData(payload(end)); current(); offset = end;
    }
    return accumulated;
  }

  // A saved summary may have been produced with a much larger model window.
  // Rebuild its covered prefix from complete original groups whenever possible.
  // Never publish a shorter coverage count; if raw groups cannot be replayed,
  // fold every byte of the advisory summary in bounded JSON-data fragments.
  const oldPrefix = prefix;
  if (oldPrefix && (!fits(encode({ through: history.length, document: withoutOptional(scoped) })) ||
      groups.length > 0 && !nextChunk(history.length))) {
    let rebuilt = false;
    if (oldPrefix.through > 0) {
      prefix = null; groups = conversationGroups(0);
      const coveredEnd = groups.find(group => group.end >= oldPrefix.through)?.end;
      if (coveredEnd !== undefined) {
        while ((prefix?.through ?? 0) < coveredEnd) {
          const chunk = nextChunk(coveredEnd); if (!chunk) break;
          await compact(chunk); current();
        }
        rebuilt = (prefix?.through ?? 0) >= oldPrefix.through;
      }
    }
    if (!rebuilt) {
      const text = await foldSummary(oldPrefix.text); current();
      prefix = { text, through: oldPrefix.through }; groups = conversationGroups(prefix.through);
    }
    const prepared = result(); if (prepared) return prepared;
  }

  // Prefer retaining the latest complete group, including every verification
  // reply. Earlier groups fold into bounded chunks with untrusted summary data.
  const latestGroup = groups.at(-1)?.start ?? (prefix?.through ?? 0);
  while ((prefix?.through ?? 0) < latestGroup) {
    const chunk = nextChunk(latestGroup);
    if (!chunk) break;
    await compact(chunk); current();
    const prepared = result(); if (prepared) return prepared;
  }

  // These fields can be read again through SO tools. The current paragraph,
  // selection, request and selected standards are never shortened or replaced.
  if (scoped && typeof scoped === 'object' && !Array.isArray(scoped)) {
    for (const key of OPTIONAL) {
      if (!Object.hasOwn(scoped, key)) continue;
      while (Array.isArray(scoped[key]) && scoped[key].length > 1) {
        scoped[key] = scoped[key].slice(0, Math.floor(scoped[key].length / 2));
        const prepared = result(); if (prepared) return prepared;
      }
      delete scoped[key];
      const prepared = result(); if (prepared) return prepared;
    }
  }

  // A long latest group may itself be summarized if preserving it would exclude
  // the current request. Never send an over-budget group to the model or skip it.
  while ((prefix?.through ?? 0) < history.length) {
    const chunk = nextChunk(history.length);
    if (!chunk) throw failure('剩余聊天轮次不完整或单轮过长，无法安全自动摘要；完整历史已保留');
    await compact(chunk); current();
    const prepared = result(); if (prepared) return prepared;
  }
  throw failure('聊天摘要与必要上下文仍然过长，完整历史已保留，请缩小当前请求或选区');
}
