// Ustanın herkese açık sayfası: portföy, yıldızlar, yorum yazma, doğrudan mesaj
const express = require('express');
const { db, recalcProviderRating, ratingBreakdown, PUBLIC_WHERE, NOW } = require('../db');
const { BASE_SELECT } = require('../listings');
const { requireLogin } = require('../middleware');
const { slugify, waUrl } = require('../util');
const filter = require('../filter');
const seo = require('../seo');
const { canReviewProvider } = require('../services');
const { makeUpload, isRealImage, removeFile } = require('../uploads');
const reviewUpload = makeUpload(4);
const MAX_REVIEW_PHOTOS = 4;
const router = express.Router();

const getProvider = (id) => db.prepare(`SELECT p.*, u.name, u.created_at member_since, ci.name city_name FROM providers p
  JOIN users u ON u.id=p.user_id LEFT JOIN cities ci ON ci.id=p.city_id
  WHERE p.user_id=? AND p.approved=1 AND u.is_active=1`).get(id);
const notFound = (res) => res.status(404).render('error', { title: 'Bulunamadı', message: 'Hizmet veren bulunamadı.' });
const pageUrl = (p) => `/usta/${p.user_id}/${slugify(p.business_name)}`;

router.get('/usta/:id{/:slug}', (req, res, next) => {
  if (req.params.slug === 'telefon' || req.params.slug === 'whatsapp') return next();
  const p = getProvider(Number(req.params.id));
  if (!p) return notFound(res);
  req.session.pviewed = req.session.pviewed || [];
  if (!req.session.pviewed.includes(p.user_id) && !(req.user && (req.user.id === p.user_id || req.user.role === 'admin')) && !/bot|crawl|spider|slurp/i.test(req.get('user-agent') || '')) {
    req.session.pviewed = req.session.pviewed.slice(-100).concat(p.user_id);
    require('../stats').track(p.user_id, 'profile_view');
  }
  const cats = db.prepare('SELECT c.* FROM provider_categories pc JOIN categories c ON c.id=pc.category_id WHERE provider_id=?').all(p.user_id);
  const cities = db.prepare('SELECT c.* FROM provider_cities pc JOIN cities c ON c.id=pc.city_id WHERE provider_id=?').all(p.user_id);
  const listings = db.prepare(`${BASE_SELECT} WHERE l.provider_id=? AND ${PUBLIC_WHERE} ORDER BY is_featured DESC, l.bumped_at DESC`).all(p.user_id);
  const portfolio = db.prepare('SELECT * FROM portfolio WHERE provider_id=? ORDER BY id DESC').all(p.user_id);
  const reviews = db.prepare(`SELECT rv.*, u.name customer_name, COALESCE(c.name, l.title) cat_name FROM reviews rv JOIN users u ON u.id=rv.customer_id
    LEFT JOIN requests r ON r.id=rv.request_id LEFT JOIN categories c ON c.id=r.category_id LEFT JOIN listings l ON l.id=rv.listing_id
    WHERE rv.provider_id=? AND rv.is_visible=1 ORDER BY rv.id DESC`).all(p.user_id);
  const rp = db.prepare('SELECT * FROM review_photos WHERE review_id=? ORDER BY id');
  reviews.forEach((r) => { r.photos = rp.all(r.id); });
  const mine = req.user ? db.prepare('SELECT * FROM reviews WHERE provider_id=? AND customer_id=? AND request_id IS NULL').get(p.user_id, req.user.id) : null;
  res.render('public/provider', {
    title: `${p.business_name} - ${p.city_name}`, metaDesc: (p.tagline || p.bio || '').slice(0, 155),
    services: db.prepare('SELECT * FROM provider_services WHERE provider_id=? ORDER BY sort, id').all(p.user_id),
    p, cats, cities, listings, portfolio, reviews, minePhotos: mine ? rp.all(mine.id) : [], breakdown: ratingBreakdown(p.user_id), mine,
    isOwner: !!req.user && req.user.id === p.user_id,
    isCustomer: !!req.user && req.user.role === 'customer',
    canReview: !!req.user && req.user.role === 'customer' && (!!mine || canReviewProvider(req.user.id, p.user_id)),
    pageUrl: pageUrl(p),
    ld: (() => { const base = res.locals.baseUrl || process.env.BASE_URL || `${req.protocol}://${req.get('host')}`; return [seo.provider(base, p, { reviews, services: db.prepare('SELECT * FROM provider_services WHERE provider_id=? ORDER BY sort, id').all(p.user_id), cats, url: pageUrl(p) }), seo.breadcrumb(base, [['Ana sayfa', '/'], ['Ustalar', '/ustalar'], [p.business_name]])]; })(),
    bookingSlug: (db.prepare('SELECT slug FROM booking_settings WHERE provider_id=? AND enabled=1').get(p.user_id) || {}).slug || null,
  });
});

