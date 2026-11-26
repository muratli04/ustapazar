const express = require('express');
const { db, recalcProviderRating, NOW } = require('../db');
const { requireLogin, safeBack } = require('../middleware');
const { getPublic } = require('../listings');
const filter = require('../filter');
const { customerContactUnlocked, contactUnlockFee, unlockCustomerContact } = require('../services');
const router = express.Router();

// Telefonu göster: tıklama sayılır (oturum başına ilan başına bir kez)
router.get('/ilan/:id/telefon', (req, res) => {
  const l = getPublic(Number(req.params.id));
  if (!l) return res.status(404).json({ error: 'not found' });
  if (!req.user) return res.status(401).json({ error: 'login', message: 'Telefonu görmek için giriş yapın.' });
  if (req.user.role !== 'customer' && req.user.id !== l.provider_id) return res.status(403).json({ error: 'role', message: 'Telefon yalnızca hizmet alan hesaplara gösterilir.' });
  res.set('Cache-Control', 'no-store');
  const p = db.prepare('SELECT u.phone, p.whatsapp FROM users u JOIN providers p ON p.user_id=u.id WHERE u.id=?').get(l.provider_id);
  req.session.clicked = req.session.clicked || [];
  if (!req.session.clicked.includes(l.id) && !(req.user && req.user.id === l.provider_id)) {
    req.session.clicked.push(l.id);
    db.prepare('UPDATE listings SET phone_clicks=phone_clicks+1 WHERE id=?').run(l.id);
    require('../stats').track(l.provider_id, 'call');
  }
  res.json({ phone: p.phone, whatsapp: p.whatsapp });
});

// İlandan mesaj gönder
router.post('/ilan/:id/mesaj', requireLogin, (req, res) => {
  const l = getPublic(Number(req.params.id));
  if (!l) return res.status(404).render('error', { title: 'Bulunamadı', message: 'İlan yayında değil.' });
  if (req.user.id === l.provider_id || req.user.role === 'admin') { req.flash('error', 'Kendi ilanınıza mesaj gönderemezsiniz.'); return res.redirect('/ilan/' + l.id); }
  const body = String(req.body.body || '').trim().slice(0, 2000);
  if (body.length < 5) { req.flash('error', 'Mesajınızı yazın.'); return res.redirect('/ilan/' + l.id); }
  if (filter.guard(req, res, body, 'direct', '/ilan/' + l.id)) return;
  let t = db.prepare('SELECT * FROM threads WHERE listing_id=? AND customer_id=?').get(l.id, req.user.id);
  const tid = t ? t.id : db.prepare('INSERT INTO threads(listing_id,provider_id,customer_id) VALUES(?,?,?)').run(l.id, l.provider_id, req.user.id).lastInsertRowid;
  db.prepare('INSERT INTO thread_messages(thread_id,sender_id,body) VALUES(?,?,?)').run(tid, req.user.id, body);
  db.prepare(`UPDATE threads SET last_at=${NOW} WHERE id=?`).run(tid);
  req.flash('success', 'Mesajınız iletildi. Cevaplar "Mesajlar" sayfanıza gelecek.');
  res.redirect('/mesajlar/' + tid);
});

router.get('/mesajlar', requireLogin, (req, res) => {
  const rows = db.prepare(`SELECT t.*, l.title, p.business_name, u.name customer_name,
      (SELECT body FROM thread_messages m WHERE m.thread_id=t.id ORDER BY m.id DESC LIMIT 1) last_body,
      (SELECT COUNT(*) FROM thread_messages m WHERE m.thread_id=t.id AND m.sender_id!=? AND m.read_at IS NULL) unread
    FROM threads t LEFT JOIN listings l ON l.id=t.listing_id JOIN providers p ON p.user_id=t.provider_id JOIN users u ON u.id=t.customer_id
    WHERE t.customer_id=? OR t.provider_id=? ORDER BY t.last_at DESC`).all(req.user.id, req.user.id, req.user.id);
  res.render('messages/list', { title: 'Mesajlar', rows });
});

function ownThread(req) {
  const t = db.prepare(`SELECT t.*, l.title, l.id lid, p.business_name, u.name customer_name, u.phone customer_phone
    FROM threads t LEFT JOIN listings l ON l.id=t.listing_id JOIN providers p ON p.user_id=t.provider_id JOIN users u ON u.id=t.customer_id
    WHERE t.id=? AND (t.customer_id=? OR t.provider_id=?)`).get(Number(req.params.id), req.user.id, req.user.id);
  if (t) {
    // Müşteri telefonu: ustaya yalnızca ödeme (teklif ücreti / iletişim açma) sonrası görünür
    t.contact_locked = req.user.id === t.provider_id && !customerContactUnlocked(t.provider_id, t.customer_id);
    if (t.contact_locked) t.customer_phone = null;
    t.unlock_fee = contactUnlockFee();
  }
  return t;
}

router.post('/mesajlar/:id/iletisim-ac', requireLogin, (req, res) => {
  const t = ownThread(req);
  if (!t || req.user.id !== t.provider_id) { req.flash('error', 'İşlem yapılamadı.'); return res.redirect('/mesajlar'); }
  try {
    const fee = unlockCustomerContact(req.user.id, t.customer_id);
    req.flash('success', fee ? `Müşterinin telefonu açıldı (bakiyenizden ${fee} TL düşüldü).` : 'Telefon zaten açık.');
  } catch (e) { req.flash('error', e.message); }
  res.redirect('/mesajlar/' + t.id);
});

