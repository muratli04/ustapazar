// Mobil menü
document.addEventListener('click', function (e) {
  if (e.target.closest('.menu-toggle')) document.querySelector('.nav').classList.toggle('open');
});

// Şehir seçilince ilçeleri yükle
document.querySelectorAll('select[data-districts]').forEach(function (citySel) {
  var target = document.getElementById(citySel.dataset.districts);
  if (!target) return;
  var selected = target.dataset.selected;
  function load() {
    target.innerHTML = '<option value="">İlçe (isteğe bağlı)</option>';
    if (!citySel.value) return;
    fetch('/api/ilceler?sehir=' + encodeURIComponent(citySel.value))
      .then(function (r) { return r.json(); })
      .then(function (list) {
        list.forEach(function (d) {
          var o = document.createElement('option');
          o.value = d.id; o.textContent = d.name;
          if (String(d.id) === selected) o.selected = true;
          target.appendChild(o);
        });
      });
  }
  citySel.addEventListener('change', function () { selected = null; load(); });
  load();
});

// Onay isteyen formlar
document.addEventListener('submit', function (e) {
  var msg = e.target.dataset.confirm;
  if (msg && !window.confirm(msg)) e.preventDefault();
});

// Mesaj kutusunu en alta kaydır
document.querySelectorAll('.msgs').forEach(function (m) { m.scrollTop = m.scrollHeight; });

// Telefonu göster
document.querySelectorAll('[data-phone]').forEach(function (btn) {
  btn.addEventListener('click', function () {
    fetch('/ilan/' + btn.dataset.phone + '/telefon').then(function (r) { return r.json(); }).then(function (d) {
      if (d.error === 'login') { window.location.href = '/giris?donus=' + encodeURIComponent(location.pathname); return; }
      if (!d.phone) { if (d.message) alert(d.message); return; }
      var a = document.createElement('a');
      a.href = 'tel:' + d.phone; a.className = 'btn block'; a.textContent = d.phone.replace(/(\d{4})(\d{3})(\d{2})(\d{2})/, '$1 $2 $3 $4');
      btn.replaceWith(a);
      var wa = document.getElementById('wa');
      if (wa && d.whatsapp) { wa.href = 'https://wa.me/9' + d.whatsapp.replace(/^9?/, ''); wa.style.display = ''; }
    });
  });
});

// Galeri
document.querySelectorAll('.gallery').forEach(function (g) {
  var main = g.querySelector('.main');
  g.querySelectorAll('.thumbs img').forEach(function (img) {
    img.addEventListener('click', function () {
      main.style.backgroundImage = 'url(' + img.src + ')';
      g.querySelectorAll('.thumbs img').forEach(function (i) { i.classList.remove('on'); });
      img.classList.add('on');
    });
  });
});

// Fiyat tipi "görüşülür" seçilince fiyat alanını gizle
var pt = document.querySelector('select[name=price_type]');
if (pt) {
  var toggle = function () { document.getElementById('price-fields').style.display = pt.value === 'quote' ? 'none' : ''; };
  pt.addEventListener('change', toggle); toggle();
}

// Şehir değişince ilçe kutucuklarını yükle (ilan formu)
var cityForDistricts = document.querySelector('select[data-district-checks]');
if (cityForDistricts) {
  var box = document.getElementById(cityForDistricts.dataset.districtChecks);
  var selected = (box.dataset.selected || '').split(',');
  var loadChecks = function () {
    box.innerHTML = '';
    if (!cityForDistricts.value) return;
    fetch('/api/ilceler?sehir=' + cityForDistricts.value).then(function (r) { return r.json(); }).then(function (list) {
      list.forEach(function (d) {
        var l = document.createElement('label');
        var cb = document.createElement('input');
        cb.type = 'checkbox'; cb.name = 'districts'; cb.value = d.id; cb.checked = selected.indexOf(String(d.id)) >= 0;
        l.appendChild(cb); l.appendChild(document.createTextNode(' ' + d.name));
        box.appendChild(l);
      });
    });
  };
  cityForDistricts.addEventListener('change', function () { selected = []; loadChecks(); });
  loadChecks();
}

