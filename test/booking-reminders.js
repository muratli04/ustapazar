// Randevu hatırlatmaları ve e-posta bildirimleri: 24s / 2s hatırlatma, idempotentlik, iptal/erteleme, sınırlar
const assert = require('assert');
const { setupEnv, Client } = require('./booking-client');
setupEnv('hatirlatma');
const app = require('../src/app'); const { db } = require('../src/db'); const B = require('../src/booking');
const R = require('../src/booking-reminders'); const delivery = require('../src/delivery');

const sent = [];
delivery.sendEmail = async (to, subject, text) => { sent.push({ to, subject, text }); };
const raw = (sql, ...a) => db.prepare(sql).run(...a);
const shift = (s, min) => new Date(Date.parse(s.replace(' ', 'T') + ':00Z') + min * 60000).toISOString().slice(0, 16).replace('T', ' ');
const smtpOn = () => { process.env.SMTP_HOST = 'x'; process.env.SMTP_FROM = 'a@b.c'; process.env.BASE_URL = 'https://ustada.test'; };

(async () => {
  const server = app.listen(0); const base = `http://127.0.0.1:${server.address().port}`;
  const ok = (m) => console.log('  ✓', m);
  try {
    const P = db.prepare("SELECT id FROM users WHERE email='serkan@ustapazar.local'").get().id;
    B.ensureSetup(P);
    raw('UPDATE booking_settings SET enabled=1, min_notice_hours=0, cancel_hours=0, auto_confirm=1, reminders_on=1, plan_id=(SELECT id FROM booking_plans WHERE code=\'unlimited\'), plan_until=\'2999-01-01 00:00:00\' WHERE provider_id=?', P);
    const staff = db.prepare('SELECT id FROM booking_staff WHERE provider_id=?').get(P).id;
    raw('DELETE FROM booking_hours WHERE staff_id=?', staff);
    for (let d = 0; d < 7; d++) raw('INSERT INTO booking_hours(staff_id,weekday,start_time,end_time) VALUES(?,?,?,?)', staff, d, '08:00', '22:00');
    const svc = Number(raw('INSERT INTO booking_services(provider_id,name,duration_min,price) VALUES(?,?,?,?)', P, 'Bakım', 30, 100).lastInsertRowid);
    let n = 0;
    // Randevu: gelecekte, 'eski' oluşturulmuş (hatırlatma penceresinden önce alınmış gibi)
    const mk = (date, time, extra = {}) => {
      const a = B.createAppointment({ pid: P, serviceId: svc, staffId: staff, date, time, name: 'Ayşe Kaya', phone: '0533111' + String(2000 + ++n), email: extra.email === undefined ? `m${n}@example.com` : extra.email });
      raw("UPDATE appointments SET created_at='2020-01-01 00:00:00' WHERE id=?", a.id);
      return db.prepare('SELECT * FROM appointments WHERE id=?').get(a.id);
    };
    const d1 = B.addDays(B.today(), 5), d2 = B.addDays(B.today(), 6), d3 = B.addDays(B.today(), 7);
    const take = () => sent.splice(0, sent.length);

    // --- SMTP / BASE_URL yoksa sessizce atla ---
    const a1 = mk(d1, '10:00');
    delete process.env.SMTP_HOST; delete process.env.SMTP_FROM; process.env.BASE_URL = 'https://ustada.test';
    let r = await R.runReminders(shift(a1.start_at, -60));
    assert.deepStrictEqual([r.sent, sent.length], [0, 0], 'SMTP yok: gönderilmez');
    assert.strictEqual(db.prepare('SELECT reminded FROM appointments WHERE id=?').get(a1.id).reminded, 0, 'SMTP yokken rezerve edilmez');
    smtpOn(); delete process.env.BASE_URL;
    const warn = console.warn; let warned = 0; console.warn = () => { warned++; };
    r = await R.runReminders(shift(a1.start_at, -60)); console.warn = warn;
    assert.strictEqual(sent.length, 0, 'BASE_URL yok: gönderilmez'); assert.strictEqual(warned, 1, 'uyarı yazılır');
    ok('SMTP ya da BASE_URL yoksa atlanır (rezerve edilmez)');

    // --- 24 saat: bir kez ---
    smtpOn();
    r = await R.runReminders(shift(a1.start_at, -25 * 60)); assert.strictEqual(sent.length, 0, '24 saatten uzak: yok');
    r = await R.runReminders(shift(a1.start_at, -23 * 60));
    assert.strictEqual(sent.length, 1); assert.strictEqual(sent[0].to, 'm1@example.com');
    assert.ok(sent[0].text.includes(`https://ustada.test/randevu/r/${a1.code}`) && /yarın/.test(sent[0].text), 'bağlantı ve metin');
    assert.ok(!/[\r\n]/.test(sent[0].subject));
    await R.runReminders(shift(a1.start_at, -22 * 60)); await R.runReminders(shift(a1.start_at, -23 * 60));
    assert.strictEqual(sent.length, 1, 'idempotent: 24s tekrar gitmez');
    ok('24 saat önce hatırlatma, tekrar gitmez');

    // --- 2 saat: ayrı takip ---
    await R.runReminders(shift(a1.start_at, -100));
    assert.strictEqual(sent.length, 2); assert.ok(/2 saat/.test(sent[1].text));
    await R.runReminders(shift(a1.start_at, -90)); await R.runReminders(shift(a1.start_at, -10));
    assert.strictEqual(sent.length, 2, 'idempotent: 2s tekrar gitmez');
    assert.strictEqual(db.prepare('SELECT reminded FROM appointments WHERE id=?').get(a1.id).reminded, 3);
    await R.runReminders(shift(a1.start_at, 5)); assert.strictEqual(sent.length, 2, 'geçmiş randevuya hatırlatma yok');
    take(); ok('2 saat önce hatırlatma ayrı takip edilir');

    // --- doğrudan 2 saat penceresinde yakalanırsa yalnızca 2s gider ---
    const a2 = mk(d1, '12:00');
    await R.runReminders(shift(a2.start_at, -90)); assert.strictEqual(sent.length, 1); assert.ok(/2 saat/.test(sent[0].text));
    await R.runReminders(shift(a2.start_at, -80)); assert.strictEqual(sent.length, 1, '24s ayrıca gönderilmez'); take();
    ok('geç yakalanan randevuya tek hatırlatma');

    // --- iptal / bekleyen / e-postasız / ayar kapalı / geç alınmış ---
    const c1 = mk(d2, '09:00'); B.cancelAppointment(c1.id, 'customer');
    const c2 = mk(d2, '10:00'); raw("UPDATE appointments SET status='pending' WHERE id=?", c2.id);
    const c3 = mk(d2, '11:00', { email: '' });
    const c4 = mk(d2, '12:00'); raw("UPDATE appointments SET created_at=? WHERE id=?", shift(c4.start_at, -30) + ':00', c4.id); // 30 dk önce alındı
    await R.runReminders(shift(c4.start_at, -60 * 23));
    assert.strictEqual(sent.length, 0, 'iptal/bekleyen/e-postasız/yeni alınmış: gitmez: ' + JSON.stringify(sent));
    assert.strictEqual(db.prepare('SELECT reminded FROM appointments WHERE id=?').get(c4.id).reminded, 1, 'yeni alınan işaretlenir (tekrar denenmez)');
    const c5 = mk(d2, '13:00'); raw('UPDATE booking_settings SET reminders_on=0 WHERE provider_id=?', P);
    await R.runReminders(shift(c5.start_at, -60)); assert.strictEqual(sent.length, 0, 'ayar kapalı: gitmez');
    raw('UPDATE booking_settings SET reminders_on=1 WHERE provider_id=?', P);
    await R.runReminders(shift(c5.start_at, -60)); assert.strictEqual(sent.length, 1, 'ayar açılınca gider'); take();
    ok('iptal, bekleyen, e-postasız, ayar kapalı, yeni alınmış randevu');

    // --- erteleme hatırlatmayı sıfırlar ---
    const e1 = mk(d3, '10:00');
    await R.runReminders(shift(e1.start_at, -23 * 60)); assert.strictEqual(sent.length, 1); take();
    B.rescheduleAppointment(db.prepare('SELECT * FROM appointments WHERE id=?').get(e1.id), d3, '15:00');
    assert.strictEqual(db.prepare('SELECT reminded FROM appointments WHERE id=?').get(e1.id).reminded, 0, 'erteleme sıfırlar');
    await R.runReminders(shift(`${d3} 15:00`, -23 * 60)); assert.strictEqual(sent.length, 1, 'yeni saat için yeniden gider');
    assert.ok(sent[0].text.includes('15:00')); take();
    ok('erteleme hatırlatmayı sıfırlar');

    // --- gönderim hatası: tekrar denenir, çifte gitmez ---
    const f1 = mk(d3, '18:00'); const orig = delivery.sendEmail;
    delivery.sendEmail = async () => { throw new Error('smtp down'); };
    const ce = console.error; console.error = () => {};
    r = await R.runReminders(shift(f1.start_at, -60)); console.error = ce; delivery.sendEmail = orig;
    assert.strictEqual(r.failed, 1); assert.strictEqual(db.prepare('SELECT reminded FROM appointments WHERE id=?').get(f1.id).reminded & 2, 0, 'başarısız: rezervasyon geri alınır');
    await R.runReminders(shift(f1.start_at, -55)); assert.strictEqual(sent.filter((m) => m.to === db.prepare('SELECT customer_email e FROM appointments WHERE id=?').get(f1.id).e).length, 1);
    take(); ok('SMTP hatasında yeniden denenir');

    // --- aynı adrese saatte en fazla 5 bildirim ---
    const lim = 'spam@example.com'; raw('DELETE FROM booking_mail_log');
    const res = Array.from({ length: 7 }, () => B.allowMail(lim, 'x'));
    assert.deepStrictEqual(res, [true, true, true, true, true, false, false], 'saatte 5');
    assert.ok(B.allowMail('Spam2@Example.com', 'x') && B.allowMail('spam2@example.com', 'x'), 'farklı adres ayrı sayılır; büyük/küçük harf aynı');
    raw("UPDATE booking_mail_log SET created_at=datetime('now','localtime','-2 hours') WHERE email=?", lim);
    assert.ok(B.allowMail(lim, 'x'), 'bir saat sonra yeniden açılır');
    // hatırlatma da sınıra tabidir ve rezerve edilmeden bırakılır
    const g1 = mk(d3, '19:00', { email: 'full@example.com' }); for (let i = 0; i < 5; i++) B.allowMail('full@example.com', 'x');
    r = await R.runReminders(shift(g1.start_at, -60)); assert.strictEqual(r.sent, 0); assert.strictEqual(r.failed, 1);
    assert.strictEqual(db.prepare('SELECT reminded FROM appointments WHERE id=?').get(g1.id).reminded & 2, 0, 'sınırda rezerve edilmez');
    ok('e-posta başına saatlik sınır');

    // --- işletmeye yeni randevu e-postası + müşteri onayı (HTTP) ---
    take(); raw('DELETE FROM booking_mail_log'); delete process.env.BASE_URL; // geliştirmede Host'tan bağlantı
    raw("UPDATE booking_settings SET slug='bakim-test' WHERE provider_id=?", P);
    const day = B.addDays(B.today(), 8);
    const anon = new Client(base);
    const rb = await anon.post('/randevu/bakim-test', { hizmet: String(svc), calisan: '0', tarih: day, saat: '09:00', name: 'Deneme Musteri', phone: '0533 999 11 22', email: 'dm@example.com', kvkk: '1' }, '/randevu/bakim-test');
    assert.ok(/^\/randevu\/r\//.test(rb.location), rb.location);
    await new Promise((x) => setTimeout(x, 100));
    const pm = sent.find((m) => m.to === 'serkan@ustapazar.local'), cm = sent.find((m) => m.to === 'dm@example.com');
    assert.ok(pm && /Deneme Musteri/.test(pm.text) && /\/pro\/randevu\?gun=/.test(pm.text) && /Yeni randevu/.test(pm.subject), 'işletmeye bildirim');
    assert.ok(cm && cm.text.includes('/randevu/r/'), 'müşteriye onay');
    // canlıda BASE_URL yoksa Host'a güvenilmez: bağlantı eklenmez
    take(); const nodeEnv = process.env.NODE_ENV; process.env.NODE_ENV = 'production';
    assert.strictEqual(R.linkBase({ protocol: 'http', get: () => 'evil.example' }), null, 'canlıda Host başlığına güvenilmez');
    process.env.NODE_ENV = nodeEnv; process.env.BASE_URL = 'https://ustada.test';
    assert.strictEqual(R.linkBase({ protocol: 'http', get: () => 'evil.example' }), 'https://ustada.test');
    ok('işletme bildirimi, BASE_URL / Host kuralı');

    // --- ayar: Hatırlatmalar açık ---
    const pro = new Client(base); await pro.login('serkan');
    const form = { enabled: '1', title: 'Klima', slug: 'bakim-test', slot_step: '30', min_notice_hours: '0', max_days_ahead: '30', cancel_hours: '0', auto_confirm: '1', block_no_show: '0' };
    await pro.post('/pro/randevu/ayarlar', form, '/pro/randevu/ayarlar');
    assert.strictEqual(db.prepare('SELECT reminders_on FROM booking_settings WHERE provider_id=?').get(P).reminders_on, 0, 'işaret yoksa kapanır');
    await pro.post('/pro/randevu/ayarlar', { ...form, reminders_on: '1' }, '/pro/randevu/ayarlar');
    assert.strictEqual(db.prepare('SELECT reminders_on FROM booking_settings WHERE provider_id=?').get(P).reminders_on, 1);
    assert.ok((await pro.get('/pro/randevu/ayarlar')).text.includes('name="reminders_on"'));
    ok('panel ayarı: hatırlatmalar açık');

    // --- zamanlayıcı testte başlamaz ---
    assert.strictEqual(R.startReminders(), null, 'NODE_ENV=test: zamanlayıcı yok');
    ok('zamanlayıcı testte başlamaz');
    console.log('\nTüm hatırlatma testleri geçti.');
  } catch (e) { console.error('\nTEST BAŞARISIZ:', e); process.exitCode = 1; } finally { server.close(); process.exit(process.exitCode || 0); }
})();
