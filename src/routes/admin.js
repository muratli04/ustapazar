const express = require('express');
const { db, getSetting, setSetting, recalcProviderRating } = require('../db');
const { requireRole } = require('../middleware');
const { refundQuote } = require('../services');
const { slugify } = require('../util');
const pay = require('../payments');
const { NOW } = require('../db');
const router = express.Router();

router.use(requireRole('admin'));
router.use((req, res, next) => {
  res.locals.adminCounts = {
    pendingPros: db.prepare('SELECT COUNT(*) c FROM providers WHERE approved=0').get().c,
    pendingListings: db.prepare("SELECT COUNT(*) c FROM listings WHERE status='pending'").get().c,
    openReports: db.prepare("SELECT COUNT(*) c FROM reports WHERE status='open'").get().c,
    openTickets: db.prepare("SELECT COUNT(*) c FROM complaints WHERE status='open'").get().c,
  };
  next();
});

const back = (req, res, fallback) => res.redirect(req.get('referer') || fallback);

router.get('/', (req, res) => {
  const one = (sql, ...a) => db.prepare(sql).get(...a);
  const stats = {
    customers: one("SELECT COUNT(*) c FROM users WHERE role='customer'").c,
    providers: one("SELECT COUNT(*) c FROM users WHERE role='provider'").c,
    requests: one('SELECT COUNT(*) c FROM requests').c,
    open: one("SELECT COUNT(*) c FROM requests WHERE status='open'").c,
    hired: one("SELECT COUNT(*) c FROM requests WHERE status IN ('hired','completed')").c,
    quotes: one("SELECT COUNT(*) c FROM quotes WHERE status!='refunded'").c,
    revenue: -one("SELECT COALESCE(SUM(amount),0) s FROM transactions WHERE type='quote_fee'").s
      - one("SELECT COALESCE(SUM(amount),0) s FROM transactions WHERE type='refund'").s,
    revenue30: -one("SELECT COALESCE(SUM(amount),0) s FROM transactions WHERE type='quote_fee' AND created_at > datetime('now','localtime','-30 days')").s
      - one("SELECT COALESCE(SUM(amount),0) s FROM transactions WHERE type='refund' AND created_at > datetime('now','localtime','-30 days')").s,
    adRevenue: one("SELECT COALESCE(SUM(amount),0) s FROM orders WHERE status='paid' AND package_type!='topup'").s,
    adRevenue30: one("SELECT COALESCE(SUM(amount),0) s FROM orders WHERE status='paid' AND package_type!='topup' AND paid_at > datetime('now','localtime','-30 days')").s,
    cardTopups30: one("SELECT COALESCE(SUM(amount),0) s FROM orders WHERE status='paid' AND package_type='topup' AND paid_at > datetime('now','localtime','-30 days')").s,
    live: one(`SELECT COUNT(*) c FROM listings WHERE status='active' AND expires_at > ${NOW}`).c,
    leads30: one("SELECT COUNT(*) c FROM threads WHERE created_at > datetime('now','localtime','-30 days')").c,
    noQuote: one(`SELECT COUNT(*) c FROM requests r WHERE status='open' AND created_at < datetime('now','localtime','-1 day')
      AND NOT EXISTS (SELECT 1 FROM quotes q WHERE q.request_id=r.id)`).c,
  };
  const daily = db.prepare(`SELECT date(created_at) d, COUNT(*) c FROM requests
    WHERE created_at > datetime('now','localtime','-14 days') GROUP BY d ORDER BY d`).all();
  const topCats = db.prepare(`SELECT c.name, COUNT(r.id) c FROM categories c JOIN requests r ON r.category_id=c.id
    GROUP BY c.id ORDER BY c DESC LIMIT 8`).all();
  const latest = db.prepare(`SELECT r.*, c.name cat_name, ci.name city_name, u.name customer_name,
    (SELECT COUNT(*) FROM quotes q WHERE q.request_id=r.id AND q.status!='refunded') quote_count
    FROM requests r JOIN categories c ON c.id=r.category_id JOIN cities ci ON ci.id=r.city_id JOIN users u ON u.id=r.customer_id
    ORDER BY r.id DESC LIMIT 10`).all();
  res.render('admin/dashboard', { title: 'Yönetim paneli', stats, daily, topCats, latest });
});

