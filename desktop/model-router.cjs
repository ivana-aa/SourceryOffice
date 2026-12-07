const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { createSoAgentHost } = require('./so-agent-host.cjs');
const { createHttpAgent } = require('./http-agent.cjs');

function createModelRouter({ runtimeDir, settingsPath, formatModel, emit = () => {}, sendTool = () => {}, serverTools } = {}) {
  if (typeof runtimeDir !== 'string' || !path.isAbsolute(runtimeDir) || typeof settingsPath !== 'string' || !path.isAbsolute(settingsPath)) throw new Error('模型配置目录无效');
  let provider = 'codex', httpModel = '', closed = false, changes = 0, transition = Promise.resolve();
  const runs = new Map(), replies = new Map();
  try {
    const stat = fs.lstatSync(settingsPath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4096) throw new Error('模型配置文件无效');
    const saved = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    if (saved?.version !== 1 || !['codex', 'http'].includes(saved.provider) || (saved.model !== undefined && (typeof saved.model !== 'string' || saved.model.length > 200 || /[\x00-\x1f\x7f]/.test(saved.model)))) throw new Error('模型配置文件无效');
    provider = saved.provider; httpModel = saved.provider === 'http' ? saved.model || '' : '';
  } catch (failure) { if (failure.code !== 'ENOENT') throw new Error('模型配置无法安全读取'); }
  const observe = route => event => { if (!closed && runs.get(event.runId)?.provider === route) emit(event); };
  const relay = route => request => {
    if (closed || runs.get(request.runId)?.provider !== route) throw new Error('文档工具任务已过期');
    replies.set(request.requestId, { runId: request.runId, provider: route,generation:request.generation??0 });
    sendTool(request);
  };
  const hosts = {
    codex: createSoAgentHost({ runtimeDir, settingsPath: path.join(path.dirname(settingsPath), 'codex-agent.json'), emit: observe('codex'), sendTool: relay('codex'), serverTools }),
    http: createSoAgentHost({ runtimeDir, agentFactory: options => createHttpAgent({ ...options, formatModel }), emit: observe('http'), sendTool: relay('http'), serverTools }),
  };
  const settings = (route=provider) => {
    if(!['codex','http'].includes(route))throw new Error('模型来源无效');
    return route === 'codex' ? { provider:route, model: '', executablePath: '', ...hosts.codex.settings() } : { provider:route, model: httpModel, executablePath: '' };
  };
  function persist(next, model) {
    const temporary = path.join(path.dirname(settingsPath), `.model-provider-${randomUUID()}.tmp`);
    try {
      fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
      try { const stat = fs.lstatSync(settingsPath); if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('invalid'); } catch (failure) { if (failure.code !== 'ENOENT') throw failure; }
      fs.writeFileSync(temporary, JSON.stringify({ version: 1, provider: next, ...(next === 'http' ? { model } : {}) }, null, 2), { flag: 'wx', mode: 0o600 });
      fs.renameSync(temporary, settingsPath);
    } catch { throw new Error('模型配置无法安全保存'); }
    finally { try { fs.rmSync(temporary, { force: true }); } catch { /* No credentials are present. */ } }
  }
  function cancelAll() { for (const host of Object.values(hosts)) host.cancelAll(); replies.clear(); return { ok: true }; }
  async function connect(value = {}) {
    if (closed) throw new Error('智能体宿主已关闭');
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !['provider', 'executablePath', 'model','effort'].includes(key)) || (value.provider !== undefined && !['codex', 'http'].includes(value.provider))) throw new Error('模型连接参数无效');
    if(value.effort!==undefined&&(typeof value.effort!=='string'||value.effort.length>64||/[\x00-\x1f\x7f]/.test(value.effort)))throw new Error('模型连接参数无效');
    for (const key of ['model', 'executablePath']) if (value[key] !== undefined && (typeof value[key] !== 'string' || value[key].length > (key === 'model' ? 160 : 2000) || /[\x00-\x1f\x7f]/.test(value[key]))) throw new Error('模型连接参数无效');
    changes++;
    const operation = transition.then(async () => {
      if (closed) throw new Error('智能体宿主已关闭');
      const next = value.provider || provider;
      cancelAll();
      await Promise.allSettled([...runs.values()].map(run => run.promise));
      if (closed) throw new Error('智能体宿主已关闭');
      const requestedModel = next === 'http' ? value.model || (await formatModel.getSettings()).model : value.model;
      const status = await hosts[next].connect({ ...(requestedModel !== undefined ? { model: requestedModel } : {}), ...(value.effort!==undefined?{effort:value.effort}:{}), ...(next === 'codex' && value.executablePath !== undefined ? { executablePath: value.executablePath } : {}) });
      if (closed) throw new Error('智能体宿主已关闭');
      persist(next, status.selectedModel || '');
      provider = next;
      if (next === 'http') httpModel = status.selectedModel || '';
      return { ...status, provider, configuredExecutablePath: next === 'codex' ? status.configuredExecutablePath : '' };
    });
    transition = operation.catch(() => {});
    try { return await operation; } finally { changes--; }
  }
  async function run(value) {
    if (closed) throw new Error('智能体宿主已关闭');
    if (changes) throw new Error('模型连接正在切换，请稍后重试');
    if (!value || runs.has(value.runId) || [...runs.values()].some(run => run.kind === value.kind)) throw new Error('同类智能体任务正在执行或身份无效');
    const entry = { provider, kind: value.kind, documentId: value.documentId,conversationId:value.conversationId??'main', promise: null };
    runs.set(value.runId, entry);
    try {
      entry.promise = hosts[entry.provider].run(value);
      return await entry.promise;
    } finally {
      if (runs.get(value.runId) === entry) runs.delete(value.runId);
      for (const [id, reply] of replies) if (reply.runId === value.runId) replies.delete(id);
    }
  }
  return {
    settings, connect, run,
    async steer(value){
      if(closed||changes)throw new Error('模型连接已关闭或正在切换');const run=runs.get(value?.runId);
      if(!run||run.kind!=='chat'||value.documentId!==run.documentId||(value.conversationId??'main')!==run.conversationId)throw new Error('补充指令的任务或文档身份已过期');
      const result=await hosts[run.provider].steer(value);for(const[id,reply]of replies)if(reply.runId===value.runId&&reply.generation<result.generation)replies.delete(id);return result;
    },
    cancel(value = {}) { const run = runs.get(value.runId); if (run) hosts[run.provider].cancel(value); for (const [id, reply] of replies) if (reply.runId === value.runId) replies.delete(id); return { ok: true }; },
    cancelAll,
    reset(value = {}) { for (const host of Object.values(hosts)) host.reset(value); for (const [id, reply] of replies) if (runs.get(reply.runId)?.documentId === value.documentId) replies.delete(id); return { ok: true }; },
    replyTool(value) {
      const reply = replies.get(value?.requestId);
      if (!reply || reply.runId !== value.runId || runs.get(value.runId)?.provider !== reply.provider) throw new Error('工具响应已过期或身份无效');
      const result = hosts[reply.provider].replyTool(value); replies.delete(value.requestId); return result;
    },
    close() { closed = true; for (const host of Object.values(hosts)) host.close(); replies.clear(); },
  };
}
module.exports = { createModelRouter };
