// Runs before the app bundle so a dark-theme visitor never sees a light frame.
// Mirrors readStoredTheme() and applyTheme() in src/theme/ThemePreference.ts.
;(function () {
  var theme = null
  try {
    theme = window.localStorage.getItem('sweety-theme')
  } catch (error) {
    // Storage is blocked: follow the system preference.
  }
  if (theme !== 'light' && theme !== 'dark') {
    theme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  }
  var root = document.documentElement
  root.dataset.theme = theme
  root.style.colorScheme = theme
  document.querySelectorAll('meta[name="theme-color"]').forEach(function (meta) {
    meta.setAttribute('content', theme === 'dark' ? '#111D1A' : '#F6F4EC')
  })
})()
