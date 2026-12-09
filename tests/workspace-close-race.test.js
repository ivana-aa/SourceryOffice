import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';
import { randomUUID } from 'node:crypto';
import { createFileController } from '../src/file-controller.js';
import { toolbarTexts } from '../src/ui-language.js';
import { REPLACED_TOOLBAR_ITEMS } from '../src/format-library-ui.js';

const main = await fs.readFile(new URL('../src/main.js', import.meta.url), 'utf8');
const source = (start, end) => main.slice(main.indexOf(start), main.indexOf(end, main.indexOf(start)));
const functions = source('function assertCanSwitch()', 'function activateRecord(') +
  source('async function openNew(', 'async function closeWorkspace(') +
  source('function refresh()', 'function invalidate(') +
  source('async function openDocument(', '\nasync function run(') +
  source('async function loadSample(', 'function download(');
const defer = () => { let resolve, reject; const promise = new Promise((done, fail) => { resolve = done; reject = fail; }); return { promise, resolve, reject }; };
const tick = () => new Promise(resolve => setImmediate(resolve));

function fixture({ lastDocument = false } = {}) {
  const dom = new JSDOM('<!doctype html><body><div id="opening"></div><div id="documents"></div><div id="toolbar-area"></div><div id="viewport"></div><div id="preview-card"></div><span id="filename"></span><pre id="structure"></pre><ol id="log"></ol></body>');
  const document = dom.window.document, elements = new Map();
  const $ = id => document.getElementById(id) ?? (elements.has(id) ? elements.get(id) : (elements.set(id, document.createElement('div')), elements.get(id)));
  const prompt = defer(), release = defer(), trace = [], candidates = [];
  const adapter = { setEditor() {} };
  let scope;
  const desktop = {
    askUnsaved: () => prompt.promise,
    async release() { trace.push('release-start'); await release.promise; trace.push('release-end'); },
    async takeExternalOpen() {
      trace.push('external-taken');
      if (trace.filter(item => item === 'external-taken').length > 1) return { canceled: true };
      return { canceled: false, ticket: 'native-ticket', name: 'external.docx', bytes: new Uint8Array([80, 75, 3, 4]) };
    },
    activate: async () => ({ token: 'external-token', name: 'external.docx', path: 'external.docx' }),
    unsaved: async name => ({ token: 'blank-token', name, path: null }),
  };
  function record(name, dirty = false) {
    const host = document.createElement('div'), toolbar = document.createElement('div');
    host.className = 'engine-stage'; $('documents').append(host); $('toolbar-area').append(toolbar);
    const record = { id: randomUUID(), name, dirty, host, toolbar, log: [], dispose() {},
      session: { status: () => ({ revision: 1 }) },
      engine: { destroyed: false, destroy() { this.destroyed = true; trace.push('destroy:' + name); } } };
    record.controller = createFileController({ host: desktop, editor: { isBusy: () => false, revision: () => 1 },
      onState(state) { record.dirty = state.dirty; scope?.refresh?.(); } });
    record.controller.adopt({ token: name, name, path: name });
    if (dirty) record.controller.changed();
    return record;
  }
  const old = record('dirty.docx', true), other = record('other.docx');
  scope = { document, crypto: { randomUUID }, Blob, Uint8Array, setTimeout, clearTimeout, queueMicrotask, toolbarTexts, REPLACED_TOOLBAR_ITEMS,
    loading: false, operationBusy: false, openingNew: false, closingWorkspace: false, closingRecord: false,
    tableDrawing: adapter, formatPanel: adapter, pasteOptions: adapter, highlightMemory: adapter, basicWorkbench: adapter, imageContext: adapter,imageResize:adapter,imageMove:adapter,tableEditing:adapter,tableResize:adapter,agentPanel:adapter,typographyUi:adapter,formatLibraryUi:adapter,
    fieldLayout:{attachFieldLayoutInput:()=>()=>{}},
    workspaceReady: true, externalPending: false, externalRunning: false, activeRecord: old, engine: old.engine,
    currentHost: old.host, currentToolbar: old.toolbar, fileController: old.controller, session: old.session,
    documentName: old.name, dirty: true, pendingId: null, documents: lastDocument ? [old] : [old, other], desktop, $,
    renderTabs() {}, publishState() {}, notify() {}, record() {}, detachImeAnchor() {},
    attachProtectionGuard: () => ({ initiallyProtected: false, destroy() {} }),
    attachTableDiagonals: () => () => {}, attachPageSettings: () => () => {},
    createRecord() {
      const incoming = { id: randomUUID(), name: '', dirty: false, session: { status: () => ({ revision: 1 }) } };
      incoming.controller = createFileController({ host: { ...desktop, chooseOpen: desktop.takeExternalOpen },
        editor: { isBusy: () => false, revision: () => 1,
          load: (bytes, name, activate) => scope.openDocument(new Blob([bytes]), name, { activate, record: incoming }),
          sample: (name, activate) => {
            trace.push('sample:' + name);
            return scope.openDocument(new Blob([new Uint8Array([80, 75, 3, 4])]), name + '.docx', { activate, record: incoming });
          } },
        onState() { scope.refresh(); } });
      return incoming;
    },
    activateRecord(record) {
      trace.push('activate:' + record.name);
      if (scope.activeRecord && scope.activeRecord !== record) scope.activeRecord.host.hidden = true;
      scope.activeRecord = record; scope.engine = record.engine; scope.fileController = record.controller;
      scope.currentHost = record.host; scope.currentToolbar = record.toolbar; scope.session = record.session;
      scope.documentName = record.name; scope.dirty = record.dirty; record.host.hidden = false;
    },
    SuperDoc: class {
      constructor(options) {
        this.options = options; this.activeEditor = { presentationEditor: {} };
        candidates.push(this); trace.push('candidate-created');
      }
      destroy() { this.destroyed = true; }
    },
  };
  vm.createContext(scope); vm.runInContext(functions, scope);
  return { old, other, scope, prompt, release, trace, candidates,
    close: () => scope.closeRecord(old),
    async dispose() {
      for (const candidate of candidates) candidate.options.onContentError({ error: new Error('fixture cleanup') });
      await tick(); dom.window.close();
    } };
}

