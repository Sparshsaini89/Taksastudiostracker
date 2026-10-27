// Light/dark theme. Loaded in <head> before the page draws, so there is no flash of the wrong theme.
// Follows the system setting until the toggle is used; the choice is remembered in this browser.
(function () {
  var KEY = 'taksa-theme';
  var root = document.documentElement;
  var media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  function saved() { try { var v = localStorage.getItem(KEY); return v === 'light' || v === 'dark' ? v : null; } catch (e) { return null; } }
  function apply(theme) {
    root.setAttribute('data-theme', theme);
    var btn = document.getElementById('theme-toggle');
    if (btn) {
      var next = theme === 'dark' ? 'light' : 'dark';
      btn.setAttribute('aria-label', 'Switch to ' + next + ' mode');
      btn.title = 'Switch to ' + next + ' mode';
    }
  }
  apply(saved() || (media && media.matches ? 'dark' : 'light'));
  if (media && media.addEventListener) media.addEventListener('change', function (e) { if (!saved()) apply(e.matches ? 'dark' : 'light'); });
  document.addEventListener('DOMContentLoaded', function () {
    var btn = document.getElementById('theme-toggle');
    if (!btn) return;
    apply(root.getAttribute('data-theme'));
    btn.addEventListener('click', function () {
      var next = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      try { localStorage.setItem(KEY, next); } catch (e) { /* still switches for this visit */ }
      apply(next);
    });
  });
})();
