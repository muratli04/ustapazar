/* Paylaş çubuğu: bağlantıyı kopyala ve yazdır. WhatsApp paylaşımı düz wa.me bağlantısıdır (JS gerekmez). */
(function () {
  function copy(text) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
    return new Promise(function (ok, fail) {
      try {
        var t = document.createElement('textarea'); t.value = text; t.setAttribute('readonly', ''); t.style.cssText = 'position:fixed;opacity:0';
        document.body.appendChild(t); t.select(); var r = document.execCommand('copy'); document.body.removeChild(t); r ? ok() : fail();
      } catch (e) { fail(e); }
    });
  }
  function flash(msg, text) { if (!msg) return; msg.textContent = text; msg.hidden = false; setTimeout(function () { msg.hidden = true; }, 2000); }
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-share]'); if (!b) return;
    var bar = b.closest('.share-bar'); if (!bar) return;
    if (b.getAttribute('data-share') === 'print') { window.print(); return; }
    var msg = bar.querySelector('.share-ok');
    copy(bar.getAttribute('data-share-url') || location.href).then(function () { flash(msg, 'Bağlantı kopyalandı'); }).catch(function () { flash(msg, 'Kopyalanamadı'); });
  });
})();
