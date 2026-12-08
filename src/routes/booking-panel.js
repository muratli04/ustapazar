// Randevu yönetimi (işletme / usta paneli): takvim, hizmetler, çalışanlar ve saatler, izinler, ayarlar
const express = require('express');
const { db } = require('../db');
const { requireRole } = require('../middleware');
const B = require('../booking');
const filter = require('../filter');
const R = require('../booking-reminders');
const pay = require('../payments');
const sec = require('../security');
const router = express.Router();
router.use(requireRole('provider'));
// Tüm sayfalarda plan / deneme durumu şeridi
router.use((req, res, next) => { try { B.ensureSetup(req.user.id); res.locals.planInfo = B.planUsage(req.user.id); } catch (e) { /* plan bilgisi yoksa şerit gösterilmez */ } next(); });

const back = (res, to) => res.redirect('/pro/randevu' + (to || ''));
const str = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
const ownStaff = (pid, id) => db.prepare('SELECT * FROM booking_staff WHERE id=? AND provider_id=?').get(Number(id), pid);
const ownService = (pid, id) => db.prepare('SELECT * FROM booking_services WHERE id=? AND provider_id=?').get(Number(id), pid);

// ---- Takvim ----
router.get('/', (req, res) => {
  const st = B.ensureSetup(req.user.id);
  const day = B.isDate(req.query.gun) ? req.query.gun : B.today();
  const rows = db.prepare(`SELECT a.*, s.name staff_name FROM appointments a JOIN booking_staff s ON s.id=a.staff_id
    WHERE a.provider_id=? AND substr(a.start_at,1,10)=? ORDER BY a.start_at`).all(req.user.id, day);
  const blocks = db.prepare(`SELECT t.*, s.name staff_name FROM booking_timeoff t LEFT JOIN booking_staff s ON s.id=t.staff_id WHERE t.provider_id=? AND ? BETWEEN t.date_from AND t.date_to ORDER BY t.start_time`).all(req.user.id, day);
  const pending = db.prepare(`SELECT a.*, s.name staff_name FROM appointments a JOIN booking_staff s ON s.id=a.staff_id
    WHERE a.provider_id=? AND a.status='pending' AND a.start_at>=? ORDER BY a.start_at LIMIT 50`).all(req.user.id, B.nowLocal());
  const week = [];
  for (let i = 0; i < 7; i++) {
    const d = B.addDays(day, i);
    week.push({ d, n: db.prepare("SELECT COUNT(*) c FROM appointments WHERE provider_id=? AND substr(start_at,1,10)=? AND status IN ('pending','confirmed')").get(req.user.id, d).c, wd: B.DAYS_TR[B.weekday(d)] });
  }
  const upcomingCount = db.prepare("SELECT COUNT(*) c FROM appointments WHERE provider_id=? AND status IN ('pending','confirmed') AND start_at>=?").get(req.user.id, B.nowLocal()).c;
  res.render('booking/panel-calendar', {
    title: 'Randevular', st, day, rows, blocks, pending, week, upcomingCount, prev: B.addDays(day, -1), next: B.addDays(day, 1), today: B.today(),
    services: B.servicesOf(req.user.id), staff: B.staffOf(req.user.id), statusLabel: B.STATUS_LABEL, wdName: B.DAYS_TR[B.weekday(day)], now: B.nowLocal(),
  });
});

router.post('/:id/durum', (req, res) => {
  const a = db.prepare('SELECT * FROM appointments WHERE id=? AND provider_id=?').get(Number(req.params.id), req.user.id);
  const day = a ? a.start_at.slice(0, 10) : '';
  if (!a) { req.flash('error', 'Randevu bulunamadı.'); return back(res); }
  const to = `?gun=${day}`;
  const act = String(req.body.durum || '');
  const live = ['pending', 'confirmed'].includes(a.status);
  if (act === 'onayla' && a.status === 'pending') db.prepare("UPDATE appointments SET status='confirmed' WHERE id=?").run(a.id);
  else if (act === 'iptal' && live) B.cancelAppointment(a.id, 'business');
  else if (act === 'tamamla' && a.status === 'confirmed') db.prepare("UPDATE appointments SET status='completed' WHERE id=?").run(a.id);
  else if (act === 'gelmedi' && a.status === 'confirmed' && a.start_at <= B.nowLocal()) db.prepare("UPDATE appointments SET status='no_show' WHERE id=?").run(a.id);
  else { req.flash('error', 'Bu randevu için bu işlem yapılamaz.'); return back(res, to); }
  if (act === 'onayla' || act === 'iptal') R.emailCustomer(a, act === 'onayla' ? 'confirmed' : 'cancelled_by_business', R.linkBase(req));
  req.flash('success', 'Randevu güncellendi.');
  back(res, to);
});

