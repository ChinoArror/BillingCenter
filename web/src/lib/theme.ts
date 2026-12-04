import { onMounted, onUnmounted, ref } from 'vue';

export const THEME_STORAGE_KEY = 'auth_center_theme';

export type ThemeMode = 'light' | 'dark';

export function resolveInitialTheme(
  search = typeof window !== 'undefined' ? window.location.search : '',
  stored?: string | null,
  prefersDark = false,
): ThemeMode {
  const requested = new URLSearchParams(search).get('theme');
  if (requested === 'light' || requested === 'dark') return requested;
  if (stored === 'light' || stored === 'dark') return stored;
  return prefersDark ? 'dark' : 'light';
}

function readStoredTheme(): string | null {
  try {
    return window.localStorage.getItem(THEME_STORAGE_KEY);
  } catch {
    return null;
  }
}

function hasExplicitThemeChoice(): boolean {
  const requested = new URLSearchParams(window.location.search).get('theme');
  if (requested === 'light' || requested === 'dark') return true;
  const saved = readStoredTheme();
  return saved === 'light' || saved === 'dark';
}

export function useThemeMode() {
  const theme = ref<ThemeMode>('light');
  let mediaQuery: MediaQueryList | null = null;

  function applyTheme(mode: ThemeMode, persist = true) {
    theme.value = mode;
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.theme = mode;
    }
    if (persist && typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(THEME_STORAGE_KEY, mode);
      } catch {
        // Ignore storage errors in restricted contexts
      }
    }
  }

  function handleSystemChange(event: MediaQueryListEvent) {
    if (!hasExplicitThemeChoice()) {
      applyTheme(event.matches ? 'dark' : 'light', false);
    }
  }

  onMounted(() => {
    const prefersDark = Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches);
    const initial = resolveInitialTheme(window.location.search, readStoredTheme(), prefersDark);
    applyTheme(initial, false);

    if (typeof window.matchMedia === 'function') {
      mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
      mediaQuery.addEventListener?.('change', handleSystemChange);
    }
  });

  onUnmounted(() => {
    mediaQuery?.removeEventListener?.('change', handleSystemChange);
  });

  return {
    theme,
    setTheme: (mode: ThemeMode) => applyTheme(mode, true),
  };
}
