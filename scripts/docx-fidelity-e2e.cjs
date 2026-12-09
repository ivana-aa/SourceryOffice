// Generate a synthetic document and exercise the normal Electron open/save path.
// SO_PLAYWRIGHT can point to a local playwright-core installation.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const JSZip = require('jszip');
const { _electron } = require(process.env.SO_PLAYWRIGHT ?? 'playwright-core');
const { makeFidelityFixture, hangingLines } = require('./fixtures/docx-fidelity.cjs');

async function run() {
  const root = path.resolve(__dirname, '..');
  const out = process.env.SO_FIDELITY_EVIDENCE ?? await fs.mkdtemp(path.join(os.tmpdir(), 'so-docx-fidelity-'));
  await fs.mkdir(out, { recursive: true });
  const source = path.join(out, 'fidelity.docx');
  const bytes = await makeFidelityFixture();
  await fs.writeFile(source, bytes);
  const env = { ...process.env, SO_TEST_HIDDEN: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({
    cwd: root,
    executablePath: process.env.SO_ELECTRON ?? require('electron'),
    args: [root, source, '--inspect-document-api', '--user-data-dir=' + path.join(out, 'profile')],
    env,
    timeout: 60_000,
  });
  try {
    const page = await app.firstWindow();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await app.evaluate(({ dialog }) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [globalThis.fidelityPath] });
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: globalThis.fidelityPath });
    });
    const setPath = target => app.evaluate((_electron, value) => { globalThis.fidelityPath = value; }, target);
    const waitForOpen = target => page.waitForFunction(
      name => window.officeDemo?.documents.some(doc => doc.active && doc.name === name) && !document.querySelector('#save').disabled,
      path.basename(target), { timeout: 45_000 });
    const nativeOpen = async target => {
      await setPath(target);
      await page.locator('#open').evaluate(button => button.click());
      await waitForOpen(target);
    };
    const saveAs = async name => {
      const target = path.join(out, name);
      await setPath(target);
      await page.locator('#save-as').evaluate(button => button.click());
      await waitForOpen(target);
      return target;
    };
    const closeActive = () => page.evaluate(async () => {
      const active = officeDemo.documents.find(doc => doc.active);
      if (!active || active.dirty) throw new Error('Expected a saved tab before reopening');
      await officeDemo.closeTab(active.id);
      if (officeDemo.documents.some(doc => doc.id === active.id)) throw new Error('Tab did not close');
    });
    const readLayout = async () => {
      await page.evaluate(async () => {
        officeDemo.engine.setZoom(100);
        document.activeElement?.blur();
        await document.fonts.ready;
      });
      await page.waitForFunction(() => window.officeDemo?.engine.activeEditor.presentationEditor.getLayoutSnapshot()?.layout.pages.length >= 3);
      return page.evaluate(() => {
        const editor = officeDemo.engine.activeEditor;
        const snapshot = editor.presentationEditor.getLayoutSnapshot();
        const result = {};
        const visibleLines = [...document.querySelectorAll('#documents .engine-stage .superdoc-line')];
        const record = (blocks, measures) => blocks.forEach((block, index) => {
          const measure = measures[index];
          if (block.kind === 'table') {
            block.rows.forEach((row, rowIndex) => row.cells.forEach((cell, cellIndex) => {
              record(cell.blocks ?? [], measure.rows[rowIndex].cells[cellIndex].blocks ?? []);
            }));
          }
          if (block.kind !== 'paragraph') return;
          const text = block.runs.map(run => run.text ?? '').join('');
          const anchor = text.match(/Fidelity[A-Za-z]+/)?.[0];
          if (!anchor) return;
          const lineIndex = visibleLines.findIndex(element => element.textContent.includes(anchor));
          const line = visibleLines[lineIndex];
          const run = [...(line?.querySelectorAll('.superdoc-text-run') ?? [])]
            .find(element => element.textContent.includes(anchor));
          result[anchor] = {
            page: Number(line?.closest('.superdoc-page')?.dataset.pageIndex) + 1,
            color: run ? getComputedStyle(run).color : null,
            lines: measure?.lines.map(({ lineHeight, toRun, toChar }) => ({ lineHeight, toRun, toChar })),
            lineText: measure?.lines.map(({ fromRun, fromChar, toRun, toChar }) =>
              block.runs.slice(fromRun, toRun + 1).map((run, offset) =>
                (run.text ?? '').slice(offset === 0 ? fromChar : 0, fromRun + offset === toRun ? toChar : undefined)).join('')),
            ...(anchor === 'FidelityWrap' ? { paintedText: visibleLines.slice(lineIndex, lineIndex + 3).map(node => node.textContent) } : {}),
            ...(anchor === 'FidelityHang' ? { paintedText: visibleLines.slice(lineIndex - 1, lineIndex + 1).map(node => node.textContent) } : {}),
            grid: block.attrs?.spacing?.gridLinePitch ?? null,
          };
        });
        record(snapshot.blocks, snapshot.measures);
        return { pages: snapshot.layout.pages.length, anchors: result };
      });
    };

    await waitForOpen(source);
    const light = await readLayout();
    await page.locator('[data-interface-theme="dark"]').evaluate(button => button.click());
    assert.equal(await page.locator('html').getAttribute('data-so-theme'), 'dark');
    const dark = await readLayout();
    const zero = await saveAs('fidelity-zero.docx');
    await closeActive();
    await nativeOpen(source);
    await page.evaluate(() => {
      const editor = officeDemo.engine.activeEditor;
      let end;
      editor.state.doc.descendants((node, pos) => {
        if (node.isText && node.text === 'FidelityEdit') end = pos + node.nodeSize;
      });
      if (end == null) throw new Error('Edit anchor missing');
      editor.view.dispatch(editor.state.tr.insertText(' revised', end));
    });
    const edited = await saveAs('fidelity-edited.docx');
    await closeActive();
    await nativeOpen(zero);
    const reopenedZero = await readLayout();
    await closeActive();
    await nativeOpen(edited);
    const reopened = await readLayout();
    const report = { light, dark, reopenedZero, reopened };
    await fs.writeFile(path.join(out, 'layout.json'), JSON.stringify(report, null, 2));
    console.log(out);

    const { anchors } = light;
    assert.equal(anchors.FidelityCover.page, 1);
    assert.equal(anchors.FidelityHeading.page, 2);
    assert.equal(anchors.FidelityHeading.color, 'rgb(0, 0, 0)');
    assert.equal(anchors.FidelityRGB.color, 'rgb(54, 129, 87)');
    assert.equal(anchors.FidelityAuto.color, 'rgb(0, 0, 0)');
    assert.equal(anchors.FidelityTheme.color, 'rgb(36, 104, 172)');
    assert.equal(anchors.FidelityShade.color, 'rgb(18, 52, 86)');
    assert.equal(anchors.FidelityLink.color, 'rgb(40, 41, 48)');
    assert.equal(anchors.FidelityWrap.grid, 24);
    assert.deepEqual(anchors.FidelityWrap.lineText, [
      'FidelityWrap 中英文混排。 A short mixed paragraph with ',
      'numbers 12345 and punctuation。 中文字体回退与换行。 ',
      'EndMarker',
    ]);
    assert.deepEqual(anchors.FidelityWrap.paintedText, anchors.FidelityWrap.lineText);
    assert.equal(anchors.FidelityWrap.page, 2);
    assert.equal(anchors.FidelityWrap.lines[0].lineHeight, 36);
    assert.equal(anchors.FidelityExact.lines[0].lineHeight, 200 / 15);
    assert.equal(anchors.FidelityMinimum.lines[0].lineHeight, 48);
    assert.equal(anchors.FidelityNoSnap.grid, null);
    assert.equal(anchors.FidelitySecondSection.grid, null);
    assert.ok(anchors.FidelityBreak.page > anchors.FidelitySecondSection.page);
    assert.equal(anchors.FidelityHang.page, anchors.FidelityBreak.page);
    assert.deepEqual(anchors.FidelityHang.lineText, hangingLines);
    assert.deepEqual(anchors.FidelityHang.paintedText, hangingLines);
    assert.deepEqual(dark, light);
    for (const layout of [reopenedZero, reopened]) {
      assert.equal(layout.pages, light.pages);
      for (const key of ['FidelityHeading', 'FidelityWrap', 'FidelityTheme', 'FidelityShade', 'FidelityAuto', 'FidelityLink', 'FidelityHang']) {
        assert.deepEqual(layout.anchors[key], anchors[key], key);
      }
    }
    for (const [target, changed] of [[zero, false], [edited, true]]) {
      const xml = await JSZip.loadAsync(await fs.readFile(target));
      const body = await xml.file('word/document.xml').async('string');
      const styles = await xml.file('word/styles.xml').async('string');
      assert.match(body, /<w:docGrid\b[^>]*w:linePitch="360"/);
      assert.match(body, /<w:pStyle\b[^>]*w:val="27"/);
      assert.match(body, /<w:color\b[^>]*w:val="auto"/);
      assert.match(body, /<w:color\b[^>]*w:themeColor="accent1"/);
      assert.match(body, /<w:color\b[^>]*w:themeShade="80"/);
      assert.match(body, /<wp:extent\b[^>]*cx="282575"[^>]*cy="163725"/);
      assert.equal((styles.match(/<w:name\b[^>]*w:val="heading 3"/gi) ?? []).length, 1);
      assert.equal(body.includes(' revised'), changed);
    }
    assert.deepEqual(await fs.readFile(source), bytes);
    assert.deepEqual(errors, []);
    console.log('DOCX fidelity checks passed');
  } finally {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(window => window.destroy())).catch(() => {});
    await app.close().catch(() => {});
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