// Kategoriler
router.get('/kategoriler', (req, res) => {
  const rows = db.prepare(`SELECT c.*, (SELECT COUNT(*) FROM requests r WHERE r.category_id=c.id) req_count,
    (SELECT COUNT(*) FROM provider_categories pc WHERE pc.category_id=c.id) pro_count
    FROM categories c ORDER BY group_name, name`).all();
  res.render('admin/categories', { title: 'Kategoriler', rows });
});

router.post('/kategoriler', (req, res) => {
  const name = String(req.body.name || '').trim();
  if (name.length < 2) { req.flash('error', 'Kategori adı girin.'); return res.redirect('/admin/kategoriler'); }
  const slug = slugify(name);
  if (db.prepare('SELECT 1 FROM categories WHERE slug=?').get(slug) || db.prepare('SELECT 1 FROM cities WHERE slug=?').get(slug)) {
    req.flash('error', 'Bu isimde bir kategori ya da şehir zaten var.'); return res.redirect('/admin/kategoriler');
  }
  db.prepare('INSERT INTO categories(name,slug,group_name,quote_fee,description) VALUES(?,?,?,?,?)')
    .run(name, slug, String(req.body.group_name || 'Diğer').trim(), Math.max(0, Number(req.body.quote_fee) || 0), String(req.body.description || '').trim());
  req.flash('success', 'Kategori eklendi.');
  res.redirect('/admin/kategoriler');
});

router.post('/kategoriler/:id', (req, res) => {
  db.prepare('UPDATE categories SET name=?, group_name=?, quote_fee=?, description=?, is_active=? WHERE id=?')
    .run(String(req.body.name).trim(), String(req.body.group_name).trim(), Math.max(0, Number(req.body.quote_fee) || 0),
      String(req.body.description || '').trim(), req.body.is_active ? 1 : 0, Number(req.params.id));
  req.flash('success', 'Kategori güncellendi.');
  res.redirect('/admin/kategoriler');
});

// Şehirler
router.get('/sehirler', (req, res) => {
  const cities = db.prepare('SELECT * FROM cities ORDER BY name').all();
  const dStmt = db.prepare('SELECT * FROM districts WHERE city_id=? ORDER BY name');
  cities.forEach((c) => { c.districts = dStmt.all(c.id); });
  res.render('admin/cities', { title: 'Şehir ve ilçeler', cities });
});

router.post('/sehirler', (req, res) => {
  const name = String(req.body.name || '').trim();
  const slug = slugify(name);
  if (!name || db.prepare('SELECT 1 FROM cities WHERE slug=?').get(slug) || db.prepare('SELECT 1 FROM categories WHERE slug=?').get(slug)) {
    req.flash('error', 'Geçersiz veya mevcut şehir.'); return res.redirect('/admin/sehirler');
  }
  const cid = db.prepare('INSERT INTO cities(name,slug) VALUES(?,?)').run(name, slug).lastInsertRowid;
  addDistricts(cid, req.body.districts);
  req.flash('success', 'Şehir eklendi.');
  res.redirect('/admin/sehirler');
});

function addDistricts(cid, text) {
  const ins = db.prepare('INSERT OR IGNORE INTO districts(city_id,name,slug) VALUES(?,?,?)');
  String(text || '').split(/[,\n]/).map((s) => s.trim()).filter(Boolean).forEach((d) => ins.run(cid, d, slugify(d)));
}

router.post('/sehirler/:id/ilce', (req, res) => {
  addDistricts(Number(req.params.id), req.body.districts);
  req.flash('success', 'İlçeler eklendi.');
  res.redirect('/admin/sehirler');
});

// Kullanıcılar
router.get('/kullanicilar', (req, res) => {
  const role = ['customer', 'provider', 'admin'].includes(req.query.rol) ? req.query.rol : null;
  const q = String(req.query.q || '').trim();
  const pending = req.query.bekleyen === '1';
  let sql = `SELECT u.*, p.business_name, p.balance, p.approved, p.rating_avg, p.rating_count, p.jobs_done
    FROM users u LEFT JOIN providers p ON p.user_id=u.id WHERE 1=1`;
  const args = [];
  if (role) { sql += ' AND u.role=?'; args.push(role); }
  if (pending) sql += ' AND p.approved=0';
  if (q) { sql += ' AND (u.name LIKE ? OR u.email LIKE ? OR u.phone LIKE ? OR p.business_name LIKE ?)'; args.push(...Array(4).fill(`%${q}%`)); }
  sql += ' ORDER BY u.id DESC LIMIT 200';
  res.render('admin/users', { title: 'Kullanıcılar', rows: db.prepare(sql).all(...args), role, q, pending });
});

