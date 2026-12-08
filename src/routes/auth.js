const express = require('express');
const bcrypt = require('bcryptjs');
const { db, getSetting } = require('../db');
const otp = require('../otp');
const delivery = require('../delivery');
const sec = require('../security');
const router = express.Router();

const BCRYPT_COST = 12;
const DUMMY_HASH = bcrypt.hashSync('dummy-password-for-timing', BCRYPT_COST);
const LOCK_AFTER = 8;          // üst üste hatalı şifre
const LOCK_MINUTES = 15;

const emailOk = (e) => /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/.test(e) && e.length <= 254;
// Telefon: cep (05XX) ya da KKTC sabit hat (0392); +90 / 0090, boşluk, tire ve parantez kabul edilir
const normPhone = (p) => {
  let d = String(p || '').replace(/\D/g, '').replace(/^00/, '');
  if (d.length === 12 && d.startsWith('90')) d = d.slice(2);
  return d.length === 10 && !d.startsWith('0') ? '0' + d : d;
};
const phoneOk = (p) => /^[\d\s()+.\-]+$/.test(p) && /^0(5\d{9}|392\d{7})$/.test(normPhone(p));
const PHONE_MSG = 'Telefon geçerli değil. Cep (05XX XXX XX XX) ya da 0392 ile başlayan sabit hat yazın; +90 ile de olur.';
// Yalnızca site içi yollar (açık yönlendirme yok)
const safePath = (p) => (typeof p === 'string' && /^\/(?![/\\])[^\s]*$/.test(p) ? p.slice(0, 200) : null);
const legalVersion = () => getSetting('legal_updated', '2026-11-21');

function homeFor(role) { return role === 'admin' ? '/admin' : role === 'provider' ? '/pro' : '/taleplerim'; }

// Oturumu yenile ve giriş yap (oturum sabitleme saldırılarına karşı)
function finishLogin(req, user, { method = 'şifre' } = {}) {
  return new Promise((resolve, reject) => {
    const ret = (req.session.pending && req.session.pending.returnTo) || req.session.returnTo;
    const flash = req.session.flash;
    req.session.regenerate((err) => {
      if (err) return reject(err);
      req.session.userId = user.id;
      if (flash) req.session.flash = flash;
      db.prepare("UPDATE users SET last_login_at=datetime('now','localtime'), last_login_ip=?, failed_logins=0, locked_until=NULL WHERE id=?").run(req.ip || null, user.id);
      sec.audit(req, 'giris', `${method} ile giriş`, user.id);
      resolve(safePath(ret) || homeFor(user.role));
    });
  });
}

function loginFail(req, res, view, data, status = 401) {
  return res.status(status).render(view, { title: 'Giriş yap', email: '', ...data });
}

// Doğrulama kodu gönder ve /dogrula sayfasına geçir
async function challenge(req, res, user, purpose, extra = {}) {
  const r = await otp.issue(user, purpose, req.ip);
  if (!r.ok && !r.wait) return { error: r.error };
  req.session.pending = { uid: user.id, purpose, returnTo: safePath(req.session.returnTo) || null, target: r.target || delivery.maskEmail(user.email), channel: r.channel, at: Date.now(), ...extra };
  if (r.devCode) req.session.pending.devCode = r.devCode;
  return { ok: true, wait: r.wait };
}

// ---------------------------------------------------------------- Giriş
router.get('/giris', (req, res) => {
  if (req.user) return res.redirect(homeFor(req.user.role));
  const donus = safePath(req.query.donus);
  if (donus) req.session.returnTo = donus;
  res.render('auth/login', { title: 'Giriş yap', email: '', otpOn: delivery.enabled() });
});

