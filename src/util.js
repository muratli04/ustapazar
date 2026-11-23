const crypto = require('crypto');

const TR_MAP = { 'ç': 'c', 'Ç': 'c', 'ğ': 'g', 'Ğ': 'g', 'ı': 'i', 'I': 'i', 'İ': 'i', 'ö': 'o', 'Ö': 'o', 'ş': 's', 'Ş': 's', 'ü': 'u', 'Ü': 'u' };

function slugify(s, max = 80) {
  if (s == null) return '';
  return String(s)
    .replace(/[çÇğĞıIİöÖşŞüÜ]/g, (c) => TR_MAP[c])
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/, '');
}

function tl(n) {
  const v = Number(n);
  return new Intl.NumberFormat('tr-TR').format(Number.isFinite(v) ? v : 0) + ' TL';
}

function stars(r) {
  const full = Math.max(0, Math.min(5, Math.round(Number(r) || 0)));
  return '★'.repeat(full) + '☆'.repeat(5 - full);
}

// Kısmi dolu yıldızlar (4.6 gibi) için HTML; <%- util.rs(x) %> ile kullanılır
function rs(r) {
  const v = Math.max(0, Math.min(5, Number(r) || 0)); // NaN/Infinity -> 0..5
  return `<span class="rs" style="--p:${(v / 5) * 100}%" role="img" aria-label="5 üzerinden ${v}"></span>`;
}

function maskPhone(p) {
  if (!p) return '';
  p = String(p);
  if (p.replace(/D/g, '').length < 7) return '*** ** **';
  return p.slice(0, 4) + ' *** ** ' + p.slice(-2);
}

const STATUS_TR = {
  draft: 'Taslak', pending: 'Onay bekliyor', active: 'Yayında', paused: 'Durduruldu', expired: 'Süresi doldu',
  paid: 'Ödendi', failed: 'Başarısız', resolved: 'Çözüldü',
  listing: 'İlan yayını', featured: 'Öne çıkan', showcase: 'Vitrin', bump: 'Yukarı taşı',
  fixed: 'Sabit fiyat', from: 'Başlangıç fiyatı', quote: 'Fiyat için görüşülür',
  open: 'Teklif bekliyor', hired: 'Usta seçildi', completed: 'Tamamlandı', cancelled: 'İptal edildi',
  sent: 'Gönderildi', accepted: 'Kabul edildi', rejected: 'Reddedildi', refunded: 'İade edildi',
  topup: 'Bakiye yükleme', quote_fee: 'Teklif ücreti', refund: 'İade', adjust: 'Düzeltme',
};

function newToken() {
  return crypto.randomBytes(24).toString('hex');
}

function priceText(l) {
  if (l.price_type === 'quote' || !l.price) return 'Fiyat için görüşülür';
  return (l.price_type === 'from' ? 'Başlangıç ' : '') + tl(l.price) + (l.price_unit ? ' / ' + l.price_unit : '');
}

// Görsel adresi: yüklenen dosya (/uploads/...) ya da CDN fotoğrafı (https://...)
function img(f, w = 800) {
  if (!f) return '';
  f = String(f);
  if (/^https?:\/\//.test(f)) return f.includes('images.unsplash.com') ? `${f}${f.includes('?') ? '&' : '?'}auto=format&fit=crop&w=${Number(w) || 800}&q=72` : f;
  if (/(^|[\\/])\.\.([\\/]|$)/.test(f)) return '';
  return '/uploads/' + f;
}

// Arama için Türkçe karakterleri sadeleştir: "Klima Montajı" -> "klima montaji"
function norm(s) {
  return String(s || '').replace(/[çÇğĞıIİöÖşŞüÜ]/g, (c) => TR_MAP[c]).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function initials(n) {
  const w = String(n || '?').trim().split(/\s+/);
  const first = (x) => Array.from(x || '')[0] || '';
  return ((first(w[0]) || '?') + first(w[1])).toLocaleUpperCase('tr-TR');
}

// Usta fiyat listesi satırı: "1.500 TL / adet", "2.500 TL'den başlayan", "Ücretsiz"
function svcPrice(s) {
  if (s.price_type === 'quote') return 'Fiyat için görüşülür';
  if (!s.price) return 'Ücretsiz';
  return tl(s.price) + (s.price_type === 'from' ? "'den başlayan" : '') + (s.unit ? ' / ' + s.unit : '');
}

// Instagram kullanıcı adı ya da linkinden güvenli profil adresi
function instaUrl(v) {
  const h = String(v || '').trim().replace(/^(?:https?:\/\/)?(?:www\.)?instagram\.com\//i, '').replace(/^@/, '').replace(/[/?#].*$/, '');
  return /^[A-Za-z0-9._]{1,30}$/.test(h) ? { handle: h, url: 'https://instagram.com/' + h } : null;
}

// WhatsApp için uluslararası numara (KKTC/TR: 05xx -> 905xx)
function waUrl(v, text) {
  let n = String(v || '').replace(/\D/g, '');
  if (n.startsWith('00')) n = n.slice(2);              // 0090 533... -> 90533...
  else if (n.startsWith('0')) n = '90' + n.slice(1);   // 0533 / 0392 -> 90533 / 90392
  else if (n.length === 10 && /^[35]/.test(n)) n = '90' + n; // 533 123 45 67
  if (n.length < 8 || n.length > 15) return null;
  return 'https://wa.me/' + n + (text ? '?text=' + encodeURIComponent(text) : '');
}

const { icon } = require('./icons');
const catPhoto = (slug) => require('./demo-photos').catPhoto(slug);
const cy = (k) => require('./demo-photos').CY[k] || require('./demo-photos').CY.girne;

module.exports = { svcPrice, instaUrl, waUrl, cy, icon, catPhoto, img, norm, initials, rs, priceText, slugify, tl, stars, maskPhone, STATUS_TR, newToken };
