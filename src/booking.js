// Randevu sistemi: uygun saat hesabı, çakışmasız randevu oluşturma, iptal / erteleme, takvim dosyası (.ics)
// Tüm saatler işletmenin yerel saatiyle 'YYYY-MM-DD HH:MM' metni olarak tutulur (saat dilimi dönüşümü yok).
const crypto = require('crypto');
const { db } = require('./db');
const { slugify } = require('./util');

const ACTIVE = "('pending','confirmed')";
const pad = (n) => String(n).padStart(2, '0');
const toMin = (hhmm) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '')); if (!m) return NaN; const t = Number(m[1]) * 60 + Number(m[2]); return Number(m[2]) < 60 && t <= 1440 ? t : NaN; };
const validTime = (s) => /^\d{2}:\d{2}$/.test(String(s || '')) && toMin(s) < 1440;
const fromMin = (m) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !Number.isNaN(Date.parse(s + 'T00:00:00Z')) && new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s;
const weekday = (date) => (new Date(date + 'T00:00:00Z').getUTCDay() + 6) % 7; // 0 = Pazartesi
const addDays = (date, n) => new Date(Date.parse(date + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
const addMinutes = (date, hhmm, add) => { const t = toMin(hhmm) + add; return { date: addDays(date, Math.floor(t / 1440)), time: fromMin(((t % 1440) + 1440) % 1440) }; };
const nowLocal = () => db.prepare("SELECT strftime('%Y-%m-%d %H:%M','now','localtime') n").get().n;
const nowPlusHours = (h) => db.prepare("SELECT strftime('%Y-%m-%d %H:%M','now','localtime', '+' || ? || ' hours') n").get(Math.max(0, Math.floor(h))).n;
const today = () => nowLocal().slice(0, 10);
const clampInt = (v, lo, hi, def) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : def; };

const DAYS_TR = ['Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi', 'Pazar'];
const STATUS_LABEL = { pending: 'Onay bekliyor', confirmed: 'Onaylandı', cancelled: 'İptal', completed: 'Tamamlandı', no_show: 'Gelmedi' };

function getSettings(pid) { return db.prepare('SELECT * FROM booking_settings WHERE provider_id=?').get(pid) || null; }
function getBySlug(slug) {
  return db.prepare(`SELECT s.*, p.business_name, p.avatar, p.approved, u.name owner_name FROM booking_settings s
    JOIN providers p ON p.user_id=s.provider_id JOIN users u ON u.id=s.provider_id
    WHERE s.slug=? AND s.enabled=1 AND s.admin_suspended=0 AND p.approved=1 AND u.is_active=1`).get(String(slug || ''));
}

function uniqueSlug(base, exceptPid) {
  let root = slugify(base) || 'isletme';
  if (['r', 'api', 'admin'].includes(root)) root += '-isletme';
  let s = root, i = 2;
  while (db.prepare('SELECT 1 FROM booking_settings WHERE slug=? AND provider_id!=?').get(s, exceptPid || 0)) s = `${root}-${i++}`;
  return s;
}

// İlk kez açılırken varsayılanlarla kurulum: tek çalışan (işletme sahibi) + hafta içi 09-18
function ensureSetup(pid) {
  let st = getSettings(pid);
  if (st) return st;
  const p = db.prepare('SELECT business_name FROM providers WHERE user_id=?').get(pid);
  db.transaction(() => {
    db.prepare('INSERT INTO booking_settings(provider_id,slug,title) VALUES(?,?,?)').run(pid, uniqueSlug(p ? p.business_name : 'isletme', pid), p ? p.business_name : null);
    const u = db.prepare('SELECT name FROM users WHERE id=?').get(pid);
    const sid = db.prepare('INSERT INTO booking_staff(provider_id,name) VALUES(?,?)').run(pid, u ? u.name : 'Çalışan').lastInsertRowid;
    for (let d = 0; d < 5; d++) db.prepare('INSERT INTO booking_hours(staff_id,weekday,start_time,end_time) VALUES(?,?,?,?)').run(sid, d, '09:00', '18:00');
  })();
  return getSettings(pid);
}

// ---- Randevu planları (gelir modeli) ----
const nowFull = () => db.prepare("SELECT datetime('now','localtime') n").get().n;
const planByCode = (code) => db.prepare('SELECT * FROM booking_plans WHERE code=?').get(code);
const plans = (onlyActive = true) => db.prepare(`SELECT * FROM booking_plans ${onlyActive ? 'WHERE is_active=1' : ''} ORDER BY sort, id`).all();
// İşletmenin geçerli planı: süresi dolmuşsa ya da hiç yoksa Ücretsiz'e düşer (süre sonunda kayıt silinmez, yalnızca etkisiz kalır)
// Sıra: ücretli plan -> ilk N ay (varsayılan 2) ücretsiz deneme (tüm özellikler) -> süresi dolmuş (yeni online randevu yok)
const trialMonths = () => Math.min(24, Math.max(0, Math.round(Number(require('./db').getSetting('booking_trial_months', '2')) || 0)));
function trialUntil(pid) {
  const st = getSettings(pid);
  if (!st) return null;
  return db.prepare("SELECT datetime(?, '+' || ? || ' months') u").get(st.created_at, trialMonths()).u;
}
const EXPIRED = { id: 0, code: 'expired', name: 'Süresi doldu', max_staff: 1, max_appts: 0, price_month: 0, price_half: 0, price_year: 0 };
function currentPlan(pid) {
  const st = getSettings(pid);
  if (st && st.plan_id && st.plan_until && st.plan_until > nowFull()) {
    const p = db.prepare('SELECT * FROM booking_plans WHERE id=?').get(st.plan_id);
    if (p) return p;
  }
  const tu = trialUntil(pid);
  if (tu && tu > nowFull()) return planByCode('free') || { id: 0, code: 'free', name: 'Ücretsiz deneme', max_staff: null, max_appts: null, price_month: 0, price_half: 0, price_year: 0 };
  return EXPIRED;
}
const PERIODS = { ay: 1, '6ay': 6, yil: 12 };
const periodMonths = (p) => PERIODS[p] || 1;
const planPrice = (plan, months) => (months === 12 ? plan.price_year : months === 6 ? plan.price_half : plan.price_month) || 0;
const monthOf = (date) => String(date).slice(0, 7);
// İptal edilenler sayılmaz; manuel randevular sayılır
const monthCount = (pid, ym) => db.prepare("SELECT COUNT(*) c FROM appointments WHERE provider_id=? AND status!='cancelled' AND substr(start_at,1,7)=?").get(pid, ym).c;
const activeStaffCount = (pid) => db.prepare('SELECT COUNT(*) c FROM booking_staff WHERE provider_id=? AND is_active=1').get(pid).c;
function planUsage(pid) {
  const plan = currentPlan(pid), st = getSettings(pid);
  const tu = trialUntil(pid), trial = plan.code === 'free', expired = plan.code === 'expired';
  const until = trial ? tu : (st && st.plan_id === plan.id ? st.plan_until : null);
  const daysLeft = until ? Math.max(0, Math.ceil((Date.parse(until.replace(' ', 'T') + 'Z') - Date.parse(nowFull().replace(' ', 'T') + 'Z')) / 86400000)) : 0;
  return { plan, until, trial, expired, trialEnded: expired, daysLeft, staff: activeStaffCount(pid), appts: monthCount(pid, today().slice(0, 7)) };
}
function canAddStaff(pid) { const p = currentPlan(pid); return p.max_staff == null || activeStaffCount(pid) < p.max_staff; }
function monthFull(pid, date) { const p = currentPlan(pid); return p.max_appts != null && monthCount(pid, monthOf(date)) >= p.max_appts; }
// Plan satın alımı uygulanır (aynı plan sürerken süre uzar, farklı plana geçişte yeni süre başlar)
function applyPlan(pid, planId, months) {
  ensureSetup(pid);
  const st = getSettings(pid), m = [1, 6, 12].includes(months) ? months : 1;
  const tu = trialUntil(pid), now = nowFull();
  // Farklı plana geçişte eski planın kalan ücretli günleri, günlük değer oranıyla yeni plana günlük çevrilir (ödenen süre kaybolmaz)
  let carryDays = 0;
  if (st.plan_id && st.plan_id !== planId && st.plan_until && st.plan_until > now) {
    const oldP = db.prepare('SELECT * FROM booking_plans WHERE id=?').get(st.plan_id), newP = db.prepare('SELECT * FROM booking_plans WHERE id=?').get(planId);
    const left = (Date.parse(st.plan_until.replace(' ', 'T') + 'Z') - Date.parse(now.replace(' ', 'T') + 'Z')) / 86400000;
    const oldDaily = oldP && oldP.price_month > 0 ? oldP.price_month / 30 : 0, newPrice = newP ? planPrice(newP, m) : 0, newDaily = newPrice > 0 ? newPrice / (m * 30) : 0;
    if (oldDaily > 0 && newDaily > 0) carryDays = Math.min(365, Math.max(0, Math.floor(left * oldDaily / newDaily)));
  }
  // Aynı plan sürerken süre uzar; deneme sürüyorsa ücretli süre deneme bittikten sonra başlar (deneme günleri kaybolmaz)
  const base = st.plan_id === planId && st.plan_until && st.plan_until > now ? st.plan_until : (tu && tu > now && !(st.plan_until && st.plan_until > now) ? tu : now);
  let until = db.prepare("SELECT datetime(?, '+' || ? || ' months') u").get(base, m).u;
  if (carryDays > 0) until = db.prepare("SELECT datetime(?, '+' || ? || ' days') u").get(until, carryDays).u;
  db.prepare('UPDATE booking_settings SET plan_id=?, plan_until=? WHERE provider_id=?').run(planId, until, pid);
  return until;
}

// E-posta kötüye kullanımına karşı: aynı adrese saatte en fazla 5 randevu bildirimi
const MAIL_PER_HOUR = 5;
function allowMail(email, kind) {
  const e = String(email || '').trim().toLowerCase();
  if (!e) return false;
  return db.transaction(() => {
    db.prepare("DELETE FROM booking_mail_log WHERE created_at < datetime('now','localtime','-1 day')").run();
    const c = db.prepare("SELECT COUNT(*) c FROM booking_mail_log WHERE email=? AND created_at >= datetime('now','localtime','-1 hour')").get(e).c;
    if (c >= MAIL_PER_HOUR) return false;
    db.prepare('INSERT INTO booking_mail_log(email,kind) VALUES(?,?)').run(e, kind || null);
    return true;
  })();
}

function servicesOf(pid, onlyActive = true) {
  return db.prepare(`SELECT * FROM booking_services WHERE provider_id=? ${onlyActive ? 'AND is_active=1' : ''} ORDER BY sort, id`).all(pid);
}
function staffOf(pid, onlyActive = true) {
  const rows = db.prepare(`SELECT * FROM booking_staff WHERE provider_id=? ${onlyActive ? 'AND is_active=1' : ''} ORDER BY sort, id`).all(pid);
  const sv = db.prepare('SELECT service_id FROM booking_staff_services WHERE staff_id=?');
  const hr = db.prepare('SELECT * FROM booking_hours WHERE staff_id=? ORDER BY weekday, start_time');
  rows.forEach((r) => { r.service_ids = sv.all(r.id).map((x) => x.service_id); r.hours = hr.all(r.id); });
  return rows;
}
// Çalışanın hizmet eşlemesi boşsa tüm hizmetleri yapabilir kabul edilir
const staffDoes = (staff, serviceId) => !staff.service_ids.length || staff.service_ids.includes(serviceId);

// Tüm gün kapalı mı? (saat belirtilmemiş izinler)
function dayOff(pid, staffId, date) {
  return !!db.prepare('SELECT 1 FROM booking_timeoff WHERE provider_id=? AND (staff_id IS NULL OR staff_id=?) AND start_time IS NULL AND ? BETWEEN date_from AND date_to').get(pid, staffId, date);
}
// O gün için saat bazlı kapatmalar: [{s,e}] (tam tarih-saat metni)
function blockedIntervals(pid, staffId, date) {
  return db.prepare('SELECT start_time, end_time FROM booking_timeoff WHERE provider_id=? AND (staff_id IS NULL OR staff_id=?) AND start_time IS NOT NULL AND end_time IS NOT NULL AND ? BETWEEN date_from AND date_to').all(pid, staffId, date)
    .filter((r) => !Number.isNaN(toMin(r.start_time)) && !Number.isNaN(toMin(r.end_time)))
    .map((r) => ({ s: `${date} ${r.start_time}`, e: `${date} ${r.end_time}` }));
}

// Bir ya da birkaç hizmeti tek bir "bileşik hizmet" olarak birleştirir: süreler toplanır, tampon en büyüğüdür.
// Dönüş: { ids, names, duration_min, buffer_min, price (bilinmeyen varsa null), at_customer } ya da null
function resolveServices(pid, input) {
  const ids = [...new Set([].concat(input == null ? [] : input).map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 8);
  if (!ids.length) return null;
  const rows = ids.map((id) => db.prepare('SELECT * FROM booking_services WHERE id=? AND provider_id=? AND is_active=1').get(id, pid));
  if (rows.some((r) => !r)) return null;
  const locs = new Set(rows.map((r) => (r.at_customer ? 1 : 0)));
  return {
    ids, id: ids[0], rows, mixed: locs.size > 1, at_customer: locs.has(1) ? 1 : 0,
    name: rows.map((r) => r.name).join(' + ').slice(0, 200),
    duration_min: rows.reduce((a, r) => a + r.duration_min, 0), buffer_min: Math.max(...rows.map((r) => r.buffer_min || 0)),
    price: rows.some((r) => r.price == null) ? (rows.every((r) => r.price == null) ? null : rows.reduce((a, r) => a + (r.price || 0), 0)) : rows.reduce((a, r) => a + r.price, 0),
  };
}

// Bir çalışan için tarihte boş başlangıç saatleri. exceptId: erteleme sırasında kendi randevusunu yok say
function slotsForStaff(st, staff, svc, date, exceptId = 0) {
  if (!isDate(date)) return [];
  const minStart = nowPlusHours(st.min_notice_hours);
  if (date > addDays(today(), clampInt(st.max_days_ahead, 1, 3650, 60))) return [];
  if (date < today() || dayOff(st.provider_id, staff.id, date)) return [];
  const step = clampInt(st.slot_step, 5, 120, 15);
  const block = svc.duration_min + (svc.buffer_min || 0);
  const busy = db.prepare(`SELECT start_at, block_end FROM appointments WHERE staff_id=? AND status IN ${ACTIVE} AND id!=? AND substr(start_at,1,10)<=? AND substr(block_end,1,10)>=?`).all(staff.id, exceptId, date, date)
    .map((a) => ({ s: a.start_at, e: a.block_end }));
  const blocks = blockedIntervals(st.provider_id, staff.id, date);
  const out = [];
  for (const h of staff.hours.filter((x) => x.weekday === weekday(date))) {
    const a = toMin(h.start_time), b = toMin(h.end_time);
    if (!(a < b)) continue;
    for (let t = a; t + svc.duration_min <= b; t += step) {
      const start = `${date} ${fromMin(t)}`;
      if (start < minStart) continue;
      const e = addMinutes(date, fromMin(t), block);
      const end = `${e.date} ${e.time}`;
      if (busy.some((x) => start < x.e && end > x.s)) continue;
      if (blocks.some((x) => start < x.e && `${e.date} ${fromMin(t + svc.duration_min)}` > x.s)) continue; // saat bazlı kapatma
      out.push(fromMin(t));
    }
  }
  return out;
}

// Çekirdek: svc = { ids?, duration_min, buffer_min }. checkSkills: çalışan tüm hizmetleri yapabilmeli
function slotsCore(pid, svc, staffId, date, exceptId, checkSkills) {
  const st = getSettings(pid);
  if (!st || !st.enabled || st.admin_suspended) return [];
  if (currentPlan(pid).code === 'expired') return [];
  let list = staffOf(pid);
  if (checkSkills) list = list.filter((s) => (svc.ids || []).every((id) => staffDoes(s, id)));
  if (staffId) list = list.filter((s) => s.id === Number(staffId));
  const load = db.prepare(`SELECT COUNT(*) c FROM appointments WHERE staff_id=? AND substr(start_at,1,10)=? AND status IN ${ACTIVE}`);
  const best = new Map();
  for (const s of list) {
    const l = load.get(s.id, date).c;
    for (const time of slotsForStaff(st, s, svc, date, exceptId)) {
      const cur = best.get(time);
      if (!cur || l < cur.load) best.set(time, { time, staffId: s.id, load: l });
    }
  }
  return [...best.values()].sort((a, b) => (a.time < b.time ? -1 : 1)).map(({ time, staffId: sid }) => ({ time, staffId: sid }));
}

// staffId yoksa: herhangi biri. serviceId: tek id ya da id dizisi. Dönüş: [{ time, staffId }]
function availableSlots(pid, serviceId, staffId, date, exceptId = 0) {
  const svc = resolveServices(pid, serviceId);
  if (!svc || svc.mixed) return [];
  return slotsCore(pid, svc, staffId, date, exceptId, true);
}

// Önümüzdeki günlerde en az bir boş saati olan tarihler (takvimde işaretlemek için)
function openDates(pid, serviceId, staffId, days) {
  const st = getSettings(pid);
  if (!st) return [];
  const out = [];
  const n = Math.min(days || 365, clampInt(st.max_days_ahead, 1, 365, 60));
  for (let i = 0; i <= n; i++) { const d = addDays(today(), i); if (availableSlots(pid, serviceId, staffId, d).length) out.push(d); }
  return out;
}

const newCode = () => crypto.randomBytes(9).toString('base64url');

const normPhone = (p) => String(p || '').replace(/[^\d+]/g, '');

// Gelmeme engeli: aynı telefon/e-postayla N kez gelmeyen müşteri bu işletmeden yeni randevu alamaz
function isBlocked(st, phone, email) {
  if (!st.block_no_show) return false;
  const c = db.prepare(`SELECT COUNT(*) c FROM appointments WHERE provider_id=? AND status='no_show' AND (customer_phone=? OR (?!='' AND customer_email=?))`)
    .get(st.provider_id, phone, email || '', email || '').c;
  return c >= st.block_no_show;
}

// Çakışmasız randevu oluştur. serviceId: id ya da id dizisi. Hata: Error(message) (kullanıcıya gösterilebilir)
function createAppointment({ pid, serviceId, staffId, date, time, name, phone, email, note, customerId, address }) {
  return db.transaction(() => {
    const st = getSettings(pid);
    if (!st || !st.enabled || st.admin_suspended) throw new Error('Bu işletme şu an randevu almıyor.');
    if (currentPlan(pid).code === 'expired') throw new Error('Bu işletmenin online randevu süresi dolmuş. Lütfen işletmeyi arayın.');
    const svc = resolveServices(pid, serviceId);
    if (!svc) throw new Error('Hizmet bulunamadı.');
    if (svc.mixed) throw new Error('İşletmede ve adreste verilen hizmetleri aynı randevuda seçemezsin. Lütfen ayrı randevu al.');
    const addr = String(address || '').replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').trim().slice(0, 250);
    if (svc.at_customer && addr.length < 8) throw new Error('Hizmet senin adresinde verilecek. Lütfen mahalle, sokak ve kapı numarasıyla açık adresini yaz.');
    if (!isDate(date) || !validTime(time)) throw new Error('Geçersiz tarih veya saat.');
    if (isBlocked(st, phone, email)) throw new Error('Bu işletmeden online randevu alamıyorsunuz. Lütfen işletmeyi arayın.');
    if (isDate(date) && monthFull(pid, date)) throw new Error('Bu işletme bu ay randevu kabul edemiyor, lütfen arayın.');
    // Seçilen saatte gerçekten boş mu? (yarış durumuna karşı aynı işlemde yeniden hesaplanır)
    const free = slotsCore(pid, svc, staffId || null, date, 0, true).find((s) => s.time === time);
    if (!free) throw new Error('Bu saat artık müsait değil. Lütfen başka bir saat seçin.');
    const start = `${date} ${time}`;
    const e = addMinutes(date, time, svc.duration_min), b = addMinutes(date, time, svc.duration_min + (svc.buffer_min || 0));
    const code = newCode();
    const status = st.auto_confirm ? 'confirmed' : 'pending';
    try {
      const id = db.prepare(`INSERT INTO appointments(code,provider_id,staff_id,service_id,customer_id,customer_name,customer_phone,customer_email,note,service_name,price,start_at,end_at,block_end,status,location_type,customer_address,service_ids)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(code, pid, free.staffId, svc.id, customerId || null, name, phone, email || null, note || null, svc.name, svc.price, start, `${e.date} ${e.time}`, `${b.date} ${b.time}`, status,
        svc.at_customer ? 'customer' : 'business', svc.at_customer ? addr : null, JSON.stringify(svc.ids)).lastInsertRowid;
      return db.prepare('SELECT * FROM appointments WHERE id=?').get(id);
    } catch (err) {
      if (/UNIQUE/i.test(String(err.message))) throw new Error('Bu saat az önce başkası tarafından alındı. Lütfen başka bir saat seçin.');
      throw err;
    }
  })();
}

function getByCode(code) {
  return db.prepare(`SELECT a.*, s.title biz_title, s.slug, s.address, s.cancel_hours, s.min_notice_hours, p.business_name, st.name staff_name
    FROM appointments a JOIN booking_settings s ON s.provider_id=a.provider_id JOIN providers p ON p.user_id=a.provider_id JOIN booking_staff st ON st.id=a.staff_id
    WHERE a.code=?`).get(String(code || ''));
}

function canCustomerChange(a) {
  if (!['pending', 'confirmed'].includes(a.status)) return false;
  return a.start_at >= nowPlusHours(a.cancel_hours);
}

function cancelAppointment(id, by) {
  const r = db.prepare(`UPDATE appointments SET status='cancelled', cancelled_by=? WHERE id=? AND status IN ${ACTIVE}`).run(by, id);
  return r.changes > 0;
}

const minutesBetween = (a, b) => (Date.parse(b.replace(' ', 'T') + ':00Z') - Date.parse(a.replace(' ', 'T') + ':00Z')) / 60000;
// Erteleme: yeni saat müsaitse aynı randevuyu taşır (süre ve tampon randevunun kendisinden alınır; çok hizmetli randevular dahil)
function rescheduleAppointment(a, date, time) {
  return db.transaction(() => {
    if (!isDate(date) || !validTime(time)) throw new Error('Geçersiz tarih veya saat.');
    const dur = minutesBetween(a.start_at, a.end_at), buf = minutesBetween(a.end_at, a.block_end);
    const svc = { duration_min: dur, buffer_min: buf };
    const free = slotsCore(a.provider_id, svc, a.staff_id, date, a.id, false).find((s) => s.time === time);
    if (!free) throw new Error('Seçtiğiniz saat müsait değil.');
    if (monthOf(date) !== monthOf(a.start_at) && monthFull(a.provider_id, date)) throw new Error('Bu işletme o ay randevu kabul edemiyor, lütfen arayın.');
    const e = addMinutes(date, time, dur), b = addMinutes(date, time, dur + buf);
    try {
      db.prepare("UPDATE appointments SET start_at=?, end_at=?, block_end=?, reminded=0, status=CASE WHEN status='pending' THEN 'pending' ELSE 'confirmed' END WHERE id=?")
        .run(`${date} ${time}`, `${e.date} ${e.time}`, `${b.date} ${b.time}`, a.id);
    } catch (err) { if (/UNIQUE/i.test(String(err.message))) throw new Error('Bu saat az önce alındı.'); throw err; }
    return true;
  })();
}

// İşletme tarafı elle randevu: kurallar (min süre, geçmiş) uygulanmaz ama çakışma kontrol edilir
function createManual({ pid, serviceId, staffId, date, time, name, phone, note, address }) {
  return db.transaction(() => {
    const svc = resolveServices(pid, serviceId);
    const staff = db.prepare('SELECT * FROM booking_staff WHERE id=? AND provider_id=?').get(staffId, pid);
    if (!svc || !staff || !isDate(date) || !validTime(time)) throw new Error('Hizmet, çalışan, tarih ve saat zorunlu.');
    if (svc.mixed) throw new Error('İşletmede ve adreste verilen hizmetler aynı randevuda olamaz.');
    if (monthFull(pid, date)) throw new Error('Bu ayın randevu sınırına ulaştın. Planını yükselterek devam edebilirsin.');
    const start = `${date} ${time}`;
    const e = addMinutes(date, time, svc.duration_min), b = addMinutes(date, time, svc.duration_min + (svc.buffer_min || 0));
    const clash = db.prepare(`SELECT 1 FROM appointments WHERE staff_id=? AND status IN ${ACTIVE} AND ? < block_end AND ? > start_at`).get(staff.id, start, `${b.date} ${b.time}`);
    if (clash) throw new Error('Bu saatte çalışanın başka randevusu var.');
    const id = db.prepare(`INSERT INTO appointments(code,provider_id,staff_id,service_id,customer_name,customer_phone,note,service_name,price,start_at,end_at,block_end,status,location_type,customer_address,service_ids)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,'confirmed',?,?,?)`).run(newCode(), pid, staff.id, svc.id, name, phone || '-', note || null, svc.name, svc.price, start, `${e.date} ${e.time}`, `${b.date} ${b.time}`,
      svc.at_customer ? 'customer' : 'business', svc.at_customer ? String(address || '').trim().slice(0, 250) || null : null, JSON.stringify(svc.ids)).lastInsertRowid;
    return id;
  })();
}

// RFC 5545 takvim dosyası. Saatler "yüzer" (yerel) olarak yazılır.
function ics(a) {
  const esc = (s) => String(s || '').replace(/[\\;,]/g, (c) => '\\' + c).replace(/\r\n|\r|\n/g, '\\n');
  const f = (s) => { const d = s.replace(/[-: ]/g, ''); return d.slice(0, 8) + 'T' + d.slice(8, 12) + '00'; };
  const stamp = new Date().toISOString().replace(/[-:]|\.\d+/g, '');
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//yapacayik//randevu//TR', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'BEGIN:VEVENT',
    `UID:${a.code}@yapacayik.com`, `DTSTAMP:${stamp}`, `DTSTART:${f(a.start_at)}`, `DTEND:${f(a.end_at)}`,
    `SUMMARY:${esc(a.service_name + ' - ' + (a.biz_title || a.business_name || ''))}`, `LOCATION:${esc(a.location_type === 'customer' ? a.customer_address : a.address)}`, 'END:VEVENT', 'END:VCALENDAR'].join('\r\n') + '\r\n';
}

const fmtDate = (d) => { const [y, m, dd] = String(d).slice(0, 10).split('-'); return `${dd}.${m}.${y}`; };

module.exports = {
  resolveServices, blockedIntervals,
  DAYS_TR, STATUS_LABEL, getSettings, getBySlug, uniqueSlug, ensureSetup, servicesOf, staffOf, staffDoes, availableSlots, openDates,
  createAppointment, createManual, getByCode, canCustomerChange, cancelAppointment, rescheduleAppointment, ics, normPhone, isBlocked,
  plans, planByCode, currentPlan, planUsage, trialUntil, trialMonths, periodMonths, planPrice, PERIODS, canAddStaff, monthFull, monthCount, activeStaffCount, applyPlan, allowMail, MAIL_PER_HOUR, nowFull,
  isDate, validTime, toMin, fromMin, addDays, weekday, today, nowLocal, clampInt, fmtDate,
};
