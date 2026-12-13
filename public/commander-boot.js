/* Pre-paint Commander visual preference boot script (CSP 'self' compliant, zero inline script). */
(function () {
  try {
    if (window.localStorage.getItem('cmd_high_contrast') === '1') {
      document.documentElement.dataset.sdContrast = 'high';
    }
  } catch (_) {
    // Restricted or private storage
  }
})();
