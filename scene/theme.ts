/** The theme follows the system until the visitor chooses. Both sites share it. */
const system = matchMedia('(prefers-color-scheme: dark)')

export function isDark(): boolean {
  const chosen = document.documentElement.dataset['theme']
  return chosen ? chosen === 'dark' : system.matches
}

export function toggleTheme(): boolean {
  const next = isDark() ? 'light' : 'dark'
  document.documentElement.dataset['theme'] = next
  try {
    localStorage.setItem('kvartal-theme', next)
  } catch {
    // Storage is blocked: the choice lasts until the page is closed.
  }
  return next === 'dark'
}

export function onSystemTheme(listener: (dark: boolean) => void) {
  system.addEventListener('change', () => listener(isDark()))
}
