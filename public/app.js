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
