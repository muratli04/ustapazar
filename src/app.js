require('./env');
const path = require('path');
const express = require('express');
const session = require('express-session');
const SQLiteStore = require('./sessionStore');
const { db, getSetting, uploadDir } = require('./db');
const { seed } = require('./seed');
const util = require('./util');
const sec = require('./security');
const delivery = require('./delivery');
const bootstrap = require('./bootstrap');
const { loadUser, flash, csrf, safeBack } = require('./middleware');

const isProd = process.env.NODE_ENV === 'production';

// Canlıda güvensiz yapılandırma ile açılmayı reddet
const cfg = bootstrap.checkConfig();
if (cfg.problems.length) {
  console.error('\n[YAPILANDIRMA HATASI]\n - ' + cfg.problems.join('\n - ') + '\n');
  if (require.main === module) process.exit(1);
  throw new Error(cfg.problems[0]);
}
cfg.warns.forEach((w) => console.warn('[UYARI] ' + w));

seed();
bootstrap.ensureAdmin();
require('./demo-images').upgradeDemoPhotos(db);
require('./demo-services').seedDemoServices(require('./demo-photos').catThemeOf);
require('./backup').schedule();
const { sweepRefunds } = require('./services');
setInterval(() => { try { sweepRefunds(); } catch (e) { console.error(e); } }, 30 * 60 * 1000).unref();

const app = express();

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, '..', 'views'));
// Ters vekil (nginx / Cloudflare) arkasında gerçek istemci IP'si için TRUST_PROXY=1 verin
if (process.env.TRUST_PROXY) app.set('trust proxy', Number(process.env.TRUST_PROXY) || 1);
app.disable('x-powered-by');

// Sağlık kontrolü (izleme / yük dengeleyici için; oturum ve günlük gerektirmez)
app.get('/healthz', (req, res) => {
  try { db.prepare('SELECT 1').get(); res.json({ ok: true }); } catch (e) { res.status(500).json({ ok: false }); }
});

// Güvenlik başlıkları
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://www.paytr.com https://translate.google.com https://translate.googleapis.com https://translate-pa.googleapis.com https://www.gstatic.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://www.gstatic.com https://translate.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob: https:",
  "connect-src 'self' https://translate.googleapis.com https://translate-pa.googleapis.com",
  "frame-src 'self' https://translate.google.com https://www.paytr.com https://*.iyzipay.com",
  "form-action 'self' https://www.paytr.com https://*.iyzipay.com",
  "frame-ancestors 'self'",
  "base-uri 'self'",
  "object-src 'none'",
].join('; ');
const posOrigin = (() => { try { return process.env.POS_URL ? new URL(process.env.POS_URL).origin : ''; } catch (e) { return ''; } })();
const CSP_FULL = posOrigin ? CSP.replace("form-action 'self'", "form-action 'self' " + posOrigin) : CSP;
app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('X-Frame-Options', 'SAMEORIGIN');
  res.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.set('Cross-Origin-Opener-Policy', 'same-origin');
  res.set('Content-Security-Policy', CSP_FULL);
  if (isProd) res.set('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
  next();
});

