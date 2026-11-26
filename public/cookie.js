/* ustada çerez bilgilendirme bandı: yalnızca zorunlu çerezler; tercih localStorage'da ('ustada-cookie-ok'). */
(function () {
  var KEY = 'ustada-cookie-ok';
  function get() { try { return localStorage.getItem(KEY); } catch (e) { return null; } }
  function set() { try { localStorage.setItem(KEY, String(Date.now())); } catch (e) {} }
  function init() {
    var bar = document.getElementById('cookieBar');
    if (!bar) return;
    function show(v) { bar.hidden = !v; document.documentElement.classList.toggle('has-cookie-banner', !!v); }
    show(!get());
    var ok = document.getElementById('cookieOk');
    if (ok) ok.addEventListener('click', function () { set(); show(false); });
    document.addEventListener('click', function (e) {
      var a = e.target.closest && e.target.closest('[data-cookie-settings]');
      if (a) { e.preventDefault(); show(true); }
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
