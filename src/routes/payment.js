const express = require('express');
const { db, getSetting, NOW } = require('../db');
const { requireRole } = require('../middleware');
const pay = require('../payments');
const router = express.Router();
const onlyPro = requireRole('provider');

function baseUrl(req) {
  return process.env.BASE_URL || `${req.protocol}://${req.get('host')}`;
}

function ownOrder(req) {
  return db.prepare('SELECT * FROM orders WHERE code=? AND provider_id=?').get(String(req.params.code), req.user.id);
}

// Paket satın al
router.post('/pro/satin-al', onlyPro, async (req, res, next) => {
  try {
    const listing = db.prepare('SELECT * FROM listings WHERE id=? AND provider_id=?').get(Number(req.body.listing_id), req.user.id);
    const pkg = db.prepare('SELECT * FROM packages WHERE id=? AND is_active=1').get(Number(req.body.package_id));
    if (!listing || !pkg) { req.flash('error', 'İlan veya paket bulunamadı.'); return res.redirect('/pro/ilanlar'); }
    const live = listing.expires_at && db.prepare(`SELECT ? > ${NOW} ok`).get(listing.expires_at).ok;
    if (pkg.type !== 'listing' && !(live && ['active', 'pending'].includes(listing.status))) {
      req.flash('error', 'Öne çıkarma, vitrin ve yukarı taşıma için önce ilanın yayında olmalı.');
      return res.redirect('/pro/ilan/' + listing.id + '/reklam');
    }
    const p = db.prepare('SELECT * FROM providers WHERE user_id=?').get(req.user.id);
    if (!p.approved) { req.flash('error', 'Hesabınız onaylandıktan sonra satın alma yapabilirsiniz.'); return res.redirect('/pro/ilan/' + listing.id + '/reklam'); }
    const order = pay.createOrder(req.user.id, listing.id, pkg);
    const cityName = (db.prepare('SELECT name FROM cities WHERE id=?').get(p.city_id) || {}).name;
    const r = await pay.startPayment(order, { user: req.user, provider: p, cityName, ip: req.ip, baseUrl: baseUrl(req) });
    if (r.error) { req.flash('error', r.error); return res.redirect('/pro/ilan/' + listing.id + '/reklam'); }
    res.redirect(r.redirect);
  } catch (e) { next(e); }
});

// Teklif bakiyesi yükle (kartla)
const TOPUP_PACKAGES = [250, 500, 1000, 2500];
router.post('/pro/bakiye/yukle', onlyPro, async (req, res, next) => {
  try {
    const amount = Number(req.body.amount);
    if (!TOPUP_PACKAGES.includes(amount)) { req.flash('error', 'Geçersiz tutar.'); return res.redirect('/pro/bakiye'); }
    const p = db.prepare('SELECT * FROM providers WHERE user_id=?').get(req.user.id);
    const order = pay.createTopupOrder(req.user.id, amount);
    const cityName = (db.prepare('SELECT name FROM cities WHERE id=?').get(p.city_id) || {}).name;
    const r = await pay.startPayment(order, { user: req.user, provider: p, cityName, ip: req.ip, baseUrl: baseUrl(req) });
    if (r.error) { req.flash('error', r.error); return res.redirect('/pro/bakiye'); }
    res.redirect(r.redirect);
  } catch (e) { next(e); }
});

// --- Demo ödeme sayfası ---
router.get('/odeme/demo/:code', onlyPro, (req, res) => {
  const o = ownOrder(req);
  if (!o || o.gateway !== 'demo') return res.status(404).render('error', { title: 'Bulunamadı', message: 'Sipariş bulunamadı.' });
  if (o.status !== 'pending') return res.redirect('/odeme/sonuc/' + o.code);
  res.render('payment/demo', { title: 'Ödeme', o });
});

router.post('/odeme/demo/:code', onlyPro, (req, res) => {
  const o = ownOrder(req);
  if (!o || o.gateway !== 'demo' || o.status !== 'pending') return res.redirect('/pro/siparisler');
  const card = String(req.body.card || '').replace(/\D/g, '');
  if (card === '4242424242424242' || card === '5528790000000008') pay.fulfillOrder(o.id, 'DEMO-' + Date.now());
  else pay.markFailed(o.id, 'Kart reddedildi (demo)');
  res.redirect('/odeme/sonuc/' + o.code);
});