router.post('/manuel', (req, res) => {
  B.ensureSetup(req.user.id);
  const name = str(req.body.name, 80), phone = B.normPhone(req.body.phone);
  const to = `?gun=${B.isDate(req.body.tarih) ? req.body.tarih : B.today()}`;
  if (name.length < 2) { req.flash('error', 'Müşteri adı zorunlu.'); return back(res, to); }
  const note = str(req.body.note, 300);
  if (note && filter.check(note, { context: 'quote_accepted', userId: req.user.id, ip: req.ip, log: false }).ok === false) { req.flash('error', 'Not uygun görünmüyor.'); return back(res, to); }
  try { B.createManual({ pid: req.user.id, serviceId: [].concat(req.body.hizmet || []).map(Number), staffId: Number(req.body.calisan), date: str(req.body.tarih, 10), time: str(req.body.saat, 5), name, phone, note, address: str(req.body.address, 250) }); req.flash('success', 'Randevu eklendi.'); }
  catch (e) { req.flash('error', e.message); }
  back(res, to);
});

// ---- Hizmetler ----
router.get('/hizmetler', (req, res) => {
  const st = B.ensureSetup(req.user.id);
  res.render('booking/panel-services', { title: 'Randevu hizmetleri', st, services: B.servicesOf(req.user.id, false) });
});
router.post('/hizmetler', (req, res) => {
  const name = str(req.body.name, 80), desc = str(req.body.description, 300);
  const dur = B.clampInt(req.body.duration_min, 5, 600, 0), buf = B.clampInt(req.body.buffer_min, 0, 120, 0);
  const price = req.body.price === '' || req.body.price == null ? null : B.clampInt(String(req.body.price).replace(/\./g, ''), 0, 10000000, null);
  if (name.length < 2 || !dur) { req.flash('error', 'Hizmet adı ve süre (dakika) zorunlu.'); return back(res, '/hizmetler'); }
  if (Number(req.body.duration_min) < 5) { req.flash('error', 'Hizmet süresi en az 5 dakika olmalı.'); return back(res, '/hizmetler'); }
  if (req.body.price !== '' && req.body.price != null && Number(String(req.body.price).replace(/\./g, '')) < 0) { req.flash('error', 'Fiyat negatif olamaz. Fiyat vermek istemiyorsan alanı boş bırak.'); return back(res, '/hizmetler'); }
  if (filter.check(name + ' ' + desc, { context: 'public', userId: req.user.id, ip: req.ip, log: false }).ok === false) { req.flash('error', 'Hizmet metninde telefon, bağlantı veya uygunsuz ifade olamaz.'); return back(res, '/hizmetler'); }
  const n = db.prepare('SELECT COUNT(*) c FROM booking_services WHERE provider_id=?').get(req.user.id).c;
  if (n >= 60) { req.flash('error', 'En fazla 60 hizmet ekleyebilirsin.'); return back(res, '/hizmetler'); }
  const id = Number(req.body.id);
  if (id) {
    if (!ownService(req.user.id, id)) { req.flash('error', 'Hizmet bulunamadı.'); return back(res, '/hizmetler'); }
    db.prepare('UPDATE booking_services SET name=?, description=?, duration_min=?, buffer_min=?, price=?, is_active=?, at_customer=? WHERE id=?').run(name, desc || null, dur, buf, price, req.body.is_active === '1' ? 1 : 0, req.body.at_customer === '1' ? 1 : 0, id);
    req.flash('success', 'Hizmet güncellendi.');
  } else {
    db.prepare('INSERT INTO booking_services(provider_id,name,description,duration_min,buffer_min,price,sort,at_customer) VALUES(?,?,?,?,?,?,?,?)').run(req.user.id, name, desc || null, dur, buf, price, n, req.body.at_customer === '1' ? 1 : 0);
    req.flash('success', 'Hizmet eklendi.');
  }
  back(res, '/hizmetler');
});
router.post('/hizmetler/:id/sil', (req, res) => {
  const s = ownService(req.user.id, req.params.id);
  if (s) {
    // Randevusu olan ya da bir çalışana özel eşlenmiş hizmet silinmez, gizlenir (eşleme silinirse çalışan "tüm hizmetleri yapar" olurdu)
    const hasAppts = db.prepare('SELECT 1 FROM appointments WHERE service_id=?').get(s.id), mapped = db.prepare('SELECT 1 FROM booking_staff_services WHERE service_id=?').get(s.id);
    const used = hasAppts || mapped;
    if (used) db.prepare('UPDATE booking_services SET is_active=0 WHERE id=?').run(s.id); // geçmiş randevular bozulmasın
    else db.prepare('DELETE FROM booking_services WHERE id=?').run(s.id);
    req.flash('success', hasAppts ? 'Hizmet geçmiş randevuları olduğu için gizlendi.' : mapped ? 'Hizmet bir çalışana özel eşlendiği için silinmedi, gizlendi.' : 'Hizmet silindi.');
  }
  back(res, '/hizmetler');
});

