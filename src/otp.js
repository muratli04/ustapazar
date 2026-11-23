// Tek kullanımlık doğrulama kodları (OTP): üretim, gönderim, doğrulama.
// Güvenlik: 6 haneli kriptografik rastgele kod; veritabanında yalnızca HMAC saklanır; 10 dk geçerli; en fazla 5 deneme;
// kod başına tek kullanım; kullanıcı+amaç başına 60 sn bekleme ve saatte 5 gönderim; IP başına günde 30 gönderim.
const crypto = require('crypto');
const { db } = require('./db');
const delivery = require('./delivery');
const sec = require('./security');

const TTL_MIN = 10;
const MAX_ATTEMPTS = 5;
const COOLDOWN_SEC = 60;
const PER_HOUR = 5;
const PER_IP_DAY = 30;

const hash = (userId, purpose, code) => sec.hmac(sec.secret() + ':otp', `${userId}|${purpose}|${code}`);

// Kod üret ve gönder. { ok, error?, wait?, channel?, target?, devCode? }
async function issue(user, purpose, ip) {
  if (!delivery.enabled()) return { ok: false, error: 'Doğrulama kodu gönderimi şu an kullanılamıyor. Lütfen destek ile iletişime geç.' };
  const last = db.prepare("SELECT CAST((julianday('now','localtime') - julianday(created_at)) * 86400 AS INTEGER) s FROM otp_codes WHERE user_id=? AND purpose=? ORDER BY id DESC LIMIT 1").get(user.id, purpose);
  if (last && last.s < COOLDOWN_SEC) return { ok: false, wait: COOLDOWN_SEC - last.s, error: `Yeni kod için ${COOLDOWN_SEC - last.s} saniye bekle.` };
  const hourly = db.prepare("SELECT COUNT(*) c FROM otp_codes WHERE user_id=? AND purpose=? AND created_at > datetime('now','localtime','-1 hour')").get(user.id, purpose).c;
  if (hourly >= PER_HOUR) return { ok: false, error: 'Bu işlem için saatlik kod sınırına ulaştın. Bir saat sonra tekrar dene.' };
  if (ip) {
    const daily = db.prepare("SELECT COUNT(*) c FROM otp_codes WHERE ip=? AND created_at > datetime('now','localtime','-1 day')").get(ip).c;
    if (daily >= PER_IP_DAY) return { ok: false, error: 'Bu bağlantıdan çok fazla kod istendi. Yarın tekrar dene.' };
  }
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  // Aynı amaçla önceki kullanılmamış kodlar geçersiz olur
  db.prepare("UPDATE otp_codes SET used_at=datetime('now','localtime') WHERE user_id=? AND purpose=? AND used_at IS NULL").run(user.id, purpose);
  const target = delivery.mode() === 'sms' ? user.phone : user.email;
  const id = db.prepare(`INSERT INTO otp_codes(user_id,purpose,target,code_hash,expires_at,ip)
    VALUES(?,?,?,?,datetime('now','localtime','+${TTL_MIN} minutes'),?)`).run(user.id, purpose, target, hash(user.id, purpose, code), ip || null).lastInsertRowid;
  try {
    const r = await delivery.sendCode({ user, purpose, code, minutes: TTL_MIN });
    return { ok: true, ...r };
  } catch (e) {
    db.prepare('DELETE FROM otp_codes WHERE id=?').run(id);
    console.error('[otp] gönderilemedi:', e.message);
    return { ok: false, error: 'Kod gönderilemedi. Birkaç dakika sonra tekrar dene.' };
  }
}

// Kodu doğrula. { ok, error?, locked? }
function verify(userId, purpose, input) {
  const code = String(input || '').replace(/\D/g, '');
  const row = db.prepare("SELECT * FROM otp_codes WHERE user_id=? AND purpose=? AND used_at IS NULL ORDER BY id DESC LIMIT 1").get(userId, purpose);
  if (!row) return { ok: false, error: 'Geçerli bir kod yok. Yeni kod iste.' };
  if (db.prepare("SELECT ? < datetime('now','localtime') x").get(row.expires_at).x) return { ok: false, error: 'Kodun süresi dolmuş. Yeni kod iste.' };
  if (row.attempts >= MAX_ATTEMPTS) return { ok: false, locked: true, error: 'Çok fazla yanlış deneme. Yeni kod iste.' };
  db.prepare('UPDATE otp_codes SET attempts=attempts+1 WHERE id=?').run(row.id);
  if (code.length !== 6 || !sec.safeEqual(hash(userId, purpose, code), row.code_hash)) {
    const left = MAX_ATTEMPTS - row.attempts - 1;
    return { ok: false, error: left > 0 ? `Kod hatalı. ${left} deneme hakkın kaldı.` : 'Kod hatalı. Deneme hakkın bitti, yeni kod iste.', locked: left <= 0 };
  }
  db.prepare("UPDATE otp_codes SET used_at=datetime('now','localtime') WHERE id=?").run(row.id);
  return { ok: true };
}

// Süresi geçen kodları temizle
setInterval(() => { try { db.prepare("DELETE FROM otp_codes WHERE created_at < datetime('now','localtime','-2 days')").run(); } catch (e) { /* yoksay */ } }, 6 * 3600 * 1000).unref();

module.exports = { issue, verify, TTL_MIN, MAX_ATTEMPTS, COOLDOWN_SEC };
