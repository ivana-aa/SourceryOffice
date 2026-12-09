import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const scriptSource = fs.readFileSync(
  path.resolve(import.meta.dirname, '../public/startup-theme.js'),
  'utf8',
);

function runStartupScript({ saved = null, prefersDark = false, desktopStartup = null, hasBody = false } = {}) {
  const documentElement = { dataset: {}, style: {} };
  const doc = { documentElement, body: hasBody ? {} : null };
  const win = {
    document: doc,
    localStorage: {
      getItem: key => (key === 'sourceryoffice.settings.v1' ? saved : null),
    },
    matchMedia: query => ({
      matches: query === '(prefers-color-scheme: dark)' ? prefersDark : false,
    }),
    officeDesktop: desktopStartup ? { startupTheme: desktopStartup } : undefined,
    performance: { now: () => 12.5 },
  };
  win.window = win;
  vm.runInNewContext(scriptSource, win);
  return { root: documentElement, probe: win.__soStartupTheme };
}

test('startup-theme.js pre-applies saved dark theme before body exists', () => {
  const { root, probe } = runStartupScript({
    saved: JSON.stringify({ theme: 'dark', reading: { documentTheme: 'light', eyeComfort: false } }),
    prefersDark: false,
  });
  assert.equal(root.dataset.soTheme, 'dark');
  assert.equal(root.style.backgroundColor, '#191919');
  assert.equal(root.style.colorScheme, 'dark');
  assert.equal(root.dataset.soDocumentTheme, undefined);
  assert.equal(probe.theme, 'dark');
  assert.equal(probe.resolvedTheme, 'dark');
  assert.equal(probe.appliedBeforeBody, true);
  assert.equal(probe.source, 'localStorage');
});

test('startup-theme.js pre-applies saved light theme even when OS prefers dark', () => {
  const { root, probe } = runStartupScript({
    saved: JSON.stringify({ theme: 'light' }),
    prefersDark: true,
  });
  assert.equal(root.dataset.soTheme, 'light');
  assert.equal(root.style.backgroundColor, '#f6f5f4');
  assert.equal(probe.theme, 'light');
  assert.equal(probe.resolvedTheme, 'light');
});

test('startup-theme.js resolves system mode from matchMedia on clean first launch', () => {
  const darkResult = runStartupScript({ saved: null, prefersDark: true });
  assert.equal(darkResult.root.dataset.soTheme, 'dark');
  assert.equal(darkResult.probe.theme, 'system');
  assert.equal(darkResult.probe.resolvedTheme, 'dark');

  const lightResult = runStartupScript({ saved: null, prefersDark: false });
  assert.equal(lightResult.root.dataset.soTheme, 'light');
  assert.equal(lightResult.probe.theme, 'system');
  assert.equal(lightResult.probe.resolvedTheme, 'light');
});

test('startup-theme.js falls back to desktop persisted theme when localStorage is empty and ignores corrupt JSON', () => {
  const desktopFallback = runStartupScript({
    saved: '{bad',
    prefersDark: false,
    desktopStartup: { theme: 'dark', resolvedTheme: 'dark', persisted: true },
  });
  assert.equal(desktopFallback.root.dataset.soTheme, 'dark');
  assert.equal(desktopFallback.probe.source, 'desktop');
});
