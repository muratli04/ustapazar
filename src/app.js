require('./env');
const path = require('path');
const express = require('express');
const session = require('express-session');
const SQLiteStore = require('./sessionStore');
const { db, getSetting } = require('./db');
const { seed } = require('./seed');
const util = require('./util');
const { loadUser, flash, csrf } = require('./middleware');

seed();
const { sweepRefunds } = require('./services');
setInterval(() => { try { sweepRefunds(); } catch (e) { console.error(e); } }, 30 * 60 * 1000).unref();

const app = express();
const isProd = process.env.NODE_ENV === 'production';

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, '..', 'views'));
if (isProd) app.set('trust proxy', 1);
app.disable('x-powered-by');

app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('X-Frame-Options', 'SAMEORIGIN');
  res.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});
app.use('/static', express.static(path.join(__dirname, '..', 'public'), { maxAge: isProd ? '7d' : 0 }));
app.use(express.urlencoded({ extended: false, limit: '200kb' }));

app.use(session({
  store: new SQLiteStore(),
  secret: process.env.SESSION_SECRET || 'gelistirme-icin-degistir',
  resave: false,
  saveUninitialized: false,
  name: 'up.sid',
  cookie: { httpOnly: true, sameSite: 'lax', secure: isProd, maxAge: 30 * 24 * 3600 * 1000 },
}));

app.use(flash);
app.use(loadUser);
app.use((req, res, next) => {
  res.locals.util = util;
  res.locals.siteName = getSetting('site_name', 'UstaPazar');
  res.locals.path = req.path;
  res.locals.title = null;
  res.locals.metaDesc = null;
  if (req.user && req.user.role === 'customer') {
    res.locals.newQuoteCount = db.prepare(`SELECT COUNT(*) c FROM quotes q JOIN requests r ON r.id=q.request_id
      WHERE r.customer_id=? AND q.viewed_at IS NULL AND q.status='sent'`).get(req.user.id).c;
  }
  next();
});
app.use(csrf);

app.use('/', require('./routes/auth'));
app.use('/', require('./routes/customer'));
app.use('/pro', require('./routes/provider'));
app.use('/admin', require('./routes/admin'));
app.use('/', require('./routes/messages'));
app.use('/', require('./routes/public')); // SEO catch-all rotaları en sonda

app.use((req, res) => res.status(404).render('error', { title: 'Sayfa bulunamadı', message: 'Aradığınız sayfa mevcut değil.' }));
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).render('error', { title: 'Hata', message: isProd ? 'Beklenmeyen bir hata oluştu.' : err.message });
});

const port = Number(process.env.PORT) || 3000;
if (require.main === module) {
  app.listen(port, () => console.log(`UstaPazar çalışıyor: http://localhost:${port}`));
}
module.exports = app;
