const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const { db, getSetting, uploadDir, NOW } = require('../db');
const { requireRole } = require('../middleware');
const filter = require('../filter');
const router = express.Router();

router.use(requireRole('provider'));

const MAX_PHOTOS = 8;
const EXT = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' };
const upload = multer({
  storage: multer.diskStorage({
    destination: uploadDir,
    filename: (req, file, cb) => cb(null, crypto.randomBytes(16).toString('hex') + EXT[file.mimetype]),
  }),
  limits: { fileSize: 4 * 1024 * 1024, files: MAX_PHOTOS },
  fileFilter: (req, file, cb) => cb(null, Object.hasOwn(EXT, file.mimetype)),
});

// Dosyanın gerçekten resim olduğunu ilk baytlardan kontrol et
function isRealImage(file) {
  const b = Buffer.alloc(12);
  const fd = fs.openSync(file, 'r'); fs.readSync(fd, b, 0, 12, 0); fs.closeSync(fd);
  return (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) || b.toString('hex', 0, 8) === '89504e470d0a1a0a' || (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP');
}

function savePhotos(listingId, files) {
  const count = db.prepare('SELECT COUNT(*) c FROM listing_photos WHERE listing_id=?').get(listingId).c;
  let added = 0;
  for (const f of files || []) {
    if (count + added >= MAX_PHOTOS || !isRealImage(f.path)) { fs.unlink(f.path, () => {}); continue; }
    db.prepare('INSERT INTO listing_photos(listing_id,filename,sort) VALUES(?,?,?)').run(listingId, f.filename, count + added);
    added++;
  }
}

const own = (req) => db.prepare('SELECT * FROM listings WHERE id=? AND provider_id=?').get(Number(req.params.id), req.user.id);
const formData = () => ({
  categories: db.prepare('SELECT * FROM categories WHERE is_active=1 ORDER BY group_name, name').all(),
  cities: db.prepare('SELECT * FROM cities ORDER BY name').all(),
});
const freeLeft = (p) => Math.max(0, Number(getSetting('free_listings', 1)) - p.free_used);

function readListingForm(body) {
  const arr = (x) => (Array.isArray(x) ? x : x ? [x] : []).map(Number).filter(Boolean);
  const v = {
    title: String(body.title || '').trim().slice(0, 120),
    description: String(body.description || '').trim().slice(0, 5000),
    category_id: Number(body.category_id) || null,
    city_id: Number(body.city_id) || null,
    districts: arr(body.districts),
    price_type: ['fixed', 'from', 'quote'].includes(body.price_type) ? body.price_type : 'from',
    price: Math.round(Number(String(body.price || '').replace(/\./g, '').replace(',', '.'))) || null,
    price_unit: String(body.price_unit || '').trim().slice(0, 30) || null,
  };
  if (v.price_type === 'quote') v.price = null;
  let error = null;
  if (v.title.length < 10) error = 'Başlık en az 10 karakter olmalı.';
  else if (v.description.length < 30) error = 'Açıklama en az 30 karakter olmalı. Hizmetini detaylı anlat.';
  else if (!v.category_id || !db.prepare('SELECT 1 FROM categories WHERE id=? AND is_active=1').get(v.category_id)) error = 'Kategori seçin.';
  else if (!v.city_id || !db.prepare('SELECT 1 FROM cities WHERE id=?').get(v.city_id)) error = 'Şehir seçin.';
  else if (v.price_type !== 'quote' && !(v.price > 0 && v.price <= 100000000)) error = 'Fiyat girin ya da "Fiyat için görüşülür" seçin.';
  if (!error) {
    const fr = filter.check(v.title + ' \n ' + v.description, { context: 'public' });
    if (!fr.ok) error = fr.message.replace('Mesajın gönderilmedi', 'İlan kaydedilmedi') + ' Telefon ve WhatsApp, ilanında butonlarla gösterilir.';
  }
  return { v, error };
}

function saveDistricts(listingId, cityId, ids) {
  db.prepare('DELETE FROM listing_districts WHERE listing_id=?').run(listingId);
  const ins = db.prepare('INSERT OR IGNORE INTO listing_districts SELECT ?, id FROM districts WHERE id=? AND city_id=?');
  ids.forEach((d) => ins.run(listingId, d, cityId));
}

function cleanupFiles(req) { (req.files || []).forEach((f) => fs.unlink(f.path, () => {})); }

// İstatistikler: son 7 / 30 gün, önceki dönemle karşılaştırma
router.get('/istatistik', (req, res) => {
  const days = req.query.gun === '7' ? 7 : 30;
  const S = require('../stats');
  const s = S.summary(req.user.id, days);
  const quotes = db.prepare(`SELECT COUNT(*) sent, COALESCE(SUM(status='accepted'),0) won, COALESCE(SUM(viewed_at IS NOT NULL),0) viewed
    FROM quotes WHERE provider_id=? AND created_at >= datetime('now','localtime',?)`).get(req.user.id, `-${days} days`);
  const top = db.prepare('SELECT id, title, views, phone_clicks FROM listings WHERE provider_id=? ORDER BY views DESC, phone_clicks DESC LIMIT 5').all(req.user.id);
  const spent = db.prepare("SELECT COALESCE(SUM(amount),0) s FROM orders WHERE provider_id=? AND status='paid' AND package_type!='topup' AND created_at >= datetime('now','localtime',?)").get(req.user.id, `-${days} days`).s;
  const msgs = db.prepare("SELECT COUNT(*) c FROM threads WHERE provider_id=? AND created_at >= datetime('now','localtime',?)").get(req.user.id, `-${days} days`).c;
  res.render('provider/stats', { title: 'İstatistiklerim', days, s, quotes, top, spent, msgs, hasListing: top.length > 0 });
});

// İlanlarım
router.get('/ilanlar', (req, res) => {
  const listings = db.prepare(`SELECT l.*, c.name cat_name,
      (l.expires_at > ${NOW}) live, (l.featured_until > ${NOW}) featured, (l.showcase_until > ${NOW}) showcase,
      (SELECT COUNT(*) FROM threads t WHERE t.listing_id=l.id) leads
    FROM listings l JOIN categories c ON c.id=l.category_id WHERE provider_id=? ORDER BY l.id DESC`).all(req.user.id);
  const totals = listings.reduce((a, l) => ({ views: a.views + l.views, clicks: a.clicks + l.phone_clicks, leads: a.leads + l.leads }), { views: 0, clicks: 0, leads: 0 });
  const spent = db.prepare("SELECT COALESCE(SUM(amount),0) s FROM orders WHERE provider_id=? AND status='paid' AND package_type!='topup'").get(req.user.id).s;
  res.render('provider/listings', { title: 'İlanlarım', listings, totals, spent, freeLeft: freeLeft(req.provider) });
});

// Yeni ilan
router.get('/ilan/yeni', (req, res) => {
  res.render('provider/listing-form', { title: 'Yeni ilan', ...formData(), v: { city_id: req.provider.city_id, districts: [] }, l: null, photos: [] });
});

router.post('/ilan/yeni', upload.array('photos', MAX_PHOTOS), (req, res) => {
  const { v, error } = readListingForm(req.body);
  if (error) { cleanupFiles(req); return res.status(400).render('provider/listing-form', { title: 'Yeni ilan', ...formData(), v, l: null, photos: [], error }); }
  const count = db.prepare("SELECT COUNT(*) c FROM listings WHERE provider_id=?").get(req.user.id).c;
  if (count >= 50) { cleanupFiles(req); req.flash('error', 'En fazla 50 ilanınız olabilir.'); return res.redirect('/pro/ilanlar'); }
  const id = db.prepare(`INSERT INTO listings(provider_id,category_id,city_id,title,description,price_type,price,price_unit,status)
    VALUES(?,?,?,?,?,?,?,?,'draft')`).run(req.user.id, v.category_id, v.city_id, v.title, v.description, v.price_type, v.price, v.price_unit).lastInsertRowid;
  saveDistricts(id, v.city_id, v.districts);
  savePhotos(id, req.files);
  req.flash('success', 'İlanın kaydedildi. Yayına almak için bir paket seç.');
  res.redirect(`/pro/ilan/${id}/reklam`);
});

// Düzenle
router.get('/ilan/:id/duzenle', (req, res) => {
  const l = own(req); if (!l) return res.redirect('/pro/ilanlar');
  const photos = db.prepare('SELECT * FROM listing_photos WHERE listing_id=? ORDER BY sort, id').all(l.id);
  const districts = db.prepare('SELECT district_id FROM listing_districts WHERE listing_id=?').all(l.id).map((r) => r.district_id);
  res.render('provider/listing-form', { title: 'İlanı düzenle', ...formData(), v: { ...l, districts }, l, photos });
});

router.post('/ilan/:id/duzenle', upload.array('photos', MAX_PHOTOS), (req, res) => {
  const l = own(req); if (!l) { cleanupFiles(req); return res.redirect('/pro/ilanlar'); }
  const { v, error } = readListingForm(req.body);
  if (error) {
    cleanupFiles(req);
    const photos = db.prepare('SELECT * FROM listing_photos WHERE listing_id=? ORDER BY sort, id').all(l.id);
    return res.status(400).render('provider/listing-form', { title: 'İlanı düzenle', ...formData(), v, l, photos, error });
  }
  // Moderasyon açıksa yayındaki ilanın metni değişince tekrar onaya düşer
  const moderation = getSetting('listing_moderation', '1') === '1';
  const textChanged = v.title !== l.title || v.description !== l.description;
  const newStatus = moderation && textChanged && ['active', 'paused', 'rejected'].includes(l.status) ? 'pending' : l.status;
  db.prepare(`UPDATE listings SET category_id=?, city_id=?, title=?, description=?, price_type=?, price=?, price_unit=?, status=?, updated_at=${NOW} WHERE id=?`)
    .run(v.category_id, v.city_id, v.title, v.description, v.price_type, v.price, v.price_unit, newStatus, l.id);
  saveDistricts(l.id, v.city_id, v.districts);
  savePhotos(l.id, req.files);
  req.flash('success', newStatus === 'pending' && l.status !== 'pending' ? 'İlan güncellendi, kısa bir onaydan sonra tekrar yayında olacak.' : 'İlan güncellendi.');
  res.redirect('/pro/ilan/' + l.id + '/duzenle');
});

router.post('/ilan/:id/foto/:pid/sil', (req, res) => {
  const l = own(req); if (!l) return res.redirect('/pro/ilanlar');
  const ph = db.prepare('SELECT * FROM listing_photos WHERE id=? AND listing_id=?').get(Number(req.params.pid), l.id);
  if (ph) {
    db.prepare('DELETE FROM listing_photos WHERE id=?').run(ph.id);
    fs.unlink(path.join(uploadDir, path.basename(ph.filename)), () => {});
  }
  res.redirect('/pro/ilan/' + l.id + '/duzenle');
});

router.post('/ilan/:id/foto/:pid/kapak', (req, res) => {
  const l = own(req); if (!l) return res.redirect('/pro/ilanlar');
  db.prepare('UPDATE listing_photos SET sort=sort+1 WHERE listing_id=?').run(l.id);
  db.prepare('UPDATE listing_photos SET sort=0 WHERE id=? AND listing_id=?').run(Number(req.params.pid), l.id);
  res.redirect('/pro/ilan/' + l.id + '/duzenle');
});

router.post('/ilan/:id/durum', (req, res) => {
  const l = own(req); if (!l) return res.redirect('/pro/ilanlar');
  if (l.status === 'active') db.prepare("UPDATE listings SET status='paused' WHERE id=?").run(l.id);
  else if (l.status === 'paused') db.prepare("UPDATE listings SET status='active' WHERE id=?").run(l.id);
  req.flash('success', 'İlan durumu güncellendi. (Durdurmak yayın süresini dondurmaz.)');
  res.redirect('/pro/ilanlar');
});

router.post('/ilan/:id/sil', (req, res) => {
  const l = own(req); if (!l) return res.redirect('/pro/ilanlar');
  const photos = db.prepare('SELECT filename FROM listing_photos WHERE listing_id=?').all(l.id);
  db.prepare('DELETE FROM listings WHERE id=?').run(l.id);
  photos.forEach((p) => fs.unlink(path.join(uploadDir, path.basename(p.filename)), () => {}));
  req.flash('info', 'İlan silindi.');
  res.redirect('/pro/ilanlar');
});

// Reklam / paket seçimi
router.get('/ilan/:id/reklam', (req, res) => {
  const l = own(req); if (!l) return res.redirect('/pro/ilanlar');
  const packages = db.prepare('SELECT * FROM packages WHERE is_active=1 ORDER BY sort, price').all();
  const st = db.prepare(`SELECT (expires_at > ${NOW}) live, (featured_until > ${NOW}) featured, (showcase_until > ${NOW}) showcase FROM listings WHERE id=?`).get(l.id);
  const orders = db.prepare('SELECT * FROM orders WHERE listing_id=? ORDER BY id DESC LIMIT 20').all(l.id);
  res.render('provider/ads', {
    title: 'Reklam ve yayın', l, packages, st, orders, freeLeft: freeLeft(req.provider),
    freeDays: Number(getSetting('free_listing_days', 30)), approved: req.provider.approved,
  });
});

router.post('/ilan/:id/ucretsiz', (req, res) => {
  const l = own(req); if (!l) return res.redirect('/pro/ilanlar');
  if (!req.provider.approved) { req.flash('error', 'Hesabınız onaylandıktan sonra ilan yayınlayabilirsiniz.'); return res.redirect(`/pro/ilan/${l.id}/reklam`); }
  if (freeLeft(req.provider) <= 0 || l.expires_at) { req.flash('error', 'Ücretsiz ilan hakkınız yok.'); return res.redirect(`/pro/ilan/${l.id}/reklam`); }
  const { applyPackage } = require('../payments');
  db.transaction(() => {
    db.prepare('UPDATE providers SET free_used=free_used+1 WHERE user_id=?').run(req.user.id);
    applyPackage(l.id, 'listing', Number(getSetting('free_listing_days', 30)));
  })();
  const nl = own(req);
  req.flash('success', nl.status === 'pending' ? 'İlanın onaya gönderildi, onaylanınca yayında olacak.' : 'İlanın yayında!');
  res.redirect(`/pro/ilan/${l.id}/reklam`);
});

module.exports = router;
