// Usta istatistikleri: sayaçlar (oturum başına tek profil görüntüleme, bot sayılmaz, sahibi sayılmaz) ve panel sayfası
const assert = require('assert');
const { setupEnv, Client } = require('./booking-client');
setupEnv('istatistik');
const app = require('../src/app'); const { db } = require('../src/db'); const S = require('../src/stats');
(async () => {
  const srv = app.listen(0); const base = 'http://127.0.0.1:' + srv.address().port;
  try {
    const pro = db.prepare("SELECT u.id FROM users u WHERE u.email='usta@ustapazar.local'").get();
    const anon = new Client(base);
    await anon.get('/usta/' + pro.id); await anon.get('/usta/' + pro.id);
    assert.equal(S.summary(pro.id, 7).cur.profile_view, 1, 'aynı oturum tek sayılmalı');
    const bot = new Client(base); await bot.req('GET', '/usta/' + pro.id, null, { 'user-agent': 'Googlebot/2.1' });
    assert.equal(S.summary(pro.id, 7).cur.profile_view, 1, 'bot sayılmamalı');
    const owner = await new Client(base).login('usta');
    await owner.get('/usta/' + pro.id);
    assert.equal(S.summary(pro.id, 7).cur.profile_view, 1, 'sahibi sayılmamalı');
    S.track(pro.id, 'call'); S.track(pro.id, 'bogus');
    const r = await owner.get('/pro/istatistik'); assert.equal(r.status, 200); assert.ok(r.text.includes('İstatistiklerim'));
    assert.equal((await owner.get('/pro/istatistik?gun=7')).status, 200);
    const cust = await new Client(base).login('musteri'); assert.notEqual((await cust.get('/pro/istatistik')).status, 200, 'müşteri erişmemeli');
    // randevu bağlantısı + QR
    const B = require('../src/booking'); B.ensureSetup(pro.id);
    db.prepare("INSERT OR IGNORE INTO booking_services(provider_id,name,duration_min,price) VALUES(?,?,30,100)").run(pro.id, 'Test');
    db.prepare("UPDATE booking_settings SET enabled=1, slug='akdeniz-test' WHERE provider_id=?").run(pro.id);
    const sh = await owner.get('/pro/randevu/paylas'); assert.equal(sh.status, 200); assert.ok(sh.text.includes('/r/akdeniz-test'));
    const qr = await owner.get('/pro/randevu/qr.svg'); assert.equal(qr.status, 200); assert.ok(qr.text.startsWith('<svg'));
    assert.equal((await owner.get('/pro/randevu/kart')).status, 200);
    assert.equal((await anon.get('/pro/randevu/qr.svg')).status === 200, false, 'QR yalnız sahibine');
    const rl = await new Client(base).get('/r/akdeniz-test?k=qr'); assert.equal(rl.status, 302); assert.equal(rl.location, '/randevu/akdeniz-test?k=qr');
    assert.equal((await anon.get('/r/yok-boyle-biri')).status, 404);
    const visitor = new Client(base); await visitor.get('/randevu/akdeniz-test?k=qr'); await visitor.get('/randevu/akdeniz-test?k=qr');
    assert.equal(S.summary(pro.id, 7).cur.booking_qr, 1, 'QR girişi oturumda bir kez sayılmalı');
    console.log('stats ok');
  } finally { srv.close(); }
})().catch((e) => { console.error(e); process.exit(1); });

// Sistemi alma düğmesi: oturumsuz -> giriş, işletme -> plan ayarları, müşteri -> açıklamalı engel
(async () => {
  await new Promise((r) => setTimeout(r, 50));
  const srv = app.listen(0); const base = 'http://127.0.0.1:' + srv.address().port;
  try {
    const anon = new Client(base);
    const land = await anon.get('/randevu-sistemi'); assert.ok(land.text.includes('/randevu-sistemi/basla') && !land.text.includes('href="/hizmet-ver"><svg'));
    const a = await anon.get('/randevu-sistemi/basla'); assert.equal(a.status, 302); assert.equal(a.location, '/giris');
    const after = await anon.post('/giris', { email: 'usta@ustapazar.local', password: 'demo123' }); assert.equal(after.location, '/pro/randevu/ayarlar', 'girişten sonra plan ayarlarına dönmeli');
    assert.equal((await anon.get('/randevu-sistemi/basla')).location, '/pro/randevu/ayarlar#plan');
    assert.equal((await anon.get('/hizmet-ver')).location, '/pro', 'girişli usta kayıt formu görmemeli');
    const cust = await new Client(base).login('musteri'); assert.equal((await cust.get('/randevu-sistemi/basla')).status, 403);
    console.log('randevu-basla ok');
  } catch (e) { console.error(e); process.exitCode = 1; } finally { srv.close(); }
})();
