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

// Satış sözleşmesi onayı kayıt altına alınır (kullanıcı, sürüm, IP, sipariş kodu)
function recordSaleConsent(req, order) {
  const ver = getSetting('legal_updated', '2026-11-21');
  const ua = String(req.get('user-agent') || '').slice(0, 160);
  db.prepare('INSERT INTO consents(user_id,doc,version,ip,user_agent) VALUES(?,?,?,?,?)')
    .run(req.user.id, 'mesafeli-satis-sozlesmesi:' + order.code, ver, req.ip || null, ua);
}

// Paket satın al
router.post('/pro/satin-al', onlyPro, async (req, res, next) => {
  try {
    if (!pay.paymentsEnabled()) { req.flash('error', pay.PAYMENTS_OFF_MSG); return res.redirect('/pro/ilanlar'); }
    const listing = db.prepare('SELECT * FROM listings WHERE id=? AND provider_id=?').get(Number(req.body.listing_id), req.user.id);
    if (req.body.sozlesme !== '1') { req.flash('error', 'Devam etmek için Mesafeli Satış Sözleşmesi ve İptal-İade koşullarını onaylamalısın.'); return res.redirect(listing ? '/pro/ilan/' + listing.id + '/reklam' : '/pro/ilanlar'); }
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
    recordSaleConsent(req, order);
    const cityName = (db.prepare('SELECT name FROM cities WHERE id=?').get(p.city_id) || {}).name;
    const r = await pay.startPayment(order, { user: req.user, provider: p, cityName, ip: req.ip, baseUrl: baseUrl(req) });
    if (r.error) { req.flash('error', r.error); return res.redirect('/pro/ilan/' + listing.id + '/reklam'); }
    res.redirect(r.redirect);
  } catch (e) { next(e); }
});

// Teklif bakiyesi yükle (kartla)
// Bakiye paketleri: [tutar, bonus TL] (büyük yüklemede bonus)
const TOPUP_OPTIONS = [[250, 0], [500, 25], [1000, 100], [2500, 350], [5000, 900]];
const TOPUP_PACKAGES = TOPUP_OPTIONS.map((o) => o[0]);
const topupBonus = (amount) => (TOPUP_OPTIONS.find((o) => o[0] === amount) || [0, 0])[1];
router.post('/pro/bakiye/yukle', onlyPro, async (req, res, next) => {
  try {
    if (!pay.paymentsEnabled()) { req.flash('error', pay.PAYMENTS_OFF_MSG); return res.redirect('/pro/bakiye'); }
    const amount = Number(req.body.amount);
    if (req.body.sozlesme !== '1') { req.flash('error', 'Devam etmek için Mesafeli Satış Sözleşmesi ve İptal-İade koşullarını onaylamalısın.'); return res.redirect('/pro/bakiye'); }
    if (!TOPUP_PACKAGES.includes(amount)) { req.flash('error', 'Geçersiz tutar.'); return res.redirect('/pro/bakiye'); }
    const p = db.prepare('SELECT * FROM providers WHERE user_id=?').get(req.user.id);
    const order = pay.createTopupOrder(req.user.id, amount, topupBonus(amount));
    recordSaleConsent(req, order);
    const cityName = (db.prepare('SELECT name FROM cities WHERE id=?').get(p.city_id) || {}).name;
    const r = await pay.startPayment(order, { user: req.user, provider: p, cityName, ip: req.ip, baseUrl: baseUrl(req) });
    if (r.error) { req.flash('error', r.error); return res.redirect('/pro/bakiye'); }
    res.redirect(r.redirect);
  } catch (e) { next(e); }
});

// --- Banka havalesi / EFT ---
router.get('/odeme/havale/:code', onlyPro, (req, res) => {
  const o = ownOrder(req);
  if (!o || o.gateway !== 'havale') return res.status(404).render('error', { title: 'Bulunamadı', message: 'Sipariş bulunamadı.' });
  if (o.status === 'paid') return res.redirect('/odeme/sonuc/' + o.code);
  res.render('payment/transfer', { title: 'Havale ile ödeme', o, bank: pay.gateways.havale.info() });
});
router.post('/odeme/havale/:code/bildir', onlyPro, (req, res) => {
  const o = ownOrder(req);
  if (!o || o.gateway !== 'havale' || o.status !== 'pending') return res.redirect('/pro/siparisler');
  db.prepare("UPDATE orders SET error=? WHERE id=?").run('Müşteri ödemeyi yaptığını bildirdi: ' + new Date().toISOString().slice(0, 16).replace('T', ' '), o.id);
  require('../security').audit(req, 'havale_bildirimi', `sipariş ${o.code} ${o.amount} TL`);
  req.flash('success', 'Ödeme bildirimin alındı. Havale hesabımıza ulaşınca siparişin onaylanacak (genellikle aynı iş günü).');
  res.redirect('/odeme/havale/' + o.code);
});

