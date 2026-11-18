const { db } = require('./db');
const { newToken } = require('./util');

function loadUser(req, res, next) {
  res.locals.user = null;
  res.locals.provider = null;
  if (req.session.userId) {
    const u = db.prepare('SELECT id, role, name, email, phone, is_active FROM users WHERE id=?').get(req.session.userId);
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
  const exempt = ['/odeme/iyzico/callback', '/odeme/paytr/bildirim'];
  if (req.method === 'POST' && !exempt.includes(req.path)) {
    const t = (req.body && req.body._csrf) || req.query._csrf || req.get('x-csrf-token');
    if (t !== req.session.csrf) {
      return res.status(403).render('error', { title: 'Güvenlik hatası', message: 'Form süresi doldu. Sayfayı yenileyip tekrar deneyin.' });
    }
  }
  next();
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
      return res.status(403).render('error', { title: 'Yetkisiz', message: 'Bu sayfaya erişim yetkiniz yok.' });
    }
    next();
  };
}

module.exports = { loadUser, flash, csrf, requireLogin, requireRole };