router.post('/giris', async (req, res, next) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase().slice(0, 254);
    const view = (error, status = 401) => loginFail(req, res, 'auth/login', { email, error, otpOn: delivery.enabled() }, status);
    const ipHit = sec.hit('login-ip:' + req.ip, { windowMs: 15 * 60 * 1000, max: 25 });
    const emHit = sec.hit('login-em:' + email, { windowMs: 15 * 60 * 1000, max: 12 });
    if (!ipHit.ok || !emHit.ok) { sec.audit(req, 'giris_limit', email, null); return view('Çok fazla deneme yaptın. 15 dakika sonra tekrar dene.', 429); }

    const u = db.prepare('SELECT * FROM users WHERE email=?').get(email);
    const pwOk = bcrypt.compareSync(String(req.body.password || '').slice(0, 200), u ? u.password_hash : DUMMY_HASH);
    const LOCK_MSG = 'Güvenlik nedeniyle hesabın geçici olarak kilitlendi. 15 dakika sonra tekrar dene ya da "Şifremi unuttum" ile şifreni sıfırla.';
    if (u && u.locked_until && db.prepare("SELECT ? > datetime('now','localtime') x").get(u.locked_until).x) {
      sec.audit(req, 'giris_kilitli', email, u.id);
      return view(LOCK_MSG, 423);
    }
    // Kayıtsız e-posta da aynı eşikte "kilitli" yanıtı verir: kilit mesajıyla hesap varlığı anlaşılmasın
    if (!u && !sec.hit('login-ghost:' + email, { windowMs: LOCK_MINUTES * 60 * 1000, max: LOCK_AFTER }).ok) return view(LOCK_MSG, 423);
    if (!u || !pwOk) {
      if (u) {
        const n = u.failed_logins + 1;
        if (n >= LOCK_AFTER) {
          db.prepare(`UPDATE users SET failed_logins=0, locked_until=datetime('now','localtime','+${LOCK_MINUTES} minutes') WHERE id=?`).run(u.id);
          sec.audit(req, 'hesap_kilitlendi', `${LOCK_AFTER} hatalı şifre`, u.id);
        } else db.prepare('UPDATE users SET failed_logins=? WHERE id=?').run(n, u.id);
      }
      sec.audit(req, 'giris_hatali', email, u ? u.id : null);
      return view('E-posta veya şifre hatalı.');
    }
    if (!u.is_active) return view('Hesabın askıya alınmış. Destek ile iletişime geç.', 403);

    // Doğrulanmamış hesap -> e-posta kodu; yönetici ve iki adımlı doğrulama açık hesaplar -> kod
    if (delivery.enabled() && (!u.email_verified || u.role === 'admin' || u.twofa)) {
      const purpose = u.email_verified ? 'twofa' : 'verify';
      const c = await challenge(req, res, u, purpose);
      if (!c.ok) return view(c.error, 503);
      return res.redirect('/dogrula');
    }
    res.redirect(await finishLogin(req, u));
  } catch (e) { next(e); }
});

// ---------------------------------------------------------------- Kodla giriş (şifresiz)
router.get('/giris/kod', (req, res) => {
  if (req.user) return res.redirect(homeFor(req.user.role));
  if (!delivery.enabled()) return res.redirect('/giris');
  res.render('auth/code-login', { title: 'Kodla giriş', email: '' });
});

router.post('/giris/kod', async (req, res, next) => {
  try {
    if (!delivery.enabled()) return res.redirect('/giris');
    const email = String(req.body.email || '').trim().toLowerCase().slice(0, 254);
    if (!sec.hit('code-ip:' + req.ip, { windowMs: 60 * 60 * 1000, max: 10 }).ok) {
      return res.status(429).render('auth/code-login', { title: 'Kodla giriş', email, error: 'Çok fazla kod istedin. Bir saat sonra tekrar dene.' });
    }
    const u = emailOk(email) ? db.prepare('SELECT * FROM users WHERE email=?').get(email) : null;
    let fake = true;
    if (u && u.is_active) {
      const c = await challenge(req, res, u, 'login');
      if (c.ok) fake = false;
      else if (!c.wait) return res.status(503).render('auth/code-login', { title: 'Kodla giriş', email, error: c.error });
      else fake = false;
    }
    if (fake) req.session.pending = { uid: 0, purpose: 'login', fake: true, target: delivery.maskEmail(email || 'x@x'), at: Date.now() };
    sec.audit(req, 'kod_istendi', 'kodla giriş: ' + email, u ? u.id : null);
    res.redirect('/dogrula');
  } catch (e) { next(e); }
});

// ---------------------------------------------------------------- Kod doğrulama (kayıt, kodla giriş, iki adım)
function pendingOk(req) {
  const p = req.session.pending;
  return p && Date.now() - p.at < 30 * 60 * 1000 ? p : null;
}

router.get('/dogrula', (req, res) => {
  const p = pendingOk(req);
  if (!p) return res.redirect(req.user ? '/' : '/giris');
  if (p.purpose === 'reset') return res.redirect('/sifre-sifirla');
  res.render('auth/verify', { title: 'Doğrulama kodu', p, devCode: delivery.mode() === 'dev' ? p.devCode : null, ttl: otp.TTL_MIN });
});