router.get('/kullanicilar/:id', (req, res) => {
  const u = db.prepare('SELECT u.*, p.* FROM users u LEFT JOIN providers p ON p.user_id=u.id WHERE u.id=?').get(Number(req.params.id));
  if (!u) return res.redirect('/admin/kullanicilar');
  u.id = Number(req.params.id);
  const data = { title: u.name, u };
  if (u.role === 'provider') {
    data.cats = db.prepare('SELECT c.name FROM provider_categories pc JOIN categories c ON c.id=pc.category_id WHERE provider_id=?').all(u.id);
    data.cities = db.prepare('SELECT c.name FROM provider_cities pc JOIN cities c ON c.id=pc.city_id WHERE provider_id=?').all(u.id);
    data.txs = db.prepare('SELECT * FROM transactions WHERE provider_id=? ORDER BY id DESC LIMIT 50').all(u.id);
    data.quotes = db.prepare(`SELECT q.*, c.name cat_name FROM quotes q JOIN requests r ON r.id=q.request_id
      JOIN categories c ON c.id=r.category_id WHERE provider_id=? ORDER BY q.id DESC LIMIT 50`).all(u.id);
  } else if (u.role === 'customer') {
    data.requests = db.prepare(`SELECT r.*, c.name cat_name FROM requests r JOIN categories c ON c.id=r.category_id
      WHERE customer_id=? ORDER BY r.id DESC`).all(u.id);
  }
  res.render('admin/user', data);
});

router.post('/kullanicilar/:id/aktif', (req, res) => {
  const id = Number(req.params.id);
  if (id === req.user.id) { req.flash('error', 'Kendi hesabınızı askıya alamazsınız.'); return back(req, res, '/admin/kullanicilar'); }
  db.prepare('UPDATE users SET is_active=1-is_active WHERE id=?').run(id);
  req.flash('success', 'Kullanıcı durumu değiştirildi.');
  back(req, res, '/admin/kullanicilar');
});

router.post('/kullanicilar/:id/onay', (req, res) => {
  db.prepare('UPDATE providers SET approved=1-approved WHERE user_id=?').run(Number(req.params.id));
  req.flash('success', 'Onay durumu değiştirildi.');
  back(req, res, '/admin/kullanicilar');
});

router.post('/kullanicilar/:id/bakiye', (req, res) => {
  const id = Number(req.params.id);
  const amount = Math.round(Number(req.body.amount) || 0);
  if (!amount || !db.prepare('SELECT 1 FROM providers WHERE user_id=?').get(id)) {
    req.flash('error', 'Geçersiz tutar.'); return back(req, res, '/admin/kullanicilar');
  }
  db.transaction(() => {
    db.prepare('UPDATE providers SET balance=balance+? WHERE user_id=?').run(amount, id);
    db.prepare('INSERT INTO transactions(provider_id,amount,type,note) VALUES(?,?,?,?)')
      .run(id, amount, amount > 0 ? 'topup' : 'adjust', String(req.body.note || 'Yönetici işlemi').slice(0, 200));
  })();
  req.flash('success', `${amount} TL bakiye işlemi yapıldı.`);
  back(req, res, '/admin/kullanicilar/' + id);
});

// Talepler
router.get('/talepler', (req, res) => {
  const status = ['open', 'hired', 'completed', 'cancelled'].includes(req.query.durum) ? req.query.durum : null;
  const rows = db.prepare(`SELECT r.*, c.name cat_name, ci.name city_name, u.name customer_name,
    (SELECT COUNT(*) FROM quotes q WHERE q.request_id=r.id AND q.status!='refunded') quote_count
    FROM requests r JOIN categories c ON c.id=r.category_id JOIN cities ci ON ci.id=r.city_id JOIN users u ON u.id=r.customer_id
    ${status ? 'WHERE r.status=?' : ''} ORDER BY r.id DESC LIMIT 300`).all(...(status ? [status] : []));
  res.render('admin/requests', { title: 'Talepler', rows, status });
});