// Telefonu göster (usta sayfası)
document.querySelectorAll('[data-phone-url]').forEach(function (btn) {
  btn.addEventListener('click', function () {
    fetch(btn.dataset.phoneUrl).then(function (r) { return r.json(); }).then(function (d) {
      if (d.error === 'login') { window.location.href = '/giris?donus=' + encodeURIComponent(location.pathname); return; }
      if (!d.phone) { if (d.message) alert(d.message); return; }
      var a = document.createElement('a');
      a.href = 'tel:' + d.phone; a.className = 'btn secondary'; a.textContent = d.phone.replace(/(\d{4})(\d{3})(\d{2})(\d{2})/, '$1 $2 $3 $4');
      btn.replaceWith(a);
      var wa = document.getElementById('wa');
      if (wa && d.whatsapp) { wa.href = 'https://wa.me/9' + d.whatsapp.replace(/^9?/, ''); wa.style.display = ''; }
    });
  });
});

// Bağlantıyı kopyala
document.querySelectorAll('[data-copy]').forEach(function (b) {
  var input = b.previousElementSibling;
  if (input && input.value.charAt(0) === '/') input.value = location.origin + input.value;
  b.addEventListener('click', function () {
    input.select();
    (navigator.clipboard ? navigator.clipboard.writeText(input.value) : Promise.resolve(document.execCommand('copy'))).then(function () { b.textContent = 'Kopyalandı ✓'; });
  });
});

// Lightbox: [data-lightbox] kapsayıcısındaki [data-src] öğeleri (portföy ve yorum fotoğrafları)
(function () {
  var lb = document.getElementById('lb');
  if (!lb) return;
  var img = lb.querySelector('img'), cap = lb.querySelector('.cap'), items = [], idx = 0;
  function show(i) {
    idx = (i + items.length) % items.length;
    img.src = items[idx].dataset.src; cap.textContent = items[idx].dataset.cap || '';
    lb.classList.add('open');
  }
  document.addEventListener('click', function (e) {
    var el = e.target.closest('[data-lightbox] [data-src]');
    if (!el) return;
    items = Array.prototype.slice.call(el.closest('[data-lightbox]').querySelectorAll('[data-src]'));
    show(items.indexOf(el));
  });
  lb.querySelector('.x').onclick = function () { lb.classList.remove('open'); };
  lb.querySelector('.pv').onclick = function () { show(idx - 1); };
  lb.querySelector('.nx').onclick = function () { show(idx + 1); };
  lb.addEventListener('click', function (e) { if (e.target === lb) lb.classList.remove('open'); });
  document.addEventListener('keydown', function (e) {
    if (!lb.classList.contains('open')) return;
    if (e.key === 'Escape') lb.classList.remove('open');
    if (e.key === 'ArrowLeft') show(idx - 1);
    if (e.key === 'ArrowRight') show(idx + 1);
  });
})();