router.post('/dogrula', async (req, res, next) => {
  try {
    const p = pendingOk(req);
    if (!p || !['verify', 'login', 'twofa'].includes(p.purpose)) return res.redirect('/giris');
    const show = (error) => res.status(400).render('auth/verify', { title: 'Doğrulama kodu', p, devCode: delivery.mode() === 'dev' ? p.devCode : null, ttl: otp.TTL_MIN, error });
    if (!sec.hit('otp-verify:' + req.ip, { windowMs: 15 * 60 * 1000, max: 30 }).ok) return show('Çok fazla deneme. Biraz bekle.');
    if (p.fake) return show('Kod hatalı ya da süresi dolmuş.');
    const r = otp.verify(p.uid, p.purpose, req.body.code);
    if (!r.ok) { sec.audit(req, 'kod_hatali', p.purpose, p.uid); return show(r.error); }
    const u = db.prepare('SELECT * FROM users WHERE id=?').get(p.uid);
    if (!u || !u.is_active) return res.redirect('/giris');
    if (!u.email_verified) db.prepare('UPDATE users SET email_verified=1 WHERE id=?').run(u.id);
    sec.audit(req, 'kod_dogrulandi', p.purpose, u.id);
    const dest = await finishLogin(req, u, { method: p.purpose === 'login' ? 'e-posta kodu' : p.purpose === 'verify' ? 'e-posta doğrulama' : 'şifre + doğrulama kodu' });
    if (p.purpose === 'verify') req.flash('success', 'E-postan doğrulandı. Hoş geldin!');
    res.redirect(dest);
  } catch (e) { next(e); }
});

router.post('/dogrula/tekrar', async (req, res, next) => {
  try {
    const p = pendingOk(req);
    if (!p || p.fake) return res.redirect('/dogrula');
    const u = db.prepare('SELECT * FROM users WHERE id=?').get(p.uid);
    if (!u) return res.redirect('/giris');
    const r = await otp.issue(u, p.purpose, req.ip);
    if (r.ok && r.devCode) p.devCode = r.devCode;
    if (r.ok) { p.at = Date.now(); req.flash('success', 'Yeni kod gönderildi.'); } else req.flash('error', r.error);
    res.redirect(p.purpose === 'reset' ? '/sifre-sifirla' : '/dogrula');
  } catch (e) { next(e); }
});

// Giriş yapmış ama doğrulanmamış kullanıcı: kod iste
router.get('/dogrula/baslat', async (req, res, next) => {
  try {
    if (!req.user) return res.redirect('/giris');
    if (req.user.email_verified || !delivery.enabled()) return res.redirect(safePath(req.query.donus) || homeFor(req.user.role));
    const u = db.prepare('SELECT * FROM users WHERE id=?').get(req.user.id);
    const c = await challenge(req, res, u, 'verify', { returnTo: safePath(req.query.donus) });
    if (!c.ok) { req.flash('error', c.error); return res.redirect('/hesabim'); }
    res.redirect('/dogrula');
  } catch (e) { next(e); }
});

