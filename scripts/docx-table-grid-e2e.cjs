// Run after npm run build. SO_PLAYWRIGHT and SO_ELECTRON can select local binaries.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require(process.env.SO_PLAYWRIGHT ?? 'playwright-core');
const { makeTableGridFixture } = require('./fixtures/docx-table-grid.cjs');

const allLines = ['SeamStayOne', 'SeamStayTwo', 'SeamMoveThree'];
const cases = [
  ['grid-on', {}, [allLines.slice(0, 2), allLines.slice(2)]],
  ['paragraph-opt-out', { pictureSnap: false }, [allLines]],
  ['table-opt-out', { tableGrid: false }, [allLines]],
  ['no-grid', { documentGrid: false }, [allLines]],
  ['fixed-line-height', { pictureSpacing: 'exact' }, [allLines]],
];

async function run() {
  const root = path.resolve(__dirname, '..');
  const out = await fs.mkdtemp(path.join(os.tmpdir(), 'so-docx-table-grid-'));
  const files = await Promise.all(cases.map(async ([name, options]) => {
    const file = path.join(out, name + '.docx');
    await fs.writeFile(file, await makeTableGridFixture(options));
    return file;
  }));
  const env = { ...process.env, SO_TEST_HIDDEN: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({
    cwd: root,
    executablePath: process.env.SO_ELECTRON ?? require('electron'),
    args: [root, files[0], '--inspect-document-api', '--user-data-dir=' + path.join(out, 'profile')],
    env,
    timeout: 60_000,
  });
  try {
    const page = await app.firstWindow();
    const errors = [];
    let originalImageSizes;
    page.on('pageerror', error => errors.push(error.message));
    await app.evaluate(({ dialog }) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [globalThis.gridTestPath] });
    });
    for (const [index, [name, , expected]] of cases.entries()) {
      if (index > 0) {
        await app.evaluate((_electron, file) => { globalThis.gridTestPath = file; }, files[index]);
        await page.locator('#open').evaluate(button => button.click());
      }
      await page.waitForFunction(filename => window.officeDemo?.documents.some(doc => doc.active && doc.name === filename)
        && !document.querySelector('#save').disabled, path.basename(files[index]));
      await page.evaluate(async () => {
        officeDemo.engine.setZoom(100);
        document.activeElement?.blur();
        await document.fonts.ready;
      });
      await page.locator('.engine-stage .superdoc-line').filter({ hasText: 'SeamStayOne' }).waitFor({ state: 'attached' });
      const actual = await page.evaluate(() => ({
        lines: Array.from(document.querySelectorAll('.engine-stage .superdoc-page'),
          paper => Array.from(paper.querySelectorAll('.superdoc-table-fragment .superdoc-line'),
            line => line.textContent.trim()).filter(Boolean)),
        images: Array.from(document.querySelectorAll('.engine-stage .superdoc-table-fragment img'), image => {
          const { width, height } = image.getBoundingClientRect();
          return [width, height];
        }),
      }));
      assert.deepEqual(actual.lines, expected, name);
      assert.equal(actual.images.length, 3, name);
      originalImageSizes ??= actual.images;
      assert.deepEqual(actual.images, originalImageSizes, name + ' rendered image sizes');
    }
    assert.deepEqual(errors, []);
    console.log('Verified five exact table-row page boundaries.');
  } finally {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(window => window.destroy())).catch(() => {});
    await app.close();
  }
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
