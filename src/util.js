const crypto = require('crypto');

const TR_MAP = { 'ç': 'c', 'Ç': 'c', 'ğ': 'g', 'Ğ': 'g', 'ı': 'i', 'I': 'i', 'İ': 'i', 'ö': 'o', 'Ö': 'o', 'ş': 's', 'Ş': 's', 'ü': 'u', 'Ü': 'u' };

function slugify(s) {
  return String(s)
    .replace(/[çÇğĞıIİöÖşŞüÜ]/g, (c) => TR_MAP[c])
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function tl(n) {
  return new Intl.NumberFormat('tr-TR').format(Number(n) || 0) + ' TL';
}

function stars(r) {
  const full = Math.round(Number(r) || 0);
  return '★'.repeat(full) + '☆'.repeat(5 - full);
}

function maskPhone(p) {
  if (!p) return '';
  return p.slice(0, 4) + ' *** ** ' + p.slice(-2);
}

const STATUS_TR = {
  open: 'Teklif bekliyor', hired: 'Usta seçildi', completed: 'Tamamlandı', cancelled: 'İptal edildi',
  sent: 'Gönderildi', accepted: 'Kabul edildi', rejected: 'Reddedildi', refunded: 'İade edildi',
  topup: 'Bakiye yükleme', quote_fee: 'Teklif ücreti', refund: 'İade', adjust: 'Düzeltme',
};

function newToken() {
  return crypto.randomBytes(24).toString('hex');
}

module.exports = { slugify, tl, stars, maskPhone, STATUS_TR, newToken };
