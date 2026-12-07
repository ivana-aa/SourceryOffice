const nativeFs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createHash, randomUUID } = require('node:crypto');

// A typed paint snapshot, not an HTML/program execution API. Only these tags,
// presentation properties and embedded raster resources reach the worker.
const PRINT_STYLE_PROPERTIES = `display position top right bottom left width height min-width max-width min-height max-height box-sizing
margin-top margin-right margin-bottom margin-left padding-top padding-right padding-bottom padding-left
border-top-width border-right-width border-bottom-width border-left-width border-top-style border-right-style border-bottom-style border-left-style
border-top-color border-right-color border-bottom-color border-left-color border-collapse border-spacing border-radius
font-family font-size font-style font-weight font-variant font-stretch line-height color background-color opacity
text-align text-align-last text-decoration-line text-decoration-style text-decoration-color text-decoration-thickness text-underline-offset
text-transform text-indent text-shadow text-overflow vertical-align letter-spacing word-spacing white-space word-break overflow-wrap
direction unicode-bidi writing-mode text-orientation overflow overflow-x overflow-y visibility float clear
flex flex-basis flex-direction flex-grow flex-shrink flex-wrap align-items align-self align-content justify-content justify-items justify-self
gap row-gap column-gap grid-template-columns grid-template-rows grid-column grid-row
list-style-type list-style-position object-fit object-position transform transform-origin clip clip-path
fill stroke stroke-width stroke-linecap stroke-linejoin -webkit-text-fill-color -webkit-text-stroke-color -webkit-text-stroke-width`.trim().split(/\s+/);
const styles = new Set(PRINT_STYLE_PROPERTIES);
const tags = new Set('div span p br b strong em i u s small sub sup table tbody thead tfoot tr td th colgroup col caption hr img svg g path line polyline polygon rect circle ellipse text tspan defs clipPath use math mrow mi mn mo mfrac msqrt mroot msub msup msubsup mtext mspace mtable mtr mtd munder mover munderover'.split(' '));
const attributes = new Set('alt width height colspan rowspan viewBox preserveAspectRatio d points x y x1 x2 y1 y2 cx cy r rx ry fill stroke stroke-width stroke-linecap stroke-linejoin transform id href xmlns'.split(' '));
const plain = value => value && typeof value === 'object' && !Array.isArray(value);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const escape = text => String(text).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));

