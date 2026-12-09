import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { JSDOM } from 'jsdom';
import {toolbarTexts} from '../src/ui-language.js';
import { REPLACED_TOOLBAR_ITEMS } from '../src/format-library-ui.js';

const require = createRequire(import.meta.url);
const { createWorkspaceFiles } = require('../desktop/workspace-files.cjs');
const main = await fs.readFile(new URL('../src/main.js', import.meta.url), 'utf8');
const basic = await fs.readFile(new URL('../public/samples/basic.docx', import.meta.url));
// Exercise the production operation itself without starting Electron, native
// dialogs or automatic application startup. Only the surrounding UI/kernel
// readiness boundary is substituted; file-token lifetime uses the real router.
const start = main.indexOf('async function openDocument(');
const end = main.indexOf('\nasync function run(', start);
assert.ok(start >= 0 && end > start, 'openDocument production entry point exists');
const openDocumentSource = main.slice(start, end);

async function fixture({ importFails = false, existing = false } = {}) {
  const dom = new JSDOM('<!doctype html><body><div id="opening"></div><div id="documents"></div><div id="toolbar-area"></div><div id="viewport"></div><div id="preview-card"></div><span id="filename"></span><pre id="structure"></pre><ol id="log"></ol></body>');
  const document = dom.window.document, $ = id => document.getElementById(id);
  const files = createWorkspaceFiles({ backupDir: new URL('../.local/rollback-tests/', import.meta.url).pathname,
    dialogs: { open: async () => null, save: async () => null } });
  const oldIdentity = await files.unsaved('old.docx');
  const existingIdentity = existing ? await files.unsaved('already-open.docx') : null;
  function makeRecord(identity) {
    const host = document.createElement('div'), toolbar = document.createElement('div');
    host.className = 'engine-stage'; $('documents').append(host); $('toolbar-area').append(toolbar);
    let state = { ...identity, dirty: true, busy: false };
    return { id: randomUUID(), host, toolbar, name: identity.name, dirty: true,
      scrollTop: 0, scrollLeft: 0, log: ['unsaved content retained'], dispose() {},
      session: { status: () => ({ revision: 1 }), changed() {} },
      controller: { status: () => ({ ...state }), adopt(value) { state = { ...value, dirty: false, busy: false }; } },
      engine: { config: { documentMode: 'editing' }, destroyed: false,
        activeEditor: { state: {}, presentationEditor: { focus() {} } },
        setDocumentMode(mode) { this.config.documentMode = mode; }, getZoom: () => 1,
        destroy() { this.destroyed = true; } } };
  }
  const old = makeRecord(oldIdentity), alreadyOpen = existing ? makeRecord(existingIdentity) : null;
  const candidateRecord = makeRecord({ token: null, name: 'new.docx' });
  // A real candidate starts detached from the registry and owns newly staged
  // nodes created by openDocument, rather than these fixture placeholder nodes.
  candidateRecord.host.remove(); candidateRecord.toolbar.remove(); candidateRecord.engine = null;
  candidateRecord.dirty = false;
  const documents = alreadyOpen ? [old, alreadyOpen] : [old];
  let newIdentity = null, activationCalls = 0, createdCandidate = null;
  const integration = { setEditor() {} };
  const scope = {
    document, crypto: { randomUUID }, Blob, Uint8Array, setTimeout, clearTimeout, toolbarTexts, REPLACED_TOOLBAR_ITEMS,
    loading: false, operationBusy: false, tableDrawing: null, closingWorkspace: false,
    activeRecord: old, engine: old.engine, currentHost: old.host, currentToolbar: old.toolbar,
    session: old.session, fileController: old.controller, documentName: old.name, dirty: true, pendingId: null,
    documents, $, refresh() {}, renderTabs() {}, publishState() {}, invalidate() {},
    detachImeAnchor() {}, attachImeAnchor: () => () => {},
    formatPanel: integration, basicWorkbench: integration, pasteOptions: integration, highlightMemory: integration,
    agentPanel:integration,typographyUi:integration,formatLibraryUi:integration,imageResize:integration,imageMove:integration,tableEditing:integration,tableResize:integration,fieldLayout:{attachFieldLayoutInput:()=>()=>{}},
    desktop: {
      async unsaved(name) { newIdentity = await files.unsaved(name); return newIdentity; },
      release: request => files.release(request),
    },
    createRecord: () => candidateRecord,
    SuperDoc: class {
      constructor(options) {
        this.activeEditor = { presentationEditor: {} }; this.config = { documentMode: 'editing' };
        this.destroyed = false; createdCandidate = this;
        queueMicrotask(() => importFails ? options.onContentError({ error: new Error('native import failed') }) : options.onReady());
      }
      destroy() { this.destroyed = true; }
    },
    attachProtectionGuard: () => ({ initiallyProtected: false, destroy() {} }),
    attachTableDiagonals: () => () => {}, attachPageSettings: () => () => {},
    activateRecord(record) {
      if (scope.activeRecord && scope.activeRecord !== record) scope.activeRecord.host.hidden = true;
      scope.activeRecord = record; scope.engine = record.engine;
      scope.currentHost = record.host; scope.currentToolbar = record.toolbar;
      scope.session = record.session; scope.fileController = record.controller;
      scope.documentName = record.name; scope.dirty = record.dirty;
      // Reproduce failure after the real activation entry point has already
      // changed active globals. A rollback activation of the old record works.
      if (++activationCalls === 1) throw new Error('activation integration failed');
      record.host.hidden = false; record.toolbar.hidden = false;
    },
    notify() {}, record() {},
  };
  vm.createContext(scope);
  vm.runInContext(openDocumentSource + ';globalThis.openUnderTest = openDocument;', scope);
  return { dom, files, scope, old, alreadyOpen, candidateRecord,
    get newIdentity() { return newIdentity; }, get candidate() { return createdCandidate; },
    open: () => scope.openUnderTest(new Blob([new Uint8Array([80, 75, 3, 4])]), 'new.docx',
      existing ? { activate: async () => ({ ...existingIdentity, existing: true }) } : {}),
    async assertAuthorized(identity) { assert.equal((await files.save({ token: identity.token, bytes: basic })).canceled, true); },
    assertOldActive() {
      assert.equal(scope.activeRecord, old, 'the old document is active again');
      assert.equal(scope.engine, old.engine, 'the active engine belongs to the old document');
      assert.equal(old.engine.destroyed, false, 'the existing native editor survives');
      assert.equal(old.dirty, true, 'unsaved old content remains dirty');
      assert.equal(scope.loading, false, 'the failed open no longer locks the workspace');
    },
    close() { dom.window.close(); },
  };
}