// Arama önerileri: kategori ve usta önerir, ok tuşlarıyla gezilir
document.querySelectorAll('input[data-suggest]').forEach(function (inp) {
  var form = inp.closest('form');
  if (getComputedStyle(form).position === 'static') form.style.position = 'relative';
  var box = document.createElement('div');
  box.className = 'suggest'; box.hidden = true; form.appendChild(box);
  var timer, idx = -1, last = '';
  var esc = function (s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
  var ico = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/></svg>';
  function render(d, q) {
    var h = '';
    if (d.cats.length) {
      h += '<div class="sg-h">Hizmetler</div>';
      d.cats.forEach(function (c) { h += '<a href="' + c.url + '"><span class="sg-i">' + ico + '</span><span>' + esc(c.name) + '<small>' + esc(c.group) + (c.city ? ' · ' + esc(c.city) : '') + '</small></span></a>'; });
    }
    if (d.pros.length) {
      h += '<div class="sg-h">Ustalar</div>';
      d.pros.forEach(function (p) { h += '<a href="/usta/' + p.user_id + '"><span class="sg-i">★</span><span>' + esc(p.business_name) + '<small>' + (p.rating_count ? p.rating_avg.toFixed(1) + ' ★ · ' : '') + esc(p.city_name || '') + '</small></span></a>'; });
    }
    h += '<a class="sg-all" href="/ara?q=' + encodeURIComponent(q) + '">“' + esc(q) + '” için tüm sonuçlar →</a>';
    box.innerHTML = h; box.hidden = false; idx = -1;
  }
  inp.addEventListener('input', function () {
    var q = inp.value.trim();
    clearTimeout(timer);
    if (q.length < 2) { box.hidden = true; return; }
    timer = setTimeout(function () {
      last = q;
      fetch('/api/oneri?q=' + encodeURIComponent(q)).then(function (r) { return r.json(); }).then(function (d) { if (last === q) render(d, q); });
    }, 150);
  });
  inp.addEventListener('keydown', function (e) {
    var items = box.querySelectorAll('a');
    if (box.hidden || !items.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      idx = (idx + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      items.forEach(function (a, i) { a.classList.toggle('on', i === idx); });
    } else if (e.key === 'Enter' && idx >= 0) { e.preventDefault(); location.href = items[idx].href; }
    else if (e.key === 'Escape') box.hidden = true;
  });
  document.addEventListener('click', function (e) { if (!form.contains(e.target)) box.hidden = true; });
});

// Tablolar: telefonda kart görünümü için her hücreye sütun başlığını etiket olarak ver
document.querySelectorAll('.table-wrap table').forEach(function (t) {
  var heads = Array.prototype.map.call(t.querySelectorAll('tr:first-child th, thead th'), function (th) { return th.textContent.trim(); });
  if (!heads.length) return;
  t.querySelectorAll('tr').forEach(function (tr) {
    Array.prototype.forEach.call(tr.children, function (td, i) { if (td.tagName === 'TD' && !td.hasAttribute('data-label')) td.setAttribute('data-label', heads[i] || ''); });
  });
});

// Yönetim menüsü: sabit yan menü. Masaüstünde hamburger menüyü kenara kaydırır (tercih saklanır), telefonda üstten açılan çekmece
(function () {
  var btn = document.querySelector('.adm-toggle'), nav = document.getElementById('adm-nav');
  if (!btn || !nav) return;
  var root = document.documentElement, narrow = window.matchMedia('(max-width: 900px)');
  function isOpen() { return narrow.matches ? root.classList.contains('adm-open') : !root.classList.contains('adm-closed'); }
  function sync() { btn.setAttribute('aria-expanded', String(isOpen())); }
  function set(open) {
    if (narrow.matches) root.classList.toggle('adm-open', open);
    else { root.classList.toggle('adm-closed', !open); try { localStorage.setItem('admNav', open ? '1' : '0'); } catch (e) { /* tercih saklanamazsa sorun değil */ } }
    sync();
  }
  btn.addEventListener('click', function () { set(!isOpen()); });
  document.querySelectorAll('[data-adm-close]').forEach(function (el) { el.addEventListener('click', function () { set(false); }); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && narrow.matches && isOpen()) { set(false); btn.focus(); } });
  if (narrow.addEventListener) narrow.addEventListener('change', function () { root.classList.remove('adm-open'); sync(); });
  var on = nav.querySelector('a.on');
  if (on) nav.scrollTop = Math.max(0, on.offsetTop - nav.clientHeight / 2); // uzun menüde aktif satır görünsün (sayfa kaymaz)
  sync();
})();

// ===== Panel arayüzü: hesap menüsü, mobil menü, çift gönderim, sohbet =====
(function () {
  var coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;

  // Hesap açılır menüsü (fare, dokunma ve klavye)
  document.querySelectorAll('[data-acct]').forEach(function (box) {
    var btn = box.querySelector('.acct-btn'), menu = box.querySelector('.acct-menu');
    if (!btn || !menu) return;
    function items() { return Array.prototype.slice.call(menu.querySelectorAll('[role=menuitem]')); }
    function open(focusFirst) {
      menu.hidden = false; box.classList.add('open'); btn.setAttribute('aria-expanded', 'true');
      if (focusFirst) { var it = items()[0]; if (it) it.focus(); }
    }
    function close(returnFocus) {
      menu.hidden = true; box.classList.remove('open'); btn.setAttribute('aria-expanded', 'false');
      if (returnFocus) btn.focus();
    }
    btn.addEventListener('click', function () { menu.hidden ? open(false) : close(false); });
    btn.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown') { e.preventDefault(); open(true); }
    });
    menu.addEventListener('keydown', function (e) {
      var list = items(), i = list.indexOf(document.activeElement);
      if (e.key === 'ArrowDown') { e.preventDefault(); list[(i + 1) % list.length].focus(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); list[(i - 1 + list.length) % list.length].focus(); }
      else if (e.key === 'Home') { e.preventDefault(); list[0].focus(); }
      else if (e.key === 'End') { e.preventDefault(); list[list.length - 1].focus(); }
      else if (e.key === 'Escape') { e.preventDefault(); close(true); }
      else if (e.key === 'Tab') close(false);
    });
    document.addEventListener('click', function (e) { if (!box.contains(e.target) && !menu.hidden) close(false); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !menu.hidden) close(true); });
  });

  // Mobil menü: aria durumu, dışarı tıklayınca / Esc ile kapanma
  var toggle = document.querySelector('.menu-toggle'), mnav = document.querySelector('.nav');
  if (toggle && mnav) {
    var sync = function () { toggle.setAttribute('aria-expanded', mnav.classList.contains('open') ? 'true' : 'false'); toggle.setAttribute('aria-label', mnav.classList.contains('open') ? 'Menüyü kapat' : 'Menüyü aç'); };
    toggle.addEventListener('click', function () { setTimeout(sync, 0); });
    document.addEventListener('click', function (e) {
      if (mnav.classList.contains('open') && !mnav.contains(e.target) && !toggle.contains(e.target)) { mnav.classList.remove('open'); sync(); }
    });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && mnav.classList.contains('open')) { mnav.classList.remove('open'); sync(); toggle.focus(); } });
  }

  // Telefonda üst çubuk sığsın: dil, para birimi ve tema düğmesi açılır menüye taşınır (yönetim sayfaları hariç)
  var tools = document.querySelector('[data-mtools]'), right = document.querySelector('.hd-right');
  if (tools && right && window.matchMedia && !document.body.classList.contains('is-admin')) {
    var small = window.matchMedia('(max-width: 860px)');
    var items = ['.lang', '.cur-switch', '.theme-toggle'].map(function (s) { return right.querySelector(s); }).filter(Boolean);
    var anchor = items.length ? items[items.length - 1].nextElementSibling : null;
    var place = function () { items.forEach(function (el) { if (small.matches) tools.appendChild(el); else right.insertBefore(el, anchor); }); };
    place();
    if (small.addEventListener) small.addEventListener('change', place);
  }

  // Panel sekmeleri: aktif sekmeyi görünür alana kaydır
  var ptab = document.querySelector('.ptabs a.on');
  if (ptab && ptab.scrollIntoView) { var pt = ptab.closest('.ptabs'); if (pt && pt.scrollWidth > pt.clientWidth) { var pr = ptab.getBoundingClientRect(), br = pt.getBoundingClientRect(); if (pr.right > br.right || pr.left < br.left) pt.scrollLeft += pr.left - br.left - 24; } }

  // Çift gönderimi engelle: tüm POST formları, gönderirken buton "yükleniyor" olur
  function lock(form, submitter) {
    form.__sent = true;
    setTimeout(function () {
      Array.prototype.forEach.call(form.elements, function (el) {
        if (el.tagName === 'BUTTON' && (el.type === 'submit' || !el.getAttribute('type')) || (el.tagName === 'INPUT' && el.type === 'submit')) {
          el.disabled = true; el.classList.add('is-loading'); el.setAttribute('aria-busy', 'true');
        }
      });
      if (submitter && submitter.form !== form && submitter.tagName === 'BUTTON') { submitter.disabled = true; submitter.classList.add('is-loading'); }
    }, 0);
    // Bir sorun olursa (ağ hatası, indirme) 15 sn sonra tekrar denenebilsin
    setTimeout(function () { unlock(form); }, 15000);
  }
  function unlock(form) {
    form.__sent = false;
    Array.prototype.forEach.call(form.elements, function (el) {
      if (el.classList && el.classList.contains('is-loading')) { el.disabled = false; el.classList.remove('is-loading'); el.removeAttribute('aria-busy'); }
    });
  }
  document.addEventListener('submit', function (e) {
    var f = e.target;
    if (!f || f.tagName !== 'FORM' || e.defaultPrevented) return;
    if ((f.getAttribute('method') || 'get').toLowerCase() !== 'post' || f.hasAttribute('data-no-once')) return;
    if (f.__sent) { e.preventDefault(); return; }
    lock(f, e.submitter);
  });
  window.addEventListener('pageshow', function (e) {
    if (e.persisted) document.querySelectorAll('form').forEach(unlock);
  });

  // Sohbet kutusu: otomatik büyüyen alan, Enter ile gönder (masaüstü), Shift+Enter yeni satır
  document.querySelectorAll('form[data-chat] textarea').forEach(function (ta) {
    function grow() { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 140) + 'px'; }
    ta.addEventListener('input', grow); grow();
    ta.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey && !coarse && !e.isComposing) {
        e.preventDefault();
        if (ta.form.reportValidity && !ta.form.reportValidity()) return;
        if (ta.form.requestSubmit) ta.form.requestSubmit(); else ta.form.submit();
      }
    });
    if (!coarse && ta.closest('.chat')) ta.focus({ preventScroll: true });
  });
  document.querySelectorAll('.chat-body').forEach(function (m) { m.scrollTop = m.scrollHeight; });
})();


