const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { randomUUID } = require('node:crypto');
const { createPrintService, validatePrintSnapshot, renderPrintHtml } = require('../desktop/print-service.cjs');

const onePage = (widthPx = 816, heightPx = 1056) => ({ widthPx, heightPx,
  node: { tag: 'div', style: { width: widthPx + 'px', height: heightPx + 'px', position: 'relative', 'font-family': '宋体' },
    children: [{ tag: 'p', children: [{ text: '正文 <AI> & 文本' }] }] } });
const document = () => ({ title: 'example.docx', pages: [onePage()] });
const pdf = Buffer.from('%PDF-1.4\n1 0 obj <<>> endobj\n%%EOF\n');
async function fixture(t, extra = {}) {
  const dir = path.resolve(__dirname, '../.local/print-tests', randomUUID());
  await fs.mkdir(dir, { recursive: true });
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const windows = [], calls = [], choices = { file: path.join(dir, '输出.pdf'), printSuccess: true, reason: '' };
  function createWindow(options) {
    const win = new EventEmitter();
    win.options = options; win.destroyed = false;
    win.webContents = new EventEmitter();
    Object.assign(win.webContents, {
      setWindowOpenHandler: handler => { win.openHandler = handler; },
      executeJavaScript: async code => {
        calls.push(['ready', code]);
        if (options.webPreferences.javascript === false) throw new Error('Script failed to execute: JavaScript is disabled');
      },
      print: (settings, callback) => { calls.push(['print', settings]); callback(choices.printSuccess, choices.reason); },
      printToPDF: async settings => { calls.push(['pdf', settings]); return extra.pdfBytes ?? pdf; }
    });
    win.loadFile = async file => { calls.push(['load', file]); win.html = await fs.readFile(file, 'utf8'); };
    win.show = () => { calls.push(['show']); };
    win.setMenu = menu => { calls.push(['menu', menu]); };
    win.isDestroyed = () => win.destroyed;
    win.close = () => { win.destroyed = true; win.emit('closed'); };
    windows.push(win); return win;
  }
  const service = createPrintService({ createWindow, dialogs: { showSaveDialog: async options => {
    calls.push(['dialog', options]); if (extra.onDialog) await extra.onDialog(choices);
    return { canceled: !choices.file, filePath: choices.file };
  } }, workDir: path.join(dir, 'jobs'), backupDir: path.join(dir, 'backups'), ...extra });
  return { dir, windows, calls, choices, service };
}

