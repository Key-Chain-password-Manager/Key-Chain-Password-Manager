(function () {
  const STORAGE_KEY = 'keychain-theme';
  const media = window.matchMedia('(prefers-color-scheme: dark)');

  function readPreference() {
    try {
      return localStorage.getItem(STORAGE_KEY);
    } catch {
      return null;
    }
  }

  function writePreference(value) {
    try {
      localStorage.setItem(STORAGE_KEY, value);
    } catch {
      // Storage can be unavailable in restricted profiles; the theme still
      // applies for this page view.
    }
  }

  function resolve(preference) {
    if (preference === 'light' || preference === 'dark') return preference;
    return media.matches ? 'dark' : 'light';
  }

  function apply(preference) {
    const value = preference || readPreference() || 'system';
    document.documentElement.dataset.theme = resolve(value);
    document.documentElement.dataset.themePreference = value;
    return value;
  }

  // Run immediately so the first paint already uses the saved theme.
  apply();

  media.addEventListener('change', () => {
    if ((document.documentElement.dataset.themePreference || 'system') === 'system') {
      apply('system');
      window.dispatchEvent(new CustomEvent('keychain-theme', { detail: 'system' }));
    }
  });

  window.KeyChainTheme = {
    get() {
      return document.documentElement.dataset.themePreference || 'system';
    },
    set(value) {
      writePreference(value);
      apply(value);
      window.dispatchEvent(new CustomEvent('keychain-theme', { detail: value }));
    },
    toggle() {
      const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
      this.set(next);
      return next;
    },
  };
})();
