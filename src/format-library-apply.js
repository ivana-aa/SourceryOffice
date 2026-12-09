import { captureDocumentItems, prepareDocumentEditPlan, applyDocumentEditPlan } from './document-edit-plan.js';
import { STYLE_ROLE_ORDER, validateFormatTemplate } from './format-library.js';

function collectAllParagraphs(editor, maxParagraphs = 600) {
  const items = [];
  let start = 0;
  while (items.length < maxParagraphs) {
    const page = captureDocumentItems(editor, { kind: 'paragraphs', start, count: 30 });
    items.push(...page.items);
    if (page.nextStart == null) break;
    start = page.nextStart;
  }
  return items;
}

function median(values) {
  if (!values.length) return 12;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function explicitRoleFromStyleId(styleId) {
  const value = String(styleId ?? '').trim();
  if (!value) return null;
  if (/^(title|document\s*title|标题)$/i.test(value)) return 'title';
  if (/^(heading\s*1|h1|1|标题\s*1)$/i.test(value)) return 'heading1';
  if (/^(heading\s*2|h2|2|标题\s*2)$/i.test(value)) return 'heading2';
  if (/^(heading\s*3|h3|3|标题\s*3)$/i.test(value)) return 'heading3';
  return null;
}

/**
 * Classify each top-level/body paragraph into title / heading1 / heading2 / heading3 / body
 * using explicit OOXML styleId first, then Chinese & numeric outline/typography heuristics.
 */
export function classifyParagraphRoles(items, availableRoles = STYLE_ROLE_ORDER) {
  const has = role => availableRoles.includes(role);
  const nonEmpty = items.filter(item => item.text.trim().length > 0 && item.ancestorTableIds.length === 0);
  const bodyCandidateSizes = nonEmpty
    .filter(item => item.text.trim().length >= 20 && Number.isFinite(item.format?.fontSize))
    .map(item => item.format.fontSize);
  const allSizes = nonEmpty.map(item => item.format?.fontSize).filter(Number.isFinite);
  const bodyMedianSize = median(bodyCandidateSizes.length ? bodyCandidateSizes : allSizes);
  const firstNonEmptyId = nonEmpty[0]?.id ?? null;

  const roles = new Map();
  for (const item of items) {
    if (item.ancestorTableIds.length > 0) {
      roles.set(item.id, 'body');
      continue;
    }
    const text = item.text.trim();
    if (!text) {
      roles.set(item.id, 'body');
      continue;
    }

    const fromStyle = explicitRoleFromStyleId(item.styleId);
    if (fromStyle) {
      if (has(fromStyle)) { roles.set(item.id, fromStyle); continue; }
      if (fromStyle === 'title' && has('heading1')) { roles.set(item.id, 'heading1'); continue; }
      if ((fromStyle === 'heading2' || fromStyle === 'heading3') && has('heading1')) { roles.set(item.id, 'heading1'); continue; }
    }

    const shortLine = text.length <= 50 && !/[。！？!?；;]\s*$/.test(text);
    const size = item.format?.fontSize;
    const largerThanBody = Number.isFinite(size) && size >= bodyMedianSize + 2;

    if (item.id === firstNonEmptyId && shortLine && nonEmpty.length >= 2
        && (item.format?.alignment === 'center' || (Number.isFinite(size) && size >= bodyMedianSize + 3) || item.format?.bold)) {
      roles.set(item.id, has('title') ? 'title' : 'heading1');
      continue;
    }

    if (shortLine && (/^[一二三四五六七八九十百]+[、.．]\s*\S/.test(text) || /^第[一二三四五六七八九十百\d]+[章节部篇]\s*/.test(text))) {
      roles.set(item.id, 'heading1');
      continue;
    }
    if (shortLine && (/^[（(][一二三四五六七八九十]+[）)]\s*\S/.test(text) || /^\d+\.\d+(?!\.\d)\s+\S/.test(text))) {
      roles.set(item.id, has('heading2') ? 'heading2' : 'heading1');
      continue;
    }
    if (shortLine && (/^\d+[.、．]\s*\S/.test(text) || /^\d+\.\d+\.\d+\s+\S/.test(text))) {
      roles.set(item.id, has('heading3') ? 'heading3' : (has('heading2') ? 'heading2' : 'heading1'));
      continue;
    }
    if (shortLine && largerThanBody) {
      if (size >= bodyMedianSize + 4) {
        roles.set(item.id, 'heading1');
      } else {
        roles.set(item.id, has('heading2') ? 'heading2' : 'heading1');
      }
      continue;
    }
    roles.set(item.id, 'body');
  }
  return roles;
}

function compatibleFormatPatch(item, styleSpec) {
  const patch = {
    cjkFont: styleSpec.cjkFont,
    latinFont: styleSpec.latinFont,
    fontSize: styleSpec.fontSize,
    bold: styleSpec.bold,
    italic: styleSpec.italic,
    underline: styleSpec.underline,
    alignment: styleSpec.alignment,
    lineSpacing: styleSpec.lineSpacing,
    color: styleSpec.color,
  };
  const nativeSpacing = item.format?.native?.spacing ?? {};
  if (nativeSpacing.beforeLines == null) patch.spaceBefore = styleSpec.spaceBefore;
  if (nativeSpacing.afterLines == null) patch.spaceAfter = styleSpec.spaceAfter;
  const nativeIndent = item.format?.native?.indent ?? {};
  if (!('hanging' in nativeIndent) && !('hangingChars' in nativeIndent)) {
    patch.firstLineChars = styleSpec.firstLineChars;
  }
  return patch;
}

function isEditableParagraph(editor, item) {
  const node = editor.state.doc.nodeAt(item.position);
  if (!node || node.type.name !== 'paragraph') return false;
  let blocked = false;
  const resolved = editor.state.doc.resolve(item.position);
  for (let depth = resolved.depth; depth > 0; depth--) {
    if (['structuredContent', 'structuredContentBlock'].includes(resolved.node(depth).type.name)) {
      blocked = true;
      break;
    }
  }
  if (!blocked) {
    node.descendants(child => {
      if (['structuredContent', 'structuredContentBlock'].includes(child.type.name) || child.attrs?.cellSdt) {
        blocked = true;
      }
    });
  }
  return !blocked;
}

/**
 * Apply a validated format template across the active document in a single atomic,
 * undoable transaction using the existing native document edit plan engine.
 */
export function applyFormatTemplateToDocument(editor, rawTemplate, { scope = 'document', roleOverride = null } = {}) {
  if (!editor?.state?.doc || editor.isDestroyed) {
    throw new Error('文档尚未准备好');
  }
  const { template } = validateFormatTemplate(rawTemplate, { allowBuiltin: true });
  const allItems = collectAllParagraphs(editor).filter(item => isEditableParagraph(editor, item));
  if (!allItems.length) {
    throw new Error('当前文档没有可应用格式的段落');
  }

  let targetItems = allItems;
  if (scope === 'selection') {
    const { from, to } = editor.state.selection;
    targetItems = allItems.filter(item => {
      const node = editor.state.doc.nodeAt(item.position);
      const itemEnd = item.position + (node?.nodeSize ?? 1);
      return itemEnd >= from && item.position <= to;
    });
    if (!targetItems.length) {
      throw new Error('请先将光标放入正文段落');
    }
  }

  const availableRoles = Object.keys(template.styles);
  const roleMap = classifyParagraphRoles(allItems, availableRoles);
  const grouped = new Map();

  for (const item of targetItems) {
    const role = roleOverride && template.styles[roleOverride]
      ? roleOverride
      : (roleMap.get(item.id) ?? 'body');
    const styleSpec = template.styles[role] ?? template.styles.body;
    const patch = compatibleFormatPatch(item, styleSpec);
    const key = JSON.stringify(patch);
    if (!grouped.has(key)) grouped.set(key, { ids: [], format: patch });
    grouped.get(key).ids.push(item.id);
  }

  const groups = [...grouped.values()].slice(0, 40);
  if (!groups.length) {
    throw new Error('没有找到可格式化的段落');
  }

  const prepared = prepareDocumentEditPlan(editor, {
    summary: `应用格式库模板：${template.name}`,
    groups,
  });
  const receipt = applyDocumentEditPlan(editor, prepared);
  return {
    changed: Boolean(receipt.changed),
    templateName: template.name,
    paragraphsTargeted: targetItems.length,
    groupsApplied: groups.length,
  };
}

/**
 * Extract a bounded, structured observation of the active document's existing styles
 * for "从本文档 AI 总结格式". Rejects empty documents before calling any model.
 */
export function extractDocumentStyleSummary(editor) {
  if (!editor?.state?.doc || editor.isDestroyed) {
    throw new Error('文档尚未准备好');
  }
  const items = collectAllParagraphs(editor, 120);
  const nonEmpty = items.filter(item => item.text.trim().length > 0);
  if (!nonEmpty.length) {
    throw new Error('当前文档为空，无法从本文档总结格式');
  }

  const roleMap = classifyParagraphRoles(nonEmpty, STYLE_ROLE_ORDER);
  const samples = nonEmpty.slice(0, 40).map(item => ({
    roleHint: roleMap.get(item.id) ?? 'body',
    styleId: item.styleId || '',
    sampleText: item.text.trim().slice(0, 80),
    format: {
      ...(item.format?.cjkFont ? { cjkFont: item.format.cjkFont } : {}),
      ...(item.format?.latinFont ? { latinFont: item.format.latinFont } : {}),
      ...(item.format?.fontFamily ? { fontFamily: item.format.fontFamily } : {}),
      ...(item.format?.fontSize != null ? { fontSize: item.format.fontSize } : {}),
      ...(item.format?.bold != null ? { bold: item.format.bold } : {}),
      ...(item.format?.italic != null ? { italic: item.format.italic } : {}),
      ...(item.format?.underline != null ? { underline: item.format.underline } : {}),
      ...(item.format?.alignment ? { alignment: item.format.alignment } : {}),
      ...(item.format?.lineSpacing != null ? { lineSpacing: item.format.lineSpacing } : {}),
      ...(item.format?.spaceBefore != null ? { spaceBefore: item.format.spaceBefore } : {}),
      ...(item.format?.spaceAfter != null ? { spaceAfter: item.format.spaceAfter } : {}),
      ...(item.format?.firstLineChars != null ? { firstLineChars: item.format.firstLineChars } : {}),
      ...(item.format?.color ? { color: item.format.color } : {}),
    },
  }));

  return {
    totalParagraphs: nonEmpty.length,
    sampledParagraphs: samples.length,
    samples,
  };
}
