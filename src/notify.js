// Anlık bildirimler: yeni talep -> uygun ustalara (e-posta / SMS), yeni teklif -> müşteriye (e-posta).
// Kanal yapılandırılmamışsa (SMTP/SMS yok) sessizce atlanır. Telefon/e-posta gibi iletişim bilgisi bildirimde ASLA yer almaz.
const { db } = require('./db');
const delivery = require('./delivery');

const SITE = () => process.env.SITE_NAME || 'yapacayik';
const base = () => (process.env.BASE_URL ? process.env.BASE_URL.replace(/\/+$/, '') : null);
const clean = (s) => String(s || '').replace(/[\r\n]+/g, ' ').trim();
const PER_HOUR = 12; // bir ustaya saatte en fazla bu kadar talep bildirimi
const fmtTL = (n) => Number(n || 0).toLocaleString('tr-TR');

// Saatlik sınır: booking_mail_log tablosu paylaşılır (kind ile ayrılır)
function allow(key, kind, limit) {
  return db.transaction(() => {
    const c = db.prepare("SELECT COUNT(*) c FROM booking_mail_log WHERE email=? AND kind=? AND created_at >= datetime('now','localtime','-1 hour')").get(key, kind).c;
    if (c >= limit) return false;
    db.prepare('INSERT INTO booking_mail_log(email,kind) VALUES(?,?)').run(key, kind);
    return true;
  })();
}

async function email(to, subject, text) {
  if (!to || !delivery.smtpConfigured()) return false;
  try { await delivery.sendEmail(to, subject, text); return true; } catch (e) { console.error('[bildirim-eposta]', e.message); return false; }
}
async function sms(phone, text) {
  if (!phone || !delivery.smsProvider()) return false;
  try { await delivery.sendSms(phone, text); return true; } catch (e) { console.error('[bildirim-sms]', e.message); return false; }
}

// Talebi görebilecek, bildirimi açık, onaylı ustalar
function recipients(r) {
  return db.prepare(`SELECT u.id, u.name, u.email, u.phone, u.notify_email, u.notify_sms, p.business_name
    FROM providers p JOIN users u ON u.id=p.user_id
    WHERE p.approved=1 AND u.is_active=1 AND (u.notify_email=1 OR u.notify_sms=1)
      AND p.user_id IN (SELECT provider_id FROM provider_categories WHERE category_id=?)
      AND p.user_id IN (SELECT provider_id FROM provider_cities WHERE city_id=?)
      AND p.user_id!=?`).all(r.category_id, r.city_id, r.customer_id);
}

async function notifyRequest(r) {
  const b = base();
  const where = [r.district_name, r.city_name].filter(Boolean).join(', ');
  const det = clean(r.details).replace(/(\+?\d[\d\s().-]{6,}\d)|\S+@\S+/g, '•••'); // olası telefon / e-posta maskelenir
  const snippet = det.slice(0, 140) + (det.length > 140 ? '…' : '');
  const link = b ? `${b}/pro/talep/${r.id}` : null;
  let sent = 0;
  for (const u of recipients(r)) {
    if (!allow('u' + u.id, 'req-notify', PER_HOUR)) continue;
    const first = clean(u.name).split(' ')[0];
    if (u.notify_email && u.email) {
      const text = `Merhaba ${first},\n\nBölgende yeni bir talep var:\n\n${r.cat_name} - ${where}\n${r.when_text ? 'Zaman: ' + clean(r.when_text) + '\n' : ''}${r.budget ? 'Bütçe: ' + clean(r.budget) + '\n' : ''}"${snippet}"\n\n${link ? 'Teklif vermek için: ' + link : SITE() + ' panelinden talebi görebilirsin.'}\n\nİlk teklif veren ustaların seçilme şansı daha yüksek. Bildirimleri Profil sayfandan kapatabilirsin.`;
      if (await email(u.email, `Yeni talep: ${r.cat_name} - ${where}`, text)) sent++;
    }
    if (u.notify_sms && u.phone) {
      if (await sms(u.phone, `${SITE()}: ${where} bölgesinde yeni ${r.cat_name} talebi.${link ? ' ' + link : ''}`)) sent++;
    }
  }
  return sent;
}

let running = false;
// Bildirimi gitmemiş, müşterisi doğrulanmış açık talepleri tarar (idempotent: önce talep "alınır", sonra gönderilir)
async function runNotify() {
  const out = { requests: 0, sent: 0 };
  if (running || (!delivery.smtpConfigured() && !delivery.smsProvider())) return out;
  running = true;
  try {
    const rows = db.prepare(`SELECT r.*, c.name cat_name, ci.name city_name, d.name district_name
      FROM requests r JOIN categories c ON c.id=r.category_id JOIN cities ci ON ci.id=r.city_id
      LEFT JOIN districts d ON d.id=r.district_id JOIN users u ON u.id=r.customer_id
      WHERE r.status='open' AND r.notified_at IS NULL AND u.email_verified=1
        AND r.created_at > datetime('now','localtime','-2 days') ORDER BY r.id LIMIT 30`).all();
    const claim = db.prepare("UPDATE requests SET notified_at=datetime('now','localtime') WHERE id=? AND notified_at IS NULL");
    for (const r of rows) {
      if (!claim.run(r.id).changes) continue;
      out.requests++;
      out.sent += await notifyRequest(r).catch((e) => { console.error('[bildirim]', e.message); return 0; });
    }
  } finally { running = false; }
  return out;
}

// Müşteriye: talebine yeni teklif geldi (iletişim bilgisi yok; panele yönlendirir)
async function notifyQuote(quoteId) {
  try {
    const q = db.prepare(`SELECT q.price, r.id rid, r.customer_id, c.name cat_name, p.business_name, u.email, u.name, u.notify_email
      FROM quotes q JOIN requests r ON r.id=q.request_id JOIN categories c ON c.id=r.category_id
      JOIN providers p ON p.user_id=q.provider_id JOIN users u ON u.id=r.customer_id WHERE q.id=?`).get(quoteId);
    if (!q || !q.email || q.notify_email === 0) return false;
    if (!allow('c' + q.customer_id, 'quote-notify', 20)) return false;
    const b = base();
    const text = `Merhaba ${clean(q.name).split(' ')[0]},\n\n${q.cat_name} talebine yeni bir teklif geldi:\n\n${clean(q.business_name)} - ${fmtTL(q.price)} TL\n\n${b ? 'Teklifleri karşılaştırmak için: ' + b + '/talep/' + q.rid : SITE() + ' hesabından teklifleri görebilirsin.'}`;
    return await email(q.email, `Talebine yeni teklif geldi: ${clean(q.business_name)}`, text);
  } catch (e) { console.error('[bildirim]', e.message); return false; }
}

let timer = null;
function startNotify() {
  if (timer || process.env.NODE_ENV === 'test') return null;
  timer = setInterval(() => runNotify().catch((e) => console.error('[bildirim]', e.message)), 60 * 1000);
  timer.unref();
  return timer;
}

module.exports = { runNotify, notifyQuote, startNotify, recipients };
