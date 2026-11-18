const express = require('express');
const bcrypt = require('bcryptjs');
const { db, getSetting } = require('../db');
const router = express.Router();

// Basit brute-force koruması (IP başına 15 dakikada 10 hatalı deneme)
const attempts = new Map();
function tooMany(ip) {
  const a = attempts.get(ip);
  if (!a) return false;
  if (Date.now() - a.first > 15 * 60 * 1000) { attempts.delete(ip); return false; }
  return a.count >= 10;
}
function fail(ip) {
  const a = attempts.get(ip) || { count: 0, first: Date.now() };
  a.count++; attempts.set(ip, a);
}

const emailOk = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
const phoneOk = (p) => /^0?5\d{9}$/.test(p.replace(/\s/g, ''));
const normPhone = (p) => { const d = p.replace(/\D/g, ''); return d.startsWith('0') ? d : '0' + d; };

function login(req, user) {
  return new Promise((resolve, reject) => {
    const ret = req.session.returnTo;
    req.session.regenerate((err) => {
      if (err) return reject(err);
      req.session.userId = user.id;
      resolve(ret);
    });
  });
}

function homeFor(role) {
  return role === 'admin' ? '/admin' : role === 'provider' ? '/pro' : '/taleplerim';
}

router.get('/giris', (req, res) => {
  if (req.user) return res.redirect(homeFor(req.user.role));
  res.render('auth/login', { title: 'Giriş yap', email: '' });
});

router.post('/giris', async (req, res, next) => {
  try {
    const ip = req.ip;
    const email = String(req.body.email || '').trim().toLowerCase();
    if (tooMany(ip)) {
      return res.status(429).render('auth/login', { title: 'Giriş yap', email, error: 'Çok fazla hatalı deneme. 15 dakika sonra tekrar deneyin.' });
    }
    const u = db.prepare('SELECT * FROM users WHERE email=?').get(email);
    if (!u || !bcrypt.compareSync(String(req.body.password || ''), u.password_hash)) {
      fail(ip);
      return res.status(401).render('auth/login', { title: 'Giriş yap', email, error: 'E-posta veya şifre hatalı.' });
    }
    if (!u.is_active) return res.render('auth/login', { title: 'Giriş yap', email, error: 'Hesabınız askıya alınmış. Destek ile iletişime geçin.' });
    attempts.delete(ip);
    const ret = await login(req, u);
    res.redirect(ret && ret.startsWith('/') && !ret.startsWith('//') ? ret : homeFor(u.role));
  } catch (e) { next(e); }
});

router.post('/cikis', (req, res) => {
  req.session.destroy(() => res.redirect('/'));
});

// Müşteri kaydı
router.get('/kayit', (req, res) => {
  res.render('auth/register', { title: 'Üye ol', v: {} });
});

router.post('/kayit', async (req, res, next) => {
  try {
    const v = {
      name: String(req.body.name || '').trim(),
      email: String(req.body.email || '').trim().toLowerCase(),
      phone: String(req.body.phone || '').trim(),
    };
    const pw = String(req.body.password || '');
    let error = null;
    if (v.name.length < 3) error = 'Ad soyad en az 3 karakter olmalı.';
    else if (!emailOk(v.email)) error = 'Geçerli bir e-posta girin.';
    else if (!phoneOk(v.phone)) error = 'Telefon 05XX XXX XX XX formatında olmalı.';
    else if (pw.length < 6) error = 'Şifre en az 6 karakter olmalı.';
    else if (!req.body.kvkk) error = 'Kullanım koşulları ve KVKK metnini onaylamalısınız.';
    else if (db.prepare('SELECT 1 FROM users WHERE email=?').get(v.email)) error = 'Bu e-posta ile kayıtlı bir hesap var.';
    if (error) return res.status(400).render('auth/register', { title: 'Üye ol', v, error });

    const id = db.prepare("INSERT INTO users(role,name,email,phone,password_hash) VALUES('customer',?,?,?,?)")
      .run(v.name, v.email, normPhone(v.phone), bcrypt.hashSync(pw, 10)).lastInsertRowid;
    const ret = await login(req, { id });
    req.flash('success', 'Hoş geldiniz! Hemen ilk talebinizi oluşturabilirsiniz.');
    res.redirect(ret && ret.startsWith('/') && !ret.startsWith('//') ? ret : '/');
  } catch (e) { next(e); }
});

// Hizmet veren kaydı
function proFormData() {
  return {
    cities: db.prepare('SELECT * FROM cities ORDER BY name').all(),
    categories: db.prepare('SELECT * FROM categories WHERE is_active=1 ORDER BY group_name, name').all(),
  };
}

router.get('/hizmet-ver', (req, res) => {
  res.render('auth/provider-register', { title: 'Hizmet ver, müşteri kazan', v: { cats: [], cities: [] }, ...proFormData(), bonus: Number(getSetting('signup_bonus', 200)) });
});

