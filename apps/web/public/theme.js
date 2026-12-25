/* Applies the stored or system appearance before first paint. Kept as an external
   file because the local server's Content-Security-Policy blocks inline scripts. */
(function () {
  var stored = null;
  try { stored = window.localStorage.getItem('algonney-theme'); } catch (error) { /* storage unavailable */ }
  var dark = stored ? stored === 'dark' : false;
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', dark ? '#161210' : '#FDFBF7');
})();