// Telefon / WhatsApp göster
router.get('/usta/:id/telefon', (req, res) => {
  const p = getProvider(Number(req.params.id));
  if (!p) return res.status(404).json({ error: 'not found' });
  // Numara taranmasın: yalnızca giriş yapmış müşteri görür
  if (!req.user) return res.status(401).json({ error: 'login', message: 'Telefonu görmek için giriş yapın.' });
  if (req.user.role !== 'customer' && req.user.id !== p.user_id) return res.status(403).json({ error: 'role', message: 'Telefon yalnızca hizmet alan hesaplara gösterilir.' });
  res.set('Cache-Control', 'no-store');
  if (req.user.id !== p.user_id) require('../stats').track(p.user_id, 'call');
  res.json({ phone: db.prepare('SELECT phone FROM users WHERE id=?').get(p.user_id).phone, whatsapp: p.whatsapp });
});

// WhatsApp: numara sayfa kaynağında görünmez; tıklayınca sayılır ve wa.me'ye yönlendirilir
router.get('/usta/:id/whatsapp', (req, res) => {
  const p = getProvider(Number(req.params.id));
  if (!p || !p.whatsapp) return notFound(res);
  if (!req.user) { req.flash('error', 'WhatsApp\'tan yazmak için giriş yapın.'); return res.redirect('/giris?donus=' + encodeURIComponent(pageUrl(p))); }
  if (req.user.role !== 'customer' && req.user.id !== p.user_id) { req.flash('error', 'WhatsApp yalnızca hizmet alan hesaplara açıktır.'); return res.redirect(pageUrl(p)); }
  const lid = Number(req.query.ilan) || null;
  const l = lid ? db.prepare('SELECT id, title FROM listings WHERE id=? AND provider_id=?').get(lid, p.user_id) : null;
  if (l && !(req.user && req.user.id === p.user_id)) {
    req.session.clicked = req.session.clicked || [];
    if (!req.session.clicked.includes(l.id)) {
      req.session.clicked.push(l.id);
      db.prepare('UPDATE listings SET phone_clicks=phone_clicks+1 WHERE id=?').run(l.id);
    }
  }
  if (!(req.user && req.user.id === p.user_id)) require('../stats').track(p.user_id, 'whatsapp');
  const site = res.locals.siteName;
  const text = l ? `Merhaba, ${site} ilanınız (${l.title}) hakkında yazıyorum.` : `Merhaba, ${site} üzerindeki sayfanızdan ulaşıyorum.`;
  res.set('X-Robots-Tag', 'noindex').redirect(waUrl(p.whatsapp, text));
});