test('queued external open waits through the dirty prompt, release and complete tab removal', async () => {
  const f = fixture();
  try {
    const closing = f.close(); f.scope.externalPending = true;
    assert.equal(f.trace.includes('external-taken'), false);
    f.prompt.resolve('discard'); await tick();
    assert.equal(f.trace.includes('release-start'), true);
    assert.equal(f.trace.includes('external-taken'), false, 'external file must remain queued while closing still owns the workspace');
    f.release.resolve(); await closing; await tick();
    assert.equal(f.old.engine.destroyed, true);
    assert.ok(f.trace.indexOf('external-taken') > f.trace.indexOf('destroy:dirty.docx'));
  } finally { f.release.resolve(); await f.dispose(); }
});

test('canceling a dirty close preserves the editor and unlocks later workspace operations', async () => {
  const f = fixture();
  try {
    const closing = f.close();
    assert.throws(() => f.scope.assertCanSwitch(), /等待/);
    assert.equal(f.scope.$('viewport').inert, true);
    f.prompt.resolve('cancel');
    assert.equal(await closing, false);
    assert.equal(f.trace.includes('release-start'), false);
    assert.equal(f.old.engine.destroyed, false); assert.equal(f.old.dirty, true);
    assert.equal(f.scope.activeRecord === f.old, true); assert.equal(f.scope.documents.length, 2);
    assert.equal(f.scope.$('viewport').inert, false);
    assert.doesNotThrow(() => f.scope.assertCanSwitch());
    f.scope.externalPending = true; f.scope.refresh(); await tick();
    assert.equal(f.trace.includes('external-taken'), true, 'queued requests can proceed after a canceled close releases its lock');
  } finally { await f.dispose(); }
});

test('a failed native token release retains the live dirty editor and unlocks the workspace in finally', async () => {
  const f = fixture();
  try {
    const closing = f.close(); f.prompt.resolve('discard'); await tick();
    assert.equal(f.trace.includes('release-start'), true);
    assert.throws(() => f.scope.assertCanSwitch(), /等待/);
    const rejected = assert.rejects(closing, /native release failed/);
    f.release.reject(new Error('native release failed')); await rejected;
    assert.equal(f.old.engine.destroyed, false); assert.equal(f.old.dirty, true);
    assert.equal(f.scope.activeRecord === f.old, true); assert.equal(f.scope.documents.length, 2);
    assert.equal(f.scope.$('viewport').inert, false);
    assert.doesNotThrow(() => f.scope.assertCanSwitch());
    f.scope.externalPending = true; f.scope.refresh(); await tick();
    assert.equal(f.trace.includes('external-taken'), true, 'a failed close must not strand later native open requests');
  } finally { await f.dispose(); }
});

test('closing the final tab creates a blank through the real internal loadSample/openNew path while external opens stay locked', async () => {
  const f = fixture({ lastDocument: true });
  try {
    const closing = f.close(); f.prompt.resolve('discard'); f.release.resolve(); await tick();
    assert.equal(f.old.engine.destroyed, true);
    assert.equal(f.trace.includes('sample:blank'), true, 'internal blank creation must bypass its own enclosing close lock');
    assert.equal(f.candidates.length, 1);
    assert.throws(() => f.scope.assertCanSwitch(), /等待/);
    await f.scope.drainExternal(); assert.equal(f.trace.includes('external-taken'), false);
    f.candidates[0].options.onReady(); assert.equal(await closing, true);
    assert.equal(f.scope.documents.length, 1);
    assert.equal(f.scope.activeRecord.name, 'blank.docx');
    assert.equal(f.scope.activeRecord.engine.destroyed === true, false);
    assert.equal(f.scope.activeRecord.controller.status().token, 'blank-token');
    assert.equal(f.scope.activeRecord.controller.status().path, null);
    assert.equal(f.scope.$('viewport').inert, false);
    assert.doesNotThrow(() => f.scope.assertCanSwitch());
  } finally { await f.dispose(); }
});

test('an external import failing after a tab close cannot reactivate the destroyed former editor', async () => {
  const f = fixture();
  try {
    const closing = f.close(); f.scope.externalPending = true; f.prompt.resolve('discard'); await tick();
    f.release.resolve(); await closing; await tick();
    assert.equal(f.candidates.length, 1);
    f.candidates[0].options.onContentError({ error: new Error('external import failed') }); await tick();
    assert.equal(f.scope.activeRecord === f.other, true, 'failed import must retain the remaining live document');
    assert.equal(f.scope.activeRecord.engine.destroyed, false);
    assert.equal(f.scope.documents.includes(f.old), false);
  } finally { await f.dispose(); }
});
