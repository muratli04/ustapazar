// Randevu e-postaları: müşteri bildirimleri, işletme bildirimi ve 24 saat / 2 saat önce hatırlatma.
// SMTP tanımlı değilse hepsi sessizce atlanır. Bağlantılar için BASE_URL kullanılır; Host başlığına yalnızca geliştirmede güvenilir.
const { db } = require('./db');
const B = require('./booking');
const delivery = require('./delivery');

const BIT_24H = 1, BIT_2H = 2; // appointments.reminded bit maskesi

// İstek bağlamında bağlantı tabanı: BASE_URL, yoksa yalnızca canlı dışında istek adresi (canlıda null: bağlantı eklenmez)
function linkBase(req) {
  if (process.env.BASE_URL) return process.env.BASE_URL.replace(/\/+$/, '');
  if (process.env.NODE_ENV !== 'production' && req) return `${req.protocol}://${req.get('host')}`;
  return null;
}

// Tek e-posta: SMTP, sınır ve gönderim kontrolü. Dönüş: true = gönderildi
async function send(to, subject, text, kind) {
  if (!to || !delivery.smtpConfigured()) return false;
  if (!B.allowMail(to, kind)) return false;
  try { await delivery.sendEmail(to, subject, text); return true; }
  catch (e) { console.error('[randevu-eposta]', e.message); return false; }
}

const whenOf = (a) => `${B.fmtDate(a.start_at)} ${a.start_at.slice(11, 16)}`;
const bizOf = (a) => a.biz_title || a.business_name || '';
const clean = (s) => String(s || '').replace(/[\r\n]+/g, ' ').trim();

// Müşterinin yazdığı ad: başlık benzeri ('Bcc: ...') ifadeler e-posta gövdesinde de yer almasın
const person = (s) => clean(s).replace(/:/g, ' ');

const CUSTOMER_SUBJECT = { created: 'Randevu talebiniz alındı', confirmed: 'Randevunuz onaylandı', cancelled: 'Randevunuz iptal edildi', cancelled_by_business: 'Randevunuz işletme tarafından iptal edildi', moved: 'Randevunuz yeniden planlandı' };

// Müşteriye durum bildirimi (hata randevuyu etkilemez)
function emailCustomer(a, kind, base) {
  try {
    if (!a || !a.customer_email) return Promise.resolve(false);
    const full = B.getByCode(a.code) || a;
    const T = CUSTOMER_SUBJECT[kind] || 'Randevu';
    const link = base ? `\n\nRandevunuzu görüntülemek, ertelemek veya iptal etmek için: ${base}/randevu/r/${a.code}` : '';
    const text = `${T}\n\n${clean(bizOf(full))}\n${clean(full.service_name)}\n${whenOf(full)}${full.address ? '\n' + clean(full.address) : ''}${link}`;
    return send(a.customer_email, `${T} - ${whenOf(full)}`, text, 'customer:' + kind).catch(() => false);
  } catch (e) { console.error('[randevu-eposta]', e.message); return Promise.resolve(false); }
}

// İşletmeye yeni randevu bildirimi (işletme e-postası: users.email)
function emailBusiness(a, base) {
  try {
    const u = db.prepare('SELECT email, name FROM users WHERE id=?').get(a.provider_id);
    if (!u || !u.email) return Promise.resolve(false);
    const day = a.start_at.slice(0, 10);
    const link = base ? `\n\nRandevuyu yönetmek için: ${base}/pro/randevu?gun=${day}` : '';
    const status = a.status === 'pending' ? 'Onayınızı bekliyor.' : 'Otomatik onaylandı.';
    const text = `Yeni randevu\n\nMüşteri: ${person(a.customer_name)}\nTelefon: ${clean(a.customer_phone)}\nHizmet: ${clean(a.service_name)}\nZaman: ${whenOf(a)}\n${status}${link}`;
    return send(u.email, `Yeni randevu - ${whenOf(a)}`, text, 'business:new').catch(() => false);
  } catch (e) { console.error('[randevu-eposta]', e.message); return Promise.resolve(false); }
}