app.use('/static', express.static(path.join(__dirname, '..', 'public'), { maxAge: isProd ? '7d' : 0 }));
// Yüklenen dosyalar yalnızca resim olarak gösterilir; doğrudan açılırsa betik çalıştırılamaz
app.use('/uploads', (req, res, next) => { res.set('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox"); next(); },
  express.static(uploadDir, { maxAge: '30d', fallthrough: false }));

// Genel hız sınırları (statik dosyalar hariç): IP başına dakikada 600 istek, 10 dakikada 150 yazma isteği
if (process.env.NODE_ENV !== 'test') {
  app.use(sec.limiter({ name: 'all', windowMs: 60 * 1000, max: 600 }));
  app.use(sec.limiter({ name: 'post', windowMs: 10 * 60 * 1000, max: 150, methods: ['POST'] }));
}

app.use(express.urlencoded({ extended: false, limit: '200kb', parameterLimit: 200 }));
// Express 5: gövde ayrıştırılmadıysa (JSON/text/multipart) req.body tanımsız olur; rotalar çökmesin
app.use((req, res, next) => { if (!req.body) req.body = {}; next(); });

app.use(session({
  store: new SQLiteStore(),
  secret: process.env.SESSION_SECRET || 'gelistirme-icin-degistir',
  resave: false,
  saveUninitialized: false,
  name: 'up.sid',
  // Ters vekil arkasında TRUST_PROXY=1 ise Secure zorunlu; yoksa 'auto' (HTTPS algılanırsa Secure) ki giriş bozulmasın
  cookie: { httpOnly: true, sameSite: 'lax', secure: isProd ? (process.env.TRUST_PROXY ? true : 'auto') : false, maxAge: 14 * 24 * 3600 * 1000 },
}));

app.use(flash);
app.use(loadUser);
app.use((req, res, next) => {
  res.locals.util = util;
  res.locals.siteName = getSetting('site_name', 'yapacayik');
  res.locals.freeQuotes = Number(getSetting('free_quotes', 2));
  res.locals.path = req.path;
  res.locals.query = req.query || {};
  res.locals.panelShell = { open: false };
  res.locals.guaranteeLimit = Math.max(0, Number(getSetting('guarantee_limit', 0)) || 0); // 0 = garanti programı kapalı
  res.locals.paymentsOn = require('./payments').paymentsEnabled();
  res.locals.cardPay = require('./payments').activeGatewayName() !== 'havale';
  res.locals.baseUrl = process.env.BASE_URL || `${req.protocol}://${req.get('host')}`;
  res.locals.title = null;
  res.locals.metaDesc = null;
  res.locals.unread = 0;
  res.locals.newQuoteCount = 0;
  res.locals.otpOn = delivery.enabled();
  res.locals.verifyBanner = !!(req.user && !req.user.email_verified && delivery.enabled());
  // Filtre/doğrulama nedeniyle geri dönen formun metni (tek seferlik)
  res.locals.draft = req.session.draft || null;
  if (req.session.draft) delete req.session.draft;
  if (req.user) {
    res.locals.unread = db.prepare(`SELECT COUNT(*) c FROM thread_messages m JOIN threads t ON t.id=m.thread_id
      WHERE (t.customer_id=? OR t.provider_id=?) AND m.sender_id!=? AND m.read_at IS NULL`).get(req.user.id, req.user.id, req.user.id).c;
  }
  if (req.user && req.user.role === 'customer') {
    res.locals.newQuoteCount = db.prepare(`SELECT COUNT(*) c FROM quotes q JOIN requests r ON r.id=q.request_id
      WHERE r.customer_id=? AND q.viewed_at IS NULL AND q.status='sent'`).get(req.user.id).c;
  }
  next();
});
// Oturum açmış kullanıcıya özel sayfalar tarayıcı/ara katman önbelleğinde kalmasın (çıkıştan sonra geri tuşu vb.)
app.use((req, res, next) => { if (req.user) res.set('Cache-Control', 'private, no-store'); next(); });
app.use(csrf);
app.use(require('./routes/auth').verifyGate);

// Kötüye kullanım sınırları (kullanıcı bazlı; giriş yoksa IP). Testlerde kapalı.
if (process.env.NODE_ENV !== 'test') {
  const who = (req) => (req.user ? 'u' + req.user.id : req.ip);
  const POST = ['POST'];
  app.use(['/usta/:id/yorum', '/mesajlar/:id/yorum', '/talep/:id/yorum'], sec.limiter({ name: 'review', windowMs: 24 * 3600 * 1000, max: 15, key: who, methods: POST, message: 'Bugün çok fazla yorum gönderdin.' }));
  app.use(['/mesajlar/:id', '/ilan/:id/mesaj', '/usta/:id/mesaj', '/teklif/:id/mesaj'], sec.limiter({ name: 'msg', windowMs: 10 * 60 * 1000, max: 40, key: who, methods: POST, message: 'Çok hızlı mesaj gönderiyorsun.' }));
  app.use(['/ilan/:id/telefon', '/usta/:id/telefon'], sec.limiter({ name: 'phone', windowMs: 60 * 60 * 1000, max: 40, key: (req) => req.ip, message: 'Çok fazla telefon görüntüleme isteği.' }));
  app.use(['/pro/portfoy', '/pro/profil-resmi', '/pro/ilan/yeni', '/pro/ilan/:id/duzenle'], sec.limiter({ name: 'upload', windowMs: 60 * 60 * 1000, max: 60, key: who, methods: POST, message: 'Çok fazla yükleme yaptın.' }));
  app.use(['/ilan/:id/sikayet'], sec.limiter({ name: 'report', windowMs: 60 * 60 * 1000, max: 15, key: (req) => (req.user ? 'u' + req.user.id : req.ip), methods: POST, message: 'Çok fazla şikayet gönderdin.' }));
  app.use(['/randevu/:slug'], sec.limiter({ name: 'booking', windowMs: 60 * 60 * 1000, max: 20, key: (req) => req.ip, methods: POST, message: 'Çok fazla randevu işlemi yaptın, biraz sonra tekrar dene.' }));
  app.use(['/randevu/:slug/musait', '/randevu/:slug/gunler'], sec.limiter({ name: 'slots', windowMs: 60 * 1000, max: 120, key: (req) => req.ip, message: 'Çok hızlı istek gönderiyorsun.' }));
  app.use(['/talep/yeni', '/destek'], sec.limiter({ name: 'create', windowMs: 60 * 60 * 1000, max: 20, key: who, methods: POST, message: 'Bu saat içinde çok fazla talep oluşturdun.' }));
}

app.use('/', require('./routes/auth'));
app.use('/', require('./routes/payment'));       // ödeme, bakiye yükleme, reklam paketi satın alma
app.use('/', require('./routes/customer'));      // talep / teklif modeli (müşteri)
app.use('/pro', require('./routes/provider'));   // talep / teklif modeli (usta)
app.use('/pro', require('./routes/provider-listings')); // ilan / reklam modeli (usta)
app.use('/pro', require('./routes/provider-portfolio')); // portföy ve profil resmi
app.use('/pro/randevu', require('./routes/booking-panel')); // randevu yönetimi (işletme)
app.use('/', require('./routes/booking'));      // randevu: herkese açık sayfa ve müşteri akışı
app.use('/admin', require('./routes/admin'));
app.use('/admin', require('./routes/admin-launch')); // yayın hazırlığı ve rehber yazıları
app.use('/', require('./routes/messages'));      // teklif mesajları
app.use('/', require('./routes/listings'));      // ilan etkileşimleri: telefon, mesaj, favori, şikayet
app.use('/', require('./routes/provider-page')); // usta sayfası, yorum, mesaj
app.use('/', require('./routes/extras')); // /api/kurlar, /rehber
app.use('/', require('./routes/public')); // SEO catch-all rotaları en sonda

app.use((req, res) => res.status(404).render('error', { title: 'Sayfa bulunamadı', message: 'Aradığınız sayfa mevcut değil.' }));
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  // Şablon yerel değişkenleri hazır değilse (gövde ayrıştırma gibi oturumdan önceki hatalar) düz metin döner; ayrıntı hiçbir zaman sızmaz
  const show = (code, title, message) => (res.locals.util
    ? res.status(code).render('error', { title, message }, (e2, html) => (e2 ? res.status(code).type('text/plain').send(message) : res.status(code).send(html)))
    : res.status(code).type('text/plain; charset=utf-8').send(message));
  if (err.code === 'LIMIT_FILE_SIZE') { req.flash('error', 'Fotoğraf en fazla 6 MB olabilir.'); return res.redirect(safeBack(req, '/pro/ilanlar')); }
  if (err.code === 'LIMIT_UNEXPECTED_FILE' || err.code === 'LIMIT_FILE_COUNT') { req.flash('error', 'Çok fazla dosya seçildi.'); return res.redirect(safeBack(req, '/')); }
  if (err.status === 404 || err.statusCode === 404) return res.status(404).end();
  // İstemci hataları (bozuk URL kodlaması, çok büyük gövde, fazla parametre): 4xx ve genel mesaj; ayrıntı sızmaz
  const cs = err.status || err.statusCode;
  if (cs >= 400 && cs < 500) return show(cs, 'Geçersiz istek', cs === 413 ? 'Gönderilen veri çok büyük.' : 'İstek anlaşılamadı. Lütfen sayfayı yenileyip tekrar dene.');
  console.error(err);
  show(500, 'Hata', isProd ? 'Beklenmeyen bir hata oluştu. Lütfen biraz sonra tekrar dene.' : err.message);
});

const port = Number(process.env.PORT) || 3001;
if (require.main === module) {
  require('./booking-reminders').startReminders(); // randevu hatırlatmaları (yalnızca gerçek sunucuda; testte başlamaz)
  require('./notify').startNotify(); // yeni talep bildirimleri (ustalara e-posta/SMS)
  app.listen(port, process.env.HOST || undefined, () => console.log(`${getSetting('site_name', 'yapacayik')} çalışıyor: http://localhost:${port} (doğrulama kanalı: ${delivery.mode()})`));
}
module.exports = app;
