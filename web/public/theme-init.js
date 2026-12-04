(function () {
  try {
    var requested = new URLSearchParams(window.location.search).get('theme');
    var stored = requested === 'light' || requested === 'dark'
      ? requested
      : window.localStorage.getItem('auth_center_theme');
    var theme = stored === 'light' || stored === 'dark'
      ? stored
      : (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    document.documentElement.dataset.theme = theme;
  } catch (_) {}
})();