// Doğrulanmamış hesaplar yazma işlemi (POST) yapamaz; talep oluşturma ve hesap sayfaları hariç
const GATE_ALLOW = [/^\/cikis$/, /^\/dogrula/, /^\/giris/, /^\/kayit/, /^\/hizmet-ver/, /^\/hesabim/, /^\/sifre/, /^\/destek/, /^\/talep\/yeni$/, /^\/odeme\/(iyzico|paytr)\//, /^\/iletisim/];
function verifyGate(req, res, next) {
  if (req.method === 'GET' || req.method === 'HEAD' || !req.user || req.user.email_verified || !delivery.enabled()) return next();
  if (GATE_ALLOW.some((r) => r.test(req.path))) return next();
  req.flash('info', 'Devam etmek için önce e-posta adresini doğrulaman gerekiyor.');
  let back = '/';
  try { back = safePath(new URL(req.get('referer') || '/', 'http://x').pathname) || '/'; } catch (e) { back = '/'; }
  res.redirect('/dogrula/baslat?donus=' + encodeURIComponent(back));
}

router.post('/cikis', (req, res) => {
  sec.audit(req, 'cikis', null);
  // "Başka hesapla giriş yap": çıkış yapıp giriş sonrası istenen sayfaya dön
  const next = safePath(req.body.next);
  req.session.destroy(() => res.redirect(next ? '/giris?donus=' + encodeURIComponent(next) : '/'));
});

// ---------------------------------------------------------------- Şifremi unuttum
router.get('/sifremi-unuttum', (req, res) => {
  if (req.user) return res.redirect('/hesabim');
  res.render('auth/forgot', { title: 'Şifremi unuttum', email: '', otpOn: delivery.enabled() });
});

router.post('/sifremi-unuttum', async (req, res, next) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase().slice(0, 254);
    if (!delivery.enabled()) return res.status(503).render('auth/forgot', { title: 'Şifremi unuttum', email, otpOn: false });
    if (!sec.hit('forgot-ip:' + req.ip, { windowMs: 60 * 60 * 1000, max: 8 }).ok) {
      return res.status(429).render('auth/forgot', { title: 'Şifremi unuttum', email, otpOn: true, error: 'Çok fazla istek. Bir saat sonra tekrar dene.' });
    }
    const u = emailOk(email) ? db.prepare('SELECT * FROM users WHERE email=? AND is_active=1').get(email) : null;
    if (u) { const c = await challenge(req, res, u, 'reset'); if (!c.ok && !c.wait) return res.status(503).render('auth/forgot', { title: 'Şifremi unuttum', email, otpOn: true, error: c.error }); }
    else req.session.pending = { uid: 0, purpose: 'reset', fake: true, target: delivery.maskEmail(email || 'x@x'), at: Date.now() };
    sec.audit(req, 'sifre_sifirlama_istegi', email, u ? u.id : null);
    req.flash('info', 'Bu e-posta kayıtlıysa doğrulama kodu gönderdik.');
    res.redirect('/sifre-sifirla');
  } catch (e) { next(e); }
});

router.get('/sifre-sifirla', (req, res) => {
  const p = pendingOk(req);
  if (!p || p.purpose !== 'reset') return res.redirect('/sifremi-unuttum');
  res.render('auth/reset', { title: 'Yeni şifre belirle', p, devCode: delivery.mode() === 'dev' ? p.devCode : null, ttl: otp.TTL_MIN });
});

router.post('/sifre-sifirla', async (req, res, next) => {
  try {
    const p = pendingOk(req);
    if (!p || p.purpose !== 'reset') return res.redirect('/sifremi-unuttum');
    const show = (error) => res.status(400).render('auth/reset', { title: 'Yeni şifre belirle', p, devCode: delivery.mode() === 'dev' ? p.devCode : null, ttl: otp.TTL_MIN, error });
    if (!sec.hit('reset-ip:' + req.ip, { windowMs: 15 * 60 * 1000, max: 20 }).ok) return show('Çok fazla deneme. Biraz bekle.');
    const pw = String(req.body.password || ''), pw2 = String(req.body.password2 || '');
    if (pw !== pw2) return show('Şifreler aynı değil.');
    const u = p.fake ? null : db.prepare('SELECT * FROM users WHERE id=?').get(p.uid);
    // Şifre kuralı önce denetlenir; kural hatası kod hakkını yakmaz
    const prob = sec.passwordProblem(pw, { email: u ? u.email : '', name: u ? u.name : '', min: u && u.role === 'admin' ? 12 : 8 });
    if (prob) return show(prob);
    if (!u) return show('Kod hatalı ya da süresi dolmuş.');
    const r = otp.verify(u.id, 'reset', req.body.code);
    if (!r.ok) { sec.audit(req, 'kod_hatali', 'reset', u.id); return show(r.error); }
    db.prepare("UPDATE users SET password_hash=?, password_changed_at=datetime('now','localtime'), failed_logins=0, locked_until=NULL, email_verified=1 WHERE id=?")
      .run(bcrypt.hashSync(pw, BCRYPT_COST), u.id);
    sec.destroyUserSessions(u.id);
    sec.audit(req, 'sifre_sifirlandi', 'kod ile', u.id);
    delete req.session.pending;
    req.flash('success', 'Şifren güncellendi. Yeni şifrenle giriş yapabilirsin.');
    res.redirect('/giris');
  } catch (e) { next(e); }
});

