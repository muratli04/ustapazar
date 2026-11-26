// Randevu sistemi: adversaryal testler (saat hesabı, çakışma, güvenlik, gizlilik, panel mantığı)
const path = require('path'); const os = require('os'); const fs = require('fs'); const assert = require('assert');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ustada-randevu-adv-'));
process.env.DB_PATH = path.join(tmp, 'test.db'); process.env.UPLOAD_DIR = path.join(tmp, 'uploads');
process.env.NODE_ENV = 'test'; process.env.OTP_DEV = '0';
const app = require('../src/app'); const { db } = require('../src/db'); const B = require('../src/booking'); const sec = require('../src/security');

class Client {
  constructor(base) { this.base = base; this.cookies = {}; }
  async req(method, url, body, headers = {}) {
    headers.cookie = Object.entries(this.cookies).map(([k, v]) => `${k}=${v}`).join('; ');
    if (body && !(body instanceof FormData)) { headers['content-type'] = 'application/x-www-form-urlencoded'; const p = new URLSearchParams(); for (const [k, v] of Object.entries(body)) (Array.isArray(v) ? v : [v]).forEach((x) => p.append(k, x)); body = p.toString(); }
    const res = await fetch(this.base + url, { method, headers, body, redirect: 'manual' });
    (res.headers.getSetCookie ? res.headers.getSetCookie() : []).forEach((c) => { const [kv] = c.split(';'); const i = kv.indexOf('='); this.cookies[kv.slice(0, i)] = kv.slice(i + 1); });
    return { status: res.status, location: res.headers.get('location'), text: await res.text(), headers: res.headers };
  }
  get(u) { return this.req('GET', u); }
  async token(from = '/giris') { const r = await this.get(from); const m = r.text.match(/name="_csrf" value="([a-f0-9]+)"/); return m && m[1]; }
  async post(u, form, from) { return this.req('POST', u, { _csrf: await this.token(from), ...form }); }
}
const clearLimits = () => { for (const ip of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) for (const n of ['all', 'post', 'booking', 'slots', 'login']) sec.clear(`${n}:${ip}`); };

