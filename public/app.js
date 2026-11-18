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
      if (!d.phone) return;
      var a = document.createElement('a');
      a.href = 'tel:' + d.phone; a.className = 'btn block'; a.textContent = '📞 ' + d.phone.replace(/(\d{4})(\d{3})(\d{2})(\d{2})/, '$1 $2 $3 $4');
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
