// Otomatik çeviri: Google Translate yalnızca kullanıcı bir dil seçince yüklenir (Türkçe = hiçbir şey yüklenmez).
(function () {
  var NAMES = { tr: 'TR', en: 'EN', de: 'DE', ru: 'RU', fa: 'FA', ar: 'AR', el: 'EL', fr: 'FR', uk: 'UK' };
  var RTL = { fa: 1, ar: 1 };
  function getCookie(n) { var m = document.cookie.match(new RegExp('(?:^|; )' + n + '=([^;]*)')); return m ? decodeURIComponent(m[1]) : ''; }
  function setCookie(n, v, days) {
    var e = days ? '; max-age=' + days * 86400 : '; max-age=0';
    document.cookie = n + '=' + encodeURIComponent(v) + '; path=/; samesite=lax' + e + (location.protocol === 'https:' ? '; secure' : '');
  }
  var cur = (getCookie('googtrans').match(/^\/tr\/([a-z]{2})$/) || [])[1] || 'tr';
  if (!NAMES[cur]) cur = 'tr';
  var root = document.querySelector('[data-lang-switch]');
  if (root) {
    var btn = root.querySelector('[data-lang-btn]'), menu = root.querySelector('[data-lang-menu]');
    root.querySelector('[data-lang-cur]').textContent = NAMES[cur];
    var close = function () { menu.hidden = true; btn.setAttribute('aria-expanded', 'false'); };
    btn.addEventListener('click', function (e) { e.stopPropagation(); var o = menu.hidden; menu.hidden = !o; btn.setAttribute('aria-expanded', String(o)); });
    document.addEventListener('click', function (e) { if (!root.contains(e.target)) close(); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') close(); });
    menu.addEventListener('click', function (e) {
      var l = e.target.closest('[data-lang]'); if (!l) return;
      var lang = l.getAttribute('data-lang');
      if (lang === 'tr') setCookie('googtrans', '', 0);
      else setCookie('googtrans', '/tr/' + lang, 365);
      location.reload();
    });
  }
  if (cur === 'tr') return;
  document.documentElement.setAttribute('lang', cur);
  document.documentElement.classList.add('is-translated');
  if (RTL[cur]) document.documentElement.setAttribute('dir', 'rtl');
  if (RTL[cur] && !document.querySelector('link[href*="Vazirmatn"]')) {
    var vf = document.createElement('link'); vf.rel = 'stylesheet'; vf.href = 'https://fonts.googleapis.com/css2?family=Vazirmatn:wght@400;500;600;700&display=swap'; document.head.appendChild(vf);
  }
  window.gtInit = function () {
    new google.translate.TranslateElement({ pageLanguage: 'tr', autoDisplay: false, includedLanguages: Object.keys(NAMES).join(',') }, 'google_translate_element');
  };
  var s = document.createElement('script');
  s.src = 'https://translate.google.com/translate_a/element.js?cb=gtInit';
  s.async = true;
  document.head.appendChild(s);
})();
