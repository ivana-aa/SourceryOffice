import { imageClipboardPayload, verifyImageSnapshot, deleteImage } from './basic-image.js';

function verifyContext({ editor, snapshot, getEditor, isBusy }) {
  if (isBusy?.()) throw new Error('文档正忙，请稍后重试');
  if (typeof getEditor === 'function' && getEditor() !== editor) throw new Error('当前文档已经切换，请重新选择图片');
  verifyImageSnapshot(editor, snapshot);
}

export async function copyImage(context) {
  verifyContext(context);
  if (typeof context.host?.writeImageClipboard !== 'function') throw new Error('当前环境未提供系统图片剪贴板');
  const result = await context.host.writeImageClipboard(imageClipboardPayload(context.editor, context.snapshot));
  if (result?.ok !== true) throw new Error('系统剪贴板未确认写入，原图片已保留');
  return true;
}

export async function cutImage(context) {
  await copyImage(context);
  // Clipboard permission/IPC can outlive the document, a protection change or
  // the picture itself. A successful write never grants permission to delete
  // a replacement document or a picture moved by another transaction.
  verifyContext(context);
  return deleteImage(context.editor, context.snapshot);
}