function onlyKeys(value, keys) { return plain(value) && Object.keys(value).every(key => keys.includes(key)); }
function validatePrintSnapshot(snapshot) {
  let bytes;
  try { bytes = Buffer.byteLength(JSON.stringify(snapshot), 'utf8'); } catch { throw new Error('打印快照无效'); }
  if (bytes > 64 * 1024 * 1024 || !onlyKeys(snapshot, ['title', 'pages']) || typeof snapshot.title !== 'string' ||
    snapshot.title.length > 200 || !Array.isArray(snapshot.pages) || snapshot.pages.length < 1 || snapshot.pages.length > 500) throw new Error('打印快照无效或过大');
  let nodes = 0, textLength = 0;
  function validateNode(node, depth) {
    if (++nodes > 150000 || depth > 100 || !plain(node)) throw new Error('打印页面结构过大');
    if (Object.hasOwn(node, 'text')) {
      if (!onlyKeys(node, ['text']) || typeof node.text !== 'string' || (textLength += node.text.length) > 10000000) throw new Error('打印文本无效或过多');
      return;
    }
    if (!onlyKeys(node, ['tag', 'attrs', 'style', 'children']) || !tags.has(node.tag)) throw new Error('打印页面包含不支持的元素');
    if (node.attrs != null) {
      if (!plain(node.attrs)) throw new Error('打印属性无效');
      for (const [name, value] of Object.entries(node.attrs)) {
        if (typeof value !== 'string') throw new Error('打印属性无效');
        if (name === 'src') {
          if (node.tag !== 'img' || !/^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/=\r\n]+$/.test(value) || value.length > 42 * 1024 * 1024) throw new Error('仅允许嵌入的位图，不可访问外部图片');
        } else if (name === 'xmlns') {
          if (node.tag !== 'svg' || value !== 'http://www.w3.org/2000/svg') throw new Error('打印 SVG 命名空间无效');
        } else if (!attributes.has(name) || value.length > 100000 || /[<>\u0000-\u0008]/.test(value) ||
          /(?:url\s*\(|javascript:|https?:|file:|data:)/i.test(value) ||
          (name === 'href' && !/^#[\w.-]{1,100}$/.test(value)) ||
          (name === 'xmlns' && value !== 'http://www.w3.org/2000/svg')) throw new Error('打印页面属性不受支持');
      }
    }
    if (node.style != null) {
      if (!plain(node.style)) throw new Error('打印样式无效');
      for (const [name, value] of Object.entries(node.style)) {
        if (!styles.has(name) || typeof value !== 'string' || value.length > 2000 || /[<>;{}\u0000-\u001f]/.test(value) ||
          /(?:url\s*\(|expression\s*\(|@import|javascript:|behavior\s*:)/i.test(value)) throw new Error('打印样式不受支持');
      }
    }
    if (node.children != null) {
      if (!Array.isArray(node.children)) throw new Error('打印子节点无效');
      for (const item of node.children) validateNode(item, depth + 1);
    }
  }
  for (const page of snapshot.pages) {
    if (!onlyKeys(page, ['widthPx', 'heightPx', 'node']) || ![page.widthPx, page.heightPx].every(value =>
      typeof value === 'number' && Number.isFinite(value) && value >= 96 && value <= 3200)) throw new Error('页面尺寸无效');
    validateNode(page.node, 0);
  }
  return snapshot;
}

function renderPrintHtml(input) {
  const snapshot = validatePrintSnapshot(input);
  function html(node) {
    if (Object.hasOwn(node, 'text')) return escape(node.text);
    const attrs = Object.entries(node.attrs ?? {}).map(([name, value]) => ` ${name}="${escape(value)}"`).join('');
    const style = Object.entries(node.style ?? {}).map(([name, value]) => `${name}:${value}`).join(';');
    const opening = `<${node.tag}${attrs}${style ? ` style="${escape(style)}"` : ''}>`;
    return ['img', 'br', 'hr', 'col'].includes(node.tag) ? opening : opening + (node.children ?? []).map(html).join('') + `</${node.tag}>`;
  }
  const pageCss = snapshot.pages.map((page, index) => `@page officepage${index}{size:${page.widthPx}px ${page.heightPx}px;margin:0}
    .office-print-page-${index}{page:officepage${index};width:${page.widthPx}px;height:${page.heightPx}px}`).join('\n');
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${escape("default-src 'none'; script-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; base-uri 'none'; form-action 'none'")}"><title>${escape(snapshot.title)} · 打印预览</title>
    <style>html,body{margin:0;padding:0;background:#eaf0f7}*{print-color-adjust:exact;-webkit-print-color-adjust:exact}
    .office-print-page{position:relative;margin:18px auto;background:white;overflow:hidden;box-shadow:0 2px 12px #0002;break-after:page;break-inside:avoid;box-sizing:border-box}
    .office-print-page:last-child{break-after:auto}.office-print-page> :first-child{margin:0!important;transform:none!important;left:0!important;top:0!important;position:relative!important}
    @media print{html,body{background:white}.office-print-page{margin:0;box-shadow:none}}
    ${pageCss}</style></head><body>${snapshot.pages.map((page, index) => `<section class="office-print-page office-print-page-${index}">${html(page.node)}</section>`).join('')}</body></html>`;
}

function createPrintService({ createWindow, dialogs, prepareFonts=async()=>{},workDir = path.join(os.tmpdir(), 'officelab-print'), backupDir = path.join(workDir, 'recovery'), fsImpl = nativeFs }) {
  const fs = fsImpl;
  let busy = false;
  async function exclusive(action) {
    if (busy) throw new Error('另一个打印或 PDF 操作正在执行');
    busy = true;
    try { return await action(); } finally { busy = false; }
  }
  async function worker(snapshot) {
    const content = renderPrintHtml(snapshot);
    await fs.mkdir(workDir, { recursive: true });
    const dir = await fs.mkdtemp(path.join(workDir, 'job-')), file = path.join(dir, 'pages.html');
    let win, cleanupPromise;
    const cleanup = () => cleanupPromise ??= (async () => {
      await fs.unlink(file).catch(error => { if (error.code !== 'ENOENT') throw error; });
      await fs.rmdir(dir).catch(error => { if (error.code !== 'ENOENT') throw error; });
    })();
    try {
      await fs.writeFile(file, content, { flag: 'wx' });
      win = createWindow({ show: false, width: 1100, height: 850, title: `${snapshot.title} · 打印预览`,
        // JavaScript must remain enabled for Electron's fixed host-owned
        // readiness probe. Page-authored scripts are independently forbidden
        // by CSP, and no script/event-bearing markup passes tree validation.
        webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, javascript: true,
          partition: 'officelab-print-' + randomUUID() } });
      win.setMenu?.(null);
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      win.webContents.on('will-navigate', event => event.preventDefault());
      win.once('closed', () => { cleanup().catch(() => {}); });
      await win.loadFile(file);
      // Fixed host-owned code only. No document/provider source is evaluated.
      await prepareFonts(win);
      await win.webContents.executeJavaScript("Promise.all([document.fonts.ready,...Array.from(document.images, img=>img.complete?(img.naturalWidth?Promise.resolve():Promise.reject(new Error('图片加载失败'))):new Promise((resolve,reject)=>{img.onload=resolve;img.onerror=()=>reject(new Error('图片加载失败'))}))]).then(()=>true)");
      return { win, cleanup };
    } catch (error) {
      if (win && !win.isDestroyed()) win.close();
      await cleanup(); throw error;
    }
  }
  async function close(job) {
    if (!job.win.isDestroyed()) job.win.close();
    await job.cleanup();
  }
  const preview = snapshot => exclusive(async () => {
    validatePrintSnapshot(snapshot);
    const job = await worker(snapshot);
    job.win.show();
    return { canceled: false, pages: snapshot.pages.length };
  });
  const print = snapshot => exclusive(async () => {
    validatePrintSnapshot(snapshot);
    const first = snapshot.pages[0];
    if (snapshot.pages.some(page => Math.abs(page.widthPx - first.widthPx) > 0.1 || Math.abs(page.heightPx - first.heightPx) > 0.1)) throw new Error('混合纸张或方向请先导出 PDF，再由支持混合页面的阅读器打印');
    const job = await worker(snapshot);
    try {
      const result = await new Promise(resolve => job.win.webContents.print({ silent: false, printBackground: true,
        margins: { marginType: 'none' }, scaleFactor: 100, landscape: false,
        pageSize: { width: Math.round(first.widthPx / 96 * 25400), height: Math.round(first.heightPx / 96 * 25400) } }, (success, reason) => resolve({ success, reason })));
      if (!result.success) {
        if (/cancel/i.test(result.reason ?? '')) return { canceled: true };
        throw new Error(`打印失败：${result.reason || '打印机没有接受任务'}`);
      }
      return { canceled: false, pages: snapshot.pages.length };
    } finally { await close(job); }
  });
  async function snapshotFile(file, missing = false) {
    try {
      const stat = await fs.lstat(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 100 * 1024 * 1024) throw new Error('PDF 目标必须是小于 100 MiB 的普通文件');
      const bytes = await fs.readFile(file);
      return { bytes, hash: hash(bytes) };
    } catch (error) { if (missing && error.code === 'ENOENT') return null; throw error; }
  }
  async function writeExclusive(file, bytes) {
    const handle = await fs.open(file, 'wx');
    try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
    if (hash(await fs.readFile(file)) !== hash(bytes)) throw new Error('PDF 写入后的读回校验失败');
  }
  const exportPdf = snapshot => exclusive(async () => {
    validatePrintSnapshot(snapshot);
    const chosen = await dialogs.showSaveDialog({ title: '从当前 DOCX 导出 PDF',
      defaultPath: snapshot.title.replace(/\.docx$/i, '') + '.pdf', filters: [{ name: 'PDF 文档', extensions: ['pdf'] }] });
    if (chosen.canceled || !chosen.filePath) return { canceled: true };
    let target = chosen.filePath;
    if (typeof target !== 'string' || !path.isAbsolute(target)) throw new Error('PDF 对话框未返回有效路径');
    if (!path.extname(target)) target += '.pdf';
    if (path.extname(target).toLowerCase() !== '.pdf') throw new Error('只能保存为 .pdf，不可覆盖 DOCX');
    const old = await snapshotFile(target, true), job = await worker(snapshot);
    let bytes;
    try { bytes = Buffer.from(await job.win.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true, scale: 1,
      margins: { top: 0, right: 0, bottom: 0, left: 0 } })); }
    finally { await close(job); }
    if (bytes.length > 100 * 1024 * 1024 || bytes.subarray(0, 5).toString() !== '%PDF-' || !/%%EOF\s*$/.test(bytes.subarray(-1024).toString())) throw new Error('打印引擎没有生成有效的 PDF 文件');
    let backupPath = null;
    if (old) {
      await fs.mkdir(backupDir, { recursive: true });
      backupPath = path.join(backupDir, old.hash + '.pdf');
      try { await writeExclusive(backupPath, old.bytes); }
      catch (error) { if (error.code !== 'EEXIST' || hash(await fs.readFile(backupPath)) !== old.hash) throw error; }
    }
    const temporary = path.join(path.dirname(target), `.${path.basename(target)}.${randomUUID()}.tmp`);
    try {
      await writeExclusive(temporary, bytes);
      const latest = await snapshotFile(target, true);
      if (latest?.hash !== old?.hash) throw new Error('PDF 目标在生成期间被其他程序修改，请另存');
      if (old) await fs.rename(temporary, target);
      else { await fs.link(temporary, target); await fs.unlink(temporary); }
    } finally { await fs.unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
    if (hash(await fs.readFile(target)) !== hash(bytes)) throw new Error('PDF 保存后读回不一致');
    return { canceled: false, path: target, name: path.basename(target), pages: snapshot.pages.length, backupPath };
  });
  return { preview, print, exportPdf };
}
module.exports = { createPrintService, validatePrintSnapshot, renderPrintHtml, PRINT_STYLE_PROPERTIES };
