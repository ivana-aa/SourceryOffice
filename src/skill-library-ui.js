const LABELS = {
  'zh-CN': { title: '技能库', codex: 'Codex 技能', sourcery: 'Sourcery 技能', query: '搜索技能', search: '搜索', refresh: '刷新', more: '加载更多', new: '新建技能', import: '导入技能', name: '名称', description: '描述', directory: '来源目录', content: 'SKILL.md', enabled: '启用', save: '保存', remove: '删除', resources: '资源', preview: '资源内容', empty: '未找到技能', on: '已启用', off: '已停用', readonly: '只读', loading: '正在加载…', saving: '正在保存…', importing: '正在导入…', deleting: '正在删除…', saved: '已保存', deleted: '已删除', imported: '已导入', unavailable: '技能库需要桌面版', invalid: '技能数据无效', required: '请填写名称和技能内容' },
  'en-US': { title: 'Skill library', codex: 'Codex skills', sourcery: 'Sourcery skills', query: 'Search skills', search: 'Search', refresh: 'Refresh', more: 'Load more', new: 'New skill', import: 'Import skill', name: 'Name', description: 'Description', directory: 'Source directory', content: 'SKILL.md', enabled: 'Enabled', save: 'Save', remove: 'Delete', resources: 'Resources', preview: 'Resource content', empty: 'No skills found', on: 'Enabled', off: 'Disabled', readonly: 'Read-only', loading: 'Loading…', saving: 'Saving…', importing: 'Importing…', deleting: 'Deleting…', saved: 'Saved', deleted: 'Deleted', imported: 'Imported', unavailable: 'The skill library requires the desktop app', invalid: 'Invalid skill data', required: 'Enter a name and skill content' },
};