// ---- Çalışanlar, çalışma saatleri, izinler ----
router.get('/calisanlar', (req, res) => {
  const st = B.ensureSetup(req.user.id);
  const timeoff = db.prepare(`SELECT t.*, s.name staff_name FROM booking_timeoff t LEFT JOIN booking_staff s ON s.id=t.staff_id WHERE t.provider_id=? AND t.date_to>=? ORDER BY t.date_from`).all(req.user.id, B.today());
  res.render('booking/panel-staff', { title: 'Çalışanlar ve saatler', st, staff: B.staffOf(req.user.id, false), services: B.servicesOf(req.user.id), timeoff, days: B.DAYS_TR });
});
router.post('/calisanlar', (req, res) => {
  const name = str(req.body.name, 80);
  if (name.length < 2) { req.flash('error', 'Çalışan / kaynak adı zorunlu.'); return back(res, '/calisanlar'); }
  const n = db.prepare('SELECT COUNT(*) c FROM booking_staff WHERE provider_id=?').get(req.user.id).c;
  B.ensureSetup(req.user.id);
  if (!B.canAddStaff(req.user.id)) { const pl = B.currentPlan(req.user.id); req.flash('error', `${pl.name} planında en fazla ${pl.max_staff} çalışan olabilir. Daha fazlası için planını yükselt (Ayarlar > Planım).`); return back(res, '/calisanlar'); }
  if (n >= 30) { req.flash('error', 'En fazla 30 çalışan ekleyebilirsin.'); return back(res, '/calisanlar'); }
  const id = db.prepare('INSERT INTO booking_staff(provider_id,name,title,sort) VALUES(?,?,?,?)').run(req.user.id, name, str(req.body.title, 60) || null, n).lastInsertRowid;
  for (let d = 0; d < 5; d++) db.prepare('INSERT INTO booking_hours(staff_id,weekday,start_time,end_time) VALUES(?,?,?,?)').run(id, d, '09:00', '18:00');
  req.flash('success', 'Çalışan eklendi. Çalışma saatlerini düzenleyebilirsin.');
  back(res, '/calisanlar');
});
router.post('/calisanlar/:id', (req, res) => {
  const s = ownStaff(req.user.id, req.params.id);
  if (!s) { req.flash('error', 'Çalışan bulunamadı.'); return back(res, '/calisanlar'); }
  // Saatler: her gün için en fazla iki aralık (öğle arası için)
  const rows = [];
  for (let d = 0; d < 7; d++) {
    const got = [];
    for (const k of ['a', 'b']) {
      const a = str(req.body[`h${d}${k}s`], 5), b = str(req.body[`h${d}${k}e`], 5);
      if (!a && !b) continue;
      const x = B.toMin(a), y = B.toMin(b);
      if (Number.isNaN(x) || Number.isNaN(y) || x >= y) { req.flash('error', `${B.DAYS_TR[d]} için saat aralığı geçersiz (başlangıç bitişten önce olmalı).`); return back(res, '/calisanlar'); }
      got.push([B.fromMin(x), B.fromMin(y), x, y]);
    }
    if (got.length === 2 && got[0][2] < got[1][3] && got[1][2] < got[0][3]) { req.flash('error', `${B.DAYS_TR[d]} için iki aralık çakışıyor.`); return back(res, '/calisanlar'); }
    got.forEach((g) => rows.push([d, g[0], g[1]]));
  }
  if (req.body.is_active === '1' && !s.is_active && !B.canAddStaff(req.user.id)) { req.flash('error', 'Planının çalışan sınırına ulaştın. Planını yükselt (Ayarlar > Planım).'); return back(res, '/calisanlar'); }
  const svcIds = [].concat(req.body.svc || []).map(Number).filter((id) => ownService(req.user.id, id));
  if (req.body.is_active !== '1' && s.is_active && db.prepare('SELECT COUNT(*) c FROM booking_staff WHERE provider_id=? AND is_active=1').get(req.user.id).c <= 1) { req.flash('error', 'En az bir aktif çalışan kalmalı.'); return back(res, '/calisanlar'); }
  db.transaction(() => {
    db.prepare('UPDATE booking_staff SET name=?, title=?, is_active=? WHERE id=?').run(str(req.body.name, 80) || s.name, str(req.body.title, 60) || null, req.body.is_active === '1' ? 1 : 0, s.id);
    db.prepare('DELETE FROM booking_hours WHERE staff_id=?').run(s.id);
    rows.forEach((r) => db.prepare('INSERT INTO booking_hours(staff_id,weekday,start_time,end_time) VALUES(?,?,?,?)').run(s.id, r[0], r[1], r[2]));
    db.prepare('DELETE FROM booking_staff_services WHERE staff_id=?').run(s.id);
    new Set(svcIds).forEach((id) => db.prepare('INSERT INTO booking_staff_services(staff_id,service_id) VALUES(?,?)').run(s.id, id));
  })();
  req.flash('success', `${s.name} güncellendi.`);
  back(res, '/calisanlar');
});
router.post('/calisanlar/:id/sil', (req, res) => {
  const s = ownStaff(req.user.id, req.params.id);
  if (s) {
    const only = db.prepare('SELECT COUNT(*) c FROM booking_staff WHERE provider_id=? AND is_active=1').get(req.user.id).c <= 1 && s.is_active;
    if (only) req.flash('error', 'En az bir aktif çalışan kalmalı.');
    else if (db.prepare('SELECT 1 FROM appointments WHERE staff_id=?').get(s.id)) { db.prepare('UPDATE booking_staff SET is_active=0 WHERE id=?').run(s.id); req.flash('success', 'Geçmiş randevuları olduğu için çalışan pasife alındı.'); }
    else { db.prepare('DELETE FROM booking_staff WHERE id=?').run(s.id); req.flash('success', 'Çalışan silindi.'); }
  }
  back(res, '/calisanlar');
});
router.post('/izinler', (req, res) => {
  const ret = req.body.donus === 'takvim' ? '' : '/calisanlar';
  const from = str(req.body.date_from, 10), to = str(req.body.date_to, 10) || from;
  if (!B.isDate(from) || !B.isDate(to) || to < from) { req.flash('error', 'Tarihler geçersiz.'); return back(res, ret); }
  const sid = Number(req.body.staff_id) || null;
  if (sid && !ownStaff(req.user.id, sid)) { req.flash('error', 'Çalışan bulunamadı.'); return back(res, ret); }
  // İsteğe bağlı saat aralığı: yalnızca o saatler kapanır (tek gün için)
  const ts = str(req.body.start_time, 5), te = str(req.body.end_time, 5);
  let st = null, et = null;
  if (ts || te) {
    if (!B.validTime(ts) || !B.validTime(te) || B.toMin(ts) >= B.toMin(te)) { req.flash('error', 'Saat aralığı geçersiz (başlangıç bitişten önce olmalı).'); return back(res, ret); }
    if (to !== from) { req.flash('error', 'Saat bazlı kapatma tek gün için yapılır. Birden fazla gün kapatmak için saatleri boş bırak.'); return back(res, ret); }
    st = ts; et = te;
  }
  db.prepare('INSERT INTO booking_timeoff(provider_id,staff_id,date_from,date_to,note,start_time,end_time) VALUES(?,?,?,?,?,?,?)').run(req.user.id, sid, from, to, str(req.body.note, 100) || null, st, et);
  const clash = st
    ? db.prepare("SELECT COUNT(*) c FROM appointments WHERE provider_id=? AND status IN ('pending','confirmed') AND substr(start_at,1,10)=? AND substr(start_at,12,5) < ? AND substr(end_at,12,5) > ? AND (? IS NULL OR staff_id=?)").get(req.user.id, from, et, st, sid, sid).c
    : db.prepare("SELECT COUNT(*) c FROM appointments WHERE provider_id=? AND status IN ('pending','confirmed') AND substr(start_at,1,10) BETWEEN ? AND ? AND (? IS NULL OR staff_id=?)").get(req.user.id, from, to, sid, sid).c;
  req.flash('success', (st ? `${st}–${et} saatleri kapatıldı.` : 'İzin eklendi.') + (clash ? ` Dikkat: bu zamanda ${clash} mevcut randevu var, onları ayrıca iptal etmen gerekir.` : ''));
  back(res, ret ? ret : `?gun=${from}`);
});
router.post('/izinler/:id/sil', (req, res) => {
  db.prepare('DELETE FROM booking_timeoff WHERE id=? AND provider_id=?').run(Number(req.params.id), req.user.id);
  if (req.body.donus === 'takvim') return back(res, `?gun=${B.isDate(req.body.gun) ? req.body.gun : B.today()}`);
  back(res, '/calisanlar');
});

