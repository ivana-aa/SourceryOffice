const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const project = require('../package.json');
const lock = require('../package-lock.json').packages;
const [nsisFile, superdocFile, ffmpegFile] = process.argv.slice(2).map(file => path.resolve(file));
const nsisVersion = '3.13';
const superdocCommit = 'd3a669f14e4c00443f9be6fbd8e16cd40d55b831';
const ffmpegCommit = '2b68d2babae73714846961fb0ee47e3b3d2e39a9';
const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const writeJson = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
const run = (command, args, options = {}) => execFileSync(command, args, { cwd: root, ...options });
const copy = (from, to) => {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.cpSync(from, to, { recursive: true });
};
const posix = file => file.split(path.sep).join('/');

assert.equal(process.platform, 'win32');
assert.equal(process.arch, 'x64');
assert.match(process.version, /^v24\./);
assert.match(project.version, /^\d+\.\d+\.\d+$/);
assert.ok(nsisFile && superdocFile && ffmpegFile, 'Pass the NSIS ZIP, SuperDoc and Chromium FFmpeg source paths. See docs/WINDOWS-INSTALLER.md.');
assert.equal(hash(nsisFile), 'ba63dffc4410ee89193e1cb5a41989991bd77c61068da17e3156d136b7b0b3d8');
assert.equal(hash(superdocFile), '5266754002f90ef49710c5b6c7c65ca1ff70bb7ef3f624cf33c86f20eb713e38');
assert.equal(hash(ffmpegFile), '58a060b2ed17044acdb23e6cc173d95aa2cb8c1e19b0e257cecda3a9c08e9e6e');
assert.ok(process.env.npm_execpath, 'Run via npm run installer:win.');
assert.equal(run('git', ['status', '--porcelain']).toString().trim(), '', 'Use a clean source checkout.');
const commit = run('git', ['rev-parse', 'HEAD']).toString().trim();
assert.match(commit, /^[0-9a-f]{40}$/);

const versionedName = `SourceryOffice-${project.version}`;
const out = path.join(root, '.local', `windows-installer-${commit.slice(0, 12)}`);
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.mkdirSync(out); // Refuse to merge the payload with a previous build.
const payload = path.join(out, 'payload');
const app = path.join(payload, 'resources', 'app');
const notices = path.join(app, 'third-party');
const upstreamNotices = new Map([
  ['@hocuspocus/common@2.15.3', 'Hocuspocus-2.15.3-MIT.txt'],
  ['@hocuspocus/provider@2.15.3', 'Hocuspocus-2.15.3-MIT.txt'],
  ['@nodable/entities@3.1.0', 'Nodable-Entities-3.1.0-MIT.txt'],
]);
const tooling = path.join(out, 'tooling');
fs.mkdirSync(tooling);
run('tar.exe', ['-xf', nsisFile, '-C', tooling], { stdio: 'inherit' });
const nsis = path.join(tooling, `nsis-${nsisVersion}`);

// Reinstall from the exact lock before using node_modules or staged renderer output.
function npm(args, env = process.env) {
  run(process.execPath, [process.env.npm_execpath, ...args], { stdio: 'inherit', env });
}
npm(['ci', '--strict-peer-deps']);
run(process.execPath, ['node_modules/electron/install.js'], { stdio: 'inherit' });
npm(['run', 'build'], { ...process.env, VITE_SOURCERYOFFICE_SOURCE_COMMIT: commit });

const electron = path.join(root, 'node_modules', 'electron', 'dist');
assert.equal(fs.readFileSync(path.join(electron, 'version'), 'utf8').trim(), project.devDependencies.electron);
for (const entry of fs.readdirSync(electron)) {
  if (entry === 'resources') continue;
  copy(path.join(electron, entry), path.join(payload, entry === 'electron.exe' ? 'SourceryOffice.exe' : entry));
}
const exe = fs.readFileSync(path.join(payload, 'SourceryOffice.exe'));
assert.equal(exe.readUInt16LE(exe.readUInt32LE(0x3c) + 4), 0x8664, 'Electron payload must be AMD64.');
for (const entry of ['desktop', 'dist', 'docs', 'LICENSE', 'THIRD-PARTY.md', 'licenses']) {
  copy(path.join(root, entry), path.join(app, entry));
}
// The separate source launcher is not used in the installed program.
fs.unlinkSync(path.join(app, 'desktop', 'SourceryOfficeLauncher.cs'));
writeJson(path.join(app, 'package.json'), {
  name: 'sourceryoffice', productName: 'SourceryOffice', version: project.version,
  main: project.main, type: project.type, license: project.license,
});

