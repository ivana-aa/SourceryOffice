const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  THEME_COLORS,
  resolveTheme,
  themeBackgroundColor,
  createStartupThemeStore,
} = require('../desktop/startup-theme.cjs');

test('resolveTheme handles dark, light, system and invalid values', () => {
  assert.equal(resolveTheme('dark', false), 'dark');
  assert.equal(resolveTheme('light', true), 'light');
  assert.equal(resolveTheme('system', true), 'dark');
  assert.equal(resolveTheme('system', false), 'light');
  assert.equal(resolveTheme('invalid', true), 'dark');
  assert.equal(themeBackgroundColor('dark'), THEME_COLORS.dark);
  assert.equal(themeBackgroundColor('light'), THEME_COLORS.light);
});

test('createStartupThemeStore defaults to system on clean profile and persists valid theme choices', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'so-startup-theme-'));
  try {
    const filePath = path.join(dir, 'ui-theme.json');
    const nativeTheme = { shouldUseDarkColors: false };
    const store = createStartupThemeStore({ filePath, nativeTheme });

    const initial = store.read();
    assert.deepEqual(initial, {
      theme: 'system',
      resolvedTheme: 'light',
      backgroundColor: THEME_COLORS.light,
      persisted: false,
    });

    const dark = store.write('dark');
    assert.deepEqual(dark, {
      theme: 'dark',
      resolvedTheme: 'dark',
      backgroundColor: THEME_COLORS.dark,
      persisted: true,
    });

    // Fresh store instance reads persisted dark theme even when OS is light
    const reloaded = createStartupThemeStore({ filePath, nativeTheme });
    assert.deepEqual(reloaded.read(), {
      theme: 'dark',
      resolvedTheme: 'dark',
      backgroundColor: THEME_COLORS.dark,
      persisted: true,
    });
    assert.deepEqual(reloaded.additionalArguments(), [
      '--so-startup-theme=dark',
      '--so-startup-theme-pref=dark',
      '--so-startup-theme-persisted=1',
    ]);

    // Switching back to system follows OS dynamically
    reloaded.write('system');
    assert.equal(reloaded.current().resolvedTheme, 'light');
    nativeTheme.shouldUseDarkColors = true;
    assert.equal(reloaded.current().resolvedTheme, 'dark');
    assert.equal(reloaded.current().backgroundColor, THEME_COLORS.dark);

    assert.throws(() => reloaded.write('sepia'), /主题/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('createStartupThemeStore safely falls back to system on corrupt file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'so-startup-theme-corrupt-'));
  try {
    const filePath = path.join(dir, 'ui-theme.json');
    fs.writeFileSync(filePath, '{corrupt json', 'utf8');
    const store = createStartupThemeStore({ filePath, nativeTheme: { shouldUseDarkColors: true } });
    assert.deepEqual(store.read(), {
      theme: 'system',
      resolvedTheme: 'dark',
      backgroundColor: THEME_COLORS.dark,
      persisted: false,
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
