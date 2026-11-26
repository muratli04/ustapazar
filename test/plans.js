// İşletme randevu planları: limitler, süre bitimi, satın alma (orders altyapısı), admin fiyat düzenleme
const assert = require('assert');
const { setupEnv, Client } = require('./booking-client');
setupEnv('planlar');
const app = require('../src/app'); const { db } = require('../src/db'); const B = require('../src/booking'); const pay = require('../src/payments');

const raw = (sql, ...a) => db.prepare(sql).run(...a);
const plan = (code) => db.prepare('SELECT * FROM booking_plans WHERE code=?').get(code);

(async () => {
  const server = app.listen(0); const base = `http://127.0.0.1:${server.address().port}`;
  const ok = (m) => console.log('  ✓', m);
  try {
    // --- katalog ---
    const cat = db.prepare('SELECT code,max_staff,max_appts,price_month,price_year FROM booking_plans ORDER BY sort').all();
    assert.deepStrictEqual(cat.map((p) => p.code), ['free', 'starter', 'pro', 'unlimited']);
    assert.deepStrictEqual([cat[0].max_staff, cat[0].max_appts, cat[0].price_month], [null, null, 0]); // deneme: tüm özellikler
    assert.deepStrictEqual([cat[1].max_staff, cat[1].max_appts], [3, 200]); assert.deepStrictEqual([cat[2].max_staff, cat[2].max_appts], [10, 1000]);
    assert.deepStrictEqual([cat[3].max_staff, cat[3].max_appts], [null, null]);
    assert.ok(cat[1].price_year < cat[1].price_month * 12, 'yıllık indirimli');
    assert.ok(db.prepare("SELECT price_half FROM booking_plans WHERE code='starter'").get().price_half > 0 && db.prepare("SELECT price_half, price_month FROM booking_plans WHERE code='starter'").get().price_half < cat[1].price_month * 6, '6 aylık indirimli');
    ok('plan kataloğu');
    raw("UPDATE booking_plans SET max_staff=1, max_appts=30 WHERE code='free'"); // sınır mantığını sınamak için deneme planını geçici kısıtla

    const P = db.prepare("SELECT id FROM users WHERE email='serkan@ustapazar.local'").get().id;
    const Q = db.prepare("SELECT id FROM users WHERE email='cemil@ustapazar.local'").get().id;
    B.ensureSetup(P); B.ensureSetup(Q);
    raw('UPDATE booking_settings SET enabled=1, min_notice_hours=0, cancel_hours=0, auto_confirm=1 WHERE provider_id IN (?,?)', P, Q);
    const staff = db.prepare('SELECT id FROM booking_staff WHERE provider_id=?').get(P).id;
    raw('DELETE FROM booking_hours WHERE staff_id=?', staff);
    for (let d = 0; d < 7; d++) raw('INSERT INTO booking_hours(staff_id,weekday,start_time,end_time) VALUES(?,?,?,?)', staff, d, '08:00', '22:00');
    const svc = Number(raw('INSERT INTO booking_services(provider_id,name,duration_min,price) VALUES(?,?,?,?)', P, 'Bakım', 30, 100).lastInsertRowid);
    const pro = new Client(base); await pro.login('serkan');

    // --- çalışan sınırı (sunucuda) ---
    assert.strictEqual(B.currentPlan(P).code, 'free');
    assert.strictEqual(B.canAddStaff(P), false);
    await pro.post('/pro/randevu/calisanlar', { name: 'İkinci Çalışan' }, '/pro/randevu/calisanlar');
    assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM booking_staff WHERE provider_id=?').get(P).c, 1, 'ücretsiz planda 2. çalışan eklenemez');
    ok('çalışan sınırı (Ücretsiz = 1)');

    // --- aylık randevu sınırı ---
    raw('UPDATE booking_plans SET max_appts=3 WHERE code=?', 'free');
    const day = B.addDays(B.today(), 4);
    const mk = (time, extra = {}) => B.createAppointment({ pid: P, serviceId: svc, staffId: staff, date: day, time, name: 'Test', phone: '05331112233', ...extra });
    const a1 = mk('09:00'), a2 = mk('10:00');
    const m = B.createManual({ pid: P, serviceId: svc, staffId: staff, date: day, time: '11:00', name: 'Telefon', phone: '0542' });
    assert.ok(m, 'manuel randevu');
    assert.strictEqual(B.monthCount(P, day.slice(0, 7)) >= 3, true, 'manuel randevu da sayılır');
    assert.throws(() => mk('12:00'), /bu ay randevu kabul edemiyor, lütfen arayın/, 'müşteri randevusu sınırda reddedilir');
    assert.throws(() => B.createManual({ pid: P, serviceId: svc, staffId: staff, date: day, time: '13:00', name: 'X' }), /sınırına ulaştın/, 'manuel de sınırlı');
    // HTTP üzerinden de
    const anon = new Client(base); raw("UPDATE booking_settings SET slug='plan-test' WHERE provider_id=?", P);
    const before = db.prepare('SELECT COUNT(*) c FROM appointments WHERE provider_id=?').get(P).c;
    await anon.post('/randevu/plan-test', { hizmet: String(svc), calisan: '0', tarih: day, saat: '14:00', name: 'Web Musteri', phone: '0533 444 55 66', kvkk: '1' }, '/randevu/plan-test');
    assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM appointments WHERE provider_id=?').get(P).c, before, 'web üzerinden de reddedilir');
    // iptal edilen sayılmaz
    assert.ok(B.cancelAppointment(a1.id, 'customer'));
    assert.ok(mk('12:00'), 'iptalden sonra yer açılır');
    // başka ay etkilenmez
    const far = B.addDays(day, 40);
    if (far.slice(0, 7) !== day.slice(0, 7)) { raw('UPDATE booking_settings SET max_days_ahead=120 WHERE provider_id=?', P); assert.ok(B.createAppointment({ pid: P, serviceId: svc, staffId: staff, date: far, time: '09:00', name: 'T', phone: '05331112233' }), 'başka ayın sayacı ayrı'); }
    ok('aylık randevu sınırı: müşteri + manuel sayılır, iptal sayılmaz, mesaj');

    // --- plan süresi: geçerli plan ve düşüş ---
    const starter = plan('starter');
    raw("UPDATE booking_settings SET plan_id=?, plan_until=datetime('now','localtime','+10 days') WHERE provider_id=?", starter.id, P);
    assert.strictEqual(B.currentPlan(P).code, 'starter'); assert.strictEqual(B.canAddStaff(P), true);
    raw("UPDATE booking_settings SET plan_until=datetime('now','localtime','-1 minutes') WHERE provider_id=?", P);
    assert.strictEqual(B.currentPlan(P).code, 'free', 'süre bitince Ücretsiz'); assert.strictEqual(B.canAddStaff(P), false);
    raw('UPDATE booking_plans SET max_appts=30 WHERE code=?', 'free');
    ok('plan süresi bitince Ücretsiz plana düşer');

    // --- satın alma ---
    const buy = (c, body) => c.post('/pro/randevu/plan/satin-al', body, '/pro/randevu/ayarlar');
    const orders0 = db.prepare('SELECT COUNT(*) c FROM orders').get().c;
    await buy(pro, { plan_id: String(starter.id), period: 'ay' });
    assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM orders').get().c, orders0, 'sözleşme onayı olmadan sipariş yok');
    for (const bad of [plan('free').id, 9999, 'x']) await buy(pro, { plan_id: String(bad), period: 'ay', sozlesme: '1' });
    assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM orders').get().c, orders0, 'ücretsiz/yok plan satın alınamaz');
    raw('UPDATE booking_plans SET is_active=0 WHERE code=?', 'pro'); await buy(pro, { plan_id: String(plan('pro').id), period: 'ay', sozlesme: '1' });
    assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM orders').get().c, orders0, 'pasif plan satın alınamaz'); raw('UPDATE booking_plans SET is_active=1 WHERE code=?', 'pro');
    const cust = await new Client(base).login('musteri'); assert.strictEqual((await buy(cust, { plan_id: String(starter.id), sozlesme: '1' })).status, 403, 'müşteri satın alamaz');
    assert.strictEqual((await buy(new Client(base), { plan_id: String(starter.id), sozlesme: '1' })).status, 403, 'misafir (CSRF/oturum) satın alamaz');

    // fiyat istemciden alınmaz
    let r = await buy(pro, { plan_id: String(starter.id), period: 'ay', sozlesme: '1', price: '1', amount: '1' });
    assert.ok(/^\/odeme\/demo\/\w+$/.test(r.location), 'demo ödemeye yönlenir: ' + r.location + r.text.slice(0, 100));
    const code = r.location.split('/').pop();
    let o = db.prepare('SELECT * FROM orders WHERE code=?').get(code);
    assert.strictEqual(o.package_type, 'booking_plan'); assert.strictEqual(o.amount, starter.price_month); assert.strictEqual(o.package_id, null); assert.strictEqual(o.status, 'pending');
    assert.ok(db.prepare("SELECT 1 FROM consents WHERE doc=?").get('mesafeli-satis-sozlesmesi:' + code), 'sözleşme onayı kaydı');
    assert.strictEqual(B.currentPlan(P).code, 'free', 'ödeme öncesi plan yok');
    // başarısız kart
    await pro.post('/odeme/demo/' + code, { card: '4000000000000002' }, '/odeme/demo/' + code);
    assert.strictEqual(db.prepare('SELECT status FROM orders WHERE code=?').get(code).status, 'failed'); assert.strictEqual(B.currentPlan(P).code, 'free');
    // başarılı
    r = await buy(pro, { plan_id: String(starter.id), period: 'ay', sozlesme: '1' }); const code2 = r.location.split('/').pop();
    // başka işletme siparişe dokunamaz
    const other = await new Client(base).login('cemil'); await other.post('/odeme/demo/' + code2, { card: '4242 4242 4242 4242' }, '/pro/randevu/ayarlar');
    assert.strictEqual(db.prepare('SELECT status FROM orders WHERE code=?').get(code2).status, 'pending', 'başkasının siparişi ödenemez');
    await pro.post('/odeme/demo/' + code2, { card: '4242 4242 4242 4242' }, '/odeme/demo/' + code2);
    assert.strictEqual(db.prepare('SELECT status FROM orders WHERE code=?').get(code2).status, 'paid');
    assert.strictEqual(B.currentPlan(P).code, 'starter'); assert.strictEqual(B.canAddStaff(P), true);
    const until1 = B.getSettings(P).plan_until;
    pay.fulfillOrder(db.prepare('SELECT id FROM orders WHERE code=?').get(code2).id); pay.fulfillOrder(db.prepare('SELECT id FROM orders WHERE code=?').get(code2).id);
    assert.strictEqual(B.getSettings(P).plan_until, until1, 'fulfill idempotent: süre iki kez uzamaz');
    assert.ok((await pro.get('/pro/siparis/' + code2)).text.includes('Randevu planı'), 'makbuz');
    assert.ok((await pro.get('/odeme/sonuc/' + code2)).status === 200);
    ok('satın alma: sözleşme, fiyat sunucuda, başarısız/başarılı ödeme, idempotent, yetki');

    // plan açıldıktan sonra çalışan eklenir, sınırda durur
    await pro.post('/pro/randevu/calisanlar', { name: 'Çalışan 2' }, '/pro/randevu/calisanlar'); await pro.post('/pro/randevu/calisanlar', { name: 'Çalışan 3' }, '/pro/randevu/calisanlar');
    await pro.post('/pro/randevu/calisanlar', { name: 'Çalışan 4' }, '/pro/randevu/calisanlar');
    assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM booking_staff WHERE provider_id=?').get(P).c, 3, 'Başlangıç = 3 çalışan');
    // pasif çalışanı yeniden açma da sınırlı
    const s3 = db.prepare("SELECT id FROM booking_staff WHERE provider_id=? AND name='Çalışan 3'").get(P).id;
    await pro.post(`/pro/randevu/calisanlar/${s3}`, { name: 'Çalışan 3', is_active: '0' }, '/pro/randevu/calisanlar');
    await pro.post('/pro/randevu/calisanlar', { name: 'Çalışan 4' }, '/pro/randevu/calisanlar');
    await pro.post(`/pro/randevu/calisanlar/${s3}`, { name: 'Çalışan 3', is_active: '1' }, '/pro/randevu/calisanlar');
    assert.strictEqual(db.prepare('SELECT is_active a FROM booking_staff WHERE id=?').get(s3).a, 0, 'sınır doluyken pasif çalışan açılamaz');
    ok('çalışan sınırı plana göre');

    // yıllık + uzatma
    r = await buy(pro, { plan_id: String(starter.id), period: 'yil', sozlesme: '1' }); const code3 = r.location.split('/').pop();
    o = db.prepare('SELECT * FROM orders WHERE code=?').get(code3); assert.strictEqual(o.amount, starter.price_year);
    await pro.post('/odeme/demo/' + code3, { card: '4242424242424242' }, '/odeme/demo/' + code3);
    const until2 = B.getSettings(P).plan_until;
    assert.ok(until2 > until1 && Date.parse(until2.replace(' ', 'T')) - Date.parse(until1.replace(' ', 'T')) > 360 * 86400000, 'yıllık süre mevcut sürenin üstüne eklenir');
    ok('yıllık seçenek ve süre uzatma');

    // Planım kartı
    const pg = (await pro.get('/pro/randevu/ayarlar')).text;
    assert.ok(pg.includes('Planım') && pg.includes('Başlangıç') && /Çalışan: <b>3 \/ 3<\/b>/.test(pg) && /Bu ay randevu/.test(pg) && pg.includes('/pro/randevu/plan/satin-al'), 'Planım kartı');
    ok('Planım kartı: plan, kullanım, yükselt');

    // --- admin ---
    const adm = new Client(base); await adm.post('/giris', { email: 'admin@ustapazar.local', password: 'admin123' });
    assert.strictEqual((await adm.get('/admin/randevu-planlari')).status, 200);
    for (const c of [pro, cust, new Client(base)]) assert.ok([302, 403].includes((await c.get('/admin/randevu-planlari')).status), 'admin dışı giremez');
    assert.strictEqual((await pro.post(`/admin/randevu-planlari/${starter.id}`, { name: 'HACK', price_month: '1', price_year: '1' }, '/pro/randevu/ayarlar')).status, 403);
    assert.strictEqual(plan('starter').name, 'Başlangıç', 'usta fiyat değiştiremez');
    await adm.post(`/admin/randevu-planlari/${starter.id}`, { name: 'Başlangıç', max_staff: '4', max_appts: '250', price_month: '249', price_year: '2400', is_active: '1' }, '/admin/randevu-planlari');
    let sp = plan('starter'); assert.deepStrictEqual([sp.max_staff, sp.max_appts, sp.price_month, sp.price_year], [4, 250, 249, 2400]);
    await adm.post(`/admin/randevu-planlari/${plan('unlimited').id}`, { name: 'Sınırsız', max_staff: '', max_appts: '', price_month: '999', price_year: '9990', is_active: '1' }, '/admin/randevu-planlari');
    assert.strictEqual(plan('unlimited').max_staff, null);
    await adm.post(`/admin/randevu-planlari/${plan('free').id}`, { name: 'Ücretsiz', max_staff: '1', max_appts: '30', price_month: '500', price_year: '500' }, '/admin/randevu-planlari');
    assert.strictEqual(plan('free').price_month, 0, 'Ücretsiz plan 0 TL kalır');
    assert.ok(db.prepare("SELECT 1 FROM audit_log WHERE action='admin_randevu_plan_guncelle'").get(), 'denetim günlüğü');
    // yeni sipariş yeni fiyatı kullanır, eskisi değişmez
    r = await buy(pro, { plan_id: String(starter.id), period: 'ay', sozlesme: '1' });
    assert.strictEqual(db.prepare('SELECT amount FROM orders WHERE code=?').get(r.location.split('/').pop()).amount, 249); assert.strictEqual(db.prepare('SELECT amount FROM orders WHERE code=?').get(code2).amount, starter.price_month);
    // iade planı geri alır
    await adm.post(`/admin/siparisler/${db.prepare('SELECT id FROM orders WHERE code=?').get(code3).id}/iade`, {}, '/admin/siparisler');
    assert.strictEqual(B.currentPlan(P).code, 'free', 'iade edilen plan geri alınır');
    assert.ok((await adm.get('/admin/siparisler')).text.includes('Randevu planı'));
    ok('admin: fiyat/limit düzenleme, yetki, iade');

    // --- ilk 2 ay deneme -> süre dolunca yeni online randevu yok -> plan alınca açılır (1 / 6 / 12 ay) ---
    {
      raw("UPDATE booking_plans SET max_staff=NULL, max_appts=NULL WHERE code='free'");
      raw("UPDATE booking_settings SET plan_id=NULL, plan_until=NULL, created_at=datetime('now','localtime') WHERE provider_id=?", Q);
      assert.strictEqual(B.currentPlan(Q).code, 'free'); const u0 = B.planUsage(Q); assert.ok(u0.trial && u0.daysLeft > 55 && u0.daysLeft <= 62, 'deneme ~2 ay: ' + u0.daysLeft);
      raw("UPDATE booking_settings SET created_at=datetime('now','localtime','-3 months') WHERE provider_id=?", Q);
      assert.strictEqual(B.currentPlan(Q).code, 'expired'); assert.ok(B.planUsage(Q).expired);
      const qs = db.prepare('SELECT id FROM booking_staff WHERE provider_id=?').get(Q).id;
      const qsvc = Number(raw('INSERT INTO booking_services(provider_id,name,duration_min,price) VALUES(?,?,?,?)', Q, 'Deneme', 30, 50).lastInsertRowid);
      raw('DELETE FROM booking_hours WHERE staff_id=?', qs); for (let d = 0; d < 7; d++) raw('INSERT INTO booking_hours(staff_id,weekday,start_time,end_time) VALUES(?,?,?,?)', qs, d, '08:00', '22:00');
      const qday = B.addDays(B.today(), 3);
      assert.deepStrictEqual(B.availableSlots(Q, qsvc, null, qday), [], 'süresi dolan işletmede slot yok');
      assert.throws(() => B.createAppointment({ pid: Q, serviceId: qsvc, staffId: qs, date: qday, time: '09:00', name: 'T', phone: '05331112233' }), /süresi dolmuş/);
      assert.throws(() => B.createManual({ pid: Q, serviceId: qsvc, staffId: qs, date: qday, time: '09:00', name: 'T' }), /sınır/);
      const hs = B.planByCode('starter'); assert.strictEqual(B.planPrice(hs, 6), hs.price_half); assert.strictEqual(B.planPrice(hs, 12), hs.price_year); assert.strictEqual(B.planPrice(hs, 1), hs.price_month);
      assert.strictEqual(B.periodMonths('6ay'), 6); assert.strictEqual(B.periodMonths('x'), 1);
      B.applyPlan(Q, hs.id, 6);
      const until6 = B.getSettings(Q).plan_until; const diff = (Date.parse(until6.replace(' ', 'T') + 'Z') - Date.now()) / 86400000;
      assert.ok(diff > 175 && diff < 190, '6 ay: ' + diff); assert.strictEqual(B.currentPlan(Q).code, 'starter');
      assert.ok(B.availableSlots(Q, qsvc, null, qday).length > 0, 'plan alınca slotlar açılır');
      // deneme sürerken plan alınırsa ücretli süre deneme bitişinden başlar
      raw("UPDATE booking_settings SET plan_id=NULL, plan_until=NULL, created_at=datetime('now','localtime') WHERE provider_id=?", Q);
      B.applyPlan(Q, hs.id, 1); const d2 = (Date.parse(B.getSettings(Q).plan_until.replace(' ', 'T') + 'Z') - Date.now()) / 86400000;
      assert.ok(d2 > 85 && d2 < 95, 'deneme + 1 ay: ' + d2);
      ok('2 ay deneme, süre dolunca kapanma, 1/6/12 ay plan, deneme günleri korunur');
    }

    // --- plan geçişinde ödenmiş süre kaybolmaz; dizinde süresi dolan işletme listelenmez ---
    {
      const hs = B.planByCode('starter'), hp = B.planByCode('pro');
      raw("UPDATE booking_settings SET plan_id=?, plan_until=datetime('now','localtime','+300 days'), created_at=datetime('now','localtime','-3 months') WHERE provider_id=?", hs.id, Q);
      B.applyPlan(Q, hp.id, 1);
      const dd = (Date.parse(B.getSettings(Q).plan_until.replace(' ', 'T') + 'Z') - Date.now()) / 86400000;
      assert.ok(dd > 30 + 300 * (hs.price_month / 30) / (hp.price_month / 30) - 3, 'kalan süre oranla taşındı: ' + dd); assert.ok(dd > 120, 'ödenen süre silinmedi');
      raw("UPDATE booking_settings SET plan_id=NULL, plan_until=NULL WHERE provider_id=?", Q);
      assert.strictEqual(B.currentPlan(Q).code, 'expired');
      const dir = await new Client(base).get('/randevu'); assert.strictEqual(dir.status, 200);
      const slugQ = B.getSettings(Q).slug; assert.ok(!dir.text.includes('/randevu/' + slugQ + '"'), 'süresi dolan işletme dizinde yok');
      const r1 = await pro.post('/pro/randevu/hizmetler', { name: 'Kısa', duration_min: '0', buffer_min: '0', price: '10' }, '/pro/randevu/hizmetler');
      assert.strictEqual(db.prepare("SELECT COUNT(*) c FROM booking_services WHERE name='Kısa'").get().c, 0, 'süre 0 reddedilir');
      await pro.post('/pro/randevu/hizmetler', { name: 'Eksi', duration_min: '30', buffer_min: '0', price: '-5' }, '/pro/randevu/hizmetler');
      assert.strictEqual(db.prepare("SELECT COUNT(*) c FROM booking_services WHERE name='Eksi'").get().c, 0, 'negatif fiyat reddedilir');
      ok('plan geçişi süreyi korur, dizin süresi dolanı gizler, süre/fiyat doğrulaması');
    }

    // canlıda demo ödeme kapalı
    const ne = process.env.NODE_ENV; process.env.NODE_ENV = 'production'; delete process.env.ALLOW_DEMO_PAYMENTS;
    assert.strictEqual(pay.gateways.demo.isConfigured(), false, 'canlıda demo kapalı'); process.env.NODE_ENV = ne;
    ok('canlıda demo ödeme kapalı');
    console.log('\nTüm plan testleri geçti.');
  } catch (e) { console.error('\nTEST BAŞARISIZ:', e); process.exitCode = 1; } finally { server.close(); process.exit(process.exitCode || 0); }
})();
