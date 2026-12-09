const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const VALID_THEMES = Object.freeze(['system', 'light', 'dark']);
const THEME_COLORS = Object.freeze({
  light: '#f6f5f4',
  dark: '#191919',
});
const DEFAULT_THEME = 'system';
const MAX_BYTES = 4096;

function normalizeTheme(value) {
  return VALID_THEMES.includes(value) ? value : DEFAULT_THEME;
}

function resolveTheme(theme, shouldUseDarkColors = false) {
  const normalized = normalizeTheme(theme);
  if (normalized === 'dark') return 'dark';
  if (normalized === 'light') return 'light';
  return shouldUseDarkColors ? 'dark' : 'light';
}

function themeBackgroundColor(resolvedTheme) {
  return resolvedTheme === 'dark' ? THEME_COLORS.dark : THEME_COLORS.light;
}

function createStartupThemeStore({ filePath, nativeTheme } = {}) {
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath)) {
    throw new TypeError('启动主题文件路径无效');
  }
  let cachedTheme = DEFAULT_THEME;
  let persisted = false;

  const isSystemDark = () => Boolean(nativeTheme?.shouldUseDarkColors);
  const snapshot = () => {
    const resolvedTheme = resolveTheme(cachedTheme, isSystemDark());
    return {
      theme: cachedTheme,
      resolvedTheme,
      backgroundColor: themeBackgroundColor(resolvedTheme),
      persisted,
    };
  };

  function read() {
    cachedTheme = DEFAULT_THEME;
    persisted = false;
    try {
      const stat = fs.lstatSync(filePath);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_BYTES) {
        return snapshot();
      }
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.version === 1 && VALID_THEMES.includes(parsed.theme)) {
        cachedTheme = parsed.theme;
        persisted = true;
      }
    } catch {
      // Missing or invalid theme file safely falls back to the system default.
    }
    return snapshot();
  }

  function write(theme) {
    if (!VALID_THEMES.includes(theme)) {
      throw new Error('界面主题参数无效');
    }
    const dir = path.dirname(filePath);
    const tempPath = path.join(dir, `.ui-theme-${randomUUID()}.tmp`);
    try {
      fs.mkdirSync(dir, { recursive: true });
      try {
        const stat = fs.lstatSync(filePath);
        if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('invalid');
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      fs.writeFileSync(tempPath, JSON.stringify({ version: 1, theme }, null, 2), { flag: 'wx', mode: 0o600 });
      fs.renameSync(tempPath, filePath);
      cachedTheme = theme;
      persisted = true;
      return snapshot();
    } catch {
      throw new Error('界面主题无法安全保存');
    } finally {
      try { fs.rmSync(tempPath, { force: true }); } catch { /* ignore cleanup error */ }
    }
  }

  function additionalArguments() {
    const state = snapshot();
    return [
      `--so-startup-theme=${state.resolvedTheme}`,
      `--so-startup-theme-pref=${state.theme}`,
      `--so-startup-theme-persisted=${state.persisted ? '1' : '0'}`,
    ];
  }

  return {
    read,
    write,
    current: snapshot,
    additionalArguments,
  };
}

module.exports = {
  VALID_THEMES,
  THEME_COLORS,
  DEFAULT_THEME,
  normalizeTheme,
  resolveTheme,
  themeBackgroundColor,
  createStartupThemeStore,
};