// --- iyzico: ödeme sonrası kullanıcı buraya POST ile döner (çapraz site; oturuma güvenilmez) ---
router.post('/odeme/iyzico/callback', async (req, res, next) => {
  try {
    const token = String(req.body.token || '');
    const o = db.prepare("SELECT * FROM orders WHERE gateway='iyzico' AND gateway_token=?").get(token);
    if (!o) return res.status(404).render('error', { title: 'Bulunamadı', message: 'Sipariş bulunamadı.' });
    if (o.status === 'pending') {
      const v = await pay.gateways.iyzico.verify(token);
      if (v.ok && v.orderCode === o.code && Math.abs(v.paidPrice - o.amount) < 0.01) pay.fulfillOrder(o.id, v.ref);
      else pay.markFailed(o.id, v.error || 'Ödeme doğrulanamadı');
    }
    res.redirect('/odeme/sonuc/' + o.code);
  } catch (e) { next(e); }
});

// --- PayTR: iframe sayfası ---
router.get('/odeme/paytr/:code', onlyPro, (req, res) => {
  const o = ownOrder(req);
  if (!o || o.gateway !== 'paytr' || !o.gateway_token) return res.status(404).render('error', { title: 'Bulunamadı', message: 'Sipariş bulunamadı.' });
  if (o.status !== 'pending') return res.redirect('/odeme/sonuc/' + o.code);
  res.render('payment/paytr', { title: 'Ödeme', o, src: pay.gateways.paytr.iframeUrl(o.gateway_token) });
});

// --- PayTR: sunucudan sunucuya bildirim. Cevap mutlaka düz "OK" olmalı ---
router.post('/odeme/paytr/bildirim', (req, res) => {
  const b = req.body || {};
  if (!pay.gateways.paytr.verifyNotification(b)) return res.status(400).send('PAYTR notification failed: bad hash');
  const o = db.prepare("SELECT * FROM orders WHERE gateway='paytr' AND code=?").get(String(b.merchant_oid));
  if (o && o.status === 'pending') {
    if (b.status === 'success' && Number(b.total_amount) >= o.amount * 100) pay.fulfillOrder(o.id, 'PAYTR-' + b.merchant_oid);
    else pay.markFailed(o.id, `${b.failed_reason_code || ''} ${b.failed_reason_msg || 'Ödeme başarısız'}`.trim());
  }
  res.type('text/plain').send('OK');
});

// --- Sonuç sayfası ---
router.get('/odeme/sonuc/:code', onlyPro, (req, res) => {
  const o = ownOrder(req);
  if (!o) return res.status(404).render('error', { title: 'Bulunamadı', message: 'Sipariş bulunamadı.' });
  const l = o.listing_id ? db.prepare('SELECT id, title, status FROM listings WHERE id=?').get(o.listing_id) : null;
  res.render('payment/result', { title: 'Ödeme sonucu', o, l, moderation: getSetting('listing_moderation', '1') === '1' });
});

// Sipariş geçmişi ve makbuz
router.get('/pro/siparisler', onlyPro, (req, res) => {
  const rows = db.prepare(`SELECT o.*, l.title FROM orders o LEFT JOIN listings l ON l.id=o.listing_id
    WHERE o.provider_id=? ORDER BY o.id DESC`).all(req.user.id);
  res.render('payment/orders', { title: 'Siparişlerim', rows });
});

router.get('/pro/siparis/:code', onlyPro, (req, res) => {
  const o = ownOrder(req);
  if (!o || o.status !== 'paid') return res.status(404).render('error', { title: 'Bulunamadı', message: 'Ödenmiş sipariş bulunamadı.' });
  const l = o.listing_id ? db.prepare('SELECT title FROM listings WHERE id=?').get(o.listing_id) : null;
  const p = db.prepare('SELECT * FROM providers WHERE user_id=?').get(req.user.id);
  const vat = Number(getSetting('vat_rate', 20));
  res.render('payment/receipt', {
    title: 'Makbuz ' + o.code, o, l, p, vat,
    company: { name: getSetting('company_name', 'UstaVitrin Teknoloji A.Ş.'), address: getSetting('company_address', ''), tax: getSetting('company_tax', '') },
  });
});

module.exports = router;
module.exports.TOPUP_PACKAGES = TOPUP_PACKAGES;
