// Güvenlik yardımcıları: denetim günlüğü, şifre politikası, oturum sonlandırma, hız sınırlama
const crypto = require('crypto');
const { db } = require('./db');

// --- Denetim günlüğü (kim, ne zaman, nereden) ---
function audit(req, action, detail, userId) {
  try {
    const uid = userId !== undefined ? userId : req && req.user ? req.user.id : null;
    const actor = req && req.user ? req.user.role : 'anon';
    db.prepare('INSERT INTO audit_log(user_id,actor,action,detail,ip) VALUES(?,?,?,?,?)')
      .run(uid, actor, action, detail ? String(detail).slice(0, 500) : null, req && req.ip ? req.ip : null);
  } catch (e) { console.error('[audit]', e.message); }
}

// --- Şifre politikası ---
const COMMON = new Set(['12345678', '123456789', '1234567890', 'password', 'password1', 'qwertyui', 'qwerty123', 'iloveyou', '11111111', '00000000',
  'abcd1234', 'abc12345', 'sifre123', 'sifre1234', 'parola123', 'kibris123', 'kktc1234', 'lefkosa123', 'girne1234', 'admin123', 'admin1234', 'demo1234',
  'merhaba123', 'galatasaray', 'fenerbahce', 'besiktas1', 'trabzon61', '123qweasd', '1q2w3e4r', 'asdfghjk', 'zxcvbnm1', 'ustada123']);

function passwordProblem(pw, { email = '', name = '', min = 8 } = {}) {
  const p = String(pw || '');
  if (p.length < min) return `Şifre en az ${min} karakter olmalı.`;
  if (p.length > 128) return 'Şifre en fazla 128 karakter olabilir.';
  if (!/[a-zA-ZçğıöşüÇĞİÖŞÜ]/.test(p) || !/\d/.test(p)) return 'Şifre en az bir harf ve bir rakam içermeli.';
  const low = p.toLowerCase();
  if (COMMON.has(low) || /^(.)\1+$/.test(p)) return 'Bu şifre çok yaygın, tahmin etmesi kolay. Lütfen başka bir şifre seç.';
  const local = String(email).split('@')[0].toLowerCase();
  if (local.length >= 4 && low.includes(local)) return 'Şifre e-posta adresini içermemeli.';
  const first = String(name).trim().split(/\s+/)[0].toLowerCase();
  if (first.length >= 4 && low === first) return 'Şifre adınla aynı olmamalı.';
  return null;
}

// --- Oturumlar ---
function destroyUserSessions(userId, exceptSid) {
  // sessions.data JSON içinde "userId":N aranır (N'den sonra , ya da } gelmeli)
  const rows = db.prepare('SELECT sid, data FROM sessions').all();
  let n = 0;
  for (const r of rows) {
    if (r.sid === exceptSid) continue;
    try { if (JSON.parse(r.data).userId === userId) { db.prepare('DELETE FROM sessions WHERE sid=?').run(r.sid); n++; } } catch (e) { /* bozuk oturum */ }
  }
  return n;
}

// --- Hız sınırlama (tek süreç, bellek içi kayan pencere) ---
const buckets = new Map();
setInterval(() => { const now = Date.now(); for (const [k, v] of buckets) if (v.reset < now) buckets.delete(k); }, 60 * 1000).unref();

// Dönüş: { ok, remaining, retryAfter }
function hit(key, { windowMs, max }) {
  const now = Date.now();
  let b = buckets.get(key);
  if (!b || b.reset < now) { b = { count: 0, reset: now + windowMs }; buckets.set(key, b); }
  b.count++;
  return { ok: b.count <= max, remaining: Math.max(0, max - b.count), retryAfter: Math.ceil((b.reset - now) / 1000) };
}
function peek(key) { const b = buckets.get(key); return b && b.reset >= Date.now() ? b.count : 0; }
function clear(key) { buckets.delete(key); }

// Express ara katmanı: limiter({ name, windowMs, max, key: (req)=>string, message, methods })
function limiter({ name, windowMs, max, key = (req) => req.ip, message = 'Çok fazla istek. Lütfen biraz bekleyip tekrar deneyin.', methods = null }) {
  return (req, res, next) => {
    if (methods && !methods.includes(req.method)) return next();
    const r = hit(`${name}:${key(req)}`, { windowMs, max });
    if (r.ok) return next();
    res.set('Retry-After', String(r.retryAfter));
    if (req.accepts(['html', 'json']) === 'json') return res.status(429).json({ error: message });
    const msg = `${message} (${Math.ceil(r.retryAfter / 60)} dk sonra tekrar dene)`;
    // Genel sınırlayıcılar şablon değişkenlerinden önce çalışır; o durumda sade bir sayfa döndür (500 olmasın)
    if (res.locals && !res.locals.util) return res.status(429).type('html').send(`<!doctype html><html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Çok fazla istek</title></head><body style="font-family:system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1rem;line-height:1.6"><h1>Çok fazla istek</h1><p>${msg.replace(/[<>&]/g, '')}</p><p><a href="/">Ana sayfaya dön</a></p></body></html>`);
    return res.status(429).render('error', { title: 'Çok fazla istek', message: `${message} (${Math.ceil(r.retryAfter / 60)} dk sonra tekrar dene)` });
  };
}

const hmac = (secret, data) => crypto.createHmac('sha256', secret).update(data).digest('hex');
function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
const secret = () => process.env.SESSION_SECRET || 'gelistirme-icin-degistir';

module.exports = { audit, passwordProblem, destroyUserSessions, hit, peek, clear, limiter, hmac, safeEqual, secret };