// ===== Tema (açık/koyu) ve hafif kaydırma animasyonu =====
(function () {
  var root = document.documentElement;
  function apply(t) {
    root.setAttribute('data-theme', t);
    try { localStorage.setItem('theme', t); } catch (e) {}
    var lbl = t === 'dark' ? 'Açık temaya geç' : 'Koyu temaya geç';
    document.querySelectorAll('[data-theme-toggle]').forEach(function (b) { b.setAttribute('aria-label', lbl); b.setAttribute('title', lbl); b.setAttribute('aria-pressed', t === 'dark' ? 'true' : 'false'); });
  }
  document.querySelectorAll('[data-theme-toggle]').forEach(function (b) {
    b.addEventListener('click', function () { apply(root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark'); });
  });
  apply(root.getAttribute('data-theme') === 'dark' ? 'dark' : 'light');
  try {
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', function (e) {
      var saved = null; try { saved = localStorage.getItem('theme'); } catch (x) {}
      if (saved !== 'dark' && saved !== 'light') root.setAttribute('data-theme', e.matches ? 'dark' : 'light');
    });
  } catch (e) {}

  // [data-reveal] öğeleri görününce yumuşakça belirir; hareket azaltma tercihine saygılı.
  var els = document.querySelectorAll('[data-reveal]');
  var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!els.length) return;
  if (reduce || !('IntersectionObserver' in window)) { els.forEach(function (el) { el.classList.add('in'); }); return; }
  var io = new IntersectionObserver(function (list) {
    list.forEach(function (en) { if (en.isIntersecting) { en.target.classList.add('in'); io.unobserve(en.target); } });
  }, { rootMargin: '0px 0px -8% 0px', threshold: 0.05 });
  els.forEach(function (el) { io.observe(el); });
  setTimeout(function () { els.forEach(function (el) { el.classList.add('in'); }); }, 4000);
})();