test('a failure after new record activation rolls back the registry and active engine and revokes only the new token', async () => {
  const f = await fixture();
  try {
    await assert.rejects(f.open(), /activation integration failed/);
    assert.deepEqual(f.scope.documents, [f.old], 'failed candidate is removed from the document registry');
    f.assertOldActive();
    assert.equal(f.candidate.destroyed, true);
    assert.ok(f.newIdentity?.token, 'the host had already granted a new token');
    await assert.rejects(f.files.save({ token: f.newIdentity.token, bytes: basic }), /文档会话已失效/);
    await f.assertAuthorized(f.old.controller.status());
  } finally { f.close(); }
});

test('an early native import failure leaves old globals and authorization intact without granting a new token', async () => {
  const f = await fixture({ importFails: true });
  try {
    await assert.rejects(f.open(), /native import failed/);
    assert.deepEqual(f.scope.documents, [f.old]); f.assertOldActive();
    assert.equal(f.newIdentity, null, 'no new capability was granted before import succeeded');
    assert.equal(f.candidate.destroyed, true);
    await f.assertAuthorized(f.old.controller.status());
  } finally { f.close(); }
});

test('a failed duplicate-path activation restores the old record without revoking either existing document token', async () => {
  const f = await fixture({ existing: true });
  try {
    await assert.rejects(f.open(), /activation integration failed/);
    assert.deepEqual(f.scope.documents, [f.old, f.alreadyOpen]); f.assertOldActive();
    assert.equal(f.alreadyOpen.engine.destroyed, false, 'duplicate-path failure never destroys the retained editor');
    assert.equal(f.candidate.destroyed, true, 'only the throwaway importer is destroyed');
    assert.equal(f.newIdentity, null);
    await f.assertAuthorized(f.old.controller.status());
    await f.assertAuthorized(f.alreadyOpen.controller.status());
  } finally { f.close(); }
});
