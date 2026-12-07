import { Plugin, PluginKey } from '@tiptap/pm/state';

// Word's forms/comments/trackedChanges modes are not all runtime-enforced by
// this locked kernel. This product conservatively opens any protection read-only.
export function isProtected(editor) {
  const value = editor.doc.protection.get();
  if (typeof value?.editingRestriction?.enforced !== 'boolean' ||
      typeof value.editingRestriction.formattingRestricted !== 'boolean' ||
      typeof value?.writeProtection?.enabled !== 'boolean') throw new Error('无法确认文档编辑保护状态');
  return value.editingRestriction.enforced || value.editingRestriction.formattingRestricted || value.writeProtection.enabled;
}

export function attachProtectionGuard(superdoc) {
  const editor = superdoc.activeEditor;
  const initiallyProtected = isProtected(editor);
  const blocked = () => { try { return isProtected(editor); } catch { return true; } };
  const key = new PluginKey('officelabProtection');
  const plugin = new Plugin({ key, filterTransaction: transaction => !transaction.docChanged || !blocked() });
  editor.registerPlugin(plugin);
  const enforceMode = () => { if (blocked() && superdoc.config.documentMode !== 'viewing') superdoc.setDocumentMode('viewing'); };
  superdoc.on('document-mode-change', enforceMode);
  editor.on('protectionChanged', enforceMode);
  enforceMode();
  return { initiallyProtected, destroy() {
    superdoc.off('document-mode-change', enforceMode);
    editor.off('protectionChanged', enforceMode);
    editor.unregisterPlugin(key);
  } };
}