// ---------------------------------------------------------------- Kayıt
function recordConsents(req, userId, docs) {
  const ins = db.prepare('INSERT INTO consents(user_id,doc,version,ip,user_agent) VALUES(?,?,?,?,?)');
  const ua = String(req.get('user-agent') || '').slice(0, 200);
  docs.forEach((d) => ins.run(userId, d, legalVersion(), req.ip || null, ua));
}

// Hesap oluşturulduktan sonra: kod doğrulaması gerekiyorsa /dogrula, değilse doğrudan giriş
async function afterRegister(req, res, userId, successMsg, dest) {
  const u = db.prepare('SELECT * FROM users WHERE id=?').get(userId);
  if (delivery.enabled()) {
    const c = await challenge(req, res, u, 'verify', { returnTo: dest });
    if (c.ok || c.wait) { req.flash('info', 'Hesabın oluşturuldu. E-postana gönderdiğimiz 6 haneli kodu gir.'); return res.redirect('/dogrula'); }
  }
  db.prepare('UPDATE users SET email_verified=1 WHERE id=?').run(userId);
  req.session.returnTo = dest;
  const to = await finishLogin(req, u, { method: 'kayıt' });
  req.flash('success', successMsg);
  res.redirect(to);
}

router.get('/kayit', (req, res) => {
  if (req.user) return res.redirect(req.user.role === 'provider' ? '/pro' : req.user.role === 'admin' ? '/admin' : '/taleplerim');
  res.render('auth/register', { title: 'Üye ol', v: {} });
});

router.post('/kayit', async (req, res, next) => {
  try {
    const v = {
      name: String(req.body.name || '').trim().replace(/\s+/g, ' ').slice(0, 80),
      email: String(req.body.email || '').trim().toLowerCase().slice(0, 254),
      phone: String(req.body.phone || '').trim().slice(0, 20),
    };
    const pw = String(req.body.password || '');
    const fail = (error) => res.status(400).render('auth/register', { title: 'Üye ol', v, error });
    if (!sec.hit('register-ip:' + req.ip, { windowMs: 60 * 60 * 1000, max: 10 }).ok) return fail('Bu bağlantıdan çok fazla kayıt denemesi yapıldı. Bir saat sonra tekrar dene.');
    if (req.body.website) return res.redirect('/'); // honeypot
    if (v.name.length < 3) return fail('Ad soyad en az 3 karakter olmalı.');
    if (!emailOk(v.email)) return fail('Geçerli bir e-posta gir.');
    if (!phoneOk(v.phone)) return fail(PHONE_MSG);
    const prob = sec.passwordProblem(pw, { email: v.email, name: v.name });
    if (prob) return fail(prob);
    if (!req.body.kvkk) return fail('Kullanım koşullarını ve gizlilik metnini onaylamalısın.');
    if (db.prepare('SELECT 1 FROM users WHERE email=?').get(v.email)) return fail('Bu e-posta ile kayıtlı bir hesap var. Giriş yapmayı dene.');

    const id = db.prepare("INSERT INTO users(role,name,email,phone,password_hash,password_changed_at) VALUES('customer',?,?,?,?,datetime('now','localtime'))")
      .run(v.name, v.email, normPhone(v.phone), bcrypt.hashSync(pw, BCRYPT_COST)).lastInsertRowid;
    recordConsents(req, id, ['kullanim-kosullari', 'kvkk']);
    sec.audit(req, 'kayit', 'müşteri', id);
    await afterRegister(req, res, id, 'Hoş geldin! Hemen ilk talebini oluşturabilirsin.', safePath(req.session.returnTo) || '/');
  } catch (e) { next(e); }
});

function proFormData() {
  return {
    cities: db.prepare('SELECT * FROM cities ORDER BY name').all(),
    categories: db.prepare('SELECT * FROM categories WHERE is_active=1 ORDER BY group_name, name').all(),
  };
}

router.get('/hizmet-ver', (req, res) => {
  if (req.user && req.user.role === 'provider') return res.redirect('/pro');
  res.render('auth/provider-register', { title: 'Hizmet ver, müşteri kazan', v: { cats: [], cities: [] }, ...proFormData(), bonus: Number(getSetting('signup_bonus', 0)) });
});