/** Local settings only. No model request or arbitrary path API is exposed here. */
export function attachSkillLibraryUi({ document, container, host, notify = () => {} }) {
  if (!document || !container) throw new Error('A skill library container is required');
  let locale = 'zh-CN', source = 'codex', query = '', nextCursor = null, items = [];
  let selected = null, loadingEditor = false, editorReady = false, destroyed = false, mutationPending = false;
  let viewEpoch = 0, listEpoch = 0, editorEpoch = 0, resourceEpoch = 0, revision = 0;
  const t = key => LABELS[locale][key] ?? key;
  container.classList.add('skill-library');
  container.innerHTML = `<h3 data-skill-label="title"></h3>
    <div class="skills-sources" role="group" aria-label="技能来源">
      <button id="skills-source-codex" type="button" data-skill-label="codex" aria-pressed="true"></button>
      <button id="skills-source-sourcery" type="button" data-skill-label="sourcery" aria-pressed="false"></button>
    </div>
    <form id="skills-search-form" class="skills-search"><label class="skills-sr-only" for="skills-query" data-skill-label="query"></label><input id="skills-query" type="search" maxlength="200"><button id="skills-search" type="submit" data-skill-label="search"></button><button id="skills-refresh" type="button" data-skill-label="refresh"></button></form>
    <div class="skills-actions"><button id="skills-new" type="button" data-skill-label="new" hidden></button><button id="skills-import" type="button" data-skill-label="import" hidden></button></div>
    <div id="skills-list" role="list"></div><button id="skills-more" type="button" data-skill-label="more" hidden></button>
    <form id="skills-form" hidden>
      <label for="skills-name" data-skill-label="name"></label><input id="skills-name" maxlength="160" required>
      <label for="skills-description" data-skill-label="description"></label><textarea id="skills-description" rows="2" maxlength="2000"></textarea>
      <label for="skills-directory" data-skill-label="directory"></label><input id="skills-directory" readonly>
      <label for="skills-content" data-skill-label="content"></label><textarea id="skills-content" rows="12" maxlength="262144" spellcheck="false" required></textarea>
      <label class="skills-enabled"><input id="skills-enabled" type="checkbox" checked><span data-skill-label="enabled"></span></label>
      <div class="skills-actions"><button id="skills-save" type="submit" class="primary" data-skill-label="save"></button><button id="skills-remove" type="button" data-skill-label="remove"></button></div>
      <div id="skills-resource-section" hidden><label for="skills-resources" data-skill-label="resources"></label><select id="skills-resources"></select><label id="skills-resource-label" for="skills-resource-preview" data-skill-label="preview" hidden></label><textarea id="skills-resource-preview" rows="8" readonly spellcheck="false" hidden></textarea></div>
    </form><p id="skills-status" role="status" aria-live="polite" hidden></p>`;
  const $ = id => container.querySelector(`#${id}`);
  function status(value = '', failure = false) {
    if (destroyed) return;
    $('skills-status').textContent = value;
    $('skills-status').hidden = !value;
    $('skills-status').classList.toggle('skills-error', failure);
  }
  function fail(cause) {
    const message = String(cause?.message ?? cause).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '').slice(0, 2000);
    status(message, true); notify(message);
  }
  function call(method, ...args) {
    if (typeof host?.[method] !== 'function') throw new Error(t('unavailable'));
    return host[method](...args);
  }
  const currentView = token => !destroyed && token === viewEpoch;
  const currentEditor = token => !destroyed && token === editorEpoch;
  function editable() { return source === 'sourcery' && (!selected || (selected.source === 'sourcery' && !selected.readOnly)); }
  function controls() {
    if (destroyed) return;
    const allowed = editable();
    for (const id of ['skills-name', 'skills-description', 'skills-content']) { $(id).readOnly = !allowed || !editorReady; }
    $('skills-enabled').disabled = !allowed || !editorReady;
    $('skills-save').hidden = !allowed;
    $('skills-save').disabled = mutationPending || !editorReady;
    $('skills-remove').hidden = !allowed;
    $('skills-remove').disabled = mutationPending || loadingEditor || !selected;
    for (const id of ['skills-new', 'skills-import']) { $(id).hidden = source !== 'sourcery'; $(id).disabled = mutationPending; }
  }
  function resetEditor(show = false) {
    editorEpoch++; resourceEpoch++; revision = 0; selected = null; loadingEditor = false; editorReady = show;
    $('skills-form').hidden = !show;
    for (const id of ['skills-name', 'skills-description', 'skills-content', 'skills-directory', 'skills-resource-preview']) $(id).value = '';
    $('skills-enabled').checked = true;
    $('skills-resources').replaceChildren();
    $('skills-resource-section').hidden = true;
    $('skills-resource-preview').hidden = true;
    $('skills-resource-label').hidden = true;
    controls(); renderList();
  }
  function renderList() {
    if (destroyed) return;
    const list = $('skills-list');
    list.replaceChildren(...items.map(item => {
      const button = document.createElement('button');
      button.type = 'button'; button.dataset.skillId = item.id;
      button.setAttribute('aria-pressed', String(selected?.id === item.id));
      button.title = item.description ?? '';
      const title = document.createElement('strong'); title.textContent = item.name;
      const badge = document.createElement('span'); badge.className = 'skills-badge';
      badge.textContent = item.readOnly ? t('readonly') : t(item.enabled ? 'on' : 'off');
      button.append(title, badge);
      if (item.description) { const description = document.createElement('span'); description.className = 'skills-list-description'; description.textContent = item.description; button.append(description); }
      button.onclick = () => selectSkill(item);
      const row = document.createElement('div'); row.setAttribute('role', 'listitem'); row.append(button); return row;
    }));
    if (!items.length) { const empty = document.createElement('p'); empty.className = 'skills-empty'; empty.textContent = t('empty'); list.append(empty); }
    $('skills-more').hidden = !nextCursor;
  }
  async function loadList(append = false) {
    if (destroyed) return;
    const token = ++listEpoch, view = viewEpoch, cursor = append ? nextCursor : null;
    if (append && !cursor) return;
    $('skills-list').setAttribute('aria-busy', 'true'); $('skills-more').disabled = true;
    status(t('loading'));
    try {
      const result = await call('listSkills', { source, query, limit: 100, ...(cursor ? { cursor } : {}) });
      if (!currentView(view) || token !== listEpoch) return;
      if (!Array.isArray(result?.items)) throw new Error(t('invalid'));
      const incoming = result.items.filter(item => item && typeof item.id === 'string' && typeof item.name === 'string' && item.source === source).slice(0, 100);
      items = [...new Map([...(append ? items : []), ...incoming].map(item => [item.id, item])).values()].slice(0, 2000);
      nextCursor = items.length < 2000 && typeof result.nextCursor === 'string' ? result.nextCursor : null;
      renderList(); status(''); return true;
    } catch (cause) { if (currentView(view) && token === listEpoch) fail(cause); return false; }
    finally { if (currentView(view) && token === listEpoch) { $('skills-list').setAttribute('aria-busy', 'false'); $('skills-more').disabled = false; } }
  }
  async function selectSkill(item) {
    if (destroyed || item.source !== source) return;
    resetEditor(true); selected = { ...item }; loadingEditor = true; editorReady = false;
    const token = editorEpoch;
    $('skills-name').value = item.name;
    $('skills-description').value = item.description ?? '';
    $('skills-directory').value = item.directory ?? '';
    $('skills-enabled').checked = Boolean(item.enabled);
    controls(); renderList(); status(t('loading'));
    try {
      const result = await call('readSkill', { id: item.id });
      if (!currentEditor(token)) return;
      if (result?.id !== item.id || typeof result.text !== 'string') throw new Error(t('invalid'));
      $('skills-content').value = result.text;
      const resources = Array.isArray(result.resources) ? result.resources.slice(0, 256) : ['SKILL.md'];
      $('skills-resources').replaceChildren(...resources.filter(resource => typeof resource === 'string').map(resource => { const option = document.createElement('option'); option.value = resource; option.textContent = resource; return option; }));
      $('skills-resources').value = 'SKILL.md';
      $('skills-resource-section').hidden = !resources.length;
      editorReady = true;
      status('');
    } catch (cause) { if (currentEditor(token)) fail(cause); }
    finally { if (currentEditor(token)) { loadingEditor = false; controls(); } }
  }
  async function resourceChanged() {
    const resource = $('skills-resources').value, item = selected, token = editorEpoch, resourceToken = ++resourceEpoch;
    $('skills-resource-preview').value = '';
    const preview = resource !== 'SKILL.md';
    $('skills-resource-preview').hidden = !preview; $('skills-resource-label').hidden = !preview; status('');
    if (!preview || !item) return;
    status(t('loading'));
    try {
      const result = await call('readSkill', { id: item.id, resource });
      if (!currentEditor(token) || resourceToken !== resourceEpoch) return;
      if (result?.id !== item.id || result.resource !== resource || typeof result.text !== 'string') throw new Error(t('invalid'));
      $('skills-resource-preview').value = result.text; status('');
    } catch (cause) { if (currentEditor(token) && resourceToken === resourceEpoch) fail(cause); }
  }
  async function switchSource(value) {
    if (destroyed) return;
    source = value; viewEpoch++; listEpoch++; items = []; nextCursor = null;
    $('skills-source-codex').setAttribute('aria-pressed', String(source === 'codex'));
    $('skills-source-sourcery').setAttribute('aria-pressed', String(source === 'sourcery'));
    resetEditor(); status(''); return loadList();
  }
  async function mutate(kind, operation) {
    if (destroyed || mutationPending || source !== 'sourcery') return;
    const view = viewEpoch, editor = editorEpoch, originalRevision = revision;
    mutationPending = true; controls(); status(t(kind));
    try {
      const result = await operation();
      if (!currentView(view) || result?.canceled) { if (currentView(view)) status(''); return; }
      const refreshed = await loadList();
      if (!currentView(view) || !refreshed) return;
      if (currentEditor(editor) && originalRevision === revision) {
        if (kind === 'deleting') resetEditor();
        else if (result?.id) await selectSkill(result);
        status(t(kind === 'saving' ? 'saved' : kind === 'deleting' ? 'deleted' : 'imported'));
      }
    } catch (cause) { if (currentView(view) && currentEditor(editor)) fail(cause); }
    finally { mutationPending = false; controls(); }
  }
  $('skills-source-codex').onclick = () => switchSource('codex');
  $('skills-source-sourcery').onclick = () => switchSource('sourcery');
  $('skills-refresh').onclick = () => loadList();
  $('skills-more').onclick = () => loadList(true);
  $('skills-search-form').onsubmit = event => { event.preventDefault(); query = $('skills-query').value.slice(0, 200); viewEpoch++; items = []; nextCursor = null; resetEditor(); return loadList(); };
  $('skills-new').onclick = () => { if (source !== 'sourcery' || mutationPending || destroyed) return; resetEditor(true); status(''); $('skills-name').focus(); };
  $('skills-import').onclick = () => mutate('importing', () => call('importSkill'));
  $('skills-remove').onclick = () => { if (!editable() || !selected || loadingEditor) return; const id = selected.id; return mutate('deleting', () => call('removeSkill', { id })); };
  $('skills-form').onsubmit = event => {
    event.preventDefault(); if (!editable() || !editorReady || $('skills-form').hidden) return;
    const name = $('skills-name').value, content = $('skills-content').value;
    if (!name.trim() || !content.trim()) { status(t('required'), true); return; }
    const value = { ...(selected ? { id: selected.id } : {}), name, description: $('skills-description').value, content, enabled: $('skills-enabled').checked };
    return mutate('saving', () => call('saveSkill', value));
  };
  for (const id of ['skills-name', 'skills-description', 'skills-content', 'skills-enabled']) { $(id).oninput = () => { revision++; }; }
  $('skills-resources').onchange = resourceChanged;
  function setLocale(value) {
    if (destroyed) return;
    locale = value === 'en-US' ? 'en-US' : 'zh-CN';
    for (const element of container.querySelectorAll('[data-skill-label]')) element.textContent = t(element.dataset.skillLabel);
    container.querySelector('.skills-sources').setAttribute('aria-label', locale === 'en-US' ? 'Skill source' : '技能来源');
    $('skills-query').placeholder = t('query'); renderList();
  }
  setLocale(locale); controls();
  return {
    refresh: () => loadList(), setLocale,
    destroy() { if (destroyed) return; destroyed = true; viewEpoch++; listEpoch++; editorEpoch++; resourceEpoch++; container.replaceChildren(); container.classList.remove('skill-library'); },
  };
}
