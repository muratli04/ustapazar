/* ustada para birimi: sayfadaki "1.250 TL" / "₺1.250" fiyatlarını seçilen para biriminin yaklaşık karşılığına çevirir.
   Fiyatlar TL'dir; ödeme/sipariş/admin sayfalarında hiçbir şey çevrilmez. Kur: /api/kurlar (kur yoksa seçici gizli kalır). */
(function (root, factory) {
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else { root.UstadaCurrency = api; if (typeof document !== 'undefined') api.init(); }
})(typeof self !== 'undefined' ? self : this, function () {
  var CODES = ['TRY', 'GBP', 'EUR', 'USD'];
  var SYMBOL = { TRY: '₺', GBP: '£', EUR: '€', USD: '$' };
  var KEY = 'ustada-currency', RATES_KEY = 'ustada-rates';
  var BLOCKED = /^\/(odeme|admin|makbuz|pro\/(siparis|bakiye|satin-al))/;
  var SKIP = 'script,style,noscript,textarea,input,select,option,code,pre,.notranslate,[translate="no"],[data-no-currency],[contenteditable="true"],.cx';
  var NOTE = 'yaklaşık, kur güncellemesine göre';

  // "1.250 TL", "1.250,50 TL", "250 ₺", "₺1.250"
  var NUM = '(\\d{1,3}(?:\\.\\d{3})+|\\d+)(?:,(\\d{1,2}))?';
  var RE_SRC = '(?<![\\d.,])' + NUM + '(?!\\d)\\s*(?:TL|₺)(?![\\p{L}\\d])|₺\\s*' + NUM + '(?![\\d])';

  function parseNum(int, dec) { return Number(String(int).replace(/\./g, '') + (dec ? '.' + dec : '')); }

  // Metindeki TL tutarlarını bulur: [{ start, end, amount }]
  function scan(text) {
    var re = new RegExp(RE_SRC, 'gu'), out = [], m;
    while ((m = re.exec(text))) {
      var amount = m[1] != null ? parseNum(m[1], m[2]) : parseNum(m[3], m[4]);
      if (isFinite(amount)) out.push({ start: m.index, end: m.index + m[0].length, amount: amount });
    }
    return out;
  }

  function convert(amountTry, code, rates) {
    if (code === 'TRY') return amountTry;
    var r = rates && rates[code];
    return r > 0 ? amountTry / r : null;
  }
  function format(amount, code) {
    if (amount == null || !isFinite(amount)) return '';
    var d = amount >= 100 ? 0 : 2;
    var n = new Intl.NumberFormat('tr-TR', { minimumFractionDigits: d, maximumFractionDigits: d }).format(amount);
    return SYMBOL[code] + n;
  }
  // Saf: bir metindeki tüm TL tutarlarını çevirir ("≈ £28"). Çevrilemezse metni olduğu gibi bırakır.
  function convertString(text, code, rates) {
    if (code === 'TRY' || !rates) return text;
    var hits = scan(text), out = '', pos = 0;
    hits.forEach(function (h) {
      var v = convert(h.amount, code, rates);
      if (v == null) return;
      out += text.slice(pos, h.start) + '≈ ' + format(v, code); pos = h.end;
    });
    return out + text.slice(pos);
  }
  function blockedPath(p) { return BLOCKED.test(p || ''); }

  /* ---------------- tarayıcı kısmı ---------------- */
  var state = { code: 'TRY', rates: null, observer: null, scheduled: false, root: null };

  function store(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  function load(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }

  function skipNode(n) { var p = n.parentElement; return !p || !!p.closest(SKIP); }

  function wrapTextNode(node) {
    var text = node.nodeValue, hits = scan(text);
    if (!hits.length) return;
    var frag = document.createDocumentFragment(), pos = 0;
    hits.forEach(function (h) {
      if (h.start > pos) frag.appendChild(document.createTextNode(text.slice(pos, h.start)));
      var s = document.createElement('span');
      s.className = 'cx'; s.setAttribute('data-orig', text.slice(h.start, h.end)); s.setAttribute('data-amt', String(h.amount));
      s.setAttribute('title', 'Orijinal fiyat: ' + text.slice(h.start, h.end) + ' (' + NOTE + ')');
      s.textContent = text.slice(h.start, h.end);
      frag.appendChild(s); pos = h.end;
    });
    if (pos < text.length) frag.appendChild(document.createTextNode(text.slice(pos)));
    node.parentNode.replaceChild(frag, node);
  }

  function collect(rootEl) {
    var w = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT, null), list = [], n;
    while ((n = w.nextNode())) { if (n.nodeValue && /TL|₺/.test(n.nodeValue) && !skipNode(n)) list.push(n); }
    return list;
  }

  function paint() {
    var spans = state.root.querySelectorAll('.cx');
    for (var i = 0; i < spans.length; i++) {
      var s = spans[i], orig = s.getAttribute('data-orig');
      if (state.code === 'TRY') { if (s.textContent !== orig) s.textContent = orig; continue; }
      var v = convert(Number(s.getAttribute('data-amt')), state.code, state.rates);
      s.textContent = v == null ? orig : '≈ ' + format(v, state.code);
    }
  }

  function run() {
    state.scheduled = false;
    if (!state.root) return;
    if (state.observer) state.observer.disconnect();
    try {
      if (state.code !== 'TRY' && state.rates) collect(state.root).forEach(wrapTextNode);
      paint();
    } finally { observe(); }
  }
  function schedule() {
    if (state.scheduled) return;
    state.scheduled = true;
    (window.requestAnimationFrame || setTimeout)(run);
  }
  function observe() {
    if (!state.observer || !state.root) return;
    state.observer.observe(state.root, { childList: true, subtree: true, characterData: true });
  }

  function updateUi() {
    document.documentElement.setAttribute('data-currency', state.code);
    var sel = document.getElementById('curSelect'); if (sel && sel.value !== state.code) sel.value = state.code;
    var note = document.getElementById('curNote'); if (note) note.hidden = state.code === 'TRY';
  }

  function setCurrency(code) {
    if (CODES.indexOf(code) < 0) code = 'TRY';
    if (code !== 'TRY' && !state.rates) code = 'TRY';
    state.code = code; store(KEY, code); updateUi(); run();
    try { document.dispatchEvent(new CustomEvent('ustada:currency', { detail: { code: code } })); } catch (e) {}
  }

  function applyRates(data) {
    var ok = data && data.ok && data.rates;
    state.rates = ok ? data.rates : null;
    var box = document.getElementById('curSwitch');
    if (box) box.hidden = !ok;
    if (!ok) { state.code = 'TRY'; updateUi(); run(); return; }
    var saved = load(KEY);
    state.code = CODES.indexOf(saved) > -1 ? saved : 'TRY';
    updateUi(); run();
  }

  function init() {
    if (state.root) return;
    if (blockedPath(location.pathname)) { document.documentElement.setAttribute('data-currency', 'TRY'); return; }
    state.root = document.querySelector('main') || document.body;
    if (!state.root) return;
    document.documentElement.setAttribute('data-currency', load(KEY) || 'TRY');
    if (window.MutationObserver) state.observer = new MutationObserver(function () { if (state.code !== 'TRY') schedule(); });
    var sel = document.getElementById('curSelect');
    if (sel) sel.addEventListener('change', function () { setCurrency(sel.value); });
    // Önce yerel önbellekteki kur (sayfa geçişinde titremesin), sonra taze kur
    try {
      var c = JSON.parse(load(RATES_KEY) || 'null');
      if (c && c.at && Date.now() - c.at < 24 * 3600 * 1000 && c.data && c.data.ok) applyRates(c.data);
    } catch (e) {}
    if (typeof fetch === 'function') {
      fetch('/api/kurlar', { headers: { accept: 'application/json' } }).then(function (r) { return r.json(); }).then(function (d) {
        if (d && d.ok) store(RATES_KEY, JSON.stringify({ at: Date.now(), data: d }));
        applyRates(d);
      }).catch(function () { if (!state.rates) applyRates(null); });
    }
  }

  return { CODES: CODES, scan: scan, convert: convert, format: format, convertString: convertString, blockedPath: blockedPath, init: init, set: setCurrency };
});