// Sayaçlar: görününce 0'dan değere sayar (hareket azaltma tercihinde statik kalır)
(function () {
  var els = document.querySelectorAll('dt[data-count], span[data-count], b[data-count]'); // form alanlarındaki karakter sayacı (data-count) ile karışmasın
  if (!els.length || !('IntersectionObserver' in window) || (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches)) return;
  var io = new IntersectionObserver(function (list) {
    list.forEach(function (en) {
      if (!en.isIntersecting) return;
      io.unobserve(en.target);
      var el = en.target, to = parseInt(el.getAttribute('data-count'), 10) || 0, t0 = null;
      (function step(t) {
        if (t0 === null) t0 = t;
        var p = Math.min(1, (t - t0) / 1100);
        el.textContent = Math.round(to * (1 - Math.pow(1 - p, 3)));
        if (p < 1) requestAnimationFrame(step);
      })(performance.now());
    });
  }, { threshold: 0.4 });
  els.forEach(function (el) { io.observe(el); });
})();

// Panel sekmeleri: aktif sekme görünür olsun (sayfa değişiminde menü başa dönüp kaymasın)
(function () {
  var on = document.querySelector('.ptabs a.on'), box = document.querySelector('.ptabs');
  if (!on || !box || box.scrollWidth <= box.clientWidth) return;
  box.scrollLeft = Math.max(0, on.offsetLeft - (box.clientWidth - on.offsetWidth) / 2);
})();
