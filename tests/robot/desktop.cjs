const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright-core');
const JSZip = require('jszip');
const { XMLParser } = require('fast-xml-parser');

const root = path.resolve(__dirname, '../..');
const installed = process.env.SO_ROBOT_INSTALLED_EXE;
const expectedCommit = process.env.SO_ROBOT_SOURCE_COMMIT;
const [scenario, reportDir] = process.argv.slice(2);
const output = path.resolve(reportDir, scenario);
const marker = 'ROBOT_EDIT_SENTINEL';
const question = 'Robot loopback request';
const reply = 'Robot loopback response';
const sample = path.join(root, 'public/samples/basic.docx');

async function structure(file) {
  const zip = await JSZip.loadAsync(await fs.readFile(file), { checkCRC32: true });
  const xml = async name => {
    const entry = zip.file(name);
    assert.ok(entry, name);
    return entry.async('string');
  };
  const parser = new XMLParser({ ignoreAttributes: false, parseTagValue: false });
  const { 'w:document': document } = parser.parse(await xml('word/document.xml'));
  const body = document['w:body'];
  const paragraphs = Array.isArray(body['w:p']) ? body['w:p'] : [body['w:p']];
  const table = body['w:tbl']['w:tr'].map(row => row['w:tc'].map(cell => {
    const value = cell['w:p']['w:r']['w:t'];
    return typeof value === 'string' ? value : value['#text'];
  }));
  const media = await Promise.all(Object.keys(zip.files).filter(name => /^word\/media\/.+/.test(name))
    .map(async name => createHash('sha256').update(await zip.file(name).async('nodebuffer')).digest('hex')));
  const entries = Object.keys(zip.files);
  const header = await xml(entries.find(name => /^word\/header\d*\.xml$/.test(name)));
  const footer = await xml(entries.find(name => /^word\/footer\d*\.xml$/.test(name)));
  const docXml = await xml('word/document.xml');
  assert.match(await xml('[Content_Types].xml'), /wordprocessingml.document.main\+xml/);
  assert.match(await xml('word/_rels/document.xml.rels'), /relationships\/image/);
  assert.match(header, /OfficeLab · 通用文档/);
  assert.match(footer, /PAGE/);
  assert.match(docXml, /未修改的中文 English 123/);
  assert.match(docXml, /x \+ y = 0/);
  assert.ok(paragraphs.some(p => p['w:pPr']?.['w:pStyle']));
  assert.ok(body['w:sectPr']);
  assert.ok(media.length > 0);
  return { table, media, docXml };
}

