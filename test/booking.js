// Randevu sistemi: kurulum, saat hesabı, çakışma, kurallar, iptal/erteleme
const path = require('path'); const os = require('os'); const fs = require('fs'); const assert = require('assert');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ustada-randevu-'));
process.env.DB_PATH = path.join(tmp, 'test.db'); process.env.UPLOAD_DIR = path.join(tmp, 'uploads');
process.env.NODE_ENV = 'test'; process.env.OTP_DEV = '0';
const app = require('../src/app'); const { db } = require('../src/db'); const B = require('../src/booking');

class Client {
  constructor(base) { this.base = base; this.cookies = {}; }
  async req(method, url, body, headers = {}) {
    headers.cookie = Object.entries(this.cookies).map(([k, v]) => `${k}=${v}`).join('; ');
    if (body && !(body instanceof FormData)) { headers['content-type'] = 'application/x-www-form-urlencoded'; const p = new URLSearchParams(); for (const [k, v] of Object.entries(body)) (Array.isArray(v) ? v : [v]).forEach((x) => p.append(k, x)); body = p.toString(); }
    const res = await fetch(this.base + url, { method, headers, body, redirect: 'manual' });
    (res.headers.getSetCookie ? res.headers.getSetCookie() : []).forEach((c) => { const [kv] = c.split(';'); const i = kv.indexOf('='); this.cookies[kv.slice(0, i)] = kv.slice(i + 1); });
    return { status: res.status, location: res.headers.get('location'), text: await res.text() };
  }
  get(u) { return this.req('GET', u); }
  async token(from = '/giris') { const r = await this.get(from); const m = r.text.match(/name="_csrf" value="([a-f0-9]+)"/); return m && m[1]; }
  async post(u, form, from) { return this.req('POST', u, { _csrf: await this.token(from), ...form }); }
}