router.post('/hizmet-ver', async (req, res, next) => {
  try {
    const arr = (x) => (Array.isArray(x) ? x : x ? [x] : []).map(Number).filter(Boolean);
    const v = {
      name: String(req.body.name || '').trim().replace(/\s+/g, ' ').slice(0, 80),
      business_name: String(req.body.business_name || '').trim().slice(0, 120),
      email: String(req.body.email || '').trim().toLowerCase().slice(0, 254),
      phone: String(req.body.phone || '').trim().slice(0, 20),
      city_id: Number(req.body.city_id) || null,
      years: Math.max(0, Math.min(60, Number(req.body.years) || 0)),
      bio: String(req.body.bio || '').trim().slice(0, 1500),
      cats: arr(req.body.cats),
      cities: arr(req.body.cities),
    };
    const pw = String(req.body.password || '');
    const fail = (error) => res.status(400).render('auth/provider-register', { title: 'Hizmet ver, müşteri kazan', v, error, ...proFormData(), bonus: Number(getSetting('signup_bonus', 0)) });
    if (!sec.hit('register-ip:' + req.ip, { windowMs: 60 * 60 * 1000, max: 10 }).ok) return fail('Bu bağlantıdan çok fazla kayıt denemesi yapıldı. Bir saat sonra tekrar dene.');
    if (req.body.website) return res.redirect('/'); // honeypot
    if (v.name.length < 3) return fail('Ad soyad en az 3 karakter olmalı.');
    if (v.business_name.length < 2) return fail('Firma / görünen ad gir.');
    if (!emailOk(v.email)) return fail('Geçerli bir e-posta gir.');
    if (!phoneOk(v.phone)) return fail(PHONE_MSG);
    const prob = sec.passwordProblem(pw, { email: v.email, name: v.name });
    if (prob) return fail(prob);
    if (!v.city_id) return fail('Bulunduğun şehri seç.');
    if (!v.cats.length) return fail('En az bir hizmet kategorisi seç.');
    if (!req.body.kvkk) return fail('Hizmet veren sözleşmesini ve gizlilik metnini onaylamalısın.');
    if (db.prepare('SELECT 1 FROM users WHERE email=?').get(v.email)) return fail('Bu e-posta ile kayıtlı bir hesap var. Giriş yapmayı dene.');
    { const filter = require('../filter'); const fr = filter.check([v.business_name, v.bio].join(' \n '), { context: 'public', ip: req.ip }); if (!fr.ok) return fail(fr.message.replace('Mesajın gönderilmedi', 'Başvurun kaydedilmedi') + ' İletişim bilgilerin profilinde butonlarla gösterilir.'); }

    const bonus = Number(getSetting('signup_bonus', 0));
    const autoApprove = getSetting('auto_approve_providers', '0') === '1' ? 1 : 0;
    let uid;
    db.transaction(() => {
      uid = db.prepare("INSERT INTO users(role,name,email,phone,password_hash,password_changed_at) VALUES('provider',?,?,?,?,datetime('now','localtime'))")
        .run(v.name, v.email, normPhone(v.phone), bcrypt.hashSync(pw, BCRYPT_COST)).lastInsertRowid;
      db.prepare('INSERT INTO providers(user_id,business_name,bio,city_id,years_experience,balance,approved) VALUES(?,?,?,?,?,?,?)')
        .run(uid, v.business_name, v.bio, v.city_id, v.years, bonus, autoApprove);
      if (bonus > 0) db.prepare("INSERT INTO transactions(provider_id,amount,type,note) VALUES(?,?,'topup','Hoş geldin bonusu')").run(uid, bonus);
      const insC = db.prepare('INSERT OR IGNORE INTO provider_categories VALUES(?,?)');
      v.cats.forEach((c) => insC.run(uid, c));
      const insCity = db.prepare('INSERT OR IGNORE INTO provider_cities VALUES(?,?)');
      new Set([v.city_id, ...v.cities]).forEach((c) => insCity.run(uid, c));
      recordConsents(req, uid, ['hizmet-veren-sozlesmesi', 'kullanim-kosullari', 'kvkk']);
    })();
    sec.audit(req, 'kayit', 'usta', uid);
    const ret = safePath(req.session.returnTo), after = ret && ret.startsWith('/pro/randevu') ? ret : '/pro'; // randevu sisteminden gelen oraya döner
    await afterRegister(req, res, uid, autoApprove ? 'Kaydın tamamlandı, teklif vermeye başlayabilirsin.' : 'Kaydın alındı. Profilin onaylanınca teklif verebileceksin.', after);
  } catch (e) { next(e); }
});