async function main() {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'sourceryoffice-robot-'));
  await fs.mkdir(output, { recursive: true });
  const profile = path.join(temp, 'profile');
  const home = path.join(temp, 'home');
  await fs.mkdir(profile);
  await fs.mkdir(home);
  const input = path.join(temp, 'robot-input.docx');
  const other = path.join(temp, 'robot-other.docx');
  await fs.copyFile(sample, input);
  await fs.copyFile(path.join(root, 'public/samples/complex.docx'), other);
  const requests = [];
  const errors = [];
  let application;
  let page;
  const server = http.createServer(async (req, res) => {
    try {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      const chat = Array.isArray(body.tools) && body.tools.length > 0;
      requests.push({ path: req.url, chat, containsQuestion: raw.includes(question), model: body.model });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: {
        role: 'assistant', content: chat ? reply : '{"suggestion":null}',
      } }] }));
    } catch (error) {
      errors.push(error.message);
      res.writeHead(500).end();
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    await fs.writeFile(path.join(profile, 'format-model.json'), JSON.stringify({
      version: 1, endpoint: `http://127.0.0.1:${server.address().port}`, model: 'fixture', encryptedKey: '',
    }));
    await fs.writeFile(path.join(profile, 'model-provider.json'), JSON.stringify({
      version: 1, provider: 'http', model: 'fixture',
    }));
    const env = { ...process.env, CODEX_HOME: home, HOME: home, USERPROFILE: home };
    for (const key of Object.keys(env)) {
      if (/^(ELECTRON_RUN_AS_NODE|OFFICELAB_DEV_URL|SO_TEST_HIDDEN|.*(?:API_KEY|ACCESS_TOKEN|AUTH_TOKEN))$/i.test(key)) delete env[key];
    }
    application = await _electron.launch({
      executablePath: installed || require('electron'), args: [...(installed ? [] : [root]), '--user-data-dir=' + profile, input,
        '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows'], cwd: installed ? path.dirname(installed) : root, env, timeout: 45000,
    });
    if (installed) {
      const identity = await application.evaluate(({ app }) => ({ packaged: app.isPackaged, exe: process.execPath, version: app.getVersion() }));
      assert.equal(identity.packaged, true);
      assert.equal(path.resolve(identity.exe).toLowerCase(), path.resolve(installed).toLowerCase());
      assert.equal(identity.version, process.env.SO_ROBOT_INSTALLED_VERSION);
    }
    await application.evaluate(({ BrowserWindow, dialog, screen }) => {
      globalThis.robotDialogs = { open: [], save: [], prompt: [], used: [] };
      dialog.showOpenDialog = async () => {
        const file = robotDialogs.open.shift();
        if (!file) throw new Error('Unexpected file chooser');
        robotDialogs.used.push('open');
        return { canceled: false, filePaths: [file] };
      };
      dialog.showSaveDialog = async () => {
        const filePath = robotDialogs.save.shift();
        if (!filePath) throw new Error('Unexpected save chooser');
        robotDialogs.used.push('save');
        return { canceled: false, filePath };
      };
      dialog.showMessageBox = async () => {
        const response = robotDialogs.prompt.shift();
        if (response === undefined) throw new Error('Unexpected unsaved-document prompt');
        robotDialogs.used.push('prompt');
        return { response, checkboxChecked: false };
      };
      const area = screen.getPrimaryDisplay().workAreaSize;
      BrowserWindow.getAllWindows()[0].setContentSize(Math.min(area.width, 1440), Math.min(area.height, 900));
    });
    page = await application.firstWindow();
    page.setDefaultTimeout(18000);
    const watch = window => window.on('pageerror', error => errors.push(error.message));
    watch(page);
    assert.equal(new URL(page.url()).protocol, 'app:');
    assert.equal(await page.evaluate(() => typeof window.officeDemo), 'undefined');
    const at = selector => page.locator(selector);
    const active = name => page.waitForFunction(expected =>
      document.querySelector('#filename')?.textContent === expected &&
      !document.querySelector('#save')?.disabled, name);
    const text = value => at('.engine-stage:not(.staging) .superdoc-text-run').filter({ hasText: value }).first();
    const contains = (value, present = true) => text(value).waitFor({ state: present ? 'visible' : 'hidden' });
    const dirty = value => page.waitForFunction(expected =>
      document.querySelector('#revision').textContent.includes('未保存') === expected &&
      !document.querySelector('#save').disabled, value);
    const queue = (kind, file) => application.evaluate((_, args) => robotDialogs[args.kind].push(args.file), { kind, file });
    const open = async file => {
      await queue('open', file);
      await at('#file-menu-button').click();
      await at('#file-menu [data-command="open"]').click();
      await active(path.basename(file));
    };
    const insert = async value => {
      await text('手动输入位置：').click();
      await page.keyboard.press('End');
      await page.keyboard.insertText(value);
      await contains(value);
      await dirty(true);
    };
    const screenshot = (name, target = page) => target.screenshot({ path: path.join(output, name + '.png'), animations: 'disabled' });
    const theme = value => page.waitForFunction(expected => document.documentElement.dataset.soTheme === expected, value);
    const toggle = async value => {
      if (await at('html').getAttribute('data-so-theme') !== value) await at('#so-interface-theme').click();
      await theme(value);
    };
    await active('robot-input.docx');
    await contains('BASELINE_TOKEN');

    if (scenario === 'docx') {
      const before = await structure(input);
      await insert(marker);
      await page.keyboard.press('Control+z');
      await contains(marker, false);
      await page.keyboard.press('Control+y');
      await contains(marker);
      await page.keyboard.press('Control+s');
      await dirty(false);
      const edited = await structure(input);
      assert.match(edited.docXml, /ROBOT_EDIT_SENTINEL/);
      assert.deepEqual(edited.table, before.table);
      assert.deepEqual(edited.media, before.media);
      await page.keyboard.press('Control+w');
      await at('[role="tab"]').filter({ hasText: 'robot-input.docx' }).waitFor({ state: 'detached' });
      await open(input);
      await contains(marker);
      const copy = path.join(output, 'saved-copy.docx');
      await queue('save', copy);
      await page.keyboard.press('Control+Shift+s');
      await active('saved-copy.docx');
      await dirty(false);
      const exported = await structure(copy);
      assert.match(exported.docXml, /ROBOT_EDIT_SENTINEL/);
      assert.deepEqual(exported.table, before.table);
      assert.deepEqual(exported.media, before.media);
    } else if (scenario === 'tabs-find') {
      const tabs = at('#document-tabs [role="tab"]');
      await insert(marker);
      const count = await tabs.count();
      await open(other);
      assert.equal(await tabs.count(), count + 1);
      await contains('合并标题单元格');
      await tabs.filter({ hasText: 'robot-input.docx' }).click();
      await active('robot-input.docx');
      await contains(marker);
      await tabs.filter({ hasText: 'robot-other.docx' }).click();
      await active('robot-other.docx');
      await open(input);
      assert.equal(await tabs.count(), count + 1);
      await contains(marker);
      await page.keyboard.press('Control+f');
      const panel = at('#office-find-dialog');
      await panel.waitFor();
      await at('#find-needle').fill('BASELINE_TOKEN');
      await at('#find-run').click();
      assert.match(await at('#find-status').textContent(), /1\s*\/\s*1/);
      const handle = panel.locator('[data-drag-handle]');
      const before = await panel.boundingBox();
      await handle.press('ArrowLeft');
      assert.ok((await panel.boundingBox()).x < before.x);
      await panel.locator('[data-minimize]').click();
      await panel.waitFor({ state: 'hidden' });
      await at('#office-find-restore').click();
      assert.equal(await at('#find-needle').inputValue(), 'BASELINE_TOKEN');
      await screenshot('find-restored');
      await at('#find-replacement').fill('ROBOT_REPLACEMENT');
      await at('#find-replace-all').click();
      await panel.locator('[data-close]').click();
      await contains('ROBOT_REPLACEMENT');
      await contains('BASELINE_TOKEN', false);
      await page.keyboard.press('Control+z');
      await contains('BASELINE_TOKEN');
      await contains(marker);
      await queue('prompt', 2);
      await page.keyboard.press('Control+w');
      await page.waitForFunction(() => document.querySelector('#filename').textContent === 'robot-input.docx');
      await contains(marker);
      await queue('prompt', 1);
      await page.keyboard.press('Control+w');
      await active('robot-other.docx');
      assert.equal(await tabs.count(), count);
      assert.equal(await application.evaluate(() => robotDialogs.used.filter(kind => kind === 'prompt').length), 2);
      assert.doesNotMatch((await structure(input)).docXml, /ROBOT_EDIT_SENTINEL/);
    } else if (scenario === 'pdf') {
      const original = await fs.readFile(input);
      await insert(marker);
      await page.keyboard.press('Control+p');
      await at('#office-print-dialog').waitFor();
      const opened = application.waitForEvent('window');
      await at('#print-preview').click();
      const preview = await opened;
      await preview.locator('body').getByText(marker, { exact: false }).first().waitFor();
      assert.doesNotMatch(await preview.locator('body').textContent(), /文档工作台/);
      await preview.close();
      const pdf = path.join(output, 'current-unsaved.pdf');
      await queue('save', pdf);
      await at('#print-pdf').click();
      await page.waitForFunction(() => document.querySelector('#status').textContent.includes('交付操作已完成'));
      await dirty(true);
      assert.deepEqual(await fs.readFile(input), original);
      const bytes = await fs.readFile(pdf);
      assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
      assert.match(bytes.subarray(-128).toString(), /%%EOF/);
    } else if (scenario === 'themes') {
      const surfaces = {};
      await page.waitForFunction(() => document.querySelector('.brand-icon')?.naturalWidth > 0);
      await at('#sourcery-settings').click();
      await at('[data-settings-tab="license"]').click();
      assert.match(await at('#settings-license').innerText(), /AGPL-3\.0-only/);
      const repository = 'https://github.com/ivana-aa/SourceryOffice';
      assert.equal(await at('#settings-license code').innerText(), expectedCommit ? `${repository}/tree/${expectedCommit}` : repository);
      await at('#settings-license summary').click();
      assert.match(await at('#settings-license pre').innerText(), /GNU AFFERO GENERAL PUBLIC LICENSE/i);
      await screenshot('license-notice');
      await at('[data-settings-tab="appearance"]').click();
      await at('[data-interface-theme="light"]').click();
      await at('#settings-close').click();
      for (const value of ['light', 'dark']) {
        await toggle(value);
        const workspace = value === 'dark' ? 'rgb(25, 25, 25)' : 'rgb(246, 245, 244)';
        await page.waitForFunction(expected => getComputedStyle(document.querySelector('#viewport')).backgroundColor === expected, workspace);
        const colors = await page.evaluate(() => Object.fromEntries(['#viewport','.statusbar','.superdoc-page']
          .map(selector => [selector, getComputedStyle(document.querySelector(selector)).backgroundColor])));
        surfaces[value] = colors;
        assert.equal(colors['.superdoc-page'], 'rgb(255, 255, 255)');
        assert.equal(colors['#viewport'], workspace);
        assert.equal(colors['.statusbar'], value === 'dark' ? 'rgb(28, 28, 28)' : 'rgb(250, 250, 249)');
        await at('#file-menu-button').click();
        await at('#file-menu [data-command="open"]').waitFor();
        await screenshot(value + '-file-menu');
        await page.keyboard.press('Escape');
        await at('#file-menu').waitFor({ state: 'hidden' });
        await at('#sourcery-settings').click();
        await at('[data-settings-tab="appearance"]').click();
        assert.equal(await at(`[data-interface-theme="${value}"]`).getAttribute('aria-pressed'), 'true');
        await screenshot(value + '-appearance');
        await at('#settings-close').click();
        await contains('BASELINE_TOKEN');
        await dirty(false);
      }
      await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(820, 760));
      await at('#file-menu-button').click();
      await at('#file-menu [data-command="save"]').waitFor();
      await screenshot('narrow-dark');
      await fs.writeFile(path.join(output, 'surfaces.json'), JSON.stringify(surfaces, null, 2));
    } else if (scenario === 'floating-ai') {
      await toggle('dark');
      await at('#agent-message').waitFor();
      await page.waitForFunction(() => !document.querySelector('#agent-composer-model')?.disabled);
      const heading = await at('#workspace-drawer .aside-heading').boundingBox();
      assert.ok(heading, 'chat heading visible');
      const x = heading.x + 85;
      const y = heading.y + 20;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x - 350, y + 130, { steps: 12 });
      await page.waitForFunction(() => document.querySelector('#workspace-drawer').dataset.nativeFloating === 'true');
      const child = application.windows().find(window => new URL(window.url()).pathname === '/floating-chat.html');
      assert.ok(child, 'native Electron child created');
      child.setDefaultTimeout(18000);
      watch(child);
      await child.waitForURL('**/floating-chat.html');
      await child.locator('#agent-message').waitFor({ state: 'attached' });
      await child.waitForFunction(() => document.querySelector('#native-chat-gem img')?.naturalWidth > 0);
      await page.mouse.up();
      const native = () => application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()
        .filter(window => window.getParentWindow()).map(window => ({ id: window.id, visible: window.isVisible() })));
      assert.equal((await native())[0]?.visible, true);
      await child.locator('#agent-message').fill(question);
      await child.locator('#agent-send').click();
      await child.getByText(reply, { exact: true }).waitFor();
      assert.equal(await child.locator('#agent-message').inputValue(), '');
      assert.equal(await at('#agent-messages .agent-message.user').count(), 1);
      assert.equal(requests.filter(request => request.chat && request.containsQuestion && request.model === 'fixture').length, 1);
      assert.equal(await child.evaluate(() => typeof window.officeDesktop), 'undefined');
      for (const value of ['dark', 'light']) {
        await toggle(value);
        await child.waitForFunction(expected => document.documentElement.dataset.soTheme === expected, value);
        const background = await child.locator('#workspace-drawer').evaluate(element => getComputedStyle(element).backgroundColor);
        assert.equal(background, value === 'dark' ? 'rgb(32, 32, 32)' : 'rgb(255, 255, 255)');
        await child.locator('#agent-composer-model').click();
        await child.locator('#agent-composer-model-menu [data-model="fixture"]').waitFor();
        assert.equal(await child.locator('[data-model="fixture"]').getAttribute('aria-checked'), 'true');
        await screenshot(value + '-native-chat', child);
        // The popup overlaps the center of the composer. Use the exposed left edge.
        await child.locator('#agent-message').click({ position: { x: 5, y: 5 } });
        await child.locator('#agent-composer-model-menu').waitFor({ state: 'hidden' });
      }
      const closed = child.waitForEvent('close');
      await child.locator('[data-native-return]').click();
      await page.waitForFunction(() => document.querySelector('main').dataset.sourceryDock === 'right' &&
        !document.querySelector('#workspace-drawer').dataset.nativeFloating);
      await closed;
      assert.deepEqual(await native(), []);
      await contains('BASELINE_TOKEN');
      await dirty(false);
      assert.deepEqual(await fs.readFile(input), await fs.readFile(sample));
      await fs.writeFile(path.join(output, 'loopback-summary.json'), JSON.stringify(requests, null, 2));
    } else {
      throw new Error('Unknown Robot scenario: ' + scenario);
    }
    assert.deepEqual(await application.evaluate(() =>
      ['open', 'save', 'prompt'].map(kind => robotDialogs[kind].length)), [0, 0, 0]);
    assert.deepEqual(errors, []);
  } catch (error) {
    if (application) {
      for (const [index, window] of application.windows().entries()) {
        try {
          const details = await window.evaluate(() => ({
            page: location.pathname, theme: document.documentElement.dataset.soTheme,
            hasComposer: !!document.getElementById('agent-message'),
            native: document.getElementById('workspace-drawer')?.dataset.nativeFloating,
          }));
          await fs.writeFile(path.join(output, 'failure-window-' + index + '.json'), JSON.stringify(details, null, 2));
          if (window !== page) await window.screenshot({ path: path.join(output, 'failure-child-' + index + '.png'), timeout: 3000 });
        } catch {}
      }
    }
    if (page && !page.isClosed()) await page.screenshot({ path: path.join(output, 'failure.png'), timeout: 5000 }).catch(() => {});
    throw error;
  } finally {
    if (application) {
      await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(window => window.destroy())).catch(() => {});
      application.process().kill();
      await application.close().catch(() => {});
    }
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

main().then(() => console.log('Validated ' + scenario), error => {
  console.error(error);
  process.exitCode = 1;
});
