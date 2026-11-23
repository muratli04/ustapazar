const { db } = require('./db');
const { newToken } = require('./util');

function loadUser(req, res, next) {
  res.locals.user = null;
  res.locals.provider = null;
  if (req.session.userId) {
    const u = db.prepare('SELECT id, role, name, email, phone, is_active, email_verified, twofa, muted_until FROM users WHERE id=?').get(req.session.userId);
    if (u && u.is_active) {
      req.user = u;
      res.locals.user = u;
      if (u.role === 'provider') {
        req.provider = db.prepare('SELECT * FROM providers WHERE user_id=?').get(u.id);
        res.locals.provider = req.provider;
      }
    } else {
      req.session.userId = null;
    }
  }
  next();
}

function flash(req, res, next) {
  res.locals.flash = req.session.flash || null;
  delete req.session.flash;
  req.flash = (type, msg) => { req.session.flash = { type, msg }; };
  next();
}

// Basit CSRF koruması: her oturuma bir token, tüm POST formlarında _csrf alanı zorunlu
function csrf(req, res, next) {
  if (!req.session.csrf) req.session.csrf = newToken();
  res.locals.csrf = req.session.csrf;
  // Ödeme sağlayıcı callback'leri CSRF dışında (kendi imza/token doğrulamaları var)
  const exempt = ['/odeme/iyzico/callback', '/odeme/paytr/bildirim', '/odeme/pos/sonuc'];
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !exempt.includes(req.path)) {
    const t = (req.body && req.body._csrf) || req.query._csrf || req.get('x-csrf-token');
    if (typeof t !== 'string' || !safeEq(t, req.session.csrf)) {
      return res.status(403).render('error', { title: 'Güvenlik hatası', message: 'Form süresi doldu. Sayfayı yenileyip tekrar deneyin.' });
    }
  }
  next();
}

const safeEq = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && require('crypto').timingSafeEqual(x, y); };

// Geri dönüş adresi: Referer yalnızca aynı siteye aitse kullanılır (açık yönlendirme yok)
function safeBack(req, fallback) {
  try {
    const ref = req.get('referer');
    if (ref) {
      const u = new URL(ref);
      if (u.host === req.get('host') && u.pathname.startsWith('/') && !u.pathname.startsWith('//') && !u.pathname.includes('\\')) return u.pathname + u.search;
    }
  } catch (e) { /* geçersiz Referer */ }
  return fallback;
}

function requireLogin(req, res, next) {
  if (!req.user) {
    req.session.returnTo = req.originalUrl;
    req.flash('info', 'Devam etmek için giriş yapın.');
    return res.redirect('/giris');
  }
  next();
}

function requireRole(role) {
  return (req, res, next) => {
    if (!req.user) return requireLogin(req, res, next);
    if (req.user.role !== role) {
      // Yanlış hesapla girilmişse ne olduğunu açıkla ve doğru hesaba geçmeyi teklif et
      const ROLE = { provider: 'usta', customer: 'müşteri', admin: 'yönetici' };
      return res.status(403).render('error', {
        title: `Bu sayfa ${ROLE[role]} hesapları için`,
        message: `Şu an ${ROLE[req.user.role]} hesabıyla (${req.user.email}) giriş yapmış durumdasın. Bu sayfayı açmak için ${ROLE[role]} hesabınla giriş yapman gerekiyor.`,
        switchTo: { role: ROLE[role], next: req.originalUrl, home: { admin: '/admin', provider: '/pro', customer: '/taleplerim' }[req.user.role] },
      });
    }
    next();
  };
}

module.exports = { loadUser, flash, csrf, requireLogin, requireRole, safeBack };