// ---- Paylaş: kısa bağlantı, QR kod, yazdırılabilir kart ----
const shareBase = (req) => (process.env.BASE_URL ? process.env.BASE_URL.replace(/\/+$/, '') : `${req.protocol}://${req.get('host')}`);
function shareInfo(req) {
  const st = B.ensureSetup(req.user.id);
  const pr = db.prepare('SELECT business_name FROM providers WHERE user_id=?').get(req.user.id);
  return { st, name: st.title || (pr && pr.business_name) || '', link: `${shareBase(req)}/r/${st.slug}`, live: !!st.enabled && !!st.slug };
}
router.get('/paylas', (req, res) => {
  const s = shareInfo(req);
  const wa = 'https://wa.me/?text=' + encodeURIComponent(`${s.name} için online randevu: ${s.link}`);
  res.render('booking/panel-share', { title: 'Randevu bağlantım ve QR', ...s, wa });
});
router.get('/qr.svg', async (req, res, next) => {
  try {
    const s = shareInfo(req);
    if (!s.live) return res.status(404).end();
    const svg = await require('qrcode').toString(s.link + '?k=qr', { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
    res.set({ 'Content-Type': 'image/svg+xml', 'Cache-Control': 'private, max-age=300', 'Content-Disposition': req.query.indir ? 'attachment; filename="randevu-qr.svg"' : 'inline' }).send(svg);
  } catch (e) { next(e); }
});
router.get('/kart', (req, res) => {
  const s = shareInfo(req);
  if (!s.live) { req.flash('error', 'Önce randevu sayfanı yayına al.'); return res.redirect('/pro/randevu/ayarlar'); }
  res.render('booking/panel-card', { title: 'Randevu kartı', ...s });
});

// ---- Ayarlar ----
router.get('/ayarlar', (req, res) => {
  const st = B.ensureSetup(req.user.id);
  const ready = db.prepare('SELECT COUNT(*) c FROM booking_services WHERE provider_id=? AND is_active=1').get(req.user.id).c > 0;
  res.render('booking/panel-settings', { title: 'Randevu ayarları', st, ready, base: process.env.BASE_URL || `${req.protocol}://${req.get('host')}`, usage: B.planUsage(req.user.id), plans: B.plans(), remindersAvailable: require('../delivery').smtpConfigured() });
});
router.post('/ayarlar', (req, res) => {
  const st = B.ensureSetup(req.user.id);
  const b = req.body;
  const title = str(b.title, 100), intro = str(b.intro, 600), address = str(b.address, 200);
  if (filter.check([title, intro, address].join(' \n '), { context: 'public', userId: req.user.id, ip: req.ip }).ok === false) {
    req.flash('error', 'Metinlerde telefon, bağlantı veya uygunsuz ifade olamaz. İletişim bilgin zaten sayfanda gösterilir.'); return back(res, '/ayarlar');
  }
  let enabled = b.enabled === '1' ? 1 : 0;
  if (enabled && st.admin_suspended) { req.flash('error', 'Randevu sayfan yönetici tarafından askıya alınmış. Lütfen destekle iletişime geç.'); enabled = 0; }
  else if (enabled) {
    const hasSvc = db.prepare('SELECT 1 FROM booking_services WHERE provider_id=? AND is_active=1').get(req.user.id);
    const hasHours = db.prepare('SELECT 1 FROM booking_hours h JOIN booking_staff s ON s.id=h.staff_id WHERE s.provider_id=? AND s.is_active=1').get(req.user.id);
    const prov = db.prepare('SELECT approved FROM providers WHERE user_id=?').get(req.user.id);
    if (!prov || !prov.approved) { req.flash('error', 'Hesabın onaylandıktan sonra randevu sayfasını yayınlayabilirsin.'); enabled = 0; }
    else if (!hasSvc || !hasHours) { req.flash('error', 'Yayınlamak için en az bir hizmet ve çalışma saati ekle.'); enabled = 0; }
  }
  const slug = B.uniqueSlug(str(b.slug, 60) || title || 'isletme', req.user.id);
  db.prepare(`UPDATE booking_settings SET enabled=?, slug=?, title=?, intro=?, address=?, slot_step=?, min_notice_hours=?, max_days_ahead=?, cancel_hours=?, auto_confirm=?, block_no_show=?, reminders_on=? WHERE provider_id=?`)
    .run(enabled, slug, title || null, intro || null, address || null, [5, 10, 15, 20, 30, 60].includes(Number(b.slot_step)) ? Number(b.slot_step) : st.slot_step,
      B.clampInt(b.min_notice_hours, 0, 168, st.min_notice_hours), B.clampInt(b.max_days_ahead, 1, 365, st.max_days_ahead), B.clampInt(b.cancel_hours, 0, 168, st.cancel_hours),
      b.auto_confirm === '1' ? 1 : 0, B.clampInt(b.block_no_show, 0, 10, st.block_no_show), b.reminders_on === '1' ? 1 : 0, req.user.id);
  if (enabled && !req.session.flash) req.flash('success', 'Ayarlar kaydedildi. Randevu sayfan yayında.');
  else if (!req.session.flash) req.flash('success', 'Ayarlar kaydedildi.');
  back(res, '/ayarlar');
});

// ---- Plan satın alma (mevcut sipariş / ödeme altyapısı: orders + payments) ----
router.post('/plan/satin-al', async (req, res, next) => {
  try {
    const to = '/ayarlar';
    if (!pay.paymentsEnabled()) { req.flash('error', pay.PAYMENTS_OFF_MSG); return back(res, to); }
    if (req.body.sozlesme !== '1') { req.flash('error', 'Devam etmek için Mesafeli Satış Sözleşmesi ve İptal-İade koşullarını onaylamalısın.'); return back(res, to); }
    const plan = db.prepare('SELECT * FROM booking_plans WHERE id=? AND is_active=1').get(Number(req.body.plan_id));
    const months = B.periodMonths(req.body.period);
    const price = plan ? B.planPrice(plan, months) : 0;
    if (!plan || plan.code === 'free' || !(price > 0)) { req.flash('error', 'Plan bulunamadı.'); return back(res, to); }
    const p = db.prepare('SELECT * FROM providers WHERE user_id=?').get(req.user.id);
    if (!p || !p.approved) { req.flash('error', 'Hesabınız onaylandıktan sonra satın alma yapabilirsiniz.'); return back(res, to); }
    B.ensureSetup(req.user.id);
    const order = pay.createBookingPlanOrder(req.user.id, plan, months, price);
    const ver = require('../db').getSetting('legal_updated', '2026-11-21');
    db.prepare('INSERT INTO consents(user_id,doc,version,ip,user_agent) VALUES(?,?,?,?,?)').run(req.user.id, 'mesafeli-satis-sozlesmesi:' + order.code, ver, req.ip || null, String(req.get('user-agent') || '').slice(0, 160));
    const cityName = (db.prepare('SELECT name FROM cities WHERE id=?').get(p.city_id) || {}).name;
    const r = await pay.startPayment(order, { user: req.user, provider: p, cityName, ip: req.ip, baseUrl: process.env.BASE_URL || `${req.protocol}://${req.get('host')}` });
    if (r.error) { req.flash('error', r.error); return back(res, to); }
    sec.audit(req, 'randevu_plan_siparis', `${order.code} ${plan.name} ${months} ay ${price} TL`);
    res.redirect(r.redirect);
  } catch (e) { next(e); }
});

module.exports = router;