router.get('/talepler/:id', (req, res) => {
  const r = db.prepare(`SELECT r.*, c.name cat_name, ci.name city_name, d.name district_name, u.name customer_name, u.phone customer_phone, u.email customer_email
    FROM requests r JOIN categories c ON c.id=r.category_id JOIN cities ci ON ci.id=r.city_id
    LEFT JOIN districts d ON d.id=r.district_id JOIN users u ON u.id=r.customer_id WHERE r.id=?`).get(Number(req.params.id));
  if (!r) return res.redirect('/admin/talepler');
  const quotes = db.prepare(`SELECT q.*, p.business_name FROM quotes q JOIN providers p ON p.user_id=q.provider_id WHERE request_id=? ORDER BY q.id`).all(r.id);
  const msgStmt = db.prepare('SELECT m.*, u.name sender_name FROM messages m JOIN users u ON u.id=m.sender_id WHERE quote_id=? ORDER BY m.id');
  quotes.forEach((q) => { q.messages = msgStmt.all(q.id); });
  res.render('admin/request', { title: `Talep #${r.id}`, r, quotes });
});

router.post('/talepler/:id/iptal', (req, res) => {
  const id = Number(req.params.id);
  db.prepare("UPDATE requests SET status='cancelled' WHERE id=?").run(id);
  if (req.body.refund_all) {
    db.prepare("SELECT id FROM quotes WHERE request_id=? AND status IN ('sent','rejected')").all(id)
      .forEach((q) => refundQuote(q.id, `Talep #${id} yönetici tarafından iptal edildi - iade`));
  }
  req.flash('success', 'Talep iptal edildi.');
  res.redirect('/admin/talepler/' + id);
});

router.post('/teklif/:id/iade', (req, res) => {
  const ok = refundQuote(Number(req.params.id), String(req.body.note || 'Yönetici iadesi').slice(0, 200));
  req.flash(ok ? 'success' : 'error', ok ? 'Teklif ücreti iade edildi.' : 'Bu teklif iade edilemez.');
  back(req, res, '/admin/islemler');
});

// İlanlar ve moderasyon
router.get('/ilanlar', (req, res) => {
  const status = ['draft', 'pending', 'active', 'paused', 'rejected'].includes(req.query.durum) ? req.query.durum : null;
  const q = String(req.query.q || '').trim();
  const where = []; const args = [];
  if (status) { where.push('l.status=?'); args.push(status); }
  if (q) { where.push('(l.title LIKE ? OR p.business_name LIKE ?)'); args.push(`%${q}%`, `%${q}%`); }
  const rows = db.prepare(`SELECT l.*, p.business_name, c.name cat_name, ci.name city_name,
      (l.expires_at > ${NOW}) live, (l.featured_until > ${NOW}) featured, (l.showcase_until > ${NOW}) showcase
    FROM listings l JOIN providers p ON p.user_id=l.provider_id JOIN categories c ON c.id=l.category_id JOIN cities ci ON ci.id=l.city_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY l.status='pending' DESC, l.id DESC LIMIT 300`).all(...args);
  res.render('admin/listings', { title: 'İlanlar', rows, status, q });
});

router.post('/ilanlar/:id/onayla', (req, res) => {
  db.prepare("UPDATE listings SET status='active', reject_reason=NULL WHERE id=? AND status IN ('pending','rejected')").run(Number(req.params.id));
  req.flash('success', 'İlan onaylandı.');
  back(req, res, '/admin/ilanlar?durum=pending');
});

router.post('/ilanlar/:id/reddet', (req, res) => {
  db.prepare("UPDATE listings SET status='rejected', reject_reason=? WHERE id=?").run(String(req.body.reason || 'Kurallara aykırı içerik').slice(0, 300), Number(req.params.id));
  req.flash('info', 'İlan reddedildi.');
  back(req, res, '/admin/ilanlar?durum=pending');
});

// Ücretsiz süre / reklam tanımla (kampanya, telafi vb.)
router.post('/ilanlar/:id/hediye', (req, res) => {
  const type = ['listing', 'featured', 'showcase', 'bump'].includes(req.body.type) ? req.body.type : 'listing';
  const days = Math.max(0, Math.min(365, Number(req.body.days) || 0));
  pay.applyPackage(Number(req.params.id), type, days);
  if (type === 'listing') db.prepare("UPDATE listings SET status='active' WHERE id=? AND status='pending'").run(Number(req.params.id));
  req.flash('success', 'Tanımlandı.');
  back(req, res, '/admin/ilanlar');
});