// --- Banka sanal POS (3D Secure) ---
router.get('/odeme/pos/:code', onlyPro, async (req, res, next) => {
  try {
    const o = ownOrder(req);
    if (!o || o.gateway !== 'pos' || o.status !== 'pending' || !pay.gateways.pos.isConfigured()) return res.status(404).render('error', { title: 'Bulunamadı', message: 'Sipariş bulunamadı.' });
    const r = await pay.gateways.pos.start(o, { user: req.user, baseUrl: baseUrl(req) });
    res.set('Cache-Control', 'no-store');
    res.render('payment/pos', { title: 'Güvenli ödeme', o, form: r.form });
  } catch (e) { next(e); }
});
// Bankadan dönüş (çapraz site POST): CSRF dışı, bankanın SHA-512 imzası + tutar + sipariş doğrulanır
router.post('/odeme/pos/sonuc', (req, res) => {
  const v = pay.gateways.pos.verifyResult(req.body || {});
  if (!v.signed) { require('../security').audit(req, 'pos_imza_hatasi', 'sahte ya da bozuk POS dönüşü'); return res.status(400).render('error', { title: 'Ödeme', message: 'Ödeme sonucu doğrulanamadı.' }); }
  const o = v.orderCode ? db.prepare("SELECT * FROM orders WHERE gateway='pos' AND code=?").get(v.orderCode) : null;
  if (!o) return res.status(400).render('error', { title: 'Ödeme', message: 'Sipariş doğrulanamadı.' });
  // Önceki deneme 'failed' olsa bile aynı sipariş için bankanın imzalı ONAYI gelirse (3D'de tekrar deneme) para alınmıştır: uygulanır.
  if (o.status === 'pending' || o.status === 'failed') {
    if (v.ok && Math.abs(v.amount - o.amount) < 0.01) pay.fulfillOrder(o.id, 'POS-' + (v.ref || o.code));
    else {
      pay.markFailed(o.id, v.ok ? 'Tutar uyuşmadı' : v.error || 'Ödeme onaylanmadı');
      if (v.ok) require('../security').audit(req, 'pos_tutar_uyusmazligi', `sipariş ${o.code}: beklenen ${o.amount}, gelen ${v.amount}`);
    }
  }
  res.redirect('/odeme/sonuc/' + o.code);
});

// --- Demo ödeme sayfası ---
router.get('/odeme/demo/:code', onlyPro, (req, res) => {
  const o = ownOrder(req);
  if (!o || o.gateway !== 'demo' || !pay.gateways.demo.isConfigured()) return res.status(404).render('error', { title: 'Bulunamadı', message: 'Sipariş bulunamadı.' });
  if (o.status !== 'pending') return res.redirect('/odeme/sonuc/' + o.code);
  res.render('payment/demo', { title: 'Ödeme', o });
});

router.post('/odeme/demo/:code', onlyPro, (req, res) => {
  const o = ownOrder(req);
  if (!o || o.gateway !== 'demo' || o.status !== 'pending' || !pay.gateways.demo.isConfigured()) return res.redirect('/pro/siparisler');
  const card = String(req.body.card || '').replace(/\D/g, '');
  if (card === '4242424242424242' || card === '5528790000000008') pay.fulfillOrder(o.id, 'DEMO-' + Date.now());
  else pay.markFailed(o.id, 'Kart reddedildi (demo)');
  res.redirect('/odeme/sonuc/' + o.code);
});

// --- iyzico: ödeme sonrası kullanıcı buraya POST ile döner (çapraz site; oturuma güvenilmez) ---
router.post('/odeme/iyzico/callback', async (req, res, next) => {
  try {
    const token = String(req.body.token || '');
    if (!token) return res.status(400).render('error', { title: 'Ödeme', message: 'Geçersiz istek.' });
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
  // Yapılandırılmamışken (anahtar yok) imza hesaplanamaz: 5xx yerine reddet
  if (!pay.gateways.paytr.isConfigured() || !pay.gateways.paytr.verifyNotification(b)) return res.status(400).send('PAYTR notification failed: bad hash');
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
    company: { name: getSetting('company_name', '') || getSetting('site_name', 'yapacayik'), address: getSetting('company_address', ''), tax: getSetting('company_tax', '') },
  });
});

module.exports = router;
module.exports.TOPUP_PACKAGES = TOPUP_PACKAGES;
module.exports.TOPUP_OPTIONS = TOPUP_OPTIONS;