// ---------------------------------------------------------------- Hesabım
function securityInfo(userId) {
  const u = db.prepare('SELECT twofa, email_verified, last_login_at, last_login_ip, password_changed_at FROM users WHERE id=?').get(userId);
  const events = db.prepare("SELECT action, detail, ip, created_at FROM audit_log WHERE user_id=? AND action IN ('giris','giris_hatali','sifre_degisti','sifre_sifirlandi','iki_adim') ORDER BY id DESC LIMIT 8").all(userId);
  return { ...u, canOtp: delivery.enabled(), mode: delivery.mode(), events };
}

router.get('/hesabim', (req, res) => {
  if (!req.user) return res.redirect('/giris');
  res.render('auth/account', { title: 'Hesabım', security: securityInfo(req.user.id) });
});

router.post('/hesabim', (req, res) => {
  if (!req.user) return res.redirect('/giris');
  const u = db.prepare('SELECT * FROM users WHERE id=?').get(req.user.id);
  const name = String(req.body.name || '').trim().replace(/\s+/g, ' ').slice(0, 80);
  const phone = String(req.body.phone || '').trim();
  if (name.length < 3 || !phoneOk(phone)) {
    req.flash('error', (name.length < 3 ? 'Ad soyad en az 3 karakter olmalı.' : PHONE_MSG) + ' Hiçbir değişiklik kaydedilmedi.');
    return res.redirect('/hesabim');
  }
  if (req.body.new_password) {
    if (!sec.hit('pw-change:' + u.id, { windowMs: 15 * 60 * 1000, max: 8 }).ok) { req.flash('error', 'Çok fazla deneme. Biraz bekle.'); return res.redirect('/hesabim'); }
    if (!bcrypt.compareSync(String(req.body.old_password || '').slice(0, 200), u.password_hash)) {
      req.flash('error', 'Mevcut şifre hatalı.');
      return res.redirect('/hesabim');
    }
    const np = String(req.body.new_password);
    const prob = sec.passwordProblem(np, { email: u.email, name, min: u.role === 'admin' ? 12 : 8 });
    if (prob) { req.flash('error', prob); return res.redirect('/hesabim'); }
  }
  db.prepare('UPDATE users SET name=?, phone=? WHERE id=?').run(name, normPhone(phone), u.id);
  if (req.body.new_password) {
    const np = String(req.body.new_password);
    db.prepare("UPDATE users SET password_hash=?, password_changed_at=datetime('now','localtime') WHERE id=?").run(bcrypt.hashSync(np, BCRYPT_COST), u.id);
    const n = sec.destroyUserSessions(u.id, req.sessionID);
    sec.audit(req, 'sifre_degisti', n ? `${n} diğer oturum kapatıldı` : null);
  }
  req.flash('success', 'Bilgilerin güncellendi.');
  res.redirect('/hesabim');
});

// İki adımlı doğrulama aç/kapat (şifre gerekir)
router.post('/hesabim/guvenlik', (req, res) => {
  if (!req.user) return res.redirect('/giris');
  const u = db.prepare('SELECT * FROM users WHERE id=?').get(req.user.id);
  if (!sec.hit('pw-change:' + u.id, { windowMs: 15 * 60 * 1000, max: 8 }).ok) { req.flash('error', 'Çok fazla deneme. Biraz bekle.'); return res.redirect('/hesabim#guvenlik'); }
  if (!bcrypt.compareSync(String(req.body.password || '').slice(0, 200), u.password_hash)) { req.flash('error', 'Şifre hatalı.'); return res.redirect('/hesabim#guvenlik'); }
  if (!delivery.enabled()) { req.flash('error', 'Doğrulama kodu gönderimi şu an kullanılamıyor.'); return res.redirect('/hesabim#guvenlik'); }
  const on = req.body.twofa === '1' ? 1 : 0;
  if (u.role === 'admin' && !on) { req.flash('error', 'Yönetici hesaplarında iki adımlı doğrulama zorunludur.'); return res.redirect('/hesabim#guvenlik'); }
  db.prepare('UPDATE users SET twofa=? WHERE id=?').run(on, u.id);
  sec.audit(req, 'iki_adim', on ? 'açıldı' : 'kapatıldı');
  req.flash('success', on ? 'İki adımlı doğrulama açıldı. Girişte e-postana kod gelecek.' : 'İki adımlı doğrulama kapatıldı.');
  res.redirect('/hesabim#guvenlik');
});

module.exports = router;
module.exports.verifyGate = verifyGate;
module.exports.finishLogin = finishLogin;
