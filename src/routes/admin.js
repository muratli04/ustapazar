const express = require('express');
const { db, getSetting, setSetting, recalcProviderRating } = require('../db');
const { requireRole, safeBack } = require('../middleware');
const { refundQuote } = require('../services');
const { slugify } = require('../util');
const pay = require('../payments');
const { NOW } = require('../db');
const sec = require('../security');
const delivery = require('../delivery');
const B = require('../booking');
const csv = require('../csv');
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

const back = (req, res, fallback) => res.redirect(safeBack(req, fallback));

router.get('/', (req, res) => {
  const one = (sql, ...a) => db.prepare(sql).get(...a);
  const stats = {
    customers: one("SELECT COUNT(*) c FROM users WHERE role='customer'").c,
    providers: one("SELECT COUNT(*) c FROM users WHERE role='provider'").c,
    requests: one('SELECT COUNT(*) c FROM requests').c,
    open: one("SELECT COUNT(*) c FROM requests WHERE status='open'").c,
    hired: one("SELECT COUNT(*) c FROM requests WHERE status IN ('hired','completed')").c,
    quotes: one("SELECT COUNT(*) c FROM quotes WHERE status!='refunded'").c,
    revenue: 0 - one("SELECT COALESCE(SUM(amount),0) s FROM transactions WHERE type='quote_fee'").s
      - one("SELECT COALESCE(SUM(amount),0) s FROM transactions WHERE type='refund'").s,
    revenue30: 0 - one("SELECT COALESCE(SUM(amount),0) s FROM transactions WHERE type='quote_fee' AND created_at > datetime('now','localtime','-30 days')").s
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
  res.render('admin/dashboard', { title: 'Yönetim paneli', stats, daily, topCats, latest, launchMissing: require('../readiness').missing().length });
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
  if (name.length < 2 || name.length > 60) { req.flash('error', 'Kategori adı 2-60 karakter olmalı.'); return res.redirect('/admin/kategoriler'); }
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
  const nm = String(req.body.name || '').trim();
  if (nm.length < 2 || nm.length > 60) { req.flash('error', 'Kategori adı 2-60 karakter olmalı.'); return res.redirect('/admin/kategoriler'); }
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
function usersQuery(req, limit) {
  const role = ['customer', 'provider', 'admin'].includes(req.query.rol) ? req.query.rol : null;
  const q = String(req.query.q || '').trim();
  const pending = req.query.bekleyen === '1';
  let sql = `SELECT u.*, p.business_name, p.balance, p.approved, p.rating_avg, p.rating_count, p.jobs_done
    FROM users u LEFT JOIN providers p ON p.user_id=u.id WHERE 1=1`;
  const args = [];
  if (role) { sql += ' AND u.role=?'; args.push(role); }
  if (pending) sql += ' AND p.approved=0';
  if (q) { sql += ' AND (u.name LIKE ? OR u.email LIKE ? OR u.phone LIKE ? OR p.business_name LIKE ?)'; args.push(...Array(4).fill(`%${q}%`)); }
  sql += ` ORDER BY u.id DESC LIMIT ${limit}`;
  return { rows: db.prepare(sql).all(...args), role, q, pending };
}
router.get('/kullanicilar', (req, res) => {
  const { rows, role, q, pending } = usersQuery(req, 200);
  res.render('admin/users', { title: 'Kullanıcılar', rows, role, q, pending });
});
router.get('/kullanicilar.csv', (req, res) => {
  const { rows } = usersQuery(req, 50000);
  sec.audit(req, 'admin_csv', `kullanıcılar ${rows.length} satır`);
  csv.send(res, 'kullanicilar.csv', ['ID', 'Ad', 'E-posta', 'Telefon', 'Rol', 'İşletme', 'Onaylı', 'Aktif', 'Bakiye (TL)', 'Kayıt tarihi'],
    rows.map((u) => [u.id, u.name, u.email, u.phone, { customer: 'Müşteri', provider: 'Hizmet veren', admin: 'Yönetici' }[u.role], u.business_name, u.role === 'provider' ? (u.approved ? 'Evet' : 'Hayır') : '', u.is_active ? 'Evet' : 'Hayır', u.role === 'provider' ? u.balance : '', u.created_at]));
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
  data.sec = db.prepare('SELECT email_verified, twofa, last_login_at, last_login_ip, failed_logins, locked_until, muted_until, password_changed_at FROM users WHERE id=?').get(u.id);
  data.consents = db.prepare('SELECT doc, version, ip, created_at FROM consents WHERE user_id=? ORDER BY id').all(u.id);
  data.audit = db.prepare('SELECT action, detail, ip, created_at FROM audit_log WHERE user_id=? ORDER BY id DESC LIMIT 15').all(u.id);
  res.render('admin/user', data);
});

router.post('/kullanicilar/:id/aktif', (req, res) => {
  const id = Number(req.params.id);
  if (id === req.user.id) { req.flash('error', 'Kendi hesabınızı askıya alamazsınız.'); return back(req, res, '/admin/kullanicilar'); }
  db.prepare('UPDATE users SET is_active=1-is_active WHERE id=?').run(id);
  sec.audit(req, 'admin_hesap_durumu', `kullanıcı #${id} aktif=${db.prepare('SELECT is_active FROM users WHERE id=?').get(id).is_active}`);
  if (!db.prepare('SELECT is_active FROM users WHERE id=?').get(id).is_active) sec.destroyUserSessions(id);
  req.flash('success', 'Kullanıcı durumu değiştirildi.');
  back(req, res, '/admin/kullanicilar');
});

// Hesap güvenliği: kilidi aç, e-postayı elle doğrula, tüm oturumları kapat
router.post('/kullanicilar/:id/guvenlik', (req, res) => {
  const id = Number(req.params.id);
  const act = String(req.body.islem || '');
  if (!db.prepare('SELECT 1 FROM users WHERE id=?').get(id)) return back(req, res, '/admin/kullanicilar');
  if (act === 'kilit') db.prepare('UPDATE users SET failed_logins=0, locked_until=NULL, muted_until=NULL WHERE id=?').run(id);
  else if (act === 'dogrula') db.prepare('UPDATE users SET email_verified=1 WHERE id=?').run(id);
  else if (act === 'oturum') sec.destroyUserSessions(id);
  else { req.flash('error', 'Geçersiz işlem.'); return back(req, res, '/admin/kullanicilar/' + id); }
  sec.audit(req, 'admin_guvenlik_' + act, `kullanıcı #${id}`);
  req.flash('success', 'İşlem yapıldı.');
  back(req, res, '/admin/kullanicilar/' + id);
});

router.post('/kullanicilar/:id/onay', (req, res) => {
  db.prepare('UPDATE providers SET approved=1-approved WHERE user_id=?').run(Number(req.params.id));
  sec.audit(req, 'admin_usta_onay', `usta #${req.params.id}`);
  req.flash('success', 'Onay durumu değiştirildi.');
  back(req, res, '/admin/kullanicilar');
});

router.post('/kullanicilar/:id/bakiye', (req, res) => {
  const id = Number(req.params.id);
  const amount = Math.round(Number(req.body.amount) || 0);
  if (!amount || !Number.isFinite(amount) || Math.abs(amount) > 1e7 || !db.prepare('SELECT 1 FROM providers WHERE user_id=?').get(id)) {
    req.flash('error', 'Geçersiz tutar.'); return back(req, res, '/admin/kullanicilar');
  }
  db.transaction(() => {
    db.prepare('UPDATE providers SET balance=balance+? WHERE user_id=?').run(amount, id);
    db.prepare('INSERT INTO transactions(provider_id,amount,type,note) VALUES(?,?,?,?)')
      .run(id, amount, amount > 0 ? 'topup' : 'adjust', String(req.body.note || 'Yönetici işlemi').slice(0, 200));
  })();
  sec.audit(req, 'admin_bakiye', `usta #${id}: ${amount} TL (${String(req.body.note || '').slice(0, 80)})`);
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

const PKG_TYPES = ['listing', 'featured', 'showcase', 'bump', 'bundle'];
function pkgFromBody(b) {
  const type = PKG_TYPES.includes(b.type) ? b.type : 'listing';
  let includes = null;
  if (type === 'bundle') {
    const inc = {};
    for (const k of ['listing', 'featured', 'showcase', 'bump']) { const n = Math.max(0, Math.round(Number(b['inc_' + k]) || 0)); if (n) inc[k] = n; }
    includes = Object.keys(inc).length ? JSON.stringify(inc) : null;
  }
  const old = Math.round(Number(b.old_price) || 0);
  return [
    type, String(b.name || '').trim().slice(0, 80) || 'Paket', String(b.description || '').trim().slice(0, 300),
    Math.max(0, Number(b.days) || 0), Math.max(1, Math.round(Number(b.price) || 0)), Number(b.sort) || 0,
    String(b.badge || '').trim().slice(0, 30) || null, old > 0 ? old : null, includes,
  ];
}
router.post('/paketler', (req, res) => {
  const v = pkgFromBody(req.body);
  if (v[0] === 'bundle' && !v[8]) { req.flash('error', 'Kombo paket için en az bir içerik (gün/adet) girin.'); return res.redirect('/admin/paketler'); }
  db.prepare('INSERT INTO packages(type,name,description,days,price,sort,badge,old_price,includes) VALUES(?,?,?,?,?,?,?,?,?)').run(...v);
  sec.audit(req, 'admin_paket_ekle', v[1] + ' ' + v[4] + ' TL');
  req.flash('success', 'Paket eklendi.');
  res.redirect('/admin/paketler');
});
router.post('/paketler/:id', (req, res) => {
  const v = pkgFromBody(req.body);
  if (v[0] === 'bundle' && !v[8]) { req.flash('error', 'Kombo paket için en az bir içerik (gün/adet) girin.'); return res.redirect('/admin/paketler'); }
  db.prepare('UPDATE packages SET type=?, name=?, description=?, days=?, price=?, sort=?, badge=?, old_price=?, includes=?, is_active=? WHERE id=?')
    .run(...v, req.body.is_active ? 1 : 0, Number(req.params.id));
  sec.audit(req, 'admin_paket_guncelle', `#${req.params.id} ${v[1]} ${v[4]} TL`);
  req.flash('success', 'Paket güncellendi.');
  res.redirect('/admin/paketler');
});

// Siparişler
function ordersQuery(req, limit) {
  const status = ['pending', 'paid', 'failed', 'refunded', 'cancelled'].includes(req.query.durum) ? req.query.durum : null;
  const rows = db.prepare(`SELECT o.*, p.business_name, l.title FROM orders o JOIN providers p ON p.user_id=o.provider_id
    LEFT JOIN listings l ON l.id=o.listing_id ${status ? 'WHERE o.status=?' : ''} ORDER BY o.id DESC LIMIT ${limit}`).all(...(status ? [status] : []));
  return { rows, status };
}
router.get('/siparisler', (req, res) => {
  const { rows, status } = ordersQuery(req, 500);
  res.render('admin/orders', { title: 'Siparişler', rows, status });
});
router.get('/siparisler.csv', (req, res) => {
  const { rows } = ordersQuery(req, 50000);
  sec.audit(req, 'admin_csv', `siparişler ${rows.length} satır`);
  csv.send(res, 'siparisler.csv', ['Kod', 'İşletme', 'İlan', 'Paket', 'Tür', 'Tutar (TL)', 'Sağlayıcı', 'Referans', 'Durum', 'Ödeme tarihi', 'Oluşturulma'],
    rows.map((o) => [o.code, o.business_name, o.title, o.package_name, o.package_type, o.amount, o.gateway, o.gateway_ref, o.status, o.paid_at, o.created_at]));
});

// Not: iade işlemi ödeme sağlayıcının panelinden yapılır; burada yalnızca kayıt güncellenir
router.post('/siparisler/:id/iade', (req, res) => {
  const r = pay.refundOrder(Number(req.params.id));
  if (!r) req.flash('error', 'Yalnızca ödenmiş bir sipariş iade edilebilir.');
  else {
    sec.audit(req, 'admin_iade', r.order.code);
    req.flash('info', 'Sipariş iade edildi olarak işaretlendi ve verilen bakiye / süre geri alındı. Para iadesini ödeme sağlayıcının panelinden yapmayı unutmayın.');
    if (r.balance !== null && r.balance < 0) req.flash('error', `Dikkat: usta yüklenen bakiyeyi kullanmış; bakiyesi şu an ${r.balance} TL.`);
  }
  back(req, res, '/admin/siparisler');
});
router.post('/siparisler/:id/onayla', (req, res) => {
  // Bildirim gelmeyen ama sağlayıcı panelinde ödendiği görülen siparişi elle onaylama
  pay.fulfillOrder(Number(req.params.id), 'MANUEL-' + req.user.id);
  req.flash('success', 'Sipariş ödendi olarak işaretlendi ve paket uygulandı.');
  back(req, res, '/admin/siparisler');
});

// ---- Randevular ----
const APPT_STATUS = ['pending', 'confirmed', 'cancelled', 'completed', 'no_show'];
const likeEsc = (s) => '%' + String(s).replace(/[\\%_]/g, (c) => '\\' + c) + '%';
function apptFilter(req) {
  const w = ['1=1'], a = [];
  const f = { isletme: Number(req.query.isletme) || 0, durum: APPT_STATUS.includes(req.query.durum) ? req.query.durum : '', from: B.isDate(req.query.bas) ? req.query.bas : '', to: B.isDate(req.query.bit) ? req.query.bit : '', q: String(req.query.q || '').trim().slice(0, 80) };
  if (f.isletme) { w.push('a.provider_id=?'); a.push(f.isletme); }
  if (f.durum) { w.push('a.status=?'); a.push(f.durum); }
  if (f.from) { w.push('substr(a.start_at,1,10)>=?'); a.push(f.from); }
  if (f.to) { w.push('substr(a.start_at,1,10)<=?'); a.push(f.to); }
  if (f.q) { w.push("(a.customer_name LIKE ? ESCAPE '\\' OR a.customer_phone LIKE ? ESCAPE '\\' OR a.customer_email LIKE ? ESCAPE '\\' OR a.code LIKE ? ESCAPE '\\' OR p.business_name LIKE ? ESCAPE '\\')"); a.push(...Array(5).fill(likeEsc(f.q))); }
  return { f, where: w.join(' AND '), args: a };
}
const APPT_FROM = 'FROM appointments a JOIN providers p ON p.user_id=a.provider_id JOIN booking_staff st ON st.id=a.staff_id';
router.get('/randevular', (req, res) => {
  const { f, where, args } = apptFilter(req);
  const total = db.prepare(`SELECT COUNT(*) c ${APPT_FROM} WHERE ${where}`).get(...args).c;
  const per = 50, pages = Math.max(1, Math.ceil(total / per)), page = Math.min(pages, Math.max(1, Number(req.query.s) || 1));
  const rows = db.prepare(`SELECT a.*, p.business_name, st.name staff_name ${APPT_FROM} WHERE ${where} ORDER BY a.start_at DESC, a.id DESC LIMIT ${per} OFFSET ${(page - 1) * per}`).all(...args);
  const ym = B.today().slice(0, 7);
  const biz = db.prepare(`SELECT s.provider_id, s.slug, s.enabled, s.admin_suspended, s.suspend_reason, p.business_name, COUNT(a.id) total,
      COALESCE(SUM(a.status='no_show'),0) no_show, COALESCE(SUM(a.status IN ('completed','no_show')),0) closed,
      COALESCE(SUM(a.status!='cancelled' AND substr(a.start_at,1,7)=?),0) month_n
    FROM booking_settings s JOIN providers p ON p.user_id=s.provider_id LEFT JOIN appointments a ON a.provider_id=s.provider_id
    GROUP BY s.provider_id ORDER BY total DESC, p.business_name LIMIT 100`).all(ym).map((b) => ({ ...b, plan: B.currentPlan(b.provider_id), rate: b.closed ? Math.round(b.no_show * 100 / b.closed) : null }));
  const qs = new URLSearchParams(Object.entries({ isletme: f.isletme || '', durum: f.durum, bas: f.from, bit: f.to, q: f.q }).filter(([, v]) => v)).toString();
  res.render('admin/appointments', { title: 'Randevular', rows, f, biz, total, page, pages, qs, statusLabel: B.STATUS_LABEL, plans: B.plans(false) });
});
router.get('/randevular.csv', (req, res) => {
  const { where, args } = apptFilter(req);
  const rows = db.prepare(`SELECT a.*, p.business_name, st.name staff_name ${APPT_FROM} WHERE ${where} ORDER BY a.start_at DESC, a.id DESC LIMIT 50000`).all(...args);
  sec.audit(req, 'admin_csv', `randevular ${rows.length} satır`);
  csv.send(res, 'randevular.csv', ['Kod', 'İşletme', 'Çalışan', 'Hizmet', 'Başlangıç', 'Bitiş', 'Durum', 'İptal eden', 'Müşteri', 'Telefon', 'E-posta', 'Fiyat (TL)', 'Oluşturulma'],
    rows.map((a) => [a.code, a.business_name, a.staff_name, a.service_name, a.start_at, a.end_at, B.STATUS_LABEL[a.status] || a.status, a.cancelled_by, a.customer_name, a.customer_phone, a.customer_email, a.price, a.created_at]));
});
router.post('/randevular/isletme/:id/askiya', (req, res) => {
  const st = B.getSettings(Number(req.params.id));
  if (!st) { req.flash('error', 'İşletme bulunamadı.'); return res.redirect('/admin/randevular'); }
  if (req.body.islem === 'ac') {
    db.prepare('UPDATE booking_settings SET admin_suspended=0, suspend_reason=NULL WHERE provider_id=?').run(st.provider_id);
    sec.audit(req, 'admin_randevu_askiyi_kaldir', `işletme #${st.provider_id}`);
    req.flash('success', 'Askı kaldırıldı. İşletme sayfasını yeniden yayınlayabilir.');
  } else {
    const reason = String(req.body.reason || '').trim().slice(0, 200) || null;
    db.prepare('UPDATE booking_settings SET admin_suspended=1, enabled=0, suspend_reason=? WHERE provider_id=?').run(reason, st.provider_id);
    sec.audit(req, 'admin_randevu_askiya_al', `işletme #${st.provider_id}${reason ? ': ' + reason : ''}`);
    req.flash('success', 'İşletmenin randevu sayfası askıya alındı ve yayından kaldırıldı.');
  }
  res.redirect('/admin/randevular');
});
router.post('/randevular/isletme/:id/plan', (req, res) => {
  const st = B.getSettings(Number(req.params.id));
  const plan = db.prepare('SELECT * FROM booking_plans WHERE id=?').get(Number(req.body.plan_id));
  if (!st || !plan) { req.flash('error', 'İşletme veya plan bulunamadı.'); return res.redirect('/admin/randevular'); }
  if (plan.code === 'free') db.prepare('UPDATE booking_settings SET plan_id=NULL, plan_until=NULL WHERE provider_id=?').run(st.provider_id);
  else B.applyPlan(st.provider_id, plan.id, B.periodMonths(req.body.period));
  sec.audit(req, 'admin_randevu_plan_ata', `işletme #${st.provider_id} -> ${plan.name}`);
  req.flash('success', 'Plan tanımlandı.');
  res.redirect('/admin/randevular');
});

// ---- Randevu planları (fiyat ve limitler) ----
router.get('/randevu-planlari', (req, res) => {
  const rows = db.prepare(`SELECT bp.*, (SELECT COUNT(*) FROM booking_settings s WHERE s.plan_id=bp.id AND s.plan_until > datetime('now','localtime')) active_n FROM booking_plans bp ORDER BY sort, id`).all();
  res.render('admin/booking-plans', { title: 'Randevu planları', rows });
});
router.post('/randevu-planlari/:id', (req, res) => {
  const p = db.prepare('SELECT * FROM booking_plans WHERE id=?').get(Number(req.params.id));
  if (!p) { req.flash('error', 'Plan bulunamadı.'); return res.redirect('/admin/randevu-planlari'); }
  const num = (v, max) => Math.min(max, Math.max(0, Math.round(Number(v) || 0)));
  const lim = (v) => (String(v == null ? '' : v).trim() === '' ? null : Math.max(1, num(v, 100000)));
  const free = p.code === 'free';
  db.prepare('UPDATE booking_plans SET name=?, max_staff=?, max_appts=?, price_month=?, price_half=?, price_year=?, is_active=? WHERE id=?')
    .run(String(req.body.name || '').trim().slice(0, 40) || p.name, lim(req.body.max_staff), lim(req.body.max_appts), free ? 0 : num(req.body.price_month, 1000000), free ? 0 : num(req.body.price_half, 10000000), free ? 0 : num(req.body.price_year, 10000000), free || req.body.is_active ? 1 : 0, p.id);
  sec.audit(req, 'admin_randevu_plan_guncelle', `#${p.id} ${p.name}: ${req.body.price_month}/${req.body.price_year} TL, ${req.body.max_staff || '-'} çalışan, ${req.body.max_appts || '-'} randevu`);
  req.flash('success', 'Plan güncellendi.');
  res.redirect('/admin/randevu-planlari');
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
// Güvenlik günlüğü (giriş, kod, şifre, yönetici işlemleri)
router.get('/guvenlik', (req, res) => {
  const f = String(req.query.islem || '');
  const q = String(req.query.q || '').trim();
  const where = []; const args = [];
  if (f === 'giris') where.push("a.action IN ('giris','giris_hatali','giris_kilitli','giris_limit','hesap_kilitlendi','kod_hatali')");
  else if (f === 'admin') where.push("a.action LIKE 'admin_%'");
  else if (f === 'hesap') where.push("a.action IN ('kayit','sifre_degisti','sifre_sifirlandi','sifre_sifirlama_istegi','iki_adim','kod_istendi')");
  if (q) { where.push('(a.detail LIKE ? OR a.ip LIKE ? OR u.email LIKE ?)'); args.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  const rows = db.prepare(`SELECT a.*, u.email, u.name FROM audit_log a LEFT JOIN users u ON u.id=a.user_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY a.id DESC LIMIT 300`).all(...args);
  const stats = {
    failed24: db.prepare("SELECT COUNT(*) c FROM audit_log WHERE action='giris_hatali' AND created_at > datetime('now','localtime','-1 day')").get().c,
    locked24: db.prepare("SELECT COUNT(*) c FROM audit_log WHERE action='hesap_kilitlendi' AND created_at > datetime('now','localtime','-1 day')").get().c,
    logins24: db.prepare("SELECT COUNT(*) c FROM audit_log WHERE action='giris' AND created_at > datetime('now','localtime','-1 day')").get().c,
    unverified: db.prepare('SELECT COUNT(*) c FROM users WHERE email_verified=0').get().c,
    lockedNow: db.prepare("SELECT COUNT(*) c FROM users WHERE locked_until > datetime('now','localtime')").get().c,
  };
  res.render('admin/security', { title: 'Güvenlik günlüğü', rows, f, q, stats, mode: delivery.mode() });
});

// Mesaj filtresi: engellenen içerikler ve ayar
router.get('/filtre', (req, res) => {
  const rows = db.prepare(`SELECT f.*, u.name, u.email FROM filter_log f LEFT JOIN users u ON u.id=f.user_id ORDER BY f.id DESC LIMIT 200`).all();
  const top = db.prepare(`SELECT u.id, u.name, u.email, COUNT(*) n, MAX(f.created_at) last FROM filter_log f JOIN users u ON u.id=f.user_id
    WHERE f.created_at > datetime('now','localtime','-7 days') GROUP BY u.id ORDER BY n DESC LIMIT 8`).all();
  const byReason = {};
  db.prepare("SELECT reasons FROM filter_log WHERE created_at > datetime('now','localtime','-7 days')").all().forEach((r) => r.reasons.split(',').forEach((x) => { byReason[x] = (byReason[x] || 0) + 1; }));
  res.render('admin/filter', { title: 'Mesaj filtresi', rows, top, byReason, directContact: getSetting('filter_direct_contact', '0') === '1' });
});
router.post('/filtre/ayar', (req, res) => {
  setSetting('filter_direct_contact', req.body.direct_contact === '1' ? '1' : '0');
  sec.audit(req, 'admin_filtre_ayar', 'doğrudan mesajda iletişim bilgisi: ' + (req.body.direct_contact === '1' ? 'serbest' : 'engelli'));
  req.flash('success', 'Filtre ayarı kaydedildi.');
  res.redirect('/admin/filtre');
});

// İletişim formundan gelen mesajlar
router.get('/iletisim-mesajlari', (req, res) => {
  const rows = db.prepare('SELECT * FROM contact_messages ORDER BY id DESC LIMIT 200').all();
  res.render('admin/contact-messages', { title: 'İletişim mesajları', rows });
});
router.post('/iletisim-mesajlari/:id/sil', (req, res) => {
  db.prepare('DELETE FROM contact_messages WHERE id=?').run(Number(req.params.id));
  req.flash('success', 'Mesaj silindi.');
  res.redirect('/admin/iletisim-mesajlari');
});

const SETTINGS = [
  ['site_name', 'Site adı', 'yapacayik', 'text'],
  ['site_phone', 'Destek telefonu (boşsa gösterilmez)', '', 'text'],
  ['site_email', 'Destek e-postası (yayından önce zorunlu)', '', 'text'],
  ['payment_gateway', 'Ödeme sağlayıcı (pos / havale / iyzico / paytr / demo)', process.env.NODE_ENV === 'production' ? 'havale' : 'demo', 'text'],
  ['payments_enabled', 'Ödemeler açık (1/0). 0 = tanıtım dönemi: teklif ve iletişim ücretsiz, paket satışı kapalı', process.env.NODE_ENV === 'production' ? '0' : '1', 'number'],
  ['bank_name', 'Havale: banka adı', '', 'text'],
  ['bank_holder', 'Havale: hesap sahibi', '', 'text'],
  ['contact_unlock_fee', 'Doğrudan mesajda müşteri telefonunu açma ücreti (TL)', '30', 'number'],
  ['bank_iban', 'Havale: IBAN (dolu olunca havale yöntemi açılır)', '', 'text'],
  ['bank_note', 'Havale: ek açıklama (örn. açıklamaya sipariş kodunu yazın)', 'Açıklama kısmına sipariş kodunu yazın.', 'text'],
  ['max_quotes', 'Talep başına en fazla teklif', '5', 'number'],
  ['free_quotes', 'Yeni ustaya ücretsiz teklif hakkı (adet)', '2', 'number'],
  ['signup_bonus', 'Yeni ustaya hoş geldin teklif bakiyesi (TL)', '0', 'number'],
  ['refund_unviewed_hours', 'Müşteri görmezse teklif ücreti iade süresi (saat, 0 = kapalı)', '72', 'number'],
  ['auto_approve_providers', 'Ustaları otomatik onayla (1/0)', '0', 'number'],
  ['listing_moderation', 'İlanlar yayından önce onaylansın (1/0)', '1', 'number'],
  ['free_listings', 'Usta başına ücretsiz ilan hakkı', '1', 'number'],
  ['free_listing_days', 'Ücretsiz ilan süresi (gün)', '30', 'number'],
  ['guarantee_limit', 'Garanti üst limiti (TL). 0 = garanti programı kapalı; yazılan tutar sitede vaat olarak yayınlanır', '0', 'number'],
  ['company_name', 'Firma ünvanı (makbuz ve sözleşmelerde; yayından önce zorunlu)', '', 'text'],
  ['company_address', 'Firma adresi', '', 'text'],
  ['company_tax', 'Vergi dairesi / no', '', 'text'],
  ['company_mersis', 'Mersis / ticaret sicil no', '', 'text'],
  ['company_city', 'Firma şehri', 'Lefkoşa', 'text'],
  ['legal_updated', 'Yasal metinlerin son güncelleme tarihi (YYYY-AA-GG)', '2026-11-21', 'text'],
  ['vat_rate','KDV oranı (%) - fiyatlar KDV dahil', '20', 'number'],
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
  const changed = [];
  const bad = [];
  for (const [k, label, , type] of SETTINGS) {
    if (!(k in req.body)) continue;
    let v = String(req.body[k]).trim();
    if (type === 'number') {
      const n = Number(v.replace(',', '.'));
      if (v === '' || !Number.isFinite(n) || n < 0 || n > 10000000 || (k === 'vat_rate' && n > 100)) { bad.push(label.split(' (')[0]); continue; }
      v = String(n);
    } else v = v.slice(0, k === 'site_name' ? 60 : 300);
    if (v !== String(getSetting(k, ''))) { changed.push(k); setSetting(k, v); }
  }
  if (changed.length) sec.audit(req, 'admin_ayar', changed.join(', '));
  if (bad.length) req.flash('error', 'Geçersiz değer atlandı (sayı ve sınırlar içinde olmalı): ' + bad.join(', '));
  else req.flash('success', 'Ayarlar kaydedildi.');
  res.redirect('/admin/ayarlar');
});

module.exports = router;