// Yorum + yıldız: giriş yapmış her müşteri, usta başına bir yorum (tekrar gönderirse güncellenir)
router.post('/usta/:id/yorum', requireLogin, reviewUpload.array('photos', MAX_REVIEW_PHOTOS), (req, res) => {
  const files = req.files || [];
  const dropAll = () => files.forEach((f) => removeFile(f.filename));
  const p = getProvider(Number(req.params.id));
  if (!p) { dropAll(); return notFound(res); }
  const back = pageUrl(p) + '#yorumlar';
  const rating = Number(req.body.rating);
  const comment = String(req.body.comment || '').trim().slice(0, 1500);
  const fail = (m) => { dropAll(); req.flash('error', m); return res.redirect(back); };
  if (req.user.role !== 'customer') return fail('Yalnızca hizmet alan hesaplar yorum yapabilir.');
  const hasMine = db.prepare('SELECT 1 FROM reviews WHERE provider_id=? AND customer_id=? AND request_id IS NULL').get(p.user_id, req.user.id);
  if (!hasMine && !canReviewProvider(req.user.id, p.user_id)) return fail('Yorum yapabilmek için bu ustadan teklif almış ya da ustayla mesajlaşmış olmalısın.');
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) return fail('Lütfen 1 ile 5 arasında yıldız seçin.');
  if (comment.length < 10) return fail('Lütfen deneyiminizi en az 10 karakterle anlatın.');
  const fr = filter.check(comment, { context: 'public', userId: req.user.id, ip: req.ip });
  if (!fr.ok) return fail(fr.message.replace('Mesajın gönderilmedi', 'Yorumun yayınlanmadı'));
  const ex = db.prepare('SELECT id FROM reviews WHERE provider_id=? AND customer_id=? AND request_id IS NULL').get(p.user_id, req.user.id);
  let rid;
  if (ex) { rid = ex.id; db.prepare(`UPDATE reviews SET rating=?, comment=?, is_visible=1, created_at=${NOW} WHERE id=?`).run(rating, comment, rid); }
  else rid = db.prepare('INSERT INTO reviews(provider_id,customer_id,rating,comment) VALUES(?,?,?,?)').run(p.user_id, req.user.id, rating, comment).lastInsertRowid;
  // İşaretlenen eski fotoğrafları kaldır, yenileri ekle (toplam en fazla 4)
  const remove = [].concat(req.body.remove_photo || []).map(Number).filter(Boolean);
  remove.forEach((id) => {
    const ph = db.prepare('SELECT * FROM review_photos WHERE id=? AND review_id=?').get(id, rid);
    if (ph) { db.prepare('DELETE FROM review_photos WHERE id=?').run(id); removeFile(ph.filename); }
  });
  let count = db.prepare('SELECT COUNT(*) c FROM review_photos WHERE review_id=?').get(rid).c;
  let skipped = 0;
  for (const f of files) {
    if (count >= MAX_REVIEW_PHOTOS || !isRealImage(f.path)) { removeFile(f.filename); skipped++; continue; }
    db.prepare('INSERT INTO review_photos(review_id,filename) VALUES(?,?)').run(rid, f.filename); count++;
  }
  recalcProviderRating(p.user_id);
  req.flash('success', (ex ? 'Yorumunuz güncellendi.' : 'Yorumunuz yayınlandı, teşekkürler!') + (skipped ? ` ${skipped} fotoğraf eklenemedi (geçersiz dosya ya da en fazla ${MAX_REVIEW_PHOTOS} fotoğraf).` : ''));
  res.redirect(back);
});

router.post('/usta/:id/yorum/sil', requireLogin, (req, res) => {
  const pid = Number(req.params.id);
  db.prepare('SELECT ph.filename FROM review_photos ph JOIN reviews r ON r.id=ph.review_id WHERE r.provider_id=? AND r.customer_id=? AND r.request_id IS NULL').all(pid, req.user.id).forEach((x) => removeFile(x.filename));
  db.prepare('DELETE FROM reviews WHERE provider_id=? AND customer_id=? AND request_id IS NULL').run(pid, req.user.id);
  recalcProviderRating(pid);
  req.flash('success', 'Yorumunuz silindi.');
  res.redirect(`/usta/${pid}#yorumlar`);
});

// Doğrudan mesaj (ilan olmadan)
router.post('/usta/:id/mesaj', requireLogin, (req, res) => {
  const p = getProvider(Number(req.params.id));
  if (!p) return notFound(res);
  if (req.user.role !== 'customer') { req.flash('error', 'Mesaj göndermek için hizmet alan hesapla giriş yapın.'); return res.redirect(pageUrl(p)); }
  const body = String(req.body.body || '').trim().slice(0, 2000);
  if (body.length < 5) { req.flash('error', 'Mesajınızı yazın.'); return res.redirect(pageUrl(p)); }
  if (filter.guard(req, res, body, 'direct', pageUrl(p) + '#mesaj')) return;
  const t = db.prepare('SELECT id FROM threads WHERE provider_id=? AND customer_id=? AND listing_id IS NULL').get(p.user_id, req.user.id);
  const tid = t ? t.id : db.prepare('INSERT INTO threads(listing_id,provider_id,customer_id) VALUES(NULL,?,?)').run(p.user_id, req.user.id).lastInsertRowid;
  db.prepare('INSERT INTO thread_messages(thread_id,sender_id,body) VALUES(?,?,?)').run(tid, req.user.id, body);
  db.prepare(`UPDATE threads SET last_at=${NOW} WHERE id=?`).run(tid);
  req.flash('success', 'Mesajınız iletildi.');
  res.redirect('/mesajlar/' + tid);
});

module.exports = router;
