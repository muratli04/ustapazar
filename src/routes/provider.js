const express = require('express');
const { db, getSetting } = require('../db');
const { requireRole } = require('../middleware');
const { matchingRequests, canSeeRequest, sendQuote, sweepRefunds } = require('../services');
const { maskPhone } = require('../util');
const router = express.Router();

router.use(requireRole('provider'));

router.get('/', (req, res) => {
  sweepRefunds();
  const p = db.prepare('SELECT * FROM providers WHERE user_id=?').get(req.user.id);
  const requests = matchingRequests(req.user.id);
  const stats = db.prepare(`SELECT
      COUNT(*) total,
      SUM(status='accepted') won,
      SUM(viewed_at IS NOT NULL) viewed
    FROM quotes WHERE provider_id=?`).get(req.user.id);
  const catCount = db.prepare('SELECT COUNT(*) c FROM provider_categories WHERE provider_id=?').get(req.user.id).c;
  res.render('provider/dashboard', { title: 'Hizmet veren paneli', p, requests, stats, catCount });
});

function loadRequestForPro(req, res) {
  const id = Number(req.params.id);
  if (!canSeeRequest(req.user.id, id)) {
    res.status(404).render('error', { title: 'Bulunamadı', message: 'Bu talep sizin hizmet alanınızda değil.' });
    return null;
  }
  return db.prepare(`SELECT r.*, c.name cat_name, c.quote_fee, ci.name city_name, d.name district_name, u.name customer_name, u.phone customer_phone,
      (SELECT COUNT(*) FROM quotes q WHERE q.request_id=r.id AND q.status!='refunded') quote_count
    FROM requests r JOIN categories c ON c.id=r.category_id JOIN cities ci ON ci.id=r.city_id
    LEFT JOIN districts d ON d.id=r.district_id JOIN users u ON u.id=r.customer_id WHERE r.id=?`).get(id);
}

router.get('/talep/:id', (req, res) => {
  const r = loadRequestForPro(req, res); if (!r) return;
  const mine = db.prepare('SELECT id FROM quotes WHERE request_id=? AND provider_id=?').get(r.id, req.user.id);
  if (mine) return res.redirect('/pro/teklif/' + mine.id);
  // Müşteri adı ve telefonu teklif verilene kadar maskeli
  r.customer_name = r.customer_name.split(' ')[0] + ' ' + (r.customer_name.split(' ')[1] || '').charAt(0) + '.';
  r.customer_phone = maskPhone(r.customer_phone);
  const p = db.prepare('SELECT * FROM providers WHERE user_id=?').get(req.user.id);
  res.render('provider/request', { title: `Talep #${r.id}`, r, p, refundHours: Number(getSetting('refund_unviewed_hours', 72)) });
});

router.post('/talep/:id/teklif', (req, res) => {
  const r = loadRequestForPro(req, res); if (!r) return;
  const price = Math.round(Number(String(req.body.price || '').replace(/\./g, '').replace(',', '.')));
  const message = String(req.body.message || '').trim().slice(0, 2000);
  if (!(price > 0) || message.length < 15) {
    req.flash('error', 'Geçerli bir fiyat ve en az 15 karakterlik bir açıklama girin.');
    return res.redirect('/pro/talep/' + r.id);
  }
  try {
    const qid = sendQuote(req.user.id, r.id, price, message);
    req.flash('success', `Teklifiniz gönderildi, bakiyenizden ${r.quote_fee} TL düşüldü. Müşterinin iletişim bilgileri açıldı.`);
    res.redirect('/pro/teklif/' + qid);
  } catch (e) {
    req.flash('error', e.message);
    res.redirect('/pro/talep/' + r.id);
  }
});

router.get('/tekliflerim', (req, res) => {
  const rows = db.prepare(`SELECT q.*, r.status req_status, c.name cat_name, ci.name city_name, u.name customer_name,
      (SELECT COUNT(*) FROM messages m WHERE m.quote_id=q.id) msg_count
    FROM quotes q JOIN requests r ON r.id=q.request_id JOIN categories c ON c.id=r.category_id
    JOIN cities ci ON ci.id=r.city_id JOIN users u ON u.id=r.customer_id
    WHERE q.provider_id=? ORDER BY q.created_at DESC`).all(req.user.id);
  res.render('provider/my-quotes', { title: 'Tekliflerim', rows });
});

router.get('/teklif/:id', (req, res) => {
  const q = db.prepare(`SELECT q.*, r.details, r.when_text, r.budget, r.status req_status, r.created_at req_created,
      c.name cat_name, ci.name city_name, d.name district_name, u.name customer_name, u.phone customer_phone, u.email customer_email
    FROM quotes q JOIN requests r ON r.id=q.request_id JOIN categories c ON c.id=r.category_id
    JOIN cities ci ON ci.id=r.city_id LEFT JOIN districts d ON d.id=r.district_id JOIN users u ON u.id=r.customer_id
    WHERE q.id=? AND q.provider_id=?`).get(Number(req.params.id), req.user.id);
  if (!q) return res.status(404).render('error', { title: 'Bulunamadı', message: 'Teklif bulunamadı.' });
  const messages = db.prepare('SELECT m.*, u.name sender_name FROM messages m JOIN users u ON u.id=m.sender_id WHERE quote_id=? ORDER BY m.id').all(q.id);
  res.render('provider/quote', { title: `Teklif #${q.id}`, q, messages });
});