const runtime = new Set();
function runtimePackage(key) {
  if (runtime.has(key)) return;
  const entry = lock[key];
  assert.ok(entry, `Runtime dependency absent from lock: ${key}`);
  runtime.add(key);
  for (const name of Object.keys(entry.dependencies ?? {})) {
    let folder = key;
    while (folder && !lock[`${folder}/node_modules/${name}`]) {
      folder = folder.includes('/node_modules/') ? folder.slice(0, folder.lastIndexOf('/node_modules/')) : '';
    }
    runtimePackage(folder ? `${folder}/node_modules/${name}` : `node_modules/${name}`);
  }
}
for (const name of ['fast-xml-parser', 'yauzl', 'pdfjs-dist', 'node-readable-to-web-readable-stream', '@thednp/dommatrix']) {
  runtimePackage(`node_modules/${name}`);
}
for (const key of runtime) {
  const from = path.join(root, key);
  const to = path.join(app, key);
  for (const entry of fs.readdirSync(from)) {
    // Nested dependencies are copied explicitly from the lock.
    if (entry !== 'node_modules') copy(path.join(from, entry), path.join(to, entry));
  }
}

const renderer = new Set();
for (const { name, version } of readJson(path.join(app, 'dist', 'renderer-licenses.json'))) {
  const key = Object.keys(lock).find(candidate => (candidate === `node_modules/${name}` ||
    candidate.endsWith(`/node_modules/${name}`)) && lock[candidate].version === version);
  assert.ok(key, `Renderer dependency absent from lock: ${name} ${version}`);
  renderer.add(key);
}
const inventory = [];
for (const key of [...new Set([...runtime, ...renderer])].sort()) {
  const folder = path.join(root, key);
  const metadata = readJson(path.join(folder, 'package.json'));
  const record = lock[key];
  assert.equal(metadata.version, record?.version, key);
  const names = fs.readdirSync(folder, { withFileTypes: true })
    .filter(entry => entry.isFile() && /^(license|copying|notice|copyright|third[-_ ]party)/i.test(entry.name))
    .map(entry => entry.name);
  if (!names.length) {
    const upstreamNotice = upstreamNotices.get(`${metadata.name}@${metadata.version}`);
    assert.ok(upstreamNotice, `No license or notice found: ${key}`);
    names.push(upstreamNotice);
    copy(path.join(app, 'licenses', names[0]), path.join(notices, key, names[0]));
  } else {
    for (const name of names) copy(path.join(folder, name), path.join(notices, key, name));
  }
  inventory.push({ package: metadata.name, version: metadata.version, license: metadata.license ?? record.license,
    location: key, runtime: runtime.has(key), renderer: renderer.has(key), resolved: record.resolved, integrity: record.integrity, notices: names });
}
for (const [source, target] of [['THIRD_PARTY_LICENSES.md', 'SuperDoc-THIRD_PARTY_LICENSES.md'],
  ['shared/font-system/assets/LICENSES.md', 'SuperDoc-font-LICENSES.md']]) {
  const bytes = run('tar.exe', ['-xOf', superdocFile, `docx-editor-${superdocCommit}/${source}`]);
  fs.writeFileSync(path.join(notices, target), bytes);
}
copy(path.join(nsis, 'COPYING'), path.join(notices, `NSIS-${nsisVersion}-COPYING.txt`));
writeJson(path.join(notices, 'inventory.json'), inventory);

const sourceArchive = path.join(out, `${versionedName}-${commit.slice(0, 12)}-source.tar.gz`);
run('git', ['archive', '--format=tar.gz', `--prefix=${versionedName}/`, '-o', sourceArchive, commit]);
const upstreamArchive = path.join(out, `SuperDoc-${superdocCommit}-source.tar.gz`);
copy(superdocFile, upstreamArchive);
const ffmpegArchive = path.join(out, `Chromium-FFmpeg-${ffmpegCommit}-source.tar.gz`);
copy(ffmpegFile, ffmpegArchive);
writeJson(path.join(app, 'release.json'), {
  version: project.version, commit, platform: 'win32-x64', electron: project.devDependencies.electron,
  superdoc: project.dependencies.superdoc, superdocCommit,
  sourceURL: `https://github.com/ivana-aa/SourceryOffice/tree/${commit}`,
  sourceAssets: [sourceArchive, upstreamArchive, ffmpegArchive].map(file => ({ name: path.basename(file), sha256: hash(file) })),
});

const manifest = fs.readdirSync(payload, { recursive: true, withFileTypes: true })
  .filter(file => file.isFile()).map(file => path.join(file.parentPath, file.name)).sort()
  .map(file => ({ path: posix(path.relative(payload, file)), bytes: fs.statSync(file).size, sha256: hash(file) }));
assert.ok(!manifest.some(file => /(^|\/)(?:@openai|@napi-rs|default_app\.asar)(\/|$)/i.test(file.path)), 'Unexpected payload');
writeJson(path.join(out, 'payload-manifest.json'), manifest);
const setup = path.join(out, `${versionedName}-Setup-win-x64.exe`);
run(path.join(nsis, 'makensis.exe'), ['/V3', '/WX', `/DVERSION=${project.version}`, `/DSETUP=${setup}`,
  `/DPAYLOAD=${payload}`, path.join(root, 'scripts', 'windows-installer.nsi')], { stdio: 'inherit' });

const files = [setup, sourceArchive, upstreamArchive, ffmpegArchive];
const hashes = files.map(file => `${hash(file)}  ${path.basename(file)}`);
fs.writeFileSync(path.join(out, 'SHA256SUMS.txt'), hashes.join('\n') + '\n');
console.log(hashes.join('\n'));
console.log(`Output: ${out}`);