test('strict snapshot validation and rendering preserve physical pages, escaping text and mixed orientations', () => {
  const snapshot = document(); snapshot.pages.push(onePage(1056, 816));
  assert.equal(validatePrintSnapshot(snapshot).pages.length, 2);
  const html = renderPrintHtml(snapshot);
  assert.match(html, /@page officepage0\s*\{[^}]*size:816px 1056px/);
  assert.match(html, /@page officepage1\s*\{[^}]*size:1056px 816px/);
  assert.match(html, /正文 &lt;AI&gt; &amp; 文本/);
  assert.doesNotMatch(html, /<script|contenteditable|OfficeLab.*保存/);
  assert.match(html, /default-src &#39;none&#39;/);
  assert.match(html, /script-src &#39;none&#39;/);
});

test('snapshot rejects scripts, remote resources, event attributes, CSS URLs, unknown keys and excessive geometry', () => {
  const bad = [];
  let input = document(); input.pages[0].node.tag = 'script'; bad.push(input);
  input = document(); input.pages[0].node.attrs = { onclick: 'alert(1)' }; bad.push(input);
  input = document(); input.pages[0].node = { tag: 'img', attrs: { src: 'https://evil.test/x.png' } }; bad.push(input);
  input = document(); input.pages[0].node.style = { background: 'url(file:///secret)' }; bad.push(input);
  input = document(); input.pages[0].node.style = { color: 'red;display:none' }; bad.push(input);
  input = document(); input.pages[0].html = '<script>x</script>'; bad.push(input);
  input = document(); input.pages[0].widthPx = 100000; bad.push(input);
  input = document(); input.pages = []; bad.push(input);
  input = document(); input.token = 'arbitrary path'; bad.push(input);
  for (const value of bad) assert.throws(() => validatePrintSnapshot(value), Error);
});

test('native preview uses an isolated readonly window containing only the captured pages', async t => {
  const f = await fixture(t);
  assert.equal(typeof f.service.preview, 'function');
  const result = await f.service.preview(document());
  assert.deepEqual(result, { canceled: false, pages: 1 });
  assert.equal(f.windows.length, 1);
  const { partition, ...preferences } = f.windows[0].options.webPreferences;
  assert.match(partition, /^officelab-print-/);
  assert.doesNotMatch(partition, /^persist:/);
  assert.deepEqual(preferences, {
    nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, javascript: true
  });
  assert.equal(f.windows[0].destroyed, false);
  assert.equal(f.windows[0].openHandler({ url: 'https://evil.test' }).action, 'deny');
  assert.ok(f.calls.some(([name, value]) => name === 'menu' && value === null));
  assert.match(f.windows[0].html, /正文 &lt;AI&gt;/);
  assert.equal(f.calls.some(([name]) => name === 'print' || name === 'pdf'), false);
  f.windows[0].close();
});

test('print invokes native dialog at original physical size, reports cancellation and closes its worker', async t => {
  const f = await fixture(t);
  assert.deepEqual(await f.service.print(document()), { canceled: false, pages: 1 });
  const settings = f.calls.find(([name]) => name === 'print')[1];
  assert.equal(settings.silent, false);
  assert.equal(settings.scaleFactor, 100);
  assert.equal(settings.pageSize.width, 215900);
  assert.equal(settings.pageSize.height, 279400);
  assert.equal(f.windows[0].destroyed, true);
  f.choices.printSuccess = false; f.choices.reason = 'Print job canceled';
  assert.deepEqual(await f.service.print(document()), { canceled: true });
  f.choices.reason = 'Printer offline';
  await assert.rejects(() => f.service.print(document()), /Printer offline/);
  assert.equal(f.windows.every(win => win.destroyed), true);
});

test('mixed-size native printing refuses ambiguous printer paper settings before opening a window', async t => {
  const f = await fixture(t), snapshot = document(); snapshot.pages.push(onePage(1056, 816));
  await assert.rejects(() => f.service.print(snapshot), /混合|不同/);
  assert.equal(f.windows.length, 0);
});

test('PDF export requires a native save choice and verifies written bytes without touching DOCX', async t => {
  const f = await fixture(t), source = path.join(f.dir, 'source.docx');
  await fs.writeFile(source, 'SOURCE');
  const result = await f.service.exportPdf(document());
  assert.equal(result.path, f.choices.file);
  assert.equal(result.canceled, false);
  assert.equal(result.pages, 1);
  assert.deepEqual(await fs.readFile(f.choices.file), pdf);
  assert.equal(await fs.readFile(source, 'utf8'), 'SOURCE');
  assert.equal(f.windows[0].destroyed, true);
  const opts = f.calls.find(([name]) => name === 'pdf')[1];
  assert.equal(opts.preferCSSPageSize, true);
  assert.equal(opts.printBackground, true);
  assert.equal(opts.scale, 1);
});

test('PDF cancellation does not create a worker or output, and .docx target is refused', async t => {
  const f = await fixture(t); f.choices.file = null;
  assert.deepEqual(await f.service.exportPdf(document()), { canceled: true });
  assert.equal(f.windows.length, 0);
  f.choices.file = path.join(f.dir, 'source.docx'); await fs.writeFile(f.choices.file, 'SOURCE');
  await assert.rejects(() => f.service.exportPdf(document()), /PDF|pdf/);
  assert.equal(await fs.readFile(f.choices.file, 'utf8'), 'SOURCE');
  assert.equal(f.windows.length, 0);
});

test('overwriting PDF creates a verified recovery copy and a racing external edit prevents replacement', async t => {
  const f = await fixture(t), old = Buffer.from('%PDF-1.4\nOLD\n%%EOF');
  await fs.writeFile(f.choices.file, old);
  const result = await f.service.exportPdf(document());
  assert.deepEqual(await fs.readFile(result.backupPath), old);
  assert.deepEqual(await fs.readFile(f.choices.file), pdf);
  const raced = Buffer.from('%PDF-1.4\nOTHER\n%%EOF');
  const g = await fixture(t, { createWindow: options => {
    const win = new EventEmitter(); win.webContents = new EventEmitter();
    Object.assign(win.webContents, { setWindowOpenHandler() {}, executeJavaScript: async () => {},
      printToPDF: async () => { await fs.writeFile(g.choices.file, raced); return pdf; } });
    win.loadFile = async () => {}; win.isDestroyed = () => false; win.close = () => win.emit('closed');
    return win;
  } });
  await fs.writeFile(g.choices.file, old);
  await assert.rejects(() => g.service.exportPdf(document()), /变化|修改/);
  assert.deepEqual(await fs.readFile(g.choices.file), raced);
});

test('invalid PDF bytes and exclusive-operation conflicts fail without output', async t => {
  const f = await fixture(t, { pdfBytes: Buffer.from('not a pdf') });
  await assert.rejects(() => f.service.exportPdf(document()), /PDF|pdf/);
  await assert.rejects(() => fs.stat(f.choices.file), { code: 'ENOENT' });
  assert.equal(f.windows[0].destroyed, true);
  let release;
  const g = await fixture(t, { onDialog: () => new Promise(resolve => { release = resolve; }) });
  const first = g.service.exportPdf(document());
  await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(() => g.service.exportPdf(document()), /正在/);
  release(); await first;
});