// Paketler
router.get('/paketler', (req, res) => {
  const rows = db.prepare(`SELECT pk.*, (SELECT COUNT(*) FROM orders o WHERE o.package_id=pk.id AND o.status='paid') sold,
    (SELECT COALESCE(SUM(amount),0) FROM orders o WHERE o.package_id=pk.id AND o.status='paid') revenue FROM packages pk ORDER BY sort, id`).all();
  res.render('admin/packages', { title: 'Reklam paketleri', rows });
});

function pkgFromBody(b) {
  return [
    ['listing', 'featured', 'showcase', 'bump'].includes(b.type) ? b.type : 'listing',
    String(b.name || '').trim().slice(0, 80) || 'Paket', String(b.description || '').trim().slice(0, 300),
    Math.max(0, Number(b.days) || 0), Math.max(1, Math.round(Number(b.price) || 0)), Number(b.sort) || 0,
  ];
}
router.post('/paketler', (req, res) => {
  db.prepare('INSERT INTO packages(type,name,description,days,price,sort) VALUES(?,?,?,?,?,?)').run(...pkgFromBody(req.body));
  req.flash('success', 'Paket eklendi.');
  res.redirect('/admin/paketler');
});
router.post('/paketler/:id', (req, res) => {
  db.prepare('UPDATE packages SET type=?, name=?, description=?, days=?, price=?, sort=?, is_active=? WHERE id=?')
    .run(...pkgFromBody(req.body), req.body.is_active ? 1 : 0, Number(req.params.id));
  req.flash('success', 'Paket güncellendi.');
  res.redirect('/admin/paketler');
});

// Siparişler
router.get('/siparisler', (req, res) => {
  const status = ['pending', 'paid', 'failed', 'refunded', 'cancelled'].includes(req.query.durum) ? req.query.durum : null;
  const rows = db.prepare(`SELECT o.*, p.business_name, l.title FROM orders o JOIN providers p ON p.user_id=o.provider_id
    LEFT JOIN listings l ON l.id=o.listing_id ${status ? 'WHERE o.status=?' : ''} ORDER BY o.id DESC LIMIT 500`).all(...(status ? [status] : []));
  res.render('admin/orders', { title: 'Siparişler', rows, status });
});

// Not: iade işlemi ödeme sağlayıcının panelinden yapılır; burada yalnızca kayıt güncellenir
router.post('/siparisler/:id/iade', (req, res) => {
  db.prepare("UPDATE orders SET status='refunded' WHERE id=? AND status='paid'").run(Number(req.params.id));
  req.flash('info', 'Sipariş iade edildi olarak işaretlendi. Para iadesini ödeme sağlayıcının panelinden yapmayı unutmayın.');
  back(req, res, '/admin/siparisler');
});
router.post('/siparisler/:id/onayla', (req, res) => {
  // Bildirim gelmeyen ama sağlayıcı panelinde ödendiği görülen siparişi elle onaylama
  pay.fulfillOrder(Number(req.params.id), 'MANUEL-' + req.user.id);
  req.flash('success', 'Sipariş ödendi olarak işaretlendi ve paket uygulandı.');
  back(req, res, '/admin/siparisler');
});

// Yorumlar
router.get('/yorumlar', (req, res) => {
  const rows = db.prepare(`SELECT rv.*, u.name customer_name, p.business_name FROM reviews rv
    JOIN users u ON u.id=rv.customer_id JOIN providers p ON p.user_id=rv.provider_id ORDER BY rv.id DESC LIMIT 300`).all();
  res.render('admin/reviews', { title: 'Yorumlar', rows });
});

router.post('/yorumlar/:id/gorunurluk', (req, res) => {
  const rv = db.prepare('SELECT * FROM reviews WHERE id=?').get(Number(req.params.id));
  if (rv) {
    db.prepare('UPDATE reviews SET is_visible=1-is_visible WHERE id=?').run(rv.id);
    recalcProviderRating(rv.provider_id);
  }
  res.redirect('/admin/yorumlar');
});