(async () => {
  const server = app.listen(0); const base = `http://127.0.0.1:${server.address().port}`;
  const ok = (m) => console.log('  ✓', m);
  const uid = (e) => db.prepare('SELECT id FROM users WHERE email=?').get(e + '@ustapazar.local').id;
  const raw = (sql, ...a) => db.prepare(sql).run(...a);
  const today = B.today();
  const futureWeekday = (wd, minAhead = 2) => { let d = B.addDays(today, minAhead); while (B.weekday(d) !== wd) d = B.addDays(d, 1); return d; };

  // İşletmeyi sıfırla: tek çalışan, tek hizmet, Pzt-Cum 09-18
  function reset(pid, o = {}) {
    for (const t of ['appointments', 'booking_timeoff', 'booking_staff_services', 'booking_hours', 'booking_staff', 'booking_services', 'booking_settings']) {
      if (t === 'booking_staff_services' || t === 'booking_hours') continue;
      raw(`DELETE FROM ${t} WHERE ${t === 'booking_settings' ? 'provider_id' : 'provider_id'}=?`, pid);
    }
    B.ensureSetup(pid);
    raw('UPDATE booking_settings SET enabled=1, slot_step=?, min_notice_hours=0, max_days_ahead=?, cancel_hours=0, auto_confirm=1, block_no_show=0 WHERE provider_id=?', o.step || 30, o.maxDays || 60, pid);
    const svc = raw('INSERT INTO booking_services(provider_id,name,duration_min,buffer_min,price) VALUES(?,?,?,?,?)', pid, o.svcName || 'Hizmet', o.dur || 60, o.buf || 0, 100).lastInsertRowid;
    const staff = db.prepare('SELECT id FROM booking_staff WHERE provider_id=?').get(pid).id;
    return { svc: Number(svc), staff, st: B.getSettings(pid) };
  }
  const setHours = (staff, rows) => { raw('DELETE FROM booking_hours WHERE staff_id=?', staff); rows.forEach(([wd, a, b]) => raw('INSERT INTO booking_hours(staff_id,weekday,start_time,end_time) VALUES(?,?,?,?)', staff, wd, a, b)); };
  const slots = (pid, svc, staff, d) => B.availableSlots(pid, svc, staff || null, d).map((s) => s.time);
  const mk = (pid, svc, staff, date, time, extra = {}) => B.createAppointment({ pid, serviceId: svc, staffId: staff, date, time, name: 'Test', phone: '05331112233', ...extra });

  try {
    const P3 = uid('serkan'), P4 = uid('cemil');

    // ================= (1) SAAT HESABI =================
    {
      const { svc, staff } = reset(P3, { dur: 60, step: 30 });
      const mon = futureWeekday(0);
      // öğle arası: iki aralık
      setHours(staff, [[0, '09:00', '12:00'], [0, '13:00', '17:00']]);
      assert.deepStrictEqual(slots(P3, svc, 0, mon), ['09:00', '09:30', '10:00', '10:30', '11:00', '13:00', '13:30', '14:00', '14:30', '15:00', '15:30', '16:00'], 'öğle arası');
      ok('ikinci çalışma aralığı (öğle arası)');

      // tampon: 60dk + 30dk tampon, 10:00'de randevu -> blok 11:30'a kadar
      raw('UPDATE booking_services SET buffer_min=30 WHERE id=?', svc);
      setHours(staff, [[0, '09:00', '18:00']]);
      mk(P3, svc, staff, mon, '10:00');
      let s = slots(P3, svc, 0, mon);
      assert.ok(s[0] === '11:30' && !s.includes('09:00'), 'tampon (blok 10:00-11:30, önceki 90dk blok da çakışır): ' + s);
      // bitişi tam değen: 09:00-10:00 + 30 tampon = 10:30 blok; 10:00 randevusuyla çakışır (09:30 başlangıç bloğu 11:00'e uzar).
      ok('tampon');

      // bitiş = başlangıç (tam değme) çakışma değil: tamponsuz
      raw('UPDATE booking_services SET buffer_min=0 WHERE id=?', svc);
      raw('DELETE FROM appointments WHERE provider_id=?', P3);
      mk(P3, svc, staff, mon, '10:00');
      s = slots(P3, svc, 0, mon);
      assert.ok(s.includes('09:00') && s.includes('11:00') && !s.includes('09:30') && !s.includes('10:30'), 'tam değme çakışma sayılmaz: ' + s);
      mk(P3, svc, staff, mon, '11:00'); mk(P3, svc, staff, mon, '09:00');
      ok('bitiş/başlangıç tam değmesi çakışma değil');

      // gece yarısı: 23:00-24:00 çalışma, 30dk hizmet, 60dk tampon -> blok ertesi güne taşar
      const sun = futureWeekday(6), mon2 = B.addDays(sun, 1);
      const r2 = reset(P4, { dur: 30, step: 30, buf: 60 });
      setHours(r2.staff, [[6, '23:00', '24:00'], [0, '00:00', '03:00']]);
      assert.deepStrictEqual(slots(P4, r2.svc, 0, sun), ['23:00', '23:30'], 'gece 24:00 sınırı');
      mk(P4, r2.svc, r2.staff, sun, '23:30');
      const a = db.prepare('SELECT * FROM appointments WHERE provider_id=?').get(P4);
      assert.strictEqual(a.end_at, `${mon2} 00:00`); assert.strictEqual(a.block_end, `${mon2} 01:00`, 'blok ertesi güne taşar');
      s = slots(P4, r2.svc, 0, mon2);
      assert.ok(!s.includes('00:00') && !s.includes('00:30') && s.includes('01:00'), 'ertesi günün ilk saatleri bloklu: ' + s);
      ok('gece yarısını aşan blok');

      // slot_step 5 ve 60
      const r3 = reset(P3, { dur: 30, step: 5 });
      setHours(r3.staff, [[0, '09:00', '10:00']]);
      assert.strictEqual(slots(P3, r3.svc, 0, mon).length, 7, 'step 5: 09:00..09:30 = 7 slot');
      raw('UPDATE booking_settings SET slot_step=60 WHERE provider_id=?', P3);
      assert.deepStrictEqual(slots(P3, r3.svc, 0, mon), ['09:00'], 'step 60');
      raw('UPDATE booking_settings SET slot_step=0 WHERE provider_id=?', P3); // bozuk değer sonsuz döngüye sokmamalı
      assert.ok(slots(P3, r3.svc, 0, mon).length > 0, 'step=0 güvenli');
      raw('UPDATE booking_settings SET slot_step=-7 WHERE provider_id=?', P3);
      assert.ok(slots(P3, r3.svc, 0, mon).length > 0, 'step<0 güvenli');
      ok('slot_step 5/60/bozuk');

      // min_notice
      raw('UPDATE booking_settings SET slot_step=30, min_notice_hours=24*3 WHERE provider_id=?', P3);
      setHours(r3.staff, [[0, '00:00', '24:00'], [1, '00:00', '24:00'], [2, '00:00', '24:00'], [3, '00:00', '24:00'], [4, '00:00', '24:00'], [5, '00:00', '24:00'], [6, '00:00', '24:00']]);
      assert.deepStrictEqual(slots(P3, r3.svc, 0, today), [], 'bugün min_notice içinde');
      assert.deepStrictEqual(slots(P3, r3.svc, 0, B.addDays(today, 2)), [], '2 gün sonra min_notice içinde');
      assert.ok(slots(P3, r3.svc, 0, B.addDays(today, 5)).length === 48, '5 gün sonra tam gün');
      // max_days_ahead sınırı
      raw('UPDATE booking_settings SET min_notice_hours=0, max_days_ahead=7 WHERE provider_id=?', P3);
      assert.ok(slots(P3, r3.svc, 0, B.addDays(today, 7)).length > 0, 'son gün dahil');
      assert.deepStrictEqual(slots(P3, r3.svc, 0, B.addDays(today, 8)), [], 'max_days_ahead aşıldı');
      assert.ok(B.openDates(P3, r3.svc, null).length <= 8);
      raw('UPDATE booking_settings SET max_days_ahead=1000000000 WHERE provider_id=?', P3); // bozuk DB değeri: openDates patlamamalı
      const t0 = Date.now(); assert.ok(B.openDates(P3, r3.svc, null).length <= 367); assert.ok(Date.now() - t0 < 15000, 'openDates sınırlı');
      ok('min_notice, max_days_ahead (1e9 dahil)');
    }

    // izin günleri, çalışan-hizmet eşlemesi, fark etmez, pasifler
    {
      const r = reset(P3, { dur: 60, step: 60 });
      const wd0 = futureWeekday(0);
      const staffA = r.staff;
      const staffB = raw('INSERT INTO booking_staff(provider_id,name) VALUES(?,?)', P3, 'B').lastInsertRowid;
      const staffC = raw('INSERT INTO booking_staff(provider_id,name) VALUES(?,?)', P3, 'C').lastInsertRowid;
      for (const s of [staffA, staffB, staffC]) setHours(s, [[0, '09:00', '12:00']]);
      const svc2 = raw('INSERT INTO booking_services(provider_id,name,duration_min) VALUES(?,?,?)', P3, 'İkinci', 60).lastInsertRowid;
      // staff-özel izin
      raw('INSERT INTO booking_timeoff(provider_id,staff_id,date_from,date_to) VALUES(?,?,?,?)', P3, staffA, wd0, wd0);
      assert.deepStrictEqual(slots(P3, r.svc, staffA, wd0), [], 'A izinli');
      assert.deepStrictEqual(slots(P3, r.svc, staffB, wd0), ['09:00', '10:00', '11:00'], 'B izinli değil');
      assert.strictEqual(B.availableSlots(P3, r.svc, null, wd0)[0].staffId !== staffA, true, 'fark etmez izinliyi atlar');
      // tüm işletme izni
      raw('INSERT INTO booking_timeoff(provider_id,staff_id,date_from,date_to) VALUES(?,?,?,?)', P3, null, wd0, wd0);
      assert.deepStrictEqual(slots(P3, r.svc, null, wd0), [], 'tüm işletme izinli');
      raw('DELETE FROM booking_timeoff WHERE provider_id=?', P3);
      // başka işletmenin izni etkilemez
      raw('INSERT INTO booking_timeoff(provider_id,staff_id,date_from,date_to) VALUES(?,?,?,?)', P4, null, wd0, wd0);
      assert.ok(slots(P3, r.svc, null, wd0).length > 0, 'başka işletmenin izni sızmaz');
      raw('DELETE FROM booking_timeoff WHERE provider_id=?', P4);

      // hizmet eşlemesi: B yalnız svc2 yapar
      raw('INSERT INTO booking_staff_services(staff_id,service_id) VALUES(?,?)', staffB, svc2);
      assert.ok(!B.availableSlots(P3, r.svc, null, wd0).some((x) => x.staffId === staffB), 'B, svc yapamaz');
      assert.ok(slots(P3, svc2, staffB, wd0).length > 0, 'B, svc2 yapar');
      assert.deepStrictEqual(slots(P3, r.svc, staffB, wd0), [], 'B seçilince svc için boş');
      // fark etmez: en az yüklü
      raw('UPDATE booking_staff SET is_active=0 WHERE id=?', staffC);
      mk(P3, r.svc, staffA, wd0, '09:00');
      const pick = B.availableSlots(P3, svc2, null, wd0).find((x) => x.time === '10:00');
      assert.strictEqual(pick.staffId, staffB, 'A yüklü: svc2 için B (yalnız o yapar)');
      raw('DELETE FROM booking_staff_services WHERE staff_id=?', staffB);
      mk(P3, svc2, staffB, wd0, '11:00');
      const pick2 = B.availableSlots(P3, r.svc, null, wd0).find((x) => x.time === '10:00');
      assert.strictEqual(pick2.staffId, staffA, 'eşit yük (A:1, B:1) -> ilk sıra A');
      mk(P3, r.svc, staffA, wd0, '10:00');
      const pick3 = B.availableSlots(P3, r.svc, null, wd0).find((x) => x.time === '11:00');
      assert.strictEqual(pick3 && pick3.staffId, staffA, '11:00: B dolu, A boş');
      // aynı saatte iki çalışan: ikisi de randevu alabilir
      raw('DELETE FROM appointments WHERE provider_id=?', P3);
      mk(P3, r.svc, null, wd0, '09:00'); mk(P3, r.svc, null, wd0, '09:00');
      assert.strictEqual(db.prepare("SELECT COUNT(DISTINCT staff_id) c FROM appointments WHERE start_at=?").get(`${wd0} 09:00`).c, 2, 'aynı saat farklı çalışanlara dağılır');
      assert.throws(() => { mk(P3, r.svc, null, wd0, '09:00'); mk(P3, r.svc, null, wd0, '09:00'); }, /müsait değil/, 'çalışanlar dolunca reddedilir');
      // pasif çalışan / hizmet
      assert.ok(!B.availableSlots(P3, r.svc, staffC, wd0).length, 'pasif çalışan seçilemez');
      raw('UPDATE booking_services SET is_active=0 WHERE id=?', r.svc);
      assert.deepStrictEqual(slots(P3, r.svc, null, wd0), [], 'pasif hizmet');
      assert.throws(() => mk(P3, r.svc, null, wd0, '10:00'), /Hizmet bulunamadı/);
      ok('izin günleri, hizmet eşlemesi, fark etmez, pasifler, aynı saatte çok çalışan');
    }

    // ================= (2) ÇAKIŞMA =================
    {
      const r = reset(P3, { dur: 60, step: 30 });
      setHours(r.staff, [[0, '09:00', '18:00']]);
      const d = futureWeekday(0, 3);
      const a1 = mk(P3, r.svc, r.staff, d, '10:00');
      // kendi slotuna erteleme yok sayılmalı
      const full = B.getByCode(a1.code);
      assert.ok(B.availableSlots(P3, r.svc, r.staff, d, a1.id).some((s) => s.time === '10:00'), 'exceptId kendi slotunu açar');
      assert.strictEqual(B.rescheduleAppointment(full, d, '10:00'), true, 'kendi slotuna erteleme');
      assert.strictEqual(B.rescheduleAppointment(B.getByCode(a1.code), d, '10:30'), true, 'kısmen çakışan kendi bloğuna erteleme');
      assert.strictEqual(db.prepare('SELECT start_at FROM appointments WHERE id=?').get(a1.id).start_at, `${d} 10:30`);
      // başkasının slotuna
      const a2 = mk(P3, r.svc, r.staff, d, '12:00');
      assert.throws(() => B.rescheduleAppointment(B.getByCode(a1.code), d, '11:30'), /müsait değil/);
      // iptal edilen slot yeniden alınır (kısmi unique index)
      B.cancelAppointment(a2.id, 'business');
      const a3 = mk(P3, r.svc, r.staff, d, '12:00');
      assert.ok(a3.id !== a2.id);
      B.cancelAppointment(a3.id, 'business'); mk(P3, r.svc, r.staff, d, '12:00');
      assert.strictEqual(db.prepare("SELECT COUNT(*) c FROM appointments WHERE start_at=? AND status='cancelled'").get(`${d} 12:00`).c, 2);
      // iptal edilmiş randevu ertelenemez/yeniden canlandırılamaz
      assert.strictEqual(B.cancelAppointment(a2.id, 'customer'), false, 'iptal edilen tekrar iptal');
      // eşzamanlı 20 istek (HTTP), farklı IP limitine takılmamak için limit sıfırlanır
      raw('DELETE FROM appointments WHERE provider_id=?', P3);
      raw('UPDATE booking_settings SET slug=? WHERE provider_id=?', 'yaris-test', P3);
      clearLimits();
      const cl = Array.from({ length: 18 }, () => new Client(base));
      const toks = await Promise.all(cl.map((c) => c.token('/randevu/yaris-test')));
      const res = await Promise.all(cl.map((c, i) => c.req('POST', '/randevu/yaris-test', { _csrf: toks[i], hizmet: String(r.svc), calisan: '0', tarih: d, saat: '14:00', name: 'Yaris ' + i, phone: '053311122' + String(i).padStart(2, '0'), kvkk: '1' })));
      assert.strictEqual(db.prepare("SELECT COUNT(*) c FROM appointments WHERE staff_id=? AND start_at=? AND status IN ('pending','confirmed')").get(r.staff, `${d} 14:00`).c, 1, 'eşzamanlı: tek randevu');
      assert.ok(res.every((x) => x.status === 302), 'hiçbiri 500 vermedi: ' + res.map((x) => x.status));
      assert.strictEqual(db.prepare("SELECT COUNT(*) c FROM appointments WHERE staff_id=? AND start_at<'" + d + " 15:00' AND block_end>'" + d + " 14:00'").get(r.staff).c, 1);
      ok('erteleme kendi slotuna, iptal slotunun geri alınması, eşzamanlı istek');
    }

    // ================= (4) TARİH / SAAT DİLİMİ =================
    {
      const r = reset(P3, { dur: 30, step: 30, maxDays: 4000 });
      setHours(r.staff, [0, 1, 2, 3, 4, 5, 6].map((w) => [w, '00:00', '24:00']));
      const dates = ['2028-02-29', '2028-03-01', '2028-02-28', '2028-12-31', '2029-01-01', '2029-03-24', '2029-03-25', '2029-03-26', '2029-10-27', '2029-10-28', '2029-10-29', '2030-01-31', '2030-02-28'];
      for (const d of dates) assert.strictEqual(slots(P3, r.svc, 0, d).length, 48, d + ' 48 slot');
      assert.strictEqual(B.weekday('2028-02-29'), 1, '29 Şubat 2028 Salı'); assert.strictEqual(B.weekday('2029-03-25'), 6, 'Mart sonu Pazar'); assert.strictEqual(B.weekday('2029-10-28'), 6);
      assert.strictEqual(B.weekday('2029-01-01'), 0, '1 Ocak 2029 Pazartesi');
      assert.strictEqual(B.addDays('2028-02-28', 1), '2028-02-29'); assert.strictEqual(B.addDays('2029-02-28', 1), '2029-03-01'); assert.strictEqual(B.addDays('2028-12-31', 1), '2029-01-01'); assert.strictEqual(B.addDays('2028-01-31', 30), '2028-03-01');
      for (const bad of ['2029-02-29', '2028-13-01', '2028-00-10', '2028-02-30', '2028-4-1', '', '2028-02-29T00:00', '0000-00-00']) assert.ok(!B.isDate(bad), bad + ' geçersiz');
      assert.ok(B.isDate('2028-02-29'));
      // yıl geçişinde blok (23:30 + 30 + tampon)
      raw('UPDATE booking_services SET buffer_min=60 WHERE id=?', r.svc);
      mk(P3, r.svc, r.staff, '2028-12-31', '23:30');
      assert.strictEqual(db.prepare('SELECT block_end FROM appointments WHERE provider_id=?').get(P3).block_end, '2029-01-01 01:00');
      assert.ok(!slots(P3, r.svc, 0, '2029-01-01').includes('00:00') && !slots(P3, r.svc, 0, '2029-01-01').includes('00:30') && slots(P3, r.svc, 0, '2029-01-01').includes('01:00'), 'yıl geçişi blok');
      ok('ay sonu, artık yıl, yıl geçişi, yaz saati tarihleri, weekday');
    }

    // ================= (6a) PANEL MANTIĞI + GÜVENLİK (HTTP) =================
    clearLimits();
    const pro = new Client(base); await pro.post('/giris', { email: 'usta@ustapazar.local', password: 'demo123' });
    const P1 = uid('usta'), P2 = uid('temizlik');
    const evil = new Client(base); await evil.post('/giris', { email: 'temizlik@ustapazar.local', password: 'demo123' });
    const anon = new Client(base);
    const settings = { enabled: '1', title: 'Boya', slug: 'boya', slot_step: '30', min_notice_hours: '0', max_days_ahead: '30', cancel_hours: '0', auto_confirm: '1', block_no_show: '0' };
    // işletme 1 ve 2 kur
    await pro.post('/pro/randevu/hizmetler', { name: 'Keşif', duration_min: '60', buffer_min: '0', price: '' }, '/pro/randevu/hizmetler');
    await evil.post('/pro/randevu/hizmetler', { name: 'Temizlik', duration_min: '60', buffer_min: '0', price: '500' }, '/pro/randevu/hizmetler');
    await pro.post('/pro/randevu/ayarlar', settings, '/pro/randevu/ayarlar');
    await evil.post('/pro/randevu/ayarlar', { ...settings, title: 'Pırıl', slug: 'piril' }, '/pro/randevu/ayarlar');
    const svc1 = db.prepare('SELECT id FROM booking_services WHERE provider_id=?').get(P1).id, svc2 = db.prepare('SELECT id FROM booking_services WHERE provider_id=?').get(P2).id;
    const stf1 = db.prepare('SELECT id FROM booking_staff WHERE provider_id=?').get(P1).id, stf2 = db.prepare('SELECT id FROM booking_staff WHERE provider_id=?').get(P2).id;
    assert.strictEqual(B.getSettings(P1).enabled, 1); assert.strictEqual(B.getSettings(P2).enabled, 1);
    const day = futureWeekday(1, 3);

    // slug: rezerve, unicode, çakışma
    for (const [input, want] of [['r', 'r-isletme'], ['api', 'api-isletme'], ['admin', 'admin-isletme'], ['Çılgın Şöför & <b>x</b>', 'cilgin-sofor-b-x-b'], ['../../etc/passwd', 'etc-passwd'], ['%00;--', '00'], ['‮evil', 'evil']]) {
      await pro.post('/pro/randevu/ayarlar', { ...settings, slug: input }, '/pro/randevu/ayarlar');
      const sl = B.getSettings(P1).slug; assert.ok(/^[a-z0-9-]+$/.test(sl), 'slug güvenli: ' + sl);
      if (want) assert.strictEqual(sl, want, input);
    }
    await evil.post('/pro/randevu/ayarlar', { ...settings, title: 'Pırıl', slug: 'boya' }, '/pro/randevu/ayarlar');
    assert.notStrictEqual(B.getSettings(P2).slug, B.getSettings(P1).slug, 'slug çakışması');
    await evil.post('/pro/randevu/ayarlar', { ...settings, title: 'Pırıl', slug: 'piril' }, '/pro/randevu/ayarlar');
    await pro.post('/pro/randevu/ayarlar', settings, '/pro/randevu/ayarlar');
    assert.strictEqual(B.getSettings(P1).slug, 'boya'); assert.strictEqual(B.getSettings(P2).slug, 'piril');
    assert.strictEqual((await anon.get('/randevu/r')).status, 404, '/randevu/r slug değil');
    ok('slug: rezerve, unicode, özel karakter, çakışma');

    // aşırı değerler
    await pro.post('/pro/randevu/ayarlar', { ...settings, slot_step: '1', min_notice_hours: '-5', max_days_ahead: '1e9', cancel_hours: 'abc', block_no_show: '99999' }, '/pro/randevu/ayarlar');
    let st = B.getSettings(P1);
    assert.ok([5, 10, 15, 20, 30, 60].includes(st.slot_step) && st.min_notice_hours >= 0 && st.max_days_ahead <= 365 && st.max_days_ahead >= 1 && st.cancel_hours >= 0 && st.block_no_show <= 10, JSON.stringify(st));
    await pro.post('/pro/randevu/ayarlar', settings, '/pro/randevu/ayarlar');
    const nSvc0 = db.prepare('SELECT COUNT(*) c FROM booking_services WHERE provider_id=?').get(P1).c;
    for (const [dur, buf, price] of [['-30', '0', '1'], ['NaN', '0', '1'], ['1e9', '1e9', '1e12'], ['0', '0', '1'], ['30', '-9', '-5'], ['30.7', '5.5', '12abc']]) {
      await pro.post('/pro/randevu/hizmetler', { name: 'Uç ' + dur, duration_min: dur, buffer_min: buf, price }, '/pro/randevu/hizmetler');
    }
    for (const s of db.prepare("SELECT * FROM booking_services WHERE provider_id=? AND name LIKE 'Uç %'").all(P1)) {
      assert.ok(s.duration_min >= 5 && s.duration_min <= 600 && s.buffer_min >= 0 && s.buffer_min <= 120 && (s.price === null || (s.price >= 0 && s.price <= 10000000)), JSON.stringify(s));
    }
    raw("DELETE FROM booking_services WHERE name LIKE 'Uç %'");
    ok('aşırı/negatif/NaN değerler kırpılır');

    // IDOR: başka işletmenin kayıtları
    const ap2 = mk(P2, svc2, stf2, day, '10:00'); const ap1 = mk(P1, svc1, stf1, day, '10:00');
    for (const act of ['iptal', 'onayla', 'tamamla', 'gelmedi']) await pro.post(`/pro/randevu/${ap2.id}/durum`, { durum: act }, '/pro/randevu');
    assert.strictEqual(db.prepare('SELECT status FROM appointments WHERE id=?').get(ap2.id).status, 'confirmed', 'IDOR durum');
    await pro.post('/pro/randevu/hizmetler', { id: String(svc2), name: 'HACK', duration_min: '5', buffer_min: '0', price: '1', is_active: '1' }, '/pro/randevu/hizmetler');
    assert.strictEqual(db.prepare('SELECT name FROM booking_services WHERE id=?').get(svc2).name, 'Temizlik', 'IDOR hizmet güncelle');
    await pro.post(`/pro/randevu/hizmetler/${svc2}/sil`, {}, '/pro/randevu/hizmetler');
    assert.ok(db.prepare('SELECT 1 FROM booking_services WHERE id=? AND is_active=1').get(svc2), 'IDOR hizmet sil');
    await pro.post(`/pro/randevu/calisanlar/${stf2}`, { name: 'HACK', h0as: '00:00', h0ae: '01:00' }, '/pro/randevu/calisanlar');
    assert.notStrictEqual(db.prepare('SELECT name FROM booking_staff WHERE id=?').get(stf2).name, 'HACK', 'IDOR çalışan güncelle');
    await pro.post(`/pro/randevu/calisanlar/${stf2}/sil`, {}, '/pro/randevu/calisanlar');
    assert.ok(db.prepare('SELECT 1 FROM booking_staff WHERE id=?').get(stf2), 'IDOR çalışan sil');
    const toid = raw('INSERT INTO booking_timeoff(provider_id,staff_id,date_from,date_to) VALUES(?,?,?,?)', P2, null, day, day).lastInsertRowid;
    await pro.post(`/pro/randevu/izinler/${toid}/sil`, {}, '/pro/randevu/calisanlar');
    assert.ok(db.prepare('SELECT 1 FROM booking_timeoff WHERE id=?').get(toid), 'IDOR izin sil');
    await pro.post('/pro/randevu/izinler', { date_from: day, date_to: day, staff_id: String(stf2) }, '/pro/randevu/calisanlar');
    assert.ok(!db.prepare('SELECT 1 FROM booking_timeoff WHERE provider_id=? AND staff_id=?').get(P1, stf2), 'başkasının çalışanına izin eklenemez');
    // personeli başkasının hizmetine eşleme
    await pro.post(`/pro/randevu/calisanlar/${stf1}`, { name: 'Hasan', is_active: '1', svc: [String(svc2), String(svc1)], ...Object.fromEntries([0, 1, 2, 3, 4].flatMap((d) => [['h' + d + 'as', '09:00'], ['h' + d + 'ae', '18:00']])) }, '/pro/randevu/calisanlar');
    assert.deepStrictEqual(db.prepare('SELECT service_id FROM booking_staff_services WHERE staff_id=?').all(stf1).map((x) => x.service_id), [svc1], 'yabancı hizmet eşlenemez');
    // manuel randevuya yabancı staff/service
    await pro.post('/pro/randevu/manuel', { name: 'Yabanci', phone: '0542', hizmet: String(svc2), calisan: String(stf1), tarih: day, saat: '13:00' }, '/pro/randevu');
    await pro.post('/pro/randevu/manuel', { name: 'Yabanci2', phone: '0542', hizmet: String(svc1), calisan: String(stf2), tarih: day, saat: '13:00' }, '/pro/randevu');
    assert.ok(!db.prepare("SELECT 1 FROM appointments WHERE customer_name LIKE 'Yabanci%'").get(), 'manuel: yabancı id reddedilir');
    ok('IDOR (durum, hizmet, çalışan, izin, eşleme, manuel)');

    // randevu formuna yabancı id enjeksiyonu
    clearLimits();
    const book = async (slug, o) => { const c = new Client(base); return c.post('/randevu/' + slug, { hizmet: String(svc1), calisan: '0', tarih: day, saat: '11:00', name: 'Zeynep Gizli', phone: '0533 111 22 33', kvkk: '1', ...o }, '/randevu/' + slug); };
    const cnt = () => db.prepare('SELECT COUNT(*) c FROM appointments').get().c;
    let n0 = cnt();
    await book('boya', { hizmet: String(svc2) }); assert.strictEqual(cnt(), n0, 'yabancı hizmet');
    await book('boya', { calisan: String(stf2) }); assert.strictEqual(cnt(), n0, 'yabancı çalışan');
    await book('piril', { hizmet: String(svc1) }); assert.strictEqual(cnt(), n0, 'yabancı hizmet (diğer yön)');
    await book('boya', { hizmet: "1 OR 1=1" }); await book('boya', { hizmet: "1'; DROP TABLE appointments;--" });
    await book('boya', { tarih: "2030-01-01' OR '1'='1" }); await book('boya', { saat: "10:00' OR '1'='1" });
    assert.strictEqual(cnt(), n0, 'SQL enjeksiyonu'); await book('boya', { calisan: '0 UNION SELECT 1', saat: '09:00' }); raw("UPDATE appointments SET status='cancelled' WHERE start_at=? AND provider_id=?", day + ' 09:00', P1); n0 = cnt(); assert.ok(db.prepare('SELECT 1 FROM appointments LIMIT 1').get() !== undefined);
    // mass assignment
    const rm = await book('boya', { status: 'completed', code: 'HACKCODE', provider_id: String(P2), staff_id: String(stf2), price: '0', customer_id: '1', block_end: '2000-01-01 00:00', end_at: '2000-01-01 00:00' });
    const ma = db.prepare("SELECT * FROM appointments WHERE start_at=? AND customer_name='Zeynep Gizli'").get(`${day} 11:00`);
    assert.ok(ma, 'mass assignment randevusu oluşmadı: ' + rm.location + rm.text.slice(0, 300)); assert.ok(ma.status === 'confirmed' && ma.code !== 'HACKCODE' && ma.provider_id === P1 && ma.staff_id === stf1 && ma.customer_id === null && ma.end_at === `${day} 12:00`, 'mass assignment: ' + JSON.stringify(ma));
    ok('yabancı id, SQL enjeksiyonu, mass assignment');

    // kapalı / onaysız / askıdaki
    raw('UPDATE booking_settings SET enabled=0 WHERE provider_id=?', P1);
    assert.strictEqual((await anon.get('/randevu/boya')).status, 404, 'kapalı sayfa'); n0 = cnt();
    await book('boya', { saat: '15:00' }); assert.strictEqual(cnt(), n0, 'kapalı işletmeye randevu');
    raw('UPDATE booking_settings SET enabled=1 WHERE provider_id=?', P1);
    raw('UPDATE providers SET approved=0 WHERE user_id=?', P1);
    assert.strictEqual((await anon.get('/randevu/boya')).status, 404); assert.strictEqual((await anon.get(`/randevu/boya/musait?hizmet=${svc1}&tarih=${day}`)).status, 404);
    assert.ok(!(await anon.get('/randevu')).text.includes('/randevu/boya'), 'dizinde onaysız yok'); await book('boya', { saat: '15:00' }); assert.strictEqual(cnt(), n0, 'onaysız işletme');
    raw('UPDATE providers SET approved=1 WHERE user_id=?', P1);
    raw('UPDATE users SET is_active=0 WHERE id=?', P1);
    assert.strictEqual((await anon.get('/randevu/boya')).status, 404, 'askıdaki kullanıcı'); await book('boya', { saat: '15:00' }); assert.strictEqual(cnt(), n0);
    assert.ok(!(await anon.get('/randevu')).text.includes('/randevu/boya'));
    raw('UPDATE users SET is_active=1 WHERE id=?', P1);
    ok('kapalı / onaysız / askıdaki işletme');

    // gizlilik
    const secret = db.prepare("SELECT code FROM appointments WHERE customer_name='Zeynep Gizli'").get().code;
    const pubs = [await anon.get('/randevu/boya'), await anon.get('/randevu'), await anon.get(`/randevu/boya/musait?hizmet=${svc1}&tarih=${day}`), await anon.get(`/randevu/boya/gunler?hizmet=${svc1}`), await anon.get('/usta/' + P1)];
    for (const p of pubs) { assert.ok(!p.text.includes('5331112233') && !p.text.includes('533 111') && !p.text.includes(secret) && !p.text.includes('Zeynep Gizli'), 'sızıntı: ' + [5331112233, secret].filter((k) => p.text.includes(String(k))) + p.text.includes('Zeynep Gizli')); }
    const otherCust = new Client(base); await otherCust.post('/giris', { email: 'musteri@ustapazar.local', password: 'demo123' });
    assert.ok(!(await otherCust.get('/randevularim')).text.includes('5331112233'), 'başka müşteriye sızmaz');
    assert.strictEqual((await anon.get('/randevu/r/')).status, 404, 'kodsuz /randevu/r/');
    assert.strictEqual((await anon.get('/randevu/r')).status, 404);
    for (const bad of ['', 'a', 'AAAAAAAAAAAA', "x' OR '1'='1", '%00', '..%2f..%2fetc%2fpasswd', secret.slice(0, 11), secret + 'x', secret.toLowerCase() === secret ? secret.toUpperCase() : secret.toLowerCase()]) {
      const rr = await anon.get('/randevu/r/' + bad); assert.ok([404, 400].includes(rr.status) && !rr.text.includes('5331112233'), 'kod: ' + bad + ' ' + rr.status);
    }
    assert.strictEqual((await anon.get('/randevu/r/' + secret)).status, 200);
    assert.ok((await anon.get('/randevu/r/' + secret)).headers.get('x-robots-tag') === 'noindex');
    // kod entropisi
    const codes = new Set(db.prepare('SELECT code FROM appointments').all().map((x) => x.code)); for (let i = 0; i < 300; i++) codes.add(B.getByCode ? require('crypto').randomBytes(9).toString('base64url') : '');
    assert.ok(secret.length >= 12 && /^[A-Za-z0-9_-]+$/.test(secret), 'kod 72 bit');
    ok('gizlilik: telefon sızıntısı yok, kod doğrulaması');

    // XSS / CRLF
    raw('DELETE FROM booking_staff_services WHERE staff_id=?', stf1);
    const XS = '<script>alert(1)</script>';
    await pro.post('/pro/randevu/hizmetler', { name: 'Xs ' + XS, duration_min: '30', buffer_min: '0', description: '<img src=x onerror=alert(1)>' }, '/pro/randevu/hizmetler');
    await pro.post('/pro/randevu/ayarlar', { ...settings, title: 'T ' + XS, intro: XS, address: XS }, '/pro/randevu/ayarlar');
    const xsSvc = db.prepare("SELECT id FROM booking_services WHERE provider_id=? AND name LIKE 'Xs %'").get(P1);
    raw("UPDATE booking_services SET name=?, description=? WHERE id=?", 'Xs ' + XS, '<img src=x onerror=alert(1)>', xsSvc.id);
    raw('UPDATE booking_settings SET title=?, intro=?, address=? WHERE provider_id=?', 'T ' + XS, XS, XS, P1);
    raw('UPDATE providers SET business_name=? WHERE user_id=?', 'B ' + XS, P1);
    clearLimits();
    const nm = 'Ali <script>alert(2)</script>\r\nBEGIN:VEVENT';
    const xc = new Client(base); const rb = await xc.post('/randevu/boya', { hizmet: String(xsSvc.id), calisan: '0', tarih: day, saat: '16:00', name: nm, phone: '0533 111 22 34', email: 'x@example.com', note: '<script>alert(3)</script>', kvkk: '1' }, '/randevu/boya');
    const xa = db.prepare("SELECT * FROM appointments WHERE start_at=? AND service_name LIKE 'Xs %'").get(`${day} 16:00`);
    assert.ok(xa, 'XSS randevusu: ' + rb.location + ((await xc.get(rb.location)).text.match(/class="[^"]*(?:alert|flash)[^"]*"[^>]*>([^<]*)/) || [])[1]);
    assert.ok(!/[\r\n]/.test(xa.customer_name), 'ad alanında satır sonu kalmaz: ' + JSON.stringify(xa.customer_name));
    const noRaw = (t, w) => assert.ok(!/<script>alert\(\d\)<\/script>/.test(t) && !t.includes('<img src=x'), w + ' ham HTML içeriyor');
    noRaw((await anon.get('/randevu/boya')).text, 'sayfa'); noRaw((await anon.get('/randevu')).text, 'dizin');
    noRaw((await anon.get('/randevu/r/' + xa.code)).text, 'manage'); noRaw((await pro.get(`/pro/randevu?gun=${day}`)).text, 'panel');
    for (const u of ['/pro/randevu/hizmetler', '/pro/randevu/calisanlar', '/pro/randevu/ayarlar']) noRaw((await pro.get(u)).text, u);
    const ics = (await anon.get(`/randevu/r/${xa.code}/takvim.ics`)).text;
    assert.ok(!/^BEGIN:VEVENT$/m.test(ics.replace(/^BEGIN:VEVENT\r\n/m, '')) , 'ics tek VEVENT'); assert.strictEqual((ics.match(/BEGIN:VEVENT/g) || []).length, 1);
    // ics satır enjeksiyonu: hizmet adı / adres içine satır sonu
    raw("UPDATE booking_services SET name=? WHERE id=?", 'Hiz\r\nATTENDEE:mailto:x@evil.com\rX-A:1', xsSvc.id);
    raw("UPDATE appointments SET service_name=? WHERE id=?", 'Hiz\r\nATTENDEE:mailto:x@evil.com\rX-A:1', xa.id);
    raw('UPDATE booking_settings SET address=? WHERE provider_id=?', 'Adres\nLINE2\rX-B:2', P1);
    const ics2 = (await anon.get(`/randevu/r/${xa.code}/takvim.ics`)).text;
    assert.ok(!/^ATTENDEE/m.test(ics2) && !/^X-A/m.test(ics2) && !/^X-B/m.test(ics2) && !/\r(?!\n)/.test(ics2), 'ics CRLF enjeksiyonu: ' + JSON.stringify(ics2));
    ok('XSS (sayfa, manage, panel) ve .ics CRLF enjeksiyonu');

    // e-posta konusu / metni (SMTP taklidi)
    {
      const delivery = require('../src/delivery'); const sent = [];
      process.env.SMTP_HOST = 'x'; process.env.SMTP_FROM = 'a@b.c';
      const orig = delivery.sendEmail; delivery.sendEmail = async (to, subj, text) => { sent.push({ to, subj, text }); };
      clearLimits(); raw('UPDATE booking_services SET name=? WHERE id=?', 'Temiz Hizmet', xsSvc.id);
      raw('UPDATE booking_settings SET address=?, title=? WHERE provider_id=?', 'Adres', 'Boya', P1);
      await new Client(base).post('/randevu/boya', { hizmet: String(xsSvc.id), calisan: '0', tarih: day, saat: '17:00', name: 'Eposta Test\r\nBcc: evil@x.com', phone: '0533 111 22 35', email: 'musteri@example.com', kvkk: '1' }, '/randevu/boya');
      // başlık enjeksiyonu: e-posta alanında satır sonu
      await new Client(base).post('/randevu/boya', { hizmet: String(xsSvc.id), calisan: '0', tarih: day, saat: '17:30', name: 'Eposta Test2', phone: '0533 111 22 36', email: 'a@example.com\r\nBcc: evil@x.com', kvkk: '1' }, '/randevu/boya');
      delivery.sendEmail = orig; delete process.env.SMTP_HOST; delete process.env.SMTP_FROM;
      assert.ok(sent.length >= 1, 'e-posta gönderildi');
      for (const m of sent) assert.ok(!/[\r\n]/.test(m.subj) && !/[\r\n]/.test(m.to) && !m.text.includes('Bcc:'), 'e-posta başlık enjeksiyonu: ' + JSON.stringify(m));
      assert.ok(!db.prepare("SELECT 1 FROM appointments WHERE start_at=?").get(`${day} 17:30`), 'satır sonlu e-posta reddedilir');
      ok('e-posta konusu/metni CRLF');
    }

    // panel durum geçişleri
    {
      const r = reset(P3, { dur: 60, step: 30 }); setHours(r.staff, [0, 1, 2, 3, 4, 5, 6].map((w) => [w, '08:00', '20:00']));
      const proB = new Client(base); await proB.post('/giris', { email: 'serkan@ustapazar.local', password: 'demo123' });
      const d = futureWeekday(2, 4);
      const st = async (id, durum) => { await proB.post(`/pro/randevu/${id}/durum`, { durum }, '/pro/randevu'); return db.prepare('SELECT status FROM appointments WHERE id=?').get(id).status; };
      const x = mk(P3, r.svc, r.staff, d, '09:00');
      assert.strictEqual(await st(x.id, 'gelmedi'), 'confirmed', 'gelecek randevu gelmedi olamaz');
      assert.strictEqual(await st(x.id, 'tamamla'), 'completed');
      assert.strictEqual(await st(x.id, 'iptal'), 'completed', 'tamamlanan iptal edilemez');
      assert.strictEqual(await st(x.id, 'onayla'), 'completed');
      const y = mk(P3, r.svc, r.staff, d, '11:00'); assert.strictEqual(await st(y.id, 'iptal'), 'cancelled');
      assert.strictEqual(await st(y.id, 'onayla'), 'cancelled', 'iptal onaylanamaz'); assert.strictEqual(await st(y.id, 'tamamla'), 'cancelled'); assert.strictEqual(await st(y.id, 'gelmedi'), 'cancelled');
      // iptal edilen slota yeni randevu varken eskisini canlandırma yok -> unique ihlali olmamalı
      mk(P3, r.svc, r.staff, d, '11:00'); assert.strictEqual(await st(y.id, 'onayla'), 'cancelled');
      assert.strictEqual(await st(y.id, 'abc'), 'cancelled');
      // geçmiş onaylı -> gelmedi
      const past = raw("INSERT INTO appointments(code,provider_id,staff_id,service_id,customer_name,customer_phone,service_name,start_at,end_at,block_end,status) VALUES('pastx',?,?,?,'P','0533','S','2020-01-01 10:00','2020-01-01 11:00','2020-01-01 11:00','confirmed')", P3, r.staff, r.svc).lastInsertRowid;
      assert.strictEqual(await st(past, 'gelmedi'), 'no_show');
      // pending: onayla, tamamla yok
      const pend = mk(P3, r.svc, r.staff, d, '14:00'); raw("UPDATE appointments SET status='pending' WHERE id=?", pend.id);
      assert.strictEqual(await st(pend.id, 'tamamla'), 'pending'); assert.strictEqual(await st(pend.id, 'onayla'), 'confirmed');
      // manuel randevu çakışması + geçersiz saat
      const mn = async (o) => { const n = cnt(); await proB.post('/pro/randevu/manuel', { name: 'Manuel', phone: '0542', hizmet: String(r.svc), calisan: String(r.staff), tarih: d, saat: '16:00', ...o }, '/pro/randevu'); return cnt() - n; };
      assert.strictEqual(await mn({}), 1); assert.strictEqual(await mn({}), 0, 'aynı saat'); assert.strictEqual(await mn({ saat: '16:30' }), 0, 'çakışan'); assert.strictEqual(await mn({ saat: '15:30' }), 0, 'bitişi çakışan'); assert.strictEqual(await mn({ saat: '17:00' }), 1, 'tam değme serbest');
      for (const bad of ['99:99', '24:30', '7:5', '-1:00', '10:60', '25:00']) assert.strictEqual(await mn({ saat: bad }), 0, 'geçersiz saat ' + bad);
      assert.ok(!db.prepare("SELECT 1 FROM appointments WHERE start_at LIKE '% 99:%' OR start_at LIKE '% 24:%'").get());
      // hizmet silinince geçmiş randevular
      await proB.post(`/pro/randevu/hizmetler/${r.svc}/sil`, {}, '/pro/randevu/hizmetler');
      assert.ok(db.prepare('SELECT 1 FROM booking_services WHERE id=? AND is_active=0').get(r.svc), 'randevulu hizmet pasife alınır');
      assert.ok(db.prepare("SELECT 1 FROM appointments WHERE service_id=? AND service_name!=''").get(r.svc), 'geçmiş randevu durur');
      assert.ok((await proB.get(`/pro/randevu?gun=${d}`)).status === 200 && (await anon.get('/randevu/r/pastx')).status === 200, 'silinen hizmetle sayfalar açılır');
      // yalnız belirli hizmete eşli çalışan, o hizmet silinince tüm hizmetleri yapar hale gelmemeli
      const r2 = reset(P3, { dur: 60, step: 30 }); setHours(r2.staff, [[0, '09:00', '17:00']]);
      const sB = raw('INSERT INTO booking_staff(provider_id,name) VALUES(?,?)', P3, 'Uzman').lastInsertRowid; setHours(sB, [[0, '09:00', '17:00']]);
      const svX = raw('INSERT INTO booking_services(provider_id,name,duration_min) VALUES(?,?,?)', P3, 'Özel', 60).lastInsertRowid;
      raw('INSERT INTO booking_staff_services VALUES(?,?)', sB, svX);
      await proB.post(`/pro/randevu/hizmetler/${svX}/sil`, {}, '/pro/randevu/hizmetler');
      assert.ok(!B.availableSlots(P3, r2.svc, sB, futureWeekday(0)).length, 'eşlemesi silinen çalışan tüm hizmetleri yapar hale gelmemeli');
      // tek aktif çalışanı silme / pasifleştirme
      const only = db.prepare('SELECT id FROM booking_staff WHERE provider_id=? AND id!=?').get(P3, sB).id;
      raw('UPDATE booking_staff SET is_active=0 WHERE id=?', sB);
      await proB.post(`/pro/randevu/calisanlar/${only}/sil`, {}, '/pro/randevu/calisanlar');
      assert.ok(db.prepare('SELECT 1 FROM booking_staff WHERE id=? AND is_active=1').get(only), 'tek aktif çalışan silinemez');
      await proB.post(`/pro/randevu/calisanlar/${only}`, { name: 'Tek', is_active: '0' }, '/pro/randevu/calisanlar');
      assert.ok(db.prepare('SELECT 1 FROM booking_staff WHERE id=? AND is_active=1').get(only), 'tek aktif çalışan pasifleştirilemez');
      // çalışan saatleri: çakışan aralık, bozuk saat
      const hs = async (o) => { await proB.post(`/pro/randevu/calisanlar/${only}`, { name: 'Tek', is_active: '1', ...o }, '/pro/randevu/calisanlar'); return db.prepare('SELECT weekday,start_time,end_time FROM booking_hours WHERE staff_id=? ORDER BY weekday,start_time').all(only); };
      await hs({ h0as: '09:00', h0ae: '12:00', h0bs: '13:00', h0be: '17:00' });
      assert.strictEqual((await hs({ h0as: '09:00', h0ae: '13:00', h0bs: '12:00', h0be: '17:00' })).length, 2, 'çakışan aralık reddedilir (eski kayıt kalır)');
      const keep = await hs({ h1as: '09:00', h1ae: '12:00', h1bs: '12:00', h1be: '12:00' }); assert.strictEqual(keep.length, 2, 'bitişi başlangıca eşit aralık geçersiz');
      for (const bad of [['25:00', '26:00'], ['09:00', '99:99'], ['abc', 'def'], ['10:00', '09:00'], ['-1:00', '05:00'], ['09:60', '10:00']]) assert.strictEqual((await hs({ h2as: bad[0], h2ae: bad[1] })).length, 2, 'bozuk saat ' + bad);
      assert.strictEqual((await hs({ h3as: '09:00', h3ae: '24:00' })).length, 1, '24:00 bitiş geçerli');
      ok('panel durum geçişleri, manuel çakışma, hizmet/çalışan silme, çalışan saatleri');
    }

    // müşteri erteleme/iptal kuralları (HTTP)
    {
      clearLimits();
      const r = reset(P3, { dur: 60, step: 30 }); setHours(r.staff, [0, 1, 2, 3, 4, 5, 6].map((w) => [w, '08:00', '20:00']));
      raw('UPDATE booking_settings SET cancel_hours=24 WHERE provider_id=?', P3);
      const dSoon = today; const near = raw("INSERT INTO appointments(code,provider_id,staff_id,service_id,customer_name,customer_phone,service_name,start_at,end_at,block_end,status) VALUES('nearx',?,?,?,'N','0533','S',?,?,?,'confirmed')", P3, r.staff, r.svc, `${B.addDays(today, 1)} 00:30`, `${B.addDays(today, 1)} 01:30`, `${B.addDays(today, 1)} 01:30`).lastInsertRowid;
      const c = new Client(base);
      await c.post('/randevu/r/nearx/iptal', {}, '/randevu/r/nearx');
      assert.strictEqual(db.prepare('SELECT status FROM appointments WHERE id=?').get(near).status, 'confirmed', 'cancel_hours içinde iptal yok');
      await c.post('/randevu/r/nearx/ertele', { tarih: B.addDays(today, 5), saat: '10:00' }, '/randevu/r/nearx');
      assert.strictEqual(db.prepare('SELECT start_at FROM appointments WHERE id=?').get(near).start_at, `${B.addDays(today, 1)} 00:30`);
      const far = mk(P3, r.svc, r.staff, B.addDays(today, 5), '10:00');
      await c.post(`/randevu/r/${far.code}/ertele`, { tarih: B.addDays(today, 6), saat: '25:00' }, `/randevu/r/${far.code}`);
      await c.post(`/randevu/r/${far.code}/ertele`, { tarih: "x' OR 1=1", saat: '10:00' }, `/randevu/r/${far.code}`);
      assert.strictEqual(db.prepare('SELECT start_at FROM appointments WHERE id=?').get(far.id).start_at, `${B.addDays(today, 5)} 10:00`, 'bozuk erteleme');
      const [a, b] = [mk(P3, r.svc, r.staff, B.addDays(today, 8), '10:00'), null];
      await c.post(`/randevu/r/${far.code}/ertele`, { tarih: B.addDays(today, 8), saat: '10:30' }, `/randevu/r/${far.code}`);
      assert.strictEqual(db.prepare('SELECT start_at FROM appointments WHERE id=?').get(far.id).start_at, `${B.addDays(today, 5)} 10:00`, 'başkasının slotuna erteleme yok');
      await c.post(`/randevu/r/${far.code}/iptal`, {}, `/randevu/r/${far.code}`);
      assert.strictEqual(db.prepare('SELECT status FROM appointments WHERE id=?').get(far.id).status, 'cancelled');
      await c.post(`/randevu/r/${far.code}/ertele`, { tarih: B.addDays(today, 9), saat: '10:00' }, `/randevu/r/${far.code}`);
      assert.strictEqual(db.prepare('SELECT status FROM appointments WHERE id=?').get(far.id).status, 'cancelled', 'iptal edilen ertelenemez');
      ok('müşteri iptal/erteleme kuralları');
    }

    for (const q of ['hizmet=abc&tarih=' + day, 'hizmet=-1&tarih=' + day, 'hizmet=1e999&calisan=NaN&tarih=' + day, 'hizmet=' + svc2 + '&tarih=' + day, 'tarih=' + day, 'hizmet=1&tarih=9999-12-31', 'hizmet=1&tarih=' + encodeURIComponent("2030-01-01'--"), 'hizmet=1&hizmet=2&tarih=' + day]) {
      const rq = await anon.get('/randevu/boya/musait?' + q); assert.ok([200, 400].includes(rq.status), 'musait ' + q + ' ' + rq.status); if (rq.status === 200) assert.ok(!/5331112233/.test(rq.text));
      assert.ok([200].includes((await anon.get('/randevu/boya/gunler?' + q)).status), 'gunler ' + q);
    }
    ok('musait/gunler uç parametreler');

    // spam / limiter (en sonda: IP limitini tüketir)
    {
      clearLimits();
      // Not: IP limiti (app.js) NODE_ENV=test iken kapalı; burada yalnız honeypot ve toplu istek sağlamlığı denenir
      clearLimits();
      // honeypot: randevu oluşmaz, 500 yok
      const n0h = cnt(); const rh = await new Client(base).post('/randevu/piril', { hizmet: String(svc2), calisan: '0', tarih: day, saat: '12:00', name: 'Bot', phone: '0533 000 11 22', kvkk: '1', website: 'x' }, '/randevu/piril');
      assert.ok(rh.status === 302 && cnt() === n0h, 'honeypot');
      clearLimits();
      ok('spam: honeypot');
    }

    console.log('\nTüm gelişmiş randevu testleri geçti.');
  } catch (e) { console.error('\nTEST BAŞARISIZ:', e); process.exitCode = 1; } finally { server.close(); process.exit(process.exitCode || 0); }
})();
