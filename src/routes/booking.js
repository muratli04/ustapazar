// Randevu: herkese açık sayfa, saat seçimi, randevu alma, yönetim bağlantısı (iptal / erteleme / takvim), müşterinin randevularım sayfası
const express = require('express');
const { db } = require('../db');
const { requireLogin } = require('../middleware');
const B = require('../booking');
const filter = require('../filter');
const R = require('../booking-reminders');
const router = express.Router();

const nf = (res, msg) => res.status(404).render('error', { title: 'Bulunamadı', message: msg || 'Randevu sayfası bulunamadı.' });

// E-posta bildirimi (SMTP tanımlıysa; saatte en fazla 5 bildirim/adres); hata randevuyu etkilemez
function notify(req, a, kind) { R.emailCustomer(a, kind, R.linkBase(req)); }

// İşletme dizini
router.get('/randevu', (req, res) => {
  const rows = db.prepare(`SELECT s.provider_id, s.slug, s.title, s.intro, p.business_name, p.avatar, p.tagline, ci.name city_name,
      (SELECT COUNT(*) FROM booking_services v WHERE v.provider_id=s.provider_id AND v.is_active=1) svc_count
    FROM booking_settings s JOIN providers p ON p.user_id=s.provider_id JOIN users u ON u.id=s.provider_id LEFT JOIN cities ci ON ci.id=p.city_id
    WHERE s.enabled=1 AND p.approved=1 AND u.is_active=1 ORDER BY p.rating_avg DESC, s.created_at DESC LIMIT 120`).all().filter((r) => B.currentPlan(r.provider_id).code !== 'expired').slice(0, 60);
  res.render('booking/directory', { title: 'Online randevu', metaDesc: 'KKTC işletmelerinden online randevu alın: saat seçin, anında onay alın.', rows });
});

// Randevu yönetimi (müşteri, gizli kod ile)
router.get('/randevu/r/:code', (req, res) => {
  const a = B.getByCode(req.params.code);
  if (!a) return nf(res, 'Randevu bulunamadı.');
  res.set('X-Robots-Tag', 'noindex');
  res.render('booking/manage', { title: 'Randevum', a, canChange: B.canCustomerChange(a), statusLabel: B.STATUS_LABEL, noindex: true });
});
router.get('/randevu/r/:code/takvim.ics', (req, res) => {
  const a = B.getByCode(req.params.code);
  if (!a) return nf(res);
  res.set({ 'Content-Type': 'text/calendar; charset=utf-8', 'Content-Disposition': 'attachment; filename="randevu.ics"', 'X-Robots-Tag': 'noindex' }).send(B.ics(a));
});
router.post('/randevu/r/:code/iptal', (req, res) => {
  const a = B.getByCode(req.params.code);
  if (!a) return nf(res);
  const back = `/randevu/r/${a.code}`;
  if (!B.canCustomerChange(a)) { req.flash('error', `Randevu saatine ${a.cancel_hours} saatten az kaldığı için online iptal edilemez. Lütfen işletmeyi arayın.`); return res.redirect(back); }
  B.cancelAppointment(a.id, 'customer');
  notify(req, a, 'cancelled');
  req.flash('success', 'Randevun iptal edildi.');
  res.redirect(back);
});
router.post('/randevu/r/:code/ertele', (req, res) => {
  const a = B.getByCode(req.params.code);
  if (!a) return nf(res);
  const back = `/randevu/r/${a.code}`;
  if (!B.canCustomerChange(a)) { req.flash('error', `Randevu saatine ${a.cancel_hours} saatten az kaldığı için online ertelenemez.`); return res.redirect(back); }
  try { B.rescheduleAppointment(a, String(req.body.tarih || ''), String(req.body.saat || '')); notify(req, a, 'moved'); req.flash('success', 'Randevun yeni saate taşındı.'); }
  catch (e) { req.flash('error', e.message); }
  res.redirect(back);
});

// Müşterinin randevuları (giriş yapmış)
router.get('/randevularim', requireLogin, (req, res) => {
  const rows = db.prepare(`SELECT a.*, s.slug, s.title biz_title, p.business_name FROM appointments a JOIN booking_settings s ON s.provider_id=a.provider_id JOIN providers p ON p.user_id=a.provider_id
    WHERE a.customer_id=? ORDER BY a.start_at DESC LIMIT 100`).all(req.user.id);
  res.render('booking/mine', { title: 'Randevularım', rows, now: B.nowLocal(), statusLabel: B.STATUS_LABEL });
});

// hizmet=1,2,3 ya da çoklu alan -> sayı dizisi
const idList = (v) => [].concat(v == null ? [] : v).flatMap((x) => String(x).split(',')).map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 8);