// Finans
router.get('/islemler', (req, res) => {
  const rows = db.prepare(`SELECT t.*, p.business_name, q.status quote_status FROM transactions t
    JOIN providers p ON p.user_id=t.provider_id LEFT JOIN quotes q ON q.id=t.quote_id ORDER BY t.id DESC LIMIT 300`).all();
  res.render('admin/transactions', { title: 'Bakiye hareketleri', rows });
});

// Destek
router.get('/destek', (req, res) => {
  const rows = db.prepare(`SELECT c.*, u.name user_name, u.email, u.role FROM complaints c JOIN users u ON u.id=c.user_id
    ORDER BY c.status='open' DESC, c.id DESC LIMIT 200`).all();
  res.render('admin/support', { title: 'Destek talepleri', rows });
});

router.post('/destek/:id', (req, res) => {
  db.prepare("UPDATE complaints SET status=?, admin_note=? WHERE id=?")
    .run(req.body.resolve ? 'resolved' : 'open', String(req.body.admin_note || '').slice(0, 2000), Number(req.params.id));
  req.flash('success', 'Kaydedildi.');
  res.redirect('/admin/destek');
});

router.get('/sikayetler', (req, res) => {
  const rows = db.prepare(`SELECT r.*, l.title, l.status listing_status, u.name user_name FROM reports r JOIN listings l ON l.id=r.listing_id
    LEFT JOIN users u ON u.id=r.user_id ORDER BY r.status='open' DESC, r.id DESC LIMIT 300`).all();
  res.render('admin/reports', { title: 'Şikayetler', rows });
});
router.post('/sikayetler/:id/coz', (req, res) => {
  db.prepare("UPDATE reports SET status='resolved' WHERE id=?").run(Number(req.params.id));
  res.redirect('/admin/sikayetler');
});

// Ayarlar
const SETTINGS = [
  ['site_name', 'Site adı', 'UstaPazar', 'text'],
  ['site_phone', 'Destek telefonu', '0850 000 00 00', 'text'],
  ['site_email', 'Destek e-postası', 'destek@ustapazar.com', 'text'],
  ['payment_gateway', 'Ödeme sağlayıcı', 'demo', 'text'],
  ['max_quotes', 'Talep başına en fazla teklif', '5', 'number'],
  ['signup_bonus', 'Yeni ustaya hoş geldin teklif bakiyesi (TL)', '200', 'number'],
  ['refund_unviewed_hours', 'Müşteri görmezse teklif ücreti iade süresi (saat, 0 = kapalı)', '72', 'number'],
  ['auto_approve_providers', 'Ustaları otomatik onayla (1/0)', '0', 'number'],
  ['listing_moderation', 'İlanlar yayından önce onaylansın (1/0)', '1', 'number'],
  ['free_listings', 'Usta başına ücretsiz ilan hakkı', '1', 'number'],
  ['free_listing_days', 'Ücretsiz ilan süresi (gün)', '30', 'number'],
  ['guarantee_limit', 'Garanti üst limiti (TL)', '10000', 'number'],
  ['company_name', 'Firma ünvanı (makbuz ve sözleşmelerde)', 'UstaPazar Teknoloji A.Ş.', 'text'],
  ['company_address', 'Firma adresi', '', 'text'],
  ['company_tax', 'Vergi dairesi / no', '', 'text'],
  ['vat_rate', 'KDV oranı (%) - fiyatlar KDV dahil', '20', 'number'],
];

router.get('/ayarlar', (req, res) => {
  res.render('admin/settings', { title: 'Ayarlar', fields: SETTINGS.map(([k, label, def, type]) => ({ k, label, type, value: getSetting(k, def) })), gateways: pay.gatewayStatus() });
});

router.post('/ayarlar', (req, res) => {
  const gw = pay.gatewayStatus()[req.body.payment_gateway];
  if (req.body.payment_gateway && (!gw || !gw.configured)) {
    req.flash('error', 'Seçilen ödeme sağlayıcının API anahtarları .env dosyasında tanımlı değil.');
    return res.redirect('/admin/ayarlar');
  }
  for (const [k] of SETTINGS) if (k in req.body) setSetting(k, String(req.body[k]).trim());
  req.flash('success', 'Ayarlar kaydedildi.');
  res.redirect('/admin/ayarlar');
});

module.exports = router;