router.get('/mesajlar/:id', requireLogin, (req, res) => {
  const t = ownThread(req);
  if (!t) return res.status(404).render('error', { title: 'Bulunamadı', message: 'Konuşma bulunamadı.' });
  db.prepare(`UPDATE thread_messages SET read_at=${NOW} WHERE thread_id=? AND sender_id!=? AND read_at IS NULL`).run(t.id, req.user.id);
  const messages = db.prepare('SELECT m.*, u.name sender_name FROM thread_messages m JOIN users u ON u.id=m.sender_id WHERE thread_id=? ORDER BY m.id').all(t.id);
  const canReview = req.user.id === t.customer_id && !db.prepare('SELECT 1 FROM reviews WHERE provider_id=? AND customer_id=? AND request_id IS NULL').get(t.provider_id, req.user.id)
    && messages.some((m) => m.sender_id === t.provider_id);
  res.locals.unread = Math.max(0, res.locals.unread - messages.filter((m) => m.sender_id !== req.user.id && !m.read_at).length);
  res.render('messages/thread', { title: 'Mesajlaşma', t, messages, canReview, directFilter: require('../db').getSetting('filter_direct_contact', '0') === '1' });
});

router.post('/mesajlar/:id', requireLogin, (req, res) => {
  const t = ownThread(req);
  if (!t) return res.status(403).render('error', { title: 'Yetkisiz', message: 'Bu konuşmaya erişiminiz yok.' });
  const body = String(req.body.body || '').trim().slice(0, 2000);
  if (body && filter.guard(req, res, body, 'direct', '/mesajlar/' + t.id + '#son')) return;
  if (body) {
    db.prepare('INSERT INTO thread_messages(thread_id,sender_id,body) VALUES(?,?,?)').run(t.id, req.user.id, body);
    db.prepare(`UPDATE threads SET last_at=${NOW} WHERE id=?`).run(t.id);
  }
  res.redirect('/mesajlar/' + t.id + '#son');
});

// Değerlendirme: yalnızca ustayla yazışmış ve cevap almış müşteri, usta başına bir kez
router.post('/mesajlar/:id/yorum', requireLogin, (req, res) => {
  const t = ownThread(req);
  const rating = Number(req.body.rating);
  if (!t || t.customer_id !== req.user.id || !(Number.isInteger(rating) && rating >= 1 && rating <= 5)) { req.flash('error', 'Değerlendirme gönderilemedi.'); return res.redirect('/mesajlar'); }
  if (filter.guard(req, res, String(req.body.comment || ''), 'public', '/mesajlar/' + t.id)) return;
  const replied = db.prepare('SELECT 1 FROM thread_messages WHERE thread_id=? AND sender_id=?').get(t.id, t.provider_id);
  if (!replied) { req.flash('error', 'Değerlendirme için ustanın size cevap vermiş olması gerekir.'); return res.redirect('/mesajlar/' + t.id); }
  try {
    db.prepare('INSERT INTO reviews(provider_id,listing_id,customer_id,rating,comment) VALUES(?,?,?,?,?)')
      .run(t.provider_id, t.listing_id, req.user.id, rating, String(req.body.comment || '').trim().slice(0, 1500));
  } catch (e) {
    req.flash('error', 'Bu ustayı zaten değerlendirdiniz.'); return res.redirect('/mesajlar/' + t.id);
  }
  recalcProviderRating(t.provider_id);
  req.flash('success', 'Değerlendirmeniz için teşekkürler!');
  res.redirect('/mesajlar/' + t.id);
});

// Favoriler
router.post('/ilan/:id/favori', requireLogin, (req, res) => {
  const id = Number(req.params.id);
  const ex = db.prepare('SELECT 1 FROM favorites WHERE user_id=? AND listing_id=?').get(req.user.id, id);
  if (ex) db.prepare('DELETE FROM favorites WHERE user_id=? AND listing_id=?').run(req.user.id, id);
  else if (getPublic(id)) db.prepare('INSERT INTO favorites(user_id,listing_id) VALUES(?,?)').run(req.user.id, id);
  res.redirect(safeBack(req, '/ilan/' + id));
});

router.get('/favorilerim', requireLogin, (req, res) => {
  const { BASE_SELECT } = require('../listings');
  const rows = db.prepare(`${BASE_SELECT} JOIN favorites f ON f.listing_id=l.id WHERE f.user_id=? ORDER BY f.created_at DESC`).all(req.user.id);
  res.render('public/favorites', { title: 'Favorilerim', rows });
});

// Şikayet
router.post('/ilan/:id/sikayet', (req, res) => {
  const id = Number(req.params.id);
  if (!db.prepare('SELECT 1 FROM listings WHERE id=?').get(id)) return res.redirect('/');
  const reason = String(req.body.reason || 'Diğer').slice(0, 100);
  db.prepare('INSERT INTO reports(listing_id,user_id,reason,body) VALUES(?,?,?,?)')
    .run(id, req.user ? req.user.id : null, reason, String(req.body.body || '').trim().slice(0, 1000));
  req.flash('success', 'Bildiriminiz için teşekkürler, ekibimiz inceleyecek.');
  res.redirect('/ilan/' + id);
});

module.exports = router;