// İşletmenin randevu sayfası
function loadBiz(req, res) {
  const biz = B.getBySlug(req.params.slug);
  if (!biz) { nf(res); return null; }
  return biz;
}
// Kısa, paylaşılabilir bağlantı (Instagram biyografisi, vitrin QR'ı): /r/ahmet-kuafor
router.get('/r/:slug', (req, res) => {
  const biz = B.getBySlug(req.params.slug);
  if (!biz) return nf(res);
  res.set('X-Robots-Tag', 'noindex').redirect(302, '/randevu/' + encodeURIComponent(biz.slug) + (req.query.k === 'qr' ? '?k=qr' : ''));
});
router.get('/randevu/:slug', (req, res) => {
  const biz = loadBiz(req, res); if (!biz) return;
  if (!/bot|crawl|spider|slurp|preview/i.test(req.get('user-agent') || '') && !(req.user && req.user.id === biz.provider_id)) {
    req.session.bviewed = req.session.bviewed || [];
    if (!req.session.bviewed.includes(biz.provider_id)) {
      req.session.bviewed = req.session.bviewed.slice(-100).concat(biz.provider_id);
      require('../stats').track(biz.provider_id, req.query.k === 'qr' ? 'booking_qr' : 'booking_view');
    }
  }
  const services = B.servicesOf(biz.provider_id);
  const staff = B.staffOf(biz.provider_id);
  const sel = idList(req.query.hizmet);
  res.render('booking/page', {
    ld: [require('../seo').booking(res.locals.baseUrl, { ...biz, address: biz.address, title: biz.title || biz.business_name, intro: biz.intro }, { url: '/randevu/' + biz.slug })],
    title: `${biz.title || biz.business_name} - Online randevu`, metaDesc: (biz.intro || `${biz.business_name} için online randevu alın.`).slice(0, 155),
    biz, services, staff, sel, hours: staff.length ? B.DAYS_TR.map((d, i) => [d, staff.flatMap((s) => s.hours.filter((h) => h.weekday === i))]) : [],
    form: req.session.apptDraft || {}, today: B.today(), maxDate: B.addDays(B.today(), biz.max_days_ahead),
  });
  delete req.session.apptDraft;
});

// Uygun saatler (JSON)
router.get('/randevu/:slug/musait', (req, res) => {
  const biz = B.getBySlug(req.params.slug);
  if (!biz) return res.status(404).json({ error: 'not found' });
  const hizmet = idList(req.query.hizmet), calisan = Number(req.query.calisan) || null, tarih = String(req.query.tarih || '');
  if (!B.isDate(tarih)) return res.status(400).json({ error: 'tarih' });
  res.set('Cache-Control', 'no-store');
  res.json({ slots: B.availableSlots(biz.provider_id, hizmet, calisan, tarih).map((s) => s.time) });
});
router.get('/randevu/:slug/gunler', (req, res) => {
  const biz = B.getBySlug(req.params.slug);
  if (!biz) return res.status(404).json({ error: 'not found' });
  res.set('Cache-Control', 'no-store');
  res.json({ dates: B.openDates(biz.provider_id, idList(req.query.hizmet), Number(req.query.calisan) || null) });
});

// Randevu al
router.post('/randevu/:slug', (req, res) => {
  const biz = loadBiz(req, res); if (!biz) return;
  const page = `/randevu/${biz.slug}`;
  const b = req.body;
  if (String(b.website || '').trim()) return res.redirect(page); // honeypot
  const name = String(b.name || '').replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').trim().slice(0, 80);
  const phone = B.normPhone(b.phone);
  const email = String(b.email || '').trim().toLowerCase().slice(0, 120);
  const note = String(b.note || '').trim().slice(0, 500);
  const picked = idList(b.hizmet);
  const address = String(b.address || '').replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').trim().slice(0, 250);
  const draft = { hizmet: picked, address, calisan: b.calisan, calisan: b.calisan, tarih: b.tarih, saat: b.saat, name, phone: String(b.phone || ''), email, note };
  const fail = (m) => { req.session.apptDraft = draft; req.flash('error', m); return res.redirect(page + (picked.length ? '?hizmet=' + picked.join(',') : '')); };
  if (name.length < 2) return fail('Adınızı yazın.');
  if (!/^\+?\d{7,15}$/.test(phone)) return fail('Geçerli bir telefon numarası yazın (örn. 0533 123 45 67).');
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return fail('E-posta adresi geçerli görünmüyor.');
  if (b.kvkk !== '1') return fail('Devam etmek için kişisel verilerin işlenmesini onaylamalısınız.');
  if (note) { const fr = filter.check(note, { context: 'direct', userId: req.user ? req.user.id : null, ip: req.ip }); if (!fr.ok) return fail(fr.message.replace('Mesajın gönderilmedi', 'Notunuz gönderilmedi')); }
  // Usta/işletme sahibi başka bir işletmeden randevu alabilir; yalnızca kendi işletmesinden alamaz
  if (req.user && req.user.id === biz.provider_id) return fail('Kendi işletmenden randevu alamazsın. Randevularını Randevular sekmesinden yönetirsin.');
  try {
    const a = B.createAppointment({ pid: biz.provider_id, serviceId: picked, address, staffId: Number(b.calisan) || null, date: String(b.tarih || ''), time: String(b.saat || ''), name, phone, email, note, customerId: req.user ? req.user.id : null });
    if (req.user) { try { db.prepare('INSERT INTO consents(user_id,doc,version,ip,user_agent) VALUES(?,?,?,?,?)').run(req.user.id, 'randevu-kvkk:' + a.code, '1', req.ip || null, String(req.get('user-agent') || '').slice(0, 160)); } catch (e) { /* kayıt hatası randevuyu engellemez */ } }
    notify(req, a, a.status === 'pending' ? 'created' : 'confirmed');
    R.emailBusiness(a, R.linkBase(req));
    req.flash('success', a.status === 'pending' ? 'Randevu talebin alındı. İşletme onaylayınca haber verilecek.' : 'Randevun onaylandı!');
    res.redirect(`/randevu/r/${a.code}`);
  } catch (e) { fail(e.message); }
});

module.exports = router;
