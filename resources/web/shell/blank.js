(function () {
  if (window !== window.top) return;
  if (window.location.href !== 'about:blank') return;

  function paintBlank() {
    if (document.documentElement) {
      document.documentElement.style.backgroundColor = '#ffffff';
    }
    if (document.body) {
      document.body.style.backgroundColor = '#ffffff';
    }
  }

  paintBlank();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', paintBlank, { once: true });
  }
})();