// Profil
router.get('/profil', (req, res) => {
  const p = db.prepare('SELECT * FROM providers WHERE user_id=?').get(req.user.id);
  const myCats = db.prepare('SELECT category_id FROM provider_categories WHERE provider_id=?').all(req.user.id).map((r) => r.category_id);
  const myCities = db.prepare('SELECT city_id FROM provider_cities WHERE provider_id=?').all(req.user.id).map((r) => r.city_id);
  res.render('provider/profile', {
    title: 'Profilim', p, myCats, myCities,
    categories: db.prepare('SELECT * FROM categories WHERE is_active=1 ORDER BY group_name, name').all(),
    cities: db.prepare('SELECT * FROM cities ORDER BY name').all(),
  });
});

router.post('/profil', (req, res) => {
  const arr = (x) => (Array.isArray(x) ? x : x ? [x] : []).map(Number).filter(Boolean);
  const business = String(req.body.business_name || '').trim().slice(0, 120);
  const cityId = Number(req.body.city_id) || null;
  const cats = arr(req.body.cats);
  if (business.length < 2 || !cityId || !cats.length) {
    req.flash('error', 'Firma adı, şehir ve en az bir kategori zorunlu.');
    return res.redirect('/pro/profil');
  }
  db.transaction(() => {
    db.prepare('UPDATE providers SET business_name=?, bio=?, city_id=?, years_experience=? WHERE user_id=?')
      .run(business, String(req.body.bio || '').trim().slice(0, 1500), cityId, Math.max(0, Math.min(60, Number(req.body.years) || 0)), req.user.id);
    db.prepare('DELETE FROM provider_categories WHERE provider_id=?').run(req.user.id);
    db.prepare('DELETE FROM provider_cities WHERE provider_id=?').run(req.user.id);
    const iC = db.prepare('INSERT OR IGNORE INTO provider_categories VALUES(?,?)');
    cats.forEach((c) => iC.run(req.user.id, c));
    const iCity = db.prepare('INSERT OR IGNORE INTO provider_cities VALUES(?,?)');
    new Set([cityId, ...arr(req.body.cities)]).forEach((c) => iCity.run(req.user.id, c));
  })();
  req.flash('success', 'Profiliniz güncellendi.');
  res.redirect('/pro/profil');
});

// Bakiye
const PACKAGES = [250, 500, 1000, 2500];

router.get('/bakiye', (req, res) => {
  const p = db.prepare('SELECT * FROM providers WHERE user_id=?').get(req.user.id);
  const txs = db.prepare('SELECT * FROM transactions WHERE provider_id=? ORDER BY id DESC LIMIT 100').all(req.user.id);
  const pending = db.prepare("SELECT * FROM topup_requests WHERE provider_id=? ORDER BY id DESC LIMIT 20").all(req.user.id);
  res.render('provider/balance', {
    title: 'Bakiyem', p, txs, pending, packages: PACKAGES,
    mode: getSetting('payment_mode', 'demo'), iban: getSetting('iban', ''), ibanName: getSetting('iban_name', ''),
  });
});

router.post('/bakiye/yukle', (req, res) => {
  const amount = Number(req.body.amount);
  if (!PACKAGES.includes(amount)) { req.flash('error', 'Geçersiz paket.'); return res.redirect('/pro/bakiye'); }
  const mode = getSetting('payment_mode', 'demo');
  if (mode === 'demo') {
    // DEMO: gerçek ödeme altyapısı (iyzico / PayTR) bağlanana kadar bakiye anında yüklenir
    db.transaction(() => {
      db.prepare('UPDATE providers SET balance=balance+? WHERE user_id=?').run(amount, req.user.id);
      db.prepare("INSERT INTO transactions(provider_id,amount,type,note) VALUES(?,?,'topup','Demo ödeme')").run(req.user.id, amount);
    })();
    req.flash('success', `${amount} TL bakiye yüklendi (demo mod).`);
  } else {
    const ref = String(req.body.reference || '').trim().slice(0, 100);
    db.prepare('INSERT INTO topup_requests(provider_id,amount,reference) VALUES(?,?,?)').run(req.user.id, amount, ref);
    req.flash('success', 'Havale bildiriminiz alındı. Ödeme kontrol edildikten sonra bakiyenize eklenecek.');
  }
  res.redirect('/pro/bakiye');
});

// Yorumlar ve cevap
router.get('/yorumlar', (req, res) => {
  const rows = db.prepare(`SELECT rv.*, u.name customer_name, c.name cat_name FROM reviews rv
    JOIN users u ON u.id=rv.customer_id JOIN requests r ON r.id=rv.request_id JOIN categories c ON c.id=r.category_id
    WHERE rv.provider_id=? ORDER BY rv.id DESC`).all(req.user.id);
  res.render('provider/reviews', { title: 'Yorumlarım', rows });
});

router.post('/yorumlar/:id/cevap', (req, res) => {
  db.prepare('UPDATE reviews SET reply=? WHERE id=? AND provider_id=?')
    .run(String(req.body.reply || '').trim().slice(0, 1000) || null, Number(req.params.id), req.user.id);
  req.flash('success', 'Cevabınız kaydedildi.');
  res.redirect('/pro/yorumlar');
});

module.exports = router;