(async () => {
  const server = app.listen(0); const base = `http://127.0.0.1:${server.address().port}`;
  const ok = (m) => console.log('  ✓', m);
  try {
    const pro = new Client(base);
    await pro.post('/giris', { email: 'usta@ustapazar.local', password: 'demo123' });
    const pid = db.prepare("SELECT id FROM users WHERE email='usta@ustapazar.local'").get().id;
    let r = await pro.get('/pro/randevu'); assert.strictEqual(r.status, 200);
    for (const u of ['/pro/randevu/hizmetler', '/pro/randevu/calisanlar', '/pro/randevu/ayarlar']) assert.strictEqual((await pro.get(u)).status, 200, u);
    assert.strictEqual((await new Client(base).get('/pro/randevu')).status, 302, 'misafir giremez');
    const cust = new Client(base); await cust.post('/giris', { email: 'musteri@ustapazar.local', password: 'demo123' });
    assert.strictEqual((await cust.get('/pro/randevu')).status, 403, 'müşteri giremez');
    ok('panel erişimi');

    const settings = { enabled: '1', title: 'Akdeniz Boya', slug: 'akdeniz boya', slot_step: '30', min_notice_hours: '0', max_days_ahead: '30', cancel_hours: '4', auto_confirm: '1', block_no_show: '2' };
    await pro.post('/pro/randevu/ayarlar', settings, '/pro/randevu/ayarlar');
    assert.strictEqual(db.prepare('SELECT enabled FROM booking_settings WHERE provider_id=?').get(pid).enabled, 0, 'hizmetsiz yayınlanamaz');
    await pro.post('/pro/randevu/hizmetler', { name: 'Keşif', duration_min: '60', buffer_min: '0', price: '' }, '/pro/randevu/hizmetler');
    await pro.post('/pro/randevu/hizmetler', { name: 'Boya', duration_min: '120', buffer_min: '30', price: '1500' }, '/pro/randevu/hizmetler');
    await pro.post('/pro/randevu/ayarlar', settings, '/pro/randevu/ayarlar');
    const st = db.prepare('SELECT * FROM booking_settings WHERE provider_id=?').get(pid);
    assert.strictEqual(st.enabled, 1); assert.strictEqual(st.slug, 'akdeniz-boya');
    ok('hizmet ekleme, yayınlama, slug');

    const anon = new Client(base);
    r = await anon.get('/randevu/akdeniz-boya'); assert.strictEqual(r.status, 200); assert.ok(r.text.includes('Keşif') && r.text.includes('1.500'));
    assert.ok((await anon.get('/randevu')).text.includes('Akdeniz Boya'));
    assert.strictEqual((await anon.get('/randevu/yok-boyle')).status, 404);
    assert.ok((await anon.get('/usta/' + pid)).text.includes('/randevu/akdeniz-boya'), 'usta sayfasında randevu düğmesi');
    ok('herkese açık sayfalar');

    const svcK = db.prepare("SELECT id FROM booking_services WHERE name='Keşif'").get().id, svcB = db.prepare("SELECT id FROM booking_services WHERE name='Boya'").get().id;
    let day = B.addDays(B.today(), 3); while (B.weekday(day) > 4) day = B.addDays(day, 1);
    const slots = async (svc, d) => JSON.parse((await anon.get(`/randevu/akdeniz-boya/musait?hizmet=${svc}&tarih=${d}`)).text).slots;
    let sl = await slots(svcK, day);
    assert.deepStrictEqual([sl[0], sl[sl.length - 1]], ['09:00', '17:00'], '09-18 arası 60 dk hizmet: son başlangıç 17:00 ' + sl);
    sl = await slots(svcB, day); assert.strictEqual(sl[sl.length - 1], '16:00', '120 dk hizmet son başlangıç 16:00');
    let wk = B.addDays(day, 1); while (B.weekday(wk) !== 5) wk = B.addDays(wk, 1);
    assert.deepStrictEqual(await slots(svcK, wk), [], 'cumartesi kapalı');
    assert.strictEqual((await anon.get(`/randevu/akdeniz-boya/musait?hizmet=${svcK}&tarih=2020-02-31`)).status, 400, 'geçersiz tarih');
    assert.deepStrictEqual(await slots(svcK, '2020-01-06'), [], 'geçmiş gün boş');
    ok('uygun saat hesabı');

    const book = (c, o) => c.post('/randevu/akdeniz-boya', { hizmet: String(svcK), calisan: '0', tarih: day, saat: '10:00', name: 'Test Kişi', phone: '0533 111 22 33', email: 'k@example.com', kvkk: '1', ...o }, '/randevu/akdeniz-boya');
    r = await book(anon, {}); assert.ok(/^\/randevu\/r\/[\w-]+$/.test(r.location), r.location + r.text.slice(0, 200));
    const code = r.location.split('/').pop();
    let a = db.prepare('SELECT * FROM appointments WHERE code=?').get(code);
    assert.strictEqual(a.status, 'confirmed'); assert.strictEqual(a.start_at, `${day} 10:00`); assert.strictEqual(a.end_at, `${day} 11:00`);
    assert.ok((await anon.get(r.location)).text.includes('Randevun onaylandı'));
    assert.ok((await anon.get(r.location + '/takvim.ics')).text.includes('BEGIN:VEVENT'));
    await book(new Client(base), {});
    assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM appointments WHERE start_at=?').get(`${day} 10:00`).c, 1, 'aynı saat tekrar alınamaz');
    await book(new Client(base), { saat: '10:30' });
    assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM appointments WHERE provider_id=?').get(pid).c, 1, 'çakışan aralık reddedilir');
    await book(new Client(base), { hizmet: String(svcB), saat: '11:00', phone: '0533 222 33 44' });
    assert.strictEqual(db.prepare("SELECT block_end FROM appointments WHERE service_name='Boya'").get().block_end, `${day} 13:30`, 'tampon dahil bitiş');
    sl = await slots(svcK, day);
    assert.ok(!sl.includes('10:00') && !sl.includes('11:00') && !sl.includes('13:00') && sl.includes('13:30') && sl.includes('09:00'), 'dolu saatler listede yok: ' + sl);
    ok('randevu alma, çakışma ve tampon');

    await Promise.all([0, 1, 2, 3, 4].map((i) => book(new Client(base), { saat: '15:00', phone: '053311100' + i + '0' })));
    assert.strictEqual(db.prepare("SELECT COUNT(*) c FROM appointments WHERE start_at=? AND status IN ('pending','confirmed')").get(`${day} 15:00`).c, 1, 'eşzamanlı: tek randevu');
    ok('eşzamanlı rezervasyon');

    for (const [o, why] of [[{ name: '' }, 'ad'], [{ phone: 'abc' }, 'telefon'], [{ email: 'bozuk' }, 'eposta'], [{ kvkk: '' }, 'kvkk'], [{ saat: '25:00' }, 'saat'], [{ saat: '03:00', phone: '0533 999 88 77' }, 'mesai dışı'], [{ website: 'http://spam', saat: '16:30' }, 'honeypot'], [{ note: 'siktir git', phone: '0533 777 66 55', saat: '16:30' }, 'not filtresi']]) {
      const n0 = db.prepare('SELECT COUNT(*) c FROM appointments').get().c;
      await book(new Client(base), o); assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM appointments').get().c, n0, why + ' reddedilmeli');
    }
    assert.strictEqual((await anon.req('POST', '/randevu/akdeniz-boya', { hizmet: '1' })).status, 403, 'CSRF');
    ok('girdi doğrulama, honeypot, filtre, CSRF');

    const mg = new Client(base);
    await mg.post(`/randevu/r/${code}/ertele`, { tarih: day, saat: '09:00' }, `/randevu/r/${code}`);
    assert.strictEqual(db.prepare('SELECT start_at FROM appointments WHERE code=?').get(code).start_at, `${day} 09:00`, 'ertelendi');
    await mg.post(`/randevu/r/${code}/ertele`, { tarih: day, saat: '11:30' }, `/randevu/r/${code}`);
    assert.strictEqual(db.prepare('SELECT start_at FROM appointments WHERE code=?').get(code).start_at, `${day} 09:00`, 'çakışan erteleme reddedildi');
    await mg.post(`/randevu/r/${code}/iptal`, {}, `/randevu/r/${code}`);
    assert.strictEqual(db.prepare('SELECT status FROM appointments WHERE code=?').get(code).status, 'cancelled');
    assert.ok((await slots(svcK, day)).includes('09:00'), 'iptal saati geri açar');
    assert.strictEqual((await anon.get('/randevu/r/yanlis-kod')).status, 404);
    ok('erteleme, iptal, saatin geri açılması');

    const other = new Client(base); await other.post('/giris', { email: 'temizlik@ustapazar.local', password: 'demo123' });
    const ap = db.prepare("SELECT id FROM appointments WHERE service_name='Boya'").get().id;
    await other.post(`/pro/randevu/${ap}/durum`, { durum: 'iptal' }, '/pro/randevu');
    assert.strictEqual(db.prepare('SELECT status FROM appointments WHERE id=?').get(ap).status, 'confirmed', 'başka işletme dokunamaz');
    await pro.post(`/pro/randevu/${ap}/durum`, { durum: 'gelmedi' }, '/pro/randevu');
    assert.strictEqual(db.prepare('SELECT status FROM appointments WHERE id=?').get(ap).status, 'confirmed', 'gelecekteki randevu gelmedi olamaz');
    const staffId = String(db.prepare('SELECT id FROM booking_staff WHERE provider_id=?').get(pid).id);
    await pro.post('/pro/randevu/manuel', { name: 'Telefon Musteri', phone: '0542', hizmet: String(svcK), calisan: staffId, tarih: day, saat: '10:00' }, '/pro/randevu');
    assert.ok(db.prepare("SELECT 1 FROM appointments WHERE customer_name='Telefon Musteri'").get(), 'elle randevu eklendi');
    await pro.post('/pro/randevu/manuel', { name: 'Cakisan', hizmet: String(svcK), calisan: staffId, tarih: day, saat: '10:30' }, '/pro/randevu');
    assert.ok(!db.prepare("SELECT 1 FROM appointments WHERE customer_name='Cakisan'").get(), 'elle randevuda da çakışma yok');
    await pro.post('/pro/randevu/izinler', { date_from: day, date_to: day, staff_id: '', note: 'Test' }, '/pro/randevu/calisanlar');
    assert.deepStrictEqual(await slots(svcK, day), [], 'izin günü boş');
    ok('panel: yetki, elle randevu, izin');

    db.prepare('UPDATE booking_settings SET block_no_show=2 WHERE provider_id=?').run(pid);
    for (let i = 0; i < 2; i++) db.prepare("INSERT INTO appointments(code,provider_id,staff_id,service_id,customer_name,customer_phone,service_name,start_at,end_at,block_end,status) VALUES(?,?,?,?,?,?,?,?,?,?,'no_show')").run('ns' + i, pid, Number(staffId), svcK, 'X', '05559998877', 'Keşif', `2020-01-0${i + 1} 10:00`, `2020-01-0${i + 1} 11:00`, `2020-01-0${i + 1} 11:00`);
    assert.ok(B.isBlocked(B.getSettings(pid), '05559998877', ''), '2 gelmemeden sonra engel');
    assert.ok(!B.isBlocked(B.getSettings(pid), '05550000000', ''));
    ok('gelmeme engeli');

    assert.strictEqual((await anon.get('/randevu')).status, 200);
    assert.strictEqual((await cust.get('/randevularim')).status, 200);
    console.log('\nTüm randevu testleri geçti.');
  } catch (e) { console.error('\nTEST BAŞARISIZ:', e); process.exitCode = 1; } finally { server.close(); process.exit(process.exitCode || 0); }
})();
