// Generate a reviewable native-DOCX fixture for the root agent's serial Word QA.
// Usage: node scripts/field-layout-fixture.cjs --out <new.docx>
// Existing output files are never overwritten. This does not launch a GUI.
const fs = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

async function createFieldLayoutFixture() {
  const { Editor } = await import('superdoc/super-editor');
  const { TextSelection } = await import('@tiptap/pm/state');
  const JSZip = (await import('jszip')).default;
  const adapter = await import(pathToFileURL(path.resolve(__dirname, '../src/field-layout.js')).href);
  const originalBytes = await fs.readFile(path.resolve(__dirname, '../public/samples/basic.docx'));
  const editor = await Editor.open(originalBytes, { telemetry: { enabled: false } });
  const paragraph = text => editor.schema.nodeFromJSON({ type: 'paragraph', content: [{ type: 'run', content: [{ type: 'text', text,
    marks: [{ type: 'textStyle', attrs: { fontFamily: 'Consolas', eastAsiaFontFamily: '宋体', fontSize: '12pt' } }] }] }] });
  try {
    const source = ['课程名称：自然语言处理____', '班级：________', '指导教师：________', '报告人：张三____  学号：20260001____'];
    const nodes = source.map(paragraph), end = nodes.reduce((sum, node) => sum + node.nodeSize, 0);
    editor.dispatch(editor.state.tr.replaceWith(0, editor.state.doc.firstChild.nodeSize, nodes));
    editor.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 1, end - 1)));
    const snapshot = adapter.captureFieldRegion(editor);
    if (!snapshot) throw new Error('Fixture did not produce a supported field region');
    const field = (label, value, startTwips = 1600, endTwips = 7000) => ({ label, value, startTwips, endTwips, labelAlignment: 'distribute' });
    const fields = [[field('课程名称：', '自然语言处理')], [field('班级：', '')], [field('指导教师：', '')],
      [field('报告人：', '张三', 1200, 3600), field('学号：', '20260001', 4700, 7200)]];
    const intent = { version: 1, rows: snapshot.payload.paragraphs.map((p, index) => ({ paragraphId: p.paragraphId, fields: fields[index] })) };
    const plan = adapter.fieldLayoutPlanFromIntent(snapshot, intent), preview = adapter.prepareFieldLayout(editor, snapshot, plan);
    adapter.applyFieldLayout(editor, snapshot, plan);
    const exported = await editor.exportDocx({ triggerDownload: false });
    const bytes = Buffer.from(exported instanceof Blob ? await exported.arrayBuffer() : exported);
    const outputZip = await JSZip.loadAsync(bytes), originalZip = await JSZip.loadAsync(originalBytes);
    const documentXml = await outputZip.file('word/document.xml').async('string');
    let mediaPreserved = true;
    for (const name of Object.keys(originalZip.files).filter(name => name.startsWith('word/media/') && !originalZip.files[name].dir)) {
      const before = await originalZip.file(name).async('nodebuffer'), after = await outputZip.file(name).async('nodebuffer');
      if (!before.equals(after)) mediaPreserved = false;
    }
    const reopened = await Editor.open(bytes, { telemetry: { enabled: false } });
    try {
      if (editor.state.doc.textContent !== reopened.state.doc.textContent) throw new Error('Exporter/importer content mismatch');
      const generated = reopened.state.doc.content.content.slice(0, fields.length * 2 - 1);
      if (generated.some((node, index) => node.type.name !== (index % 2 ? 'paragraph' : 'table'))) throw new Error('Field tables lack native separator paragraphs');
      const separators = generated.filter((_, index) => index % 2), tables = generated.filter((_, index) => index % 2 === 0);
      for (const node of separators) {
        const spacing = node.attrs.paragraphProperties?.spacing;
        if (node.textContent || !spacing || Number(spacing.before) !== 0 || Number(spacing.after) !== 0 ||
            Number(spacing.line) !== 1 || spacing.lineRule !== 'exact') throw new Error('Field separator is not empty with exact one-twip spacing');
      }
      return { bytes, report: { fixture: 'model-intent/native-field-layout', validation: 'headless-exporter-importer; Word GUI not run',
        source, payload: snapshot.payload, intent, plan, preview, mediaPreserved,
        fixedTableCount: (documentXml.match(/w:tblLayout[^>]*w:type="fixed"/g) ?? []).length,
        separatorParagraphCount: separators.length, separatorSpacing: { before: 0, after: 0, line: 1, lineRule: 'exact', unit: 'twips' },
        columnGridsTwips: tables.map(table => table.attrs.grid.map(column => Number(column.col))),
        text: reopened.state.doc.textContent, byteLength: bytes.length } };
    } finally { reopened.destroy(); }
  } finally { editor.destroy(); }
}

