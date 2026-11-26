const express = require('express');
const { db, recalcProviderRating, getSetting } = require('../db');
const { requireRole, requireLogin } = require('../middleware');
const { refundQuote } = require('../services');
const router = express.Router();
const onlyCustomer = requireRole('customer');

router.get('/api/ilceler', (req, res) => {
  res.json(db.prepare('SELECT id, name FROM districts WHERE city_id=? ORDER BY name').all(Number(req.query.sehir) || 0));
});

function formData() {
  return {
    categories: db.prepare('SELECT * FROM categories WHERE is_active=1 ORDER BY group_name, name').all(),
    cities: db.prepare('SELECT * FROM cities ORDER BY name').all(),
  };
}

router.get('/talep/yeni', (req, res) => {
  const cat = req.query.kategori ? db.prepare('SELECT id FROM categories WHERE slug=?').get(String(req.query.kategori)) : null;
  const city = req.query.sehir ? db.prepare('SELECT id FROM cities WHERE slug=?').get(String(req.query.sehir)) : null;
  if (req.user && req.user.role !== 'customer') {
    return res.render('error', { title: 'Talep oluşturulamaz', message: 'Talep oluşturmak için müşteri hesabıyla giriş yapmalısınız.' });
  }
  res.render('customer/new-request', {
    title: 'Ücretsiz teklif al', ...formData(),
    v: { category_id: cat && cat.id, city_id: city && city.id },
  });
});