// ---- Hatırlatmalar ----
const pad = (n) => String(n).padStart(2, '0');
const fmtLocal = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
const plusMin = (s, min) => new Date(Date.parse(s.replace(' ', 'T') + ':00Z') + min * 60000).toISOString().slice(0, 16).replace('T', ' ');
let warnedBase = false, running = false;

// now: Date ya da 'YYYY-MM-DD HH:MM' (yerel). İdempotent: her hatırlatma bit maskesiyle önce "rezerve edilir", sonra gönderilir.
async function runReminders(now) {
  const out = { sent: 0, skipped: 0, failed: 0 };
  if (!delivery.smtpConfigured()) return out;
  const base = process.env.BASE_URL ? process.env.BASE_URL.replace(/\/+$/, '') : null;
  if (!base) {
    if (!warnedBase) { warnedBase = true; console.warn('[randevu-hatirlatma] BASE_URL tanımlı değil: hatırlatma e-postaları gönderilmiyor.'); }
    return out;
  }
  const nowS = typeof now === 'string' ? now.slice(0, 16) : fmtLocal(now || new Date());
  const rows = db.prepare(`SELECT a.* FROM appointments a JOIN booking_settings s ON s.provider_id=a.provider_id
    WHERE a.status='confirmed' AND a.reminded<3 AND a.start_at>? AND a.start_at<=? AND s.reminders_on=1
      AND a.customer_email IS NOT NULL AND a.customer_email!='' ORDER BY a.start_at LIMIT 300`).all(nowS, plusMin(nowS, 24 * 60));
  const claim = db.prepare("UPDATE appointments SET reminded=reminded|? WHERE id=? AND status='confirmed' AND start_at=? AND (reminded & ?)=0");
  const unclaim = db.prepare('UPDATE appointments SET reminded=reminded & ~? WHERE id=? AND start_at=?');
  for (const a of rows) {
    const due2 = a.start_at <= plusMin(nowS, 120);
    const which = due2 && !(a.reminded & BIT_2H) ? BIT_2H : (!(a.reminded & BIT_24H) ? BIT_24H : 0);
    if (!which) continue;
    const bits = which === BIT_2H ? BIT_2H | BIT_24H : BIT_24H; // 2 saat kala 24 saatlik artık gereksiz
    const newly = bits & ~a.reminded;
    if (!claim.run(newly, a.id, a.start_at, which).changes) { out.skipped++; continue; }
    // Randevu hatırlatma penceresinden sonra alındıysa müşteri zaten yeni haber almıştır: göndermeden işaretle
    const lead = which === BIT_2H ? 120 : 24 * 60;
    if (String(a.created_at).slice(0, 16) >= plusMin(a.start_at, -lead)) { out.skipped++; continue; }
    const full = B.getByCode(a.code) || a;
    const link = `${base}/randevu/r/${a.code}`;
    const label = which === BIT_2H ? 'yaklaşık 2 saat sonra' : 'yarın';
    const text = `Merhaba ${person(a.customer_name).trim().split(' ')[0]},\n\nRandevunuzu hatırlatırız (${label}):\n\n${clean(bizOf(full))}\n${clean(full.service_name)}\n${whenOf(full)}${full.address ? '\n' + clean(full.address) : ''}\n\nRandevunuzu görüntülemek, ertelemek veya iptal etmek için: ${link}`;
    const ok = await send(a.customer_email, `Randevu hatırlatması - ${whenOf(full)}`, text, 'reminder');
    if (ok) out.sent++; else { out.failed++; unclaim.run(newly, a.id, a.start_at); } // sınır/SMTP hatası: sonraki turda tekrar denenir
  }
  return out;
}

let timer = null;
function startReminders() {
  if (timer || process.env.NODE_ENV === 'test') return null;
  const tick = () => { if (running) return; running = true; runReminders().catch((e) => console.error('[randevu-hatirlatma]', e.message)).finally(() => { running = false; }); };
  timer = setInterval(tick, 5 * 60 * 1000);
  timer.unref();
  setTimeout(tick, 15 * 1000).unref();
  return timer;
}

module.exports = { runReminders, startReminders, emailCustomer, emailBusiness, linkBase, BIT_24H, BIT_2H };