router.post('/hizmet-ver', async (req, res, next) => {
  try {
    const arr = (x) => (Array.isArray(x) ? x : x ? [x] : []).map(Number).filter(Boolean);
    const v = {
      name: String(req.body.name || '').trim(),
      business_name: String(req.body.business_name || '').trim(),
      email: String(req.body.email || '').trim().toLowerCase(),
      phone: String(req.body.phone || '').trim(),
      city_id: Number(req.body.city_id) || null,
      years: Math.max(0, Math.min(60, Number(req.body.years) || 0)),
      bio: String(req.body.bio || '').trim().slice(0, 1500),
      cats: arr(req.body.cats),
      cities: arr(req.body.cities),
    };
    const pw = String(req.body.password || '');
    let error = null;
    if (v.name.length < 3) error = 'Ad soyad en az 3 karakter olmalı.';
    else if (v.business_name.length < 2) error = 'Firma / görünen ad girin.';
    else if (!emailOk(v.email)) error = 'Geçerli bir e-posta girin.';
    else if (!phoneOk(v.phone)) error = 'Telefon 05XX XXX XX XX formatında olmalı.';
    else if (pw.length < 6) error = 'Şifre en az 6 karakter olmalı.';
    else if (!v.city_id) error = 'Bulunduğunuz şehri seçin.';
    else if (!v.cats.length) error = 'En az bir hizmet kategorisi seçin.';
    else if (!req.body.kvkk) error = 'Hizmet veren sözleşmesini onaylamalısınız.';
    else if (db.prepare('SELECT 1 FROM users WHERE email=?').get(v.email)) error = 'Bu e-posta ile kayıtlı bir hesap var.';
    if (error) return res.status(400).render('auth/provider-register', { title: 'Hizmet ver, müşteri kazan', v, error, ...proFormData(), bonus: Number(getSetting('signup_bonus', 200)) });

    const bonus = Number(getSetting('signup_bonus', 200));
    const autoApprove = getSetting('auto_approve_providers', '0') === '1' ? 1 : 0;
    let uid;
    db.transaction(() => {
      uid = db.prepare("INSERT INTO users(role,name,email,phone,password_hash) VALUES('provider',?,?,?,?)")
        .run(v.name, v.email, normPhone(v.phone), bcrypt.hashSync(pw, 10)).lastInsertRowid;
      db.prepare('INSERT INTO providers(user_id,business_name,bio,city_id,years_experience,balance,approved) VALUES(?,?,?,?,?,?,?)')
        .run(uid, v.business_name, v.bio, v.city_id, v.years, bonus, autoApprove);
      if (bonus > 0) db.prepare("INSERT INTO transactions(provider_id,amount,type,note) VALUES(?,?,'topup','Hoş geldin bonusu')").run(uid, bonus);
      const insC = db.prepare('INSERT OR IGNORE INTO provider_categories VALUES(?,?)');
      v.cats.forEach((c) => insC.run(uid, c));
      const cities = new Set([v.city_id, ...v.cities]);
      const insCity = db.prepare('INSERT OR IGNORE INTO provider_cities VALUES(?,?)');
      cities.forEach((c) => insCity.run(uid, c));
    })();
    await login(req, { id: uid });
    req.flash('success', autoApprove ? 'Kaydınız tamamlandı, teklif vermeye başlayabilirsiniz.' : 'Kaydınız alındı. Profiliniz onaylanınca teklif verebileceksiniz.');
    res.redirect('/pro');
  } catch (e) { next(e); }
});

// Şifre değiştirme (tüm roller)
router.get('/hesabim', (req, res) => {
  if (!req.user) return res.redirect('/giris');
  res.render('auth/account', { title: 'Hesabım' });
});

router.post('/hesabim', (req, res) => {
  if (!req.user) return res.redirect('/giris');
  const u = db.prepare('SELECT * FROM users WHERE id=?').get(req.user.id);
  const name = String(req.body.name || '').trim();
  const phone = String(req.body.phone || '').trim();
  if (name.length < 3 || !phoneOk(phone)) {
    req.flash('error', 'Ad veya telefon geçersiz.');
    return res.redirect('/hesabim');
  }
  db.prepare('UPDATE users SET name=?, phone=? WHERE id=?').run(name, normPhone(phone), u.id);
  if (req.body.new_password) {
    if (!bcrypt.compareSync(String(req.body.old_password || ''), u.password_hash)) {
      req.flash('error', 'Mevcut şifre hatalı.');
      return res.redirect('/hesabim');
    }
    if (String(req.body.new_password).length < 6) {
      req.flash('error', 'Yeni şifre en az 6 karakter olmalı.');
      return res.redirect('/hesabim');
    }
    db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(bcrypt.hashSync(String(req.body.new_password), 10), u.id);
  }
  req.flash('success', 'Bilgileriniz güncellendi.');
  res.redirect('/hesabim');
});

module.exports = router;