// Giriş yapmamış kullanıcı talep formunu doldururken aynı anda üye olabilir (Armut'taki akış gibi)
const bcrypt = require('bcryptjs');
const filter = require('../filter');
function inlineRegister(req, res, next) {
  if (req.user) return next();
  const name = String(req.body.g_name || '').trim();
  const email = String(req.body.g_email || '').trim().toLowerCase();
  const phone = String(req.body.g_phone || '').replace(/\D/g, '');
  const pw = String(req.body.g_password || '');
  const fail = (error) => res.status(400).render('customer/new-request', { title: 'Ücretsiz teklif al', ...formData(), v: req.body, error });
  if (name.length < 3) return fail('Ad soyad girin.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail('Geçerli bir e-posta girin.');
  if (!/^0?5\d{9}$/.test(phone)) return fail('Telefon 05XX XXX XX XX formatında olmalı.');
  { const prob = require('../security').passwordProblem(pw, { email, name }); if (prob) return fail(prob); }
  if (!require('../security').hit('register-ip:' + req.ip, { windowMs: 60 * 60 * 1000, max: 10 }).ok) return fail('Bu bağlantıdan çok fazla kayıt denemesi yapıldı. Bir saat sonra tekrar dene.');
  if (!req.body.kvkk) return fail('Kullanım koşullarını onaylayın.');
  if (db.prepare('SELECT 1 FROM users WHERE email=?').get(email)) return fail('Bu e-posta kayıtlı. Lütfen önce giriş yapın.');
  // E-posta kodu yapılandırılmışsa hesap doğrulanmamış açılır; talep verilir ama usta görmeden önce e-posta doğrulanmalı
  const needVerify = require('../delivery').enabled();
  const id = db.prepare("INSERT INTO users(role,name,email,phone,password_hash,email_verified,password_changed_at) VALUES('customer',?,?,?,?,?,datetime('now','localtime'))")
    .run(name, email, phone.startsWith('0') ? phone : '0' + phone, bcrypt.hashSync(pw, 12), needVerify ? 0 : 1).lastInsertRowid;
  { const ins = db.prepare('INSERT INTO consents(user_id,doc,version,ip,user_agent) VALUES(?,?,?,?,?)'); const ver = getSetting('legal_updated', '2026-11-21');
    ['kullanim-kosullari', 'kvkk'].forEach((d) => ins.run(id, d, ver, req.ip || null, String(req.get('user-agent') || '').slice(0, 200))); }
  require('../security').audit(req, 'kayit', 'müşteri (talep formu)', id);
  req.session.regenerate((err) => {
    if (err) return next(err);
    req.session.userId = id;
    req.session.csrf = res.locals.csrf;
    req.user = db.prepare('SELECT id, role, name, email, phone, email_verified FROM users WHERE id=?').get(id);
    next();
  });
}

router.post('/talep/yeni', inlineRegister, onlyCustomer, (req, res) => {
  const v = {
    category_id: Number(req.body.category_id) || null,
    city_id: Number(req.body.city_id) || null,
    district_id: Number(req.body.district_id) || null,
    details: String(req.body.details || '').trim().slice(0, 3000),
    when_text: String(req.body.when_text || '').trim().slice(0, 100),
    budget: String(req.body.budget || '').trim().slice(0, 100),
  };
  let error = null;
  if (!v.category_id || !db.prepare('SELECT 1 FROM categories WHERE id=? AND is_active=1').get(v.category_id)) error = 'Hizmet seçin.';
  else if (!v.city_id) error = 'Şehir seçin.';
  else if (v.details.length < 20) error = 'İşi biraz daha detaylı anlatın (en az 20 karakter). Detay ne kadar fazlaysa teklifler o kadar doğru olur.';
  if (!error) {
    const fr = filter.check([v.details, v.when_text, v.budget].join(' \n '), { context: 'quote', userId: req.user.id, ip: req.ip });
    if (!fr.ok) error = fr.message.replace('Mesajın gönderilmedi', 'Talebin kaydedilmedi') + ' Telefon numaran, teklif veren ustaya otomatik iletilir.';
  }
  if (v.district_id && !db.prepare('SELECT 1 FROM districts WHERE id=? AND city_id=?').get(v.district_id, v.city_id)) v.district_id = null;
  const open = db.prepare("SELECT COUNT(*) c FROM requests WHERE customer_id=? AND status='open'").get(req.user.id).c;
  if (open >= 10) error = 'Aynı anda en fazla 10 açık talebiniz olabilir.';
  if (error) return res.status(400).render('customer/new-request', { title: 'Ücretsiz teklif al', ...formData(), v, error });

  const maxQ = Number(getSetting('max_quotes', 5));
  const id = db.prepare('INSERT INTO requests(customer_id,category_id,city_id,district_id,details,when_text,budget,max_quotes) VALUES(?,?,?,?,?,?,?,?)')
    .run(req.user.id, v.category_id, v.city_id, v.district_id, v.details, v.when_text, v.budget, maxQ).lastInsertRowid;
  if (!req.user.email_verified && require('../delivery').enabled()) {
    // Doğrulanmamış hesabın talebi, e-posta doğrulanana kadar ustalara gösterilmez
    req.flash('info', 'Talebin alındı! Ustalara iletilmesi için e-postanı doğrula: sana bir kod gönderiyoruz.');
    return res.redirect('/dogrula/baslat?donus=' + encodeURIComponent('/talep/' + id));
  }
  req.flash('success', 'Talebiniz alındı! Uygun hizmet verenler en kısa sürede teklif gönderecek.');
  if (process.env.NODE_ENV !== 'test') setImmediate(() => require('../notify').runNotify().catch(() => {})); // ustalara anında haber
  res.redirect('/talep/' + id);
});

router.get('/taleplerim', requireLogin, onlyCustomer, (req, res) => {
  const rows = db.prepare(`SELECT r.*, c.name cat_name, ci.name city_name,
      (SELECT COUNT(*) FROM quotes q WHERE q.request_id=r.id AND q.status!='refunded') quote_count,
      (SELECT COUNT(*) FROM quotes q WHERE q.request_id=r.id AND q.viewed_at IS NULL AND q.status='sent') new_count
    FROM requests r JOIN categories c ON c.id=r.category_id JOIN cities ci ON ci.id=r.city_id
    WHERE r.customer_id=? ORDER BY r.created_at DESC`).all(req.user.id);
  res.render('customer/my-requests', { title: 'Taleplerim', rows });
});

function ownRequest(req, res) {
  const r = db.prepare(`SELECT r.*, c.name cat_name, c.slug cat_slug, ci.name city_name, d.name district_name
    FROM requests r JOIN categories c ON c.id=r.category_id JOIN cities ci ON ci.id=r.city_id
    LEFT JOIN districts d ON d.id=r.district_id WHERE r.id=? AND r.customer_id=?`).get(Number(req.params.id), req.user.id);
  if (!r) res.status(404).render('error', { title: 'Bulunamadı', message: 'Talep bulunamadı.' });
  return r;
}

router.get('/talep/:id', requireLogin, onlyCustomer, (req, res) => {
  const r = ownRequest(req, res); if (!r) return;
  db.prepare("UPDATE quotes SET viewed_at=datetime('now','localtime') WHERE request_id=? AND viewed_at IS NULL AND status='sent'").run(r.id);
  const quotes = db.prepare(`SELECT q.*, p.business_name, p.rating_avg, p.rating_count, p.jobs_done, p.years_experience, u.name pro_name, u.phone pro_phone
    FROM quotes q JOIN providers p ON p.user_id=q.provider_id JOIN users u ON u.id=q.provider_id
    WHERE q.request_id=? AND q.status!='refunded' ORDER BY q.status='accepted' DESC, q.price ASC`).all(r.id);
  const msgStmt = db.prepare('SELECT m.*, u.name sender_name FROM messages m JOIN users u ON u.id=m.sender_id WHERE quote_id=? ORDER BY m.id');
  quotes.forEach((q) => { q.messages = msgStmt.all(q.id); });
  const review = db.prepare('SELECT * FROM reviews WHERE request_id=?').get(r.id);
  res.render('customer/request', { title: `${r.cat_name} talebi`, r, quotes, review });
});

router.post('/talep/:id/kabul/:qid', requireLogin, onlyCustomer, (req, res) => {
  const r = ownRequest(req, res); if (!r) return;
  const q = db.prepare("SELECT * FROM quotes WHERE id=? AND request_id=? AND status='sent'").get(Number(req.params.qid), r.id);
  if (r.status !== 'open' || !q) { req.flash('error', 'Bu teklif kabul edilemez.'); return res.redirect('/talep/' + r.id); }
  db.transaction(() => {
    db.prepare("UPDATE quotes SET status='accepted' WHERE id=?").run(q.id);
    db.prepare("UPDATE quotes SET status='rejected' WHERE request_id=? AND id!=? AND status='sent'").run(r.id, q.id);
    db.prepare("UPDATE requests SET status='hired' WHERE id=?").run(r.id);
  })();
  req.flash('success', 'Teklifi kabul ettiniz. Hizmet veren ile mesajlaşarak detayları netleştirebilirsiniz.' + (Number(getSetting('guarantee_limit', 0)) > 0 ? ' İşiniz garanti kapsamında.' : ''));
  res.redirect('/talep/' + r.id);
});

router.post('/talep/:id/tamamla', requireLogin, onlyCustomer, (req, res) => {
  const r = ownRequest(req, res); if (!r) return;
  if (r.status !== 'hired') return res.redirect('/talep/' + r.id);
  const q = db.prepare("SELECT * FROM quotes WHERE request_id=? AND status='accepted'").get(r.id);
  db.transaction(() => {
    db.prepare("UPDATE requests SET status='completed' WHERE id=?").run(r.id);
    if (q) db.prepare('UPDATE providers SET jobs_done=jobs_done+1 WHERE user_id=?').run(q.provider_id);
  })();
  req.flash('success', 'İş tamamlandı olarak işaretlendi. Lütfen hizmet vereni değerlendirin.');
  res.redirect('/talep/' + r.id + '#yorum');
});

router.post('/talep/:id/yorum', requireLogin, onlyCustomer, (req, res) => {
  const r = ownRequest(req, res); if (!r) return;
  const q = db.prepare("SELECT * FROM quotes WHERE request_id=? AND status='accepted'").get(r.id);
  const rating = Number(req.body.rating);
  if (!q || !['hired', 'completed'].includes(r.status) || !(Number.isInteger(rating) && rating >= 1 && rating <= 5)) {
    req.flash('error', 'Değerlendirme gönderilemedi.'); return res.redirect('/talep/' + r.id);
  }
  if (filter.guard(req, res, String(req.body.comment || ''), 'public', '/talep/' + r.id + '#yorum')) return;
  if (db.prepare('SELECT 1 FROM reviews WHERE request_id=?').get(r.id)) {
    req.flash('error', 'Bu iş için zaten değerlendirme yaptınız.'); return res.redirect('/talep/' + r.id);
  }
  db.prepare('INSERT INTO reviews(request_id,provider_id,customer_id,rating,comment) VALUES(?,?,?,?,?)')
    .run(r.id, q.provider_id, req.user.id, rating, String(req.body.comment || '').trim().slice(0, 1500));
  if (r.status === 'hired') {
    db.prepare("UPDATE requests SET status='completed' WHERE id=?").run(r.id);
    db.prepare('UPDATE providers SET jobs_done=jobs_done+1 WHERE user_id=?').run(q.provider_id);
  }
  recalcProviderRating(q.provider_id);
  req.flash('success', 'Değerlendirmeniz için teşekkürler!');
  res.redirect('/talep/' + r.id);
});

router.post('/talep/:id/iptal', requireLogin, onlyCustomer, (req, res) => {
  const r = ownRequest(req, res); if (!r) return;
  if (r.status !== 'open') return res.redirect('/talep/' + r.id);
  db.prepare("UPDATE requests SET status='cancelled' WHERE id=?").run(r.id);
  // Müşterinin görmediği teklifler iade edilir
  const unviewed = db.prepare("SELECT id FROM quotes WHERE request_id=? AND status='sent' AND viewed_at IS NULL").all(r.id);
  unviewed.forEach((q) => refundQuote(q.id, `Talep #${r.id} müşteri tarafından iptal edildi - iade`));
  req.flash('info', 'Talebiniz iptal edildi.');
  res.redirect('/taleplerim');
});

// Destek / garanti başvurusu
router.get('/destek', requireLogin, (req, res) => {
  const requests = req.user.role === 'customer'
    ? db.prepare('SELECT r.id, c.name cat_name, r.created_at FROM requests r JOIN categories c ON c.id=r.category_id WHERE customer_id=? ORDER BY r.id DESC').all(req.user.id)
    : [];
  const mine = db.prepare('SELECT * FROM complaints WHERE user_id=? ORDER BY id DESC').all(req.user.id);
  res.render('customer/support', { title: res.locals.guaranteeLimit > 0 ? 'Destek ve garanti başvurusu' : 'Destek', requests, mine, preselect: Number(req.query.talep) || null });
});

router.post('/destek', requireLogin, (req, res) => {
  const subject = String(req.body.subject || '').trim().slice(0, 150);
  const body = String(req.body.body || '').trim().slice(0, 4000);
  if (subject.length < 3 || body.length < 10) { req.flash('error', 'Konu ve açıklama girin.'); return res.redirect('/destek'); }
  let rid = Number(req.body.request_id) || null;
  if (rid && !db.prepare('SELECT 1 FROM requests WHERE id=? AND customer_id=?').get(rid, req.user.id)) rid = null;
  db.prepare('INSERT INTO complaints(user_id,request_id,subject,body) VALUES(?,?,?,?)').run(req.user.id, rid, subject, body);
  req.flash('success', 'Başvurunuz alındı. En geç 2 iş günü içinde dönüş yapılacak.');
  res.redirect('/destek');
});

module.exports = router;