async function createFieldLayoutBoundaryFixture() {
  const { Editor } = await import('superdoc/super-editor');
  const { TextSelection } = await import('@tiptap/pm/state');
  const adapter = await import(pathToFileURL(path.resolve(__dirname, '../src/field-layout.js')).href);
  const editor = await Editor.open(await fs.readFile(path.resolve(__dirname, '../public/samples/basic.docx')), { telemetry: { enabled: false } });
  try {
    let original;
    editor.state.doc.forEach(node => { if (!original && node.type.name === 'table') original = node; });
    if (!original) throw new Error('Missing ordinary fixture table');
    const field = editor.schema.nodeFromJSON({ type: 'paragraph', content: [{ type: 'run', content: [{ type: 'text', text: '课程名称：数据库____' }] }] });
    editor.dispatch(editor.state.tr.replaceWith(0, editor.state.doc.content.size, [original, field, original]));
    editor.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, original.nodeSize + 1)));
    const snapshot = adapter.captureFieldRegion(editor);
    const intent = { version: 1, rows: [{ paragraphId: snapshot.payload.paragraphs[0].paragraphId, fields: [{ label: '课程名称：', value: '数据库', startTwips: 1600, endTwips: 7000, labelAlignment: 'distribute' }] }] };
    adapter.applyFieldLayout(editor, snapshot, adapter.fieldLayoutPlanFromIntent(snapshot, intent));
    const blob = await editor.exportDocx({ triggerDownload: false });
    return { bytes: Buffer.from(blob instanceof Blob ? await blob.arrayBuffer() : blob), report: {
      fixture: 'existing-table / generated-field / existing-table', inference: false,
      expectedTableCount: 3, originalGridTwips: original.attrs.grid.map(column => column.col), fieldGridTwips: [1600, 5400],
      originalText: original.textContent,
    } };
  } finally { editor.destroy(); }
}

module.exports = { createFieldLayoutFixture, createFieldLayoutBoundaryFixture };
if (require.main === module) {
  (async () => {
    const args = process.argv.slice(2), index = args.indexOf('--out');
    if (index < 0 || !args[index + 1] || args.includes('--help')) {
      console.log('Usage: node scripts/field-layout-fixture.cjs [--boundary] --out <new.docx>'); return;
    }
    const outputPath = path.resolve(args[index + 1]);
    if (path.extname(outputPath).toLowerCase() !== '.docx') throw new Error('--out must be a new .docx path');
    const { bytes, report } = await (args.includes('--boundary') ? createFieldLayoutBoundaryFixture() : createFieldLayoutFixture());
    await fs.mkdir(path.dirname(outputPath), { recursive: true });
    await fs.writeFile(outputPath, bytes, { flag: 'wx' });
    await fs.writeFile(`${outputPath}.json`, JSON.stringify(report, null, 2), { flag: 'wx' });
    console.log(JSON.stringify({ outputPath, reportPath: `${outputPath}.json`, fixedTableCount: report.fixedTableCount,
      separatorParagraphCount: report.separatorParagraphCount, columnGridsTwips: report.columnGridsTwips,
      mediaPreserved: report.mediaPreserved, byteLength: bytes.length, validation: report.validation }));
  })().catch(error => { console.error(error.message); process.exitCode = 1; });
}
