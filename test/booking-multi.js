// Randevu: çoklu hizmet, adreste hizmet (boyacı/tesisatçı), saat bazlı kapatma
const assert = require('assert');
const { setupEnv, Client } = require('./booking-client');
setupEnv('coklu');
const app = require('../src/app'); const { db } = require('../src/db'); const B = require('../src/booking');

(async () => {
  const server = app.listen(0); const base = `http://127.0.0.1:${server.address().port}`;
  const ok = (m) => console.log('  ✓', m);
  try {
    const pro = await new Client(base).login('usta');
    const pid = db.prepare("SELECT id FROM users WHERE email='usta@ustapazar.local'").get().id;
    const anon = new Client(base);
    const settings = { enabled: '1', title: 'Boya Evi', slug: 'boya-evi', slot_step: '30', min_notice_hours: '0', max_days_ahead: '30', cancel_hours: '4', auto_confirm: '1', block_no_show: '0' };
    // Hizmetler: işletmede (kuaför tarzı) ve müşterinin adresinde (boyacı tarzı)
    await pro.post('/pro/randevu/hizmetler', { name: 'Saç kesimi', duration_min: '30', buffer_min: '0', price: '300', at_customer: '0' }, '/pro/randevu/hizmetler');
    await pro.post('/pro/randevu/hizmetler', { name: 'Saç boyama', duration_min: '60', buffer_min: '15', price: '700', at_customer: '0' }, '/pro/randevu/hizmetler');
    await pro.post('/pro/randevu/hizmetler', { name: 'İç cephe boyama', duration_min: '240', buffer_min: '30', price: '', at_customer: '1' }, '/pro/randevu/hizmetler');
    await pro.post('/pro/randevu/ayarlar', settings, '/pro/randevu/ayarlar');
    const S = (n) => db.prepare('SELECT * FROM booking_services WHERE name=?').get(n);
    const kes = S('Saç kesimi'), boy = S('Saç boyama'), cephe = S('İç cephe boyama');
    assert.strictEqual(cephe.at_customer, 1); assert.strictEqual(kes.at_customer, 0);
    let day = B.addDays(B.today(), 3); while (B.weekday(day) > 4) day = B.addDays(day, 1);
    let dayB = B.addDays(day, 1); while (B.weekday(dayB) > 4) dayB = B.addDays(dayB, 1);
    const slots = async (ids, d) => JSON.parse((await anon.get(`/randevu/boya-evi/musait?hizmet=${[].concat(ids).join(',')}&tarih=${d}`)).text).slots;
    ok('hizmet yeri (işletmede / adreste) kaydediliyor');

    // Çoklu hizmet: süre toplanır, tampon en büyüğü
    const r1 = B.resolveServices(pid, [kes.id, boy.id]);
    assert.strictEqual(r1.duration_min, 90); assert.strictEqual(r1.buffer_min, 15); assert.strictEqual(r1.price, 1000); assert.strictEqual(r1.name, 'Saç kesimi + Saç boyama');
    let sl = await slots([kes.id, boy.id], day);
    assert.strictEqual(sl[sl.length - 1], '16:30', '90 dk: 18:00 kapanışta son başlangıç 16:30 -> ' + sl.slice(-3));
    assert.deepStrictEqual(await slots([kes.id, kes.id], day), await slots(kes.id, day), 'tekrarlanan id tek sayılır');
    ok('çoklu hizmet: süre/fiyat toplanıyor');

    const book = (c, o) => c.post('/randevu/boya-evi', { calisan: '0', tarih: day, saat: '10:00', name: 'Cok Hizmet', phone: '0533 111 22 33', kvkk: '1', ...o }, '/randevu/boya-evi');
    let r = await book(new Client(base), { hizmet: [String(kes.id), String(boy.id)] });
    const code = r.location.split('/').pop();
    let a = db.prepare('SELECT * FROM appointments WHERE code=?').get(code);
    assert.ok(a, r.location);
    assert.strictEqual(a.service_name, 'Saç kesimi + Saç boyama'); assert.strictEqual(a.price, 1000);
    assert.strictEqual(a.end_at, `${day} 11:30`); assert.strictEqual(a.block_end, `${day} 11:45`); assert.strictEqual(a.location_type, 'business');
    assert.deepStrictEqual(JSON.parse(a.service_ids), [kes.id, boy.id]);
    assert.ok(!(await slots(boy.id, day)).includes('11:00'), 'çok hizmetli randevu tüm süreyi bloklar');
    ok('çok hizmetli randevu alınıyor, tüm süre dolu görünüyor');

    // Karışık yer reddedilir
    const n0 = db.prepare('SELECT COUNT(*) c FROM appointments').get().c;
    await book(new Client(base), { hizmet: [String(kes.id), String(cephe.id)], saat: '12:00', address: 'Girne Karaoglanoglu Ataturk Cad 12' });
    assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM appointments').get().c, n0, 'işletmede + adreste hizmet aynı randevuda olamaz');
    assert.deepStrictEqual(await slots([kes.id, cephe.id], day), [], 'karışık seçimde saat yok');
    ok('karışık hizmet yeri reddi');

    // Adreste hizmet: adres zorunlu
    await book(new Client(base), { hizmet: String(cephe.id), tarih: dayB, saat: '09:00', phone: '0533 222 33 44' });
    assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM appointments').get().c, n0, 'adressiz adreste-hizmet reddedilir');
    r = await book(new Client(base), { hizmet: String(cephe.id), tarih: dayB, saat: '09:00', phone: '0533 222 33 44', address: 'Girne, Karaoglanoglu, Ataturk Cd. No:12 Daire 3' });
    const c2 = r.location.split('/').pop();
    a = db.prepare('SELECT * FROM appointments WHERE code=?').get(c2);
    assert.strictEqual(a.location_type, 'customer'); assert.ok(a.customer_address.includes('Karaoglanoglu')); assert.strictEqual(a.price, null);
    assert.strictEqual(a.end_at, `${dayB} 13:00`); assert.strictEqual(a.block_end, `${dayB} 13:30`);
    assert.ok((await anon.get('/randevu/r/' + c2)).text.includes('Karaoglanoglu'), 'yönetim sayfası adresi gösterir');
    assert.ok((await anon.get(`/randevu/r/${c2}/takvim.ics`)).text.includes('LOCATION:Girne\\, Karaoglanoglu'), 'takvim konumu müşterinin adresi');
    assert.ok((await pro.get(`/pro/randevu?gun=${dayB}`)).text.includes('Karaoglanoglu'), 'işletme panelinde adres');
    ok('adreste hizmet: adres zorunlu, panelde ve takvimde görünür');

    // Çok hizmetli randevuyu ertele (süre korunur)
    const mg = new Client(base);
    await mg.post(`/randevu/r/${code}/ertele`, { tarih: day, saat: '14:00' }, `/randevu/r/${code}`);
    a = db.prepare('SELECT * FROM appointments WHERE code=?').get(code);
    assert.strictEqual(a.start_at, `${day} 14:00`); assert.strictEqual(a.end_at, `${day} 15:30`, 'ertelemede 90 dk korunur'); assert.strictEqual(a.block_end, `${day} 15:45`);
    ok('çok hizmetli randevu ertelenince süre korunuyor');

    // Saat bazlı kapatma (panel): 12:00-14:00 kapalı
    r = await pro.post('/pro/randevu/izinler', { date_from: day, date_to: day, start_time: '12:00', end_time: '14:00', staff_id: '', note: 'Ogle', donus: 'takvim' }, `/pro/randevu?gun=${day}`);
    const t = db.prepare("SELECT * FROM booking_timeoff WHERE start_time='12:00'").get();
    assert.ok(t && t.end_time === '14:00' && t.date_from === day);
    sl = await slots(kes.id, day);
    assert.ok(!sl.includes('12:00') && !sl.includes('12:30') && !sl.includes('13:30'), 'kapalı saatlerde slot yok: ' + sl);
    assert.ok(sl.includes('11:30') && sl.includes('11:00') && sl.includes('16:00'), 'kapalı aralığın dışı açık');
    assert.ok(!(await slots(boy.id, day)).includes('11:30'), 'hizmet kapalı saate taşıyorsa slot yok (11:30 + 60dk > 12:00)');
    assert.ok((await slots(boy.id, day)).includes('11:00'), '11:00 + 60dk = 12:00 tam değer: açık');
    // Aynı gün tam gün kapatma (saat yok) hâlâ çalışır; saat bazlı kapatma tam gün sayılmaz
    assert.ok((await slots(kes.id, day)).length > 0, 'saat bazlı kapatma günü tamamen kapatmaz');
    // Doğrulama
    const cnt = db.prepare('SELECT COUNT(*) c FROM booking_timeoff').get().c;
    await pro.post('/pro/randevu/izinler', { date_from: day, date_to: day, start_time: '15:00', end_time: '14:00', donus: 'takvim' }, `/pro/randevu?gun=${day}`);
    await pro.post('/pro/randevu/izinler', { date_from: day, date_to: B.addDays(day, 2), start_time: '15:00', end_time: '16:00', donus: 'takvim' }, `/pro/randevu?gun=${day}`);
    await pro.post('/pro/randevu/izinler', { date_from: day, date_to: day, start_time: '99:00', end_time: '23:00', donus: 'takvim' }, `/pro/randevu?gun=${day}`);
    assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM booking_timeoff').get().c, cnt, 'geçersiz saat aralıkları kaydedilmez');
    // Müşteri kapalı saate randevu alamaz
    const n1 = db.prepare('SELECT COUNT(*) c FROM appointments').get().c;
    await book(new Client(base), { hizmet: String(kes.id), saat: '12:30', phone: '0533 999 88 77' });
    assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM appointments').get().c, n1, 'kapalı saate randevu yok');
    // Çalışana özel kapatma
    const staffId = db.prepare('SELECT id FROM booking_staff WHERE provider_id=?').get(pid).id;
    await pro.post('/pro/randevu/izinler', { date_from: day, date_to: day, start_time: '16:00', end_time: '17:00', staff_id: String(staffId), donus: 'takvim' }, `/pro/randevu?gun=${day}`);
    assert.ok(!(await slots(kes.id, day)).includes('16:00'), 'çalışana özel kapatma');
    // Kapatmayı aç
    await pro.post(`/pro/randevu/izinler/${t.id}/sil`, { donus: 'takvim', gun: day }, `/pro/randevu?gun=${day}`);
    assert.ok((await slots(kes.id, day)).includes('12:30'), 'kapatma kaldırılınca saat açılır');
    // Başka işletme kapatmayı silemez
    const other = await new Client(base).login('temizlik');
    const t2 = db.prepare("SELECT id FROM booking_timeoff WHERE start_time='16:00'").get();
    await other.post(`/pro/randevu/izinler/${t2.id}/sil`, {}, '/pro/randevu');
    assert.ok(db.prepare('SELECT 1 FROM booking_timeoff WHERE id=?').get(t2.id), 'başkası silemez');
    ok('saat bazlı kapatma: ekle, doğrula, slotları kapat, çalışana özel, kaldır, yetki');

    // Panel çoklu elle randevu
    r = await pro.post('/pro/randevu/manuel', { name: 'Telefon', phone: '0542', hizmet: [String(kes.id), String(boy.id)], calisan: String(staffId), tarih: day, saat: '09:00' }, `/pro/randevu?gun=${day}`);
    const m = db.prepare("SELECT * FROM appointments WHERE customer_name='Telefon'").get();
    assert.ok(m && m.service_name === 'Saç kesimi + Saç boyama' && m.end_at === `${day} 10:30`, 'elle çok hizmetli randevu');
    for (const u of ['/pro/randevu', '/pro/randevu/hizmetler', '/pro/randevu/calisanlar', `/pro/randevu?gun=${day}`, '/randevu/boya-evi', '/randevu/boya-evi?hizmet=' + kes.id + ',' + boy.id]) assert.strictEqual((await (u.startsWith('/pro') ? pro : anon).get(u)).status, 200, u);
    const html = (await anon.get('/randevu/boya-evi')).text;
    assert.ok(html.includes('type="checkbox" name="hizmet"') && html.includes('data-loc="customer"') && html.includes('id="addr-box"'), 'sayfa çoklu seçim + adres alanı');
    ok('elle çok hizmetli randevu, sayfalar');

    // Usta (boyacı) başka bir işletmeden (berber) randevu alabilir; kendi işletmesinden alamaz
    const barber = await new Client(base).login('temizlik');
    await barber.post('/pro/randevu/hizmetler', { name: 'Sakal tıraşı', duration_min: '30', buffer_min: '0', price: '200', at_customer: '0' }, '/pro/randevu/hizmetler');
    await barber.post('/pro/randevu/ayarlar', { ...settings, title: 'Berber Ali', slug: 'berber-ali' }, '/pro/randevu/ayarlar');
    const bsvc = db.prepare("SELECT id FROM booking_services WHERE name='Sakal tıraşı'").get().id;
    const bookB = (c, slug, o) => c.post('/randevu/' + slug, { calisan: '0', tarih: day, saat: '10:00', name: 'Hasan Usta', phone: '0533 555 44 33', kvkk: '1', ...o }, '/randevu/' + slug);
    r = await bookB(pro, 'berber-ali', { hizmet: String(bsvc) });
    assert.ok(/^\/randevu\/r\//.test(r.location), 'usta başka işletmeden randevu alabilir: ' + r.location);
    const own = db.prepare("SELECT * FROM appointments WHERE service_name='Sakal tıraşı'").get();
    assert.strictEqual(own.customer_id, pid, 'randevu ustanın hesabına bağlı');
    const mine = (await pro.get('/randevularim')).text;
    assert.ok(mine.includes('Berber Ali') && mine.includes('Aldığım randevular'), 'ustanın "aldığım randevular" sayfası ve sekmesi');
    const n2 = db.prepare('SELECT COUNT(*) c FROM appointments').get().c;
    await bookB(pro, 'boya-evi', { hizmet: String(kes.id), saat: '09:30' });
    assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM appointments').get().c, n2, 'kendi işletmesinden randevu alamaz');
    ok('usta başka işletmeden randevu alabiliyor ve görüyor; kendi işletmesinden alamıyor');

    console.log('\nTüm çoklu hizmet testleri geçti.');
  } catch (e) { console.error('\nTEST BAŞARISIZ:', e); process.exitCode = 1; } finally { server.close(); process.exit(process.exitCode || 0); }
})();
