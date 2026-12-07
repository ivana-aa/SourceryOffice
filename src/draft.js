import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import './draft.css';

// 独立 iframe 隔离两个编辑器的选区、输入事件和全局 CSS。
// 浏览器本地草稿不是正文，也不被当作可信工具指令。
const KEY = 'officelab.superdoc-demo.draft.v1';
const $ = id => document.getElementById(id);
const initial = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '在这里编写你的文档规范、例外条件或修改草稿。' }] }] };
let saved;
try { saved = JSON.parse(localStorage.getItem(KEY) ?? 'null'); }
catch { $('draft-status').textContent = '旧草稿无法读取，将使用空白草稿。'; }
if (typeof saved?.name === 'string') $('draft-name').value = saved.name;
let editor;
function data() { return { schemaVersion: 1, name: $('draft-name').value, content: editor.getJSON() }; }
function persist() {
  try { localStorage.setItem(KEY, JSON.stringify(data())); $('draft-status').textContent = '草稿已保存在此浏览器；不会随 DOCX 导出。'; }
  catch { $('draft-status').textContent = '草稿保存失败，请使用“导出 JSON”保留内容。'; }
}
function create(content) {
  return new Editor({ element: $('draft-editor'), extensions: [StarterKit], content,
    editorProps: { attributes: { 'aria-label': '规范说明与修改草稿', role: 'textbox', 'aria-multiline': 'true' } },
    onUpdate: persist });
}
try { editor = create(saved?.content?.type === 'doc' ? saved.content : initial); }
catch { $('draft-editor').replaceChildren(); editor = create(initial); $('draft-status').textContent = '草稿格式无效，请重新编辑。'; }
$('draft-name').oninput = persist;
window.addEventListener('message', event => {
  const parentAllowed = location.protocol === 'app:'
    ? ['app://officelab', 'http://127.0.0.1:5198'].includes(event.origin)
    : event.origin === location.origin;
  if (event.source !== parent || !parentAllowed || event.data?.type !== 'office-editor-command') return;
  if (!['undo', 'redo'].includes(event.data.command)) return;
  if (document.activeElement?.matches('textarea,input')) { document.execCommand(event.data.command === 'undo' ? 'undo' : 'redo'); return; }
  if (event.data.command === 'undo') editor.commands.undo();
  if (event.data.command === 'redo') editor.commands.redo();
});
$('draft-bold').onclick = () => editor.chain().focus().toggleBold().run();
$('draft-list').onclick = () => editor.chain().focus().toggleBulletList().run();
$('draft-export').onclick = () => {
  const blob = new Blob([JSON.stringify(data(), null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href = url; a.download = 'document-standard.json'; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
