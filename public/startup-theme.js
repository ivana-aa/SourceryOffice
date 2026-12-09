(() => {
  const SETTINGS_KEY = 'sourceryoffice.settings.v1';
  const VALID = ['system', 'light', 'dark'];
  const COLORS = { light: '#f6f5f4', dark: '#191919' };
  const root = document.documentElement;
  let theme = 'system';
  let source = 'default';

  try {
    const raw = window.localStorage?.getItem(SETTINGS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && VALID.includes(parsed.theme)) {
        theme = parsed.theme;
        source = 'localStorage';
      }
    }
  } catch {
    // Corrupt localStorage falls back safely to desktop snapshot or system default.
  }

  const desktopStartup = window.officeDesktop?.startupTheme;
  if (source === 'default' && desktopStartup && desktopStartup.persisted && VALID.includes(desktopStartup.theme)) {
    theme = desktopStartup.theme;
    source = 'desktop';
  }

  let resolvedTheme;
  if (theme === 'dark' || theme === 'light') {
    resolvedTheme = theme;
  } else {
    const media = window.matchMedia?.('(prefers-color-scheme: dark)');
    if (media && typeof media.matches === 'boolean') {
      resolvedTheme = media.matches ? 'dark' : 'light';
    } else if (desktopStartup && (desktopStartup.resolvedTheme === 'dark' || desktopStartup.resolvedTheme === 'light')) {
      resolvedTheme = desktopStartup.resolvedTheme;
    } else {
      resolvedTheme = 'light';
    }
  }

  const backgroundColor = COLORS[resolvedTheme] ?? COLORS.light;
  root.dataset.soTheme = resolvedTheme;
  root.style.colorScheme = resolvedTheme;
  root.style.backgroundColor = backgroundColor;

  try {
    window.__soStartupTheme = Object.freeze({
      theme,
      resolvedTheme,
      backgroundColor,
      source,
      appliedBeforeBody: !document.body,
      appliedAt: typeof performance !== 'undefined' ? performance.now() : 0,
    });
  } catch {
    // Probe exposure is best-effort only.
  }
})();
