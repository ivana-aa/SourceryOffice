import {
  STYLE_ROLE_ORDER,
  STYLE_ROLE_LABELS,
  ALIGNMENT_LABELS,
  CJK_FONT_DISPLAY_NAMES,
  createFormatLibraryStore,
  parseAiFormatResponse,
  summarizeStyleSpec,
  validateFormatTemplate,
} from './format-library.js';
import {
  applyFormatTemplateToDocument,
  extractDocumentStyleSummary,
} from './format-library-apply.js';
import { formatChineseFontSize } from './typography-ui.js';

export const REPLACED_TOOLBAR_ITEMS = Object.freeze([
  'linkedStyles',
  'copyFormat',
  'clearFormatting',
]);

function stripRemoteError(error) {
  return String(error?.message ?? error ?? '操作失败')
    .replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
}

const LIBRARY_ICON = `<svg class="so-fl-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5.5A1.5 1.5 0 0 1 5.5 4h13A1.5 1.5 0 0 1 20 5.5v13a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5Z"/><path d="M8 9h8M8 13h8M8 17h5"/></svg>`;
const CARET_ICON = `<svg class="so-fl-caret" viewBox="0 0 10 6" aria-hidden="true"><path d="M1 1l4 4 4-4z"/></svg>`;

export function attachFormatLibraryUi({
  document = globalThis.document,
  toolbar = document.getElementById('toolbar-area'),
  getEditor,
  getToolbar,
  host = null,
  storage = document.defaultView?.localStorage ?? null,
  isBusy = () => false,
  notify = () => {},
  record = () => {},
  locale = 'zh-CN',
} = {}) {
  if (!toolbar?.ownerDocument) throw new Error('格式库界面需要工具栏容器');
  const win = document.defaultView;
  const root = document.documentElement;
  root.dataset.soFormatLibrary = '';

  let currentLocale = locale;
  let destroyed = false;
  let editor = null;
  let nativeToolbar = null;
  let restoreToolbar = null;
  let expandedTemplateId = null;
  let popoverOpen = false;
  let requestEpoch = 0;
  let generating = false;
  let dialogView = 'choose'; // 'choose' | 'instruction' | 'preview'
  let pendingPreview = null; // { template, fallbacks, mode }
  let dialogError = '';
  let instructionDraft = '';

  const store = createFormatLibraryStore({
    storage,
    host,
    onChange: () => {
      if (!destroyed && popoverOpen) renderPopoverList();
    },
  });

  // Trigger button slot
  const slot = document.createElement('div');
  slot.id = 'so-format-library-slot';
  slot.dataset.officeUi = '';
  const trigger = document.createElement('button');
  trigger.id = 'so-format-library-trigger';
  trigger.type = 'button';
  trigger.dataset.item = 'btn-formatLibrary';
  trigger.setAttribute('aria-haspopup', 'dialog');
  trigger.setAttribute('aria-expanded', 'false');
  trigger.setAttribute('aria-controls', 'so-format-library-popover');
  slot.append(trigger);

  function renderTriggerLabel() {
    const label = currentLocale === 'en-US' ? 'Format Library' : '格式库';
    trigger.innerHTML = `${LIBRARY_ICON}<span class="so-fl-trigger-label">${label}</span>${CARET_ICON}`;
    trigger.title = label;
    trigger.setAttribute('aria-label', label);
  }
  renderTriggerLabel();

  // Floating popover
  const popover = document.createElement('section');
  popover.id = 'so-format-library-popover';
  popover.dataset.officeUi = '';
  popover.setAttribute('role', 'dialog');
  popover.setAttribute('aria-label', '格式库');
  popover.hidden = true;
  popover.innerHTML = `
    <div class="so-fl-header">
      <div class="so-fl-header-title">
        <strong>格式库</strong>
        <span>自定义格式优先显示，一键应用全篇或单段</span>
      </div>
      <button id="so-format-library-create-btn" type="button" class="so-fl-create-btn">+ 创建格式</button>
    </div>
    <div id="so-format-library-list" class="so-fl-list" role="list"></div>
    <div id="so-format-library-popover-status" class="so-fl-popover-status" role="status" hidden></div>
  `;
  document.body.append(popover);

  // Modal dialog for creation flows & preview confirmation
  const dialog = document.createElement('dialog');
  dialog.id = 'so-format-library-dialog';
  dialog.dataset.officeUi = '';
  dialog.setAttribute('aria-labelledby', 'so-fl-dialog-title');
  document.body.append(dialog);

  const popoverList = popover.querySelector('#so-format-library-list');
  const popoverStatus = popover.querySelector('#so-format-library-popover-status');
  const createBtn = popover.querySelector('#so-format-library-create-btn');

  function setPopoverStatus(text = '', isError = false) {
    popoverStatus.textContent = text;
    popoverStatus.classList.toggle('is-error', isError);
    popoverStatus.hidden = !text;
  }

  function pruneOverflowItems(native) {
    if (!native) return;
    if (Array.isArray(native.overflowItems)) {
      const filtered = native.overflowItems.filter(item => !REPLACED_TOOLBAR_ITEMS.includes(item?.name?.value));
      if (filtered.length !== native.overflowItems.length) {
        native.overflowItems = filtered;
      }
    }
    if (Array.isArray(native.toolbarItems)) {
      const filtered = native.toolbarItems.filter(item => !REPLACED_TOOLBAR_ITEMS.includes(item?.name?.value));
      if (filtered.length !== native.toolbarItems.length) {
        native.toolbarItems = filtered;
      }
    }
  }

  function mountTriggerInToolbar() {
    if (destroyed) return;
    const activeToolbarHost = [...toolbar.children].find(
      el => el.id?.startsWith('toolbar-') && !el.hidden && el.style.visibility !== 'hidden',
    ) ?? [...toolbar.children].find(el => el.id?.startsWith('toolbar-') && !el.hidden);

    // Try placing directly inside the active SuperDoc toolbar right after lineHeight
    const lineHeightItem = activeToolbarHost?.querySelector('[data-item="btn-lineHeight"]');
    const lineHeightCtn = lineHeightItem?.closest('.sd-toolbar-item-ctn') ?? lineHeightItem?.parentElement;
    if (lineHeightCtn?.parentElement) {
      let anchor = lineHeightCtn;
      const next = anchor.nextElementSibling;
      if (next && (next.classList?.contains('sd-toolbar-separator') || next.classList?.contains('toolbar-divider') || next.querySelector?.('.sd-toolbar-separator, .toolbar-divider'))) {
        anchor = next;
      }
      if (slot.parentElement !== anchor.parentElement || anchor.nextElementSibling !== slot) {
        anchor.after(slot);
      }
      // Hide consecutive or trailing orphaned separators after our Format Library button
      const isSeparatorNode = node => Boolean(
        node && (
          node.classList?.contains('sd-toolbar-separator')
          || node.classList?.contains('toolbar-divider')
          || node.classList?.contains('toolbar-separator')
          || node.dataset?.item === 'separator'
          || (node.classList?.contains('sd-toolbar-item-ctn') && !node.querySelector('button, input, select, [role="button"]'))
          || node.querySelector?.('.toolbar-divider, .sd-toolbar-separator, .toolbar-separator, .vertical-divider')
        ),
      );
      let cursor = slot.nextElementSibling;
      const trailingSeps = [];
      while (cursor && isSeparatorNode(cursor)) {
        trailingSeps.push(cursor);
        cursor = cursor.nextElementSibling;
      }
      const hasVisibleAfter = Boolean(cursor && !cursor.hidden && cursor.style?.display !== 'none');
      trailingSeps.forEach((sep, index) => {
        sep.style.display = hasVisibleAfter && index === 0 ? '' : 'none';
      });
      return;
    }

    // Fallback: place cleanly inside #toolbar-area before #so-interface-theme-slot
    const themeSlot = toolbar.querySelector('#so-interface-theme-slot');
    if (themeSlot) {
      if (slot.parentElement !== toolbar || slot.nextElementSibling !== themeSlot) {
        toolbar.insertBefore(slot, themeSlot);
      }
    } else if (slot.parentElement !== toolbar) {
      toolbar.append(slot);
    }
  }

  function positionPopover() {
    if (!popoverOpen) return;
    const rect = trigger.getBoundingClientRect();
    const width = Math.min(440, win.innerWidth - 24);
    const left = Math.max(12, Math.min(rect.left, win.innerWidth - width - 12));
    const top = Math.max(12, Math.min(rect.bottom + 6, win.innerHeight - 160));
    popover.style.left = `${Math.round(left)}px`;
    popover.style.top = `${Math.round(top)}px`;
  }

  function openPopover() {
    if (destroyed) return;
    popoverOpen = true;
    popover.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    setPopoverStatus('');
    renderPopoverList();
    positionPopover();
  }

  function closePopover() {
    popoverOpen = false;
    popover.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
  }

  function openModal() {
    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
  }

  function closeModal() {
    requestEpoch++;
    generating = false;
    pendingPreview = null;
    dialogError = '';
    if (typeof dialog.close === 'function') {
      if (dialog.open) dialog.close();
    } else {
      dialog.removeAttribute('open');
    }
  }

  function handleApplyTemplate(template, options = {}) {
    try {
      if (isBusy()) throw new Error('请等待当前文档操作完成');
      const currentEditor = getEditor?.();
      if (!currentEditor) throw new Error('文档尚未准备好');
      const receipt = applyFormatTemplateToDocument(currentEditor, template, options);
      const msg = receipt.changed
        ? `已应用格式“${template.name}”（共处理 ${receipt.paragraphsTargeted} 个段落，可撤销）`
        : `当前文档已符合格式“${template.name}”`;
      setPopoverStatus(msg, false);
      notify(msg);
      record(msg);
      return receipt;
    } catch (error) {
      const message = stripRemoteError(error);
      setPopoverStatus(message, true);
      notify(message, true);
      return null;
    }
  }

  async function handleDeleteTemplate(template) {
    try {
      await store.remove(template.id);
      if (expandedTemplateId === template.id) expandedTemplateId = null;
      const msg = `已删除自定义格式“${template.name}”`;
      setPopoverStatus(msg, false);
      notify(msg);
      renderPopoverList();
    } catch (error) {
      const message = stripRemoteError(error);
      setPopoverStatus(message, true);
      notify(message, true);
    }
  }

  function renderPopoverList() {
    const all = store.list();
    const customItems = all.filter(item => !item.builtin);
    const builtinItems = all.filter(item => item.builtin);
    const fragment = document.createDocumentFragment();

    const appendSection = (heading, items) => {
      if (!items.length) return;
      const label = document.createElement('div');
      label.className = 'so-fl-section-label';
      label.textContent = heading;
      fragment.append(label);

      for (const item of items) {
        const card = document.createElement('article');
        card.className = 'so-fl-card';
        card.setAttribute('role', 'listitem');
        card.dataset.templateId = item.id;
        card.dataset.templateKind = item.builtin ? 'builtin' : 'custom';

        const top = document.createElement('div');
        top.className = 'so-fl-card-top';
        const nameEl = document.createElement('span');
        nameEl.className = 'so-fl-card-name';
        nameEl.textContent = item.name;
        const badge = document.createElement('span');
        badge.className = `so-fl-badge ${item.builtin ? 'so-fl-badge--builtin' : 'so-fl-badge--custom'}`;
        badge.textContent = item.builtin ? '内置' : '自定义';
        top.append(nameEl, badge);
        card.append(top);

        if (item.description) {
          const desc = document.createElement('p');
          desc.className = 'so-fl-card-desc';
          desc.textContent = item.description;
          card.append(desc);
        }

        const meta = document.createElement('div');
        meta.className = 'so-fl-card-meta';
        meta.textContent = `正文：${summarizeStyleSpec(item.styles.body)}`;
        card.append(meta);

        const actions = document.createElement('div');
        actions.className = 'so-fl-card-actions';

        const applyAllBtn = document.createElement('button');
        applyAllBtn.type = 'button';
        applyAllBtn.className = 'primary';
        applyAllBtn.dataset.action = 'apply-document';
        applyAllBtn.textContent = '应用到全文';
        applyAllBtn.onclick = () => handleApplyTemplate(item, { scope: 'document' });
        actions.append(applyAllBtn);

        const detailBtn = document.createElement('button');
        detailBtn.type = 'button';
        detailBtn.dataset.action = 'toggle-details';
        detailBtn.textContent = expandedTemplateId === item.id ? '收起参数' : '查看参数';
        detailBtn.onclick = () => {
          expandedTemplateId = expandedTemplateId === item.id ? null : item.id;
          renderPopoverList();
        };
        actions.append(detailBtn);

        if (!item.builtin) {
          const deleteBtn = document.createElement('button');
          deleteBtn.type = 'button';
          deleteBtn.className = 'so-fl-delete-btn';
          deleteBtn.dataset.action = 'delete-template';
          deleteBtn.textContent = '删除';
          deleteBtn.onclick = () => { void handleDeleteTemplate(item); };
          actions.append(deleteBtn);
        }

        card.append(actions);

        if (expandedTemplateId === item.id) {
          const detailBox = document.createElement('div');
          detailBox.className = 'so-fl-detail-box';
          for (const role of STYLE_ROLE_ORDER) {
            const spec = item.styles[role];
            if (!spec) continue;
            const row = document.createElement('div');
            row.className = 'so-fl-detail-row';
            const roleStrong = document.createElement('strong');
            roleStrong.textContent = STYLE_ROLE_LABELS[role];
            const specSpan = document.createElement('span');
            specSpan.textContent = summarizeStyleSpec(spec);
            const applyOneBtn = document.createElement('button');
            applyOneBtn.type = 'button';
            applyOneBtn.dataset.action = `apply-role-${role}`;
            applyOneBtn.textContent = '用于当前段';
            applyOneBtn.onclick = () => handleApplyTemplate(item, { scope: 'selection', roleOverride: role });
            row.append(roleStrong, specSpan, applyOneBtn);
            detailBox.append(row);
          }
          if (item.source) {
            const srcNote = document.createElement('p');
            srcNote.className = 'so-fl-source-note';
            srcNote.textContent = `来源：${item.source}`;
            detailBox.append(srcNote);
          }
          if (item.fontFallbackNote) {
            const fbNote = document.createElement('p');
            fbNote.className = 'so-fl-source-note';
            fbNote.textContent = `字体回退：${item.fontFallbackNote}`;
            detailBox.append(fbNote);
          }
          card.append(detailBox);
        }

        fragment.append(card);
      }
    };

    appendSection(`自定义格式（${customItems.length}）`, customItems);
    appendSection(`内置中文格式（${builtinItems.length}）`, builtinItems);
    popoverList.replaceChildren(fragment);
  }

  async function runGenerate(mode) {
    if (generating) return;
    dialogError = '';
    const token = ++requestEpoch;

    let request;
    try {
      if (mode === 'document') {
        const currentEditor = getEditor?.();
        const documentSummary = extractDocumentStyleSummary(currentEditor);
        request = { mode: 'document', documentSummary };
      } else {
        const text = instructionDraft.trim();
        if (!text) {
          throw new Error('请先粘贴或输入格式要求指令');
        }
        if (text.length > 6000) {
          throw new Error('格式指令不能超过 6000 字');
        }
        request = { mode: 'instruction', instruction: text };
      }
    } catch (error) {
      dialogError = stripRemoteError(error);
      renderDialog();
      return;
    }

    if (typeof host?.generateFormatTemplate !== 'function') {
      dialogError = '当前环境未连接 AI 格式生成服务，请在桌面版配置模型后重试';
      renderDialog();
      return;
    }

    generating = true;
    renderDialog();
    try {
      const response = await host.generateFormatTemplate(request);
      if (destroyed || token !== requestEpoch) return;
      const { template, fallbacks } = parseAiFormatResponse(response?.rawText);
      template.source = mode === 'document' ? '从本文档 AI 总结' : '粘贴文本指令创建';
      pendingPreview = { template, fallbacks, mode };
      dialogView = 'preview';
      dialogError = '';
    } catch (error) {
      if (destroyed || token !== requestEpoch) return;
      dialogError = stripRemoteError(error);
    } finally {
      if (!destroyed && token === requestEpoch) {
        generating = false;
        renderDialog();
      }
    }
  }

  async function confirmPreview({ applyAfterSave = false } = {}) {
    if (!pendingPreview) return;
    dialogError = '';
    const nameInput = dialog.querySelector('#so-fl-preview-name');
    const descInput = dialog.querySelector('#so-fl-preview-desc');
    try {
      const candidate = {
        ...pendingPreview.template,
        name: nameInput ? nameInput.value : pendingPreview.template.name,
        description: descInput ? descInput.value : pendingPreview.template.description,
      };
      const { template } = validateFormatTemplate(candidate);
      const saved = await store.save(template);
      if (applyAfterSave) {
        const currentEditor = getEditor?.();
        if (!currentEditor) throw new Error('格式已保存，但当前文档尚未准备好，未应用到原文');
        const receipt = applyFormatTemplateToDocument(currentEditor, saved, { scope: 'document' });
        const msg = `已保存自定义格式“${saved.name}”并应用到当前文档（共 ${receipt.paragraphsTargeted} 段，可撤销）`;
        notify(msg);
        record(msg);
      } else {
        const msg = `已保存自定义格式“${saved.name}”到格式库（原文未改动）`;
        notify(msg);
        record(msg);
      }
      closeModal();
      openPopover();
      setPopoverStatus(
        applyAfterSave
          ? `已保存“${saved.name}”并应用到当前文档`
          : `已保存“${saved.name}”到格式库（排在内置格式之前）`,
        false,
      );
    } catch (error) {
      dialogError = stripRemoteError(error);
      renderDialog();
    }
  }

  function renderDialog() {
    const shell = document.createElement('div');
    shell.className = 'so-fl-dialog-shell';

    const header = document.createElement('div');
    header.className = 'so-fl-dialog-header';
    const titleEl = document.createElement('h2');
    titleEl.id = 'so-fl-dialog-title';
    titleEl.textContent = dialogView === 'preview'
      ? '预览并确认自定义格式'
      : dialogView === 'instruction'
        ? '粘贴文本指令创建格式'
        : '创建自定义格式';
    const closeBtn = document.createElement('button');
    closeBtn.id = 'so-fl-dialog-close';
    closeBtn.type = 'button';
    closeBtn.textContent = '关闭';
    closeBtn.onclick = closeModal;
    header.append(titleEl, closeBtn);
    shell.append(header);

    const body = document.createElement('div');
    body.className = 'so-fl-dialog-body';

    if (dialogError) {
      const errBanner = document.createElement('div');
      errBanner.id = 'so-format-library-error';
      errBanner.className = 'so-fl-banner so-fl-banner--error';
      errBanner.setAttribute('role', 'alert');
      errBanner.textContent = dialogError;
      body.append(errBanner);
    }

    if (dialogView === 'choose') {
      const hint = document.createElement('div');
      hint.className = 'so-fl-banner so-fl-banner--info';
      hint.textContent = '选择创建方式后，AI 将生成结构化格式并进入预览确认；在你明确确认前，绝不会修改当前文档。';
      body.append(hint);

      const grid = document.createElement('div');
      grid.className = 'so-fl-path-grid';

      const docCard = document.createElement('button');
      docCard.id = 'so-fl-path-document';
      docCard.type = 'button';
      docCard.className = 'so-fl-path-card';
      docCard.dataset.createPath = 'document';
      docCard.disabled = generating;
      docCard.innerHTML = `<strong>${generating ? '正在总结当前文档格式…' : '从本文档 AI 总结格式'}</strong><span>提取当前文档的正文与标题排版特征，总结为可复用的结构化格式模板。</span>`;
      docCard.onclick = () => { void runGenerate('document'); };

      const instCard = document.createElement('button');
      instCard.id = 'so-fl-path-instruction';
      instCard.type = 'button';
      instCard.className = 'so-fl-path-card';
      instCard.dataset.createPath = 'instruction';
      instCard.disabled = generating;
      instCard.innerHTML = '<strong>粘贴文本指令创建格式</strong><span>粘贴或输入中文排版规范说明，由 AI 解析并校验为结构化格式模板。</span>';
      instCard.onclick = () => {
        dialogError = '';
        dialogView = 'instruction';
        renderDialog();
      };

      grid.append(docCard, instCard);
      body.append(grid);
    } else if (dialogView === 'instruction') {
      const group = document.createElement('div');
      group.className = 'so-fl-form-group';
      const label = document.createElement('label');
      label.htmlFor = 'so-fl-instruction-input';
      label.textContent = '粘贴或输入格式要求指令';
      const textarea = document.createElement('textarea');
      textarea.id = 'so-fl-instruction-input';
      textarea.rows = 7;
      textarea.maxLength = 6000;
      textarea.placeholder = '例如：正文使用宋体小四号（12pt），西文 Times New Roman，1.5倍行距，首行缩进2字符，两端对齐；一级标题黑体三号居中加粗，段前12磅段后6磅；二级标题黑体四号左对齐加粗。';
      textarea.value = instructionDraft;
      textarea.oninput = () => { instructionDraft = textarea.value; };
      group.append(label, textarea);
      body.append(group);

      const actions = document.createElement('div');
      actions.className = 'so-fl-dialog-actions';
      const backBtn = document.createElement('button');
      backBtn.type = 'button';
      backBtn.className = 'so-fl-back-btn';
      backBtn.textContent = '返回';
      backBtn.disabled = generating;
      backBtn.onclick = () => { dialogError = ''; dialogView = 'choose'; renderDialog(); };

      const submitBtn = document.createElement('button');
      submitBtn.id = 'so-fl-instruction-submit';
      submitBtn.type = 'button';
      submitBtn.className = 'primary';
      submitBtn.disabled = generating;
      submitBtn.textContent = generating ? '正在生成格式预览…' : '生成格式预览';
      submitBtn.onclick = () => { void runGenerate('instruction'); };

      actions.append(backBtn, submitBtn);
      body.append(actions);
    } else if (dialogView === 'preview' && pendingPreview) {
      const previewContainer = document.createElement('div');
      previewContainer.id = 'so-format-library-preview';

      const safeBanner = document.createElement('div');
      safeBanner.className = 'so-fl-banner so-fl-banner--info';
      safeBanner.textContent = '已通过严格结构化校验。当前仅为预览，原文尚未修改；请确认后选择仅保存或保存并应用。';
      body.append(safeBanner);

      if (pendingPreview.fallbacks?.length) {
        const fbBanner = document.createElement('div');
        fbBanner.className = 'so-fl-banner so-fl-banner--warn';
        fbBanner.textContent = `字体回退提示：${pendingPreview.fallbacks.join('；')}`;
        body.append(fbBanner);
      }

      const nameGroup = document.createElement('div');
      nameGroup.className = 'so-fl-form-group';
      const nameLabel = document.createElement('label');
      nameLabel.htmlFor = 'so-fl-preview-name';
      nameLabel.textContent = '格式名称';
      const nameInput = document.createElement('input');
      nameInput.id = 'so-fl-preview-name';
      nameInput.type = 'text';
      nameInput.maxLength = 60;
      nameInput.value = pendingPreview.template.name;
      nameGroup.append(nameLabel, nameInput);

      const descGroup = document.createElement('div');
      descGroup.className = 'so-fl-form-group';
      const descLabel = document.createElement('label');
      descLabel.htmlFor = 'so-fl-preview-desc';
      descLabel.textContent = '格式说明';
      const descInput = document.createElement('input');
      descInput.id = 'so-fl-preview-desc';
      descInput.type = 'text';
      descInput.maxLength = 240;
      descInput.value = pendingPreview.template.description ?? '';
      descGroup.append(descLabel, descInput);

      const table = document.createElement('table');
      table.className = 'so-fl-preview-table';
      table.innerHTML = '<thead><tr><th>层级</th><th>中/西文字体</th><th>字号与字形</th><th>段落排版</th></tr></thead>';
      const tbody = document.createElement('tbody');
      for (const role of STYLE_ROLE_ORDER) {
        const spec = pendingPreview.template.styles[role];
        if (!spec) continue;
        const tr = document.createElement('tr');
        const sizeLabel = formatChineseFontSize(spec.fontSize);
        const sizeText = sizeLabel && sizeLabel !== String(spec.fontSize) ? `${sizeLabel} (${spec.fontSize}pt)` : `${spec.fontSize}pt`;
        const emphasis = [spec.bold ? '加粗' : '', spec.italic ? '斜体' : '', spec.underline ? '下划线' : ''].filter(Boolean).join(' / ') || '常规';
        const cjkName = CJK_FONT_DISPLAY_NAMES[spec.cjkFont] ? `${CJK_FONT_DISPLAY_NAMES[spec.cjkFont]} (${spec.cjkFont})` : spec.cjkFont;
        const tdRole = document.createElement('td');
        tdRole.innerHTML = `<strong>${STYLE_ROLE_LABELS[role]}</strong>`;
        const tdFont = document.createElement('td');
        tdFont.textContent = `${cjkName} / ${spec.latinFont}`;
        const tdSize = document.createElement('td');
        tdSize.textContent = `${sizeText} · ${emphasis} · ${spec.color}`;
        const tdPara = document.createElement('td');
        tdPara.textContent = `${ALIGNMENT_LABELS[spec.alignment]} · ${spec.lineSpacing}倍行距 · 段前${spec.spaceBefore}pt/段后${spec.spaceAfter}pt · 首行缩进${spec.firstLineChars}字符`;
        tr.append(tdRole, tdFont, tdSize, tdPara);
        tbody.append(tr);
      }
      table.append(tbody);

      previewContainer.append(nameGroup, descGroup, table);
      body.append(previewContainer);

      const actions = document.createElement('div');
      actions.className = 'so-fl-dialog-actions';

      const backBtn = document.createElement('button');
      backBtn.type = 'button';
      backBtn.className = 'so-fl-back-btn';
      backBtn.textContent = pendingPreview.mode === 'instruction' ? '返回修改指令' : '返回';
      backBtn.onclick = () => {
        dialogError = '';
        dialogView = pendingPreview.mode === 'instruction' ? 'instruction' : 'choose';
        pendingPreview = null;
        renderDialog();
      };

      const cancelBtn = document.createElement('button');
      cancelBtn.id = 'so-format-preview-cancel';
      cancelBtn.type = 'button';
      cancelBtn.textContent = '取消';
      cancelBtn.onclick = closeModal;

      const saveOnlyBtn = document.createElement('button');
      saveOnlyBtn.id = 'so-format-preview-save';
      saveOnlyBtn.type = 'button';
      saveOnlyBtn.textContent = '仅保存到格式库';
      saveOnlyBtn.onclick = () => { void confirmPreview({ applyAfterSave: false }); };

      const saveApplyBtn = document.createElement('button');
      saveApplyBtn.id = 'so-format-preview-save-apply';
      saveApplyBtn.type = 'button';
      saveApplyBtn.className = 'primary';
      saveApplyBtn.textContent = '保存并应用到当前文档';
      saveApplyBtn.onclick = () => { void confirmPreview({ applyAfterSave: true }); };

      actions.append(backBtn, cancelBtn, saveOnlyBtn, saveApplyBtn);
      body.append(actions);
    }

    shell.append(body);
    dialog.replaceChildren(shell);

    if (dialogView === 'instruction') {
      dialog.querySelector('#so-fl-instruction-input')?.focus();
    }
  }

  function openCreateDialog() {
    closePopover();
    dialogError = '';
    pendingPreview = null;
    dialogView = 'choose';
    renderDialog();
    openModal();
  }

  trigger.onclick = () => {
    if (popoverOpen) closePopover();
    else openPopover();
  };
  createBtn.onclick = openCreateDialog;

  const onDocumentPointerDown = event => {
    if (!popoverOpen) return;
    if (popover.contains(event.target) || slot.contains(event.target)) return;
    closePopover();
  };
  const onWindowKeyDown = event => {
    if (event.key === 'Escape' && popoverOpen) {
      closePopover();
      trigger.focus();
    }
  };
  const onWindowResize = () => {
    if (popoverOpen) positionPopover();
  };
  const onDialogClick = event => {
    if (event.target === dialog) closeModal();
  };

  document.addEventListener('pointerdown', onDocumentPointerDown, true);
  win?.addEventListener('keydown', onWindowKeyDown);
  win?.addEventListener('resize', onWindowResize);
  dialog.addEventListener('click', onDialogClick);

  function bindNativeToolbar(next) {
    if (nativeToolbar === next) return;
    restoreToolbar?.();
    restoreToolbar = null;
    nativeToolbar = next;
    if (!nativeToolbar) return;
    pruneOverflowItems(nativeToolbar);
    const bound = nativeToolbar;
    if (typeof bound.updateToolbarState === 'function') {
      const original = bound.updateToolbarState;
      const wrapped = function (...args) {
        const result = original.apply(this, args);
        if (!destroyed && nativeToolbar === bound) {
          pruneOverflowItems(bound);
          mountTriggerInToolbar();
        }
        return result;
      };
      bound.updateToolbarState = wrapped;
      restoreToolbar = () => {
        if (bound.updateToolbarState === wrapped) bound.updateToolbarState = original;
      };
    }
  }

  let queued = false;
  function queueMount() {
    if (queued || destroyed) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      if (!destroyed) {
        pruneOverflowItems(nativeToolbar);
        mountTriggerInToolbar();
      }
    });
  }

  const observer = win?.MutationObserver
    ? new win.MutationObserver(queueMount)
    : null;
  observer?.observe(toolbar, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden', 'style'] });

  function setEditor(next = getEditor?.() ?? null) {
    if (destroyed) return;
    if (editor !== next) {
      editor = next;
      requestEpoch++;
      generating = false;
    }
    bindNativeToolbar(getToolbar?.() ?? editor?.toolbar ?? null);
    mountTriggerInToolbar();
  }

  function setLocale(nextLocale) {
    currentLocale = nextLocale;
    renderTriggerLabel();
  }

  mountTriggerInToolbar();
  const ready = store.refresh().catch(() => store.list());

  return {
    ready,
    store,
    setEditor,
    setLocale,
    openPopover,
    closePopover,
    openCreateDialog,
    refresh: () => {
      mountTriggerInToolbar();
      if (popoverOpen) renderPopoverList();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      requestEpoch++;
      observer?.disconnect();
      restoreToolbar?.();
      document.removeEventListener('pointerdown', onDocumentPointerDown, true);
      win?.removeEventListener('keydown', onWindowKeyDown);
      win?.removeEventListener('resize', onWindowResize);
      dialog.removeEventListener('click', onDialogClick);
      slot.remove();
      popover.remove();
      dialog.remove();
      delete root.dataset.soFormatLibrary;
    },
  };
}
