// Genişletilmiş paketler: kombo paket satın alma, bakiye bonusu, admin paket/güvenlik/filtre sayfaları
const path = require('path');
const os = require('os');
const fs = require('fs');
const assert = require('assert');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ustada-paket-test-'));
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.UPLOAD_DIR = path.join(tmp, 'uploads');
process.env.NODE_ENV = 'test';
process.env.OTP_DEV = '0';

const app = require('../src/app');
const { db } = require('../src/db');

class Client {
  constructor(base) { this.base = base; this.cookies = {}; }
  async req(method, url, body, headers = {}) {
    headers.cookie = Object.entries(this.cookies).map(([k, v]) => `${k}=${v}`).join('; ');
    if (body && !(body instanceof FormData)) {
      headers['content-type'] = 'application/x-www-form-urlencoded';
      const p = new URLSearchParams();
      for (const [k, v] of Object.entries(body)) (Array.isArray(v) ? v : [v]).forEach((x) => p.append(k, x));
      body = p.toString();
    }
    const res = await fetch(this.base + url, { method, headers, body, redirect: 'manual' });
    (res.headers.getSetCookie ? res.headers.getSetCookie() : []).forEach((c) => {
      const [kv] = c.split(';'); const i = kv.indexOf('='); this.cookies[kv.slice(0, i)] = kv.slice(i + 1);
    });
    return { status: res.status, location: res.headers.get('location'), text: await res.text() };
  }
  get(url) { return this.req('GET', url); }
  async token(from = '/giris') { const r = await this.get(from); const m = r.text.match(/name="_csrf" value="([a-f0-9]+)"/); return m && m[1]; }
  async post(url, form, from) { return this.req('POST', url, { _csrf: await this.token(from), ...form }); }
}

(async () => {
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const ok = (m) => console.log('  ✓', m);
  try {
    // Katalog
    const types = db.prepare('SELECT type, COUNT(*) c FROM packages WHERE is_active=1 GROUP BY type').all();
    const byType = Object.fromEntries(types.map((t) => [t.type, t.c]));
    assert.ok(byType.listing >= 4 && byType.featured >= 4 && byType.showcase >= 3 && byType.bundle >= 3 && byType.bump >= 1, JSON.stringify(byType));
    assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM packages WHERE name=?').get('Standart ilan - 30 gün').c, 1, 'tekrar eden paket olmamalı');
    ok('paket kataloğu (4 yayın, 4 öne çıkan, 3 vitrin, 3 kombo, yukarı taşı)');

    // Kombo paket satın alma (demo ödeme)
    const pro = new Client(base);
    await pro.post('/giris', { email: 'usta@ustapazar.local', password: 'demo123' });
    const hasan = db.prepare("SELECT id FROM users WHERE email='usta@ustapazar.local'").get().id;
    const listing = db.prepare('SELECT * FROM listings WHERE provider_id=? ORDER BY id LIMIT 1').get(hasan);
    const pkg = db.prepare("SELECT * FROM packages WHERE name='Profesyonel paket'").get();
    assert.ok(pkg && pkg.type === 'bundle' && JSON.parse(pkg.includes).showcase === 7);
    const before = db.prepare('SELECT expires_at, featured_until, showcase_until FROM listings WHERE id=?').get(listing.id);
    let r = await pro.post('/pro/satin-al', { listing_id: String(listing.id), package_id: String(pkg.id), sozlesme: '1' }, `/pro/ilan/${listing.id}/reklam`);
    assert.ok(r.location.startsWith('/odeme/demo/'), r.location);
    const code = r.location.split('/').pop();
    r = await pro.post('/odeme/demo/' + code, { card: '4242424242424242' }, '/odeme/demo/' + code);
    const after = db.prepare('SELECT expires_at, featured_until, showcase_until FROM listings WHERE id=?').get(listing.id);
    const days = (a, b) => Math.round((new Date(a.replace(' ', 'T')) - new Date(b.replace(' ', 'T'))) / 86400000);
    assert.ok(days(after.expires_at, before.expires_at) >= 89, 'yayın +90 gün');
    assert.ok(after.featured_until && days(after.featured_until, before.featured_until || new Date().toISOString().slice(0, 19)) >= 13, 'öne çıkarma +14 gün');
    assert.ok(after.showcase_until, 'vitrin');
    assert.strictEqual(db.prepare("SELECT status FROM orders WHERE code=?").get(code).status, 'paid');
    // Aynı sipariş ikinci kez işlenmez
    const dup = db.prepare('SELECT * FROM orders WHERE code=?').get(code);
    require('../src/payments').fulfillOrder(dup.id, 'tekrar');
    assert.deepStrictEqual(db.prepare('SELECT expires_at FROM listings WHERE id=?').get(listing.id), { expires_at: after.expires_at }, 'çift işleme yok');
    ok('kombo paket: yayın + öne çıkan + vitrin tek ödemede, çift işleme yok');

    // Bakiye bonusu
    const b0 = db.prepare('SELECT balance FROM providers WHERE user_id=?').get(hasan).balance;
    r = await pro.post('/pro/bakiye/yukle', { amount: '1000', sozlesme: '1' }, '/pro/bakiye');
    const tcode = r.location.split('/').pop();
    await pro.post('/odeme/demo/' + tcode, { card: '4242424242424242' }, '/odeme/demo/' + tcode);
    assert.strictEqual(db.prepare('SELECT balance FROM providers WHERE user_id=?').get(hasan).balance, b0 + 1100, '1000 TL yükleme + 100 TL bonus');
    r = await pro.get('/odeme/sonuc/' + tcode);
    assert.ok(r.text.includes('1.100'), 'sonuç sayfasında bonuslu tutar');
    ok('bakiye yükleme bonusu');

    // Sözleşme onayı olmadan satın alma yapılamaz; onay kayıt altına alınır
    r = await pro.post('/pro/satin-al', { listing_id: String(listing.id), package_id: String(pkg.id) }, `/pro/ilan/${listing.id}/reklam`);
    assert.ok(r.location.includes('/reklam'), 'onaysız satın alma geri dönmeli: ' + r.location);
    assert.strictEqual(db.prepare("SELECT COUNT(*) c FROM orders WHERE listing_id=? AND status='pending'").get(listing.id).c, 0);
    assert.ok(db.prepare("SELECT COUNT(*) c FROM consents WHERE doc LIKE 'mesafeli-satis-sozlesmesi:%'").get().c >= 2, 'satış onayı kaydedilmeli');
    ok('mesafeli satış sözleşmesi onayı zorunlu ve kayıtlı');

    // Canlıda demo ödeme kapalı, havale açık (IBAN girilince)
    const pay = require('../src/payments');
    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    assert.strictEqual(pay.gateways.demo.isConfigured(), false, 'canlıda demo ödeme kapalı olmalı');
    assert.strictEqual(pay.activeGatewayName(), 'havale');
    process.env.NODE_ENV = prevEnv;
    require('../src/db').setSetting('bank_iban', 'TR000000000000000000000000');
    require('../src/db').setSetting('payment_gateway', 'havale');
    r = await pro.post('/pro/bakiye/yukle', { amount: '250', sozlesme: '1' }, '/pro/bakiye');
    assert.ok(r.location.startsWith('/odeme/havale/'), r.location);
    const hcode = r.location.split('/').pop();
    assert.ok((await pro.get(r.location)).text.includes('TR000000000000000000000000'));
    await pro.post(`/odeme/havale/${hcode}/bildir`, {}, r.location);
    assert.strictEqual(db.prepare('SELECT status FROM orders WHERE code=?').get(hcode).status, 'pending', 'bildirim siparişi onaylamaz');
    const bb = db.prepare('SELECT balance FROM providers WHERE user_id=?').get(hasan).balance;
    const adm0 = new Client(base); await adm0.post('/giris', { email: 'admin@ustapazar.local', password: 'admin123' });
    await adm0.post(`/admin/siparisler/${db.prepare('SELECT id FROM orders WHERE code=?').get(hcode).id}/onayla`, {}, '/admin/siparisler');
    assert.strictEqual(db.prepare('SELECT balance FROM providers WHERE user_id=?').get(hasan).balance, bb + 250, 'admin onayı bakiyeyi yükler');
    require('../src/db').setSetting('payment_gateway', 'demo');
    ok('havale/EFT: canlıda demo kapalı, sipariş -> bildirim -> admin onayı');

    // Admin: paket ekle (kombo), güvenlik ve filtre sayfaları, kullanıcı güvenlik işlemleri
    const admin = new Client(base);
    await admin.post('/giris', { email: 'admin@ustapazar.local', password: 'admin123' });
    r = await admin.post('/admin/paketler', { type: 'bundle', name: 'Test kombo', description: 'x', days: '30', price: '500', sort: '99', badge: 'Yeni', old_price: '700', inc_listing: '30', inc_featured: '10' }, '/admin/paketler');
    const np = db.prepare("SELECT * FROM packages WHERE name='Test kombo'").get();
    assert.ok(np && np.badge === 'Yeni' && np.old_price === 700 && JSON.parse(np.includes).featured === 10);
    r = await admin.post('/admin/paketler', { type: 'bundle', name: 'Boş kombo', days: '30', price: '500' }, '/admin/paketler');
    assert.strictEqual(db.prepare("SELECT COUNT(*) c FROM packages WHERE name='Boş kombo'").get().c, 0, 'içeriksiz kombo reddedilmeli');
    for (const u of ['/admin/paketler', '/admin/guvenlik', '/admin/guvenlik?islem=admin', '/admin/filtre', '/admin/iletisim-mesajlari', `/admin/kullanicilar/${hasan}`, '/admin/ayarlar']) {
      r = await admin.get(u);
      assert.strictEqual(r.status, 200, u + ' ' + r.status);
    }
    assert.ok((await admin.get('/admin/guvenlik?islem=admin')).text.includes('paket ekle'), 'yönetici işlemi günlükte');
    db.prepare("UPDATE users SET locked_until=datetime('now','localtime','+10 minutes'), failed_logins=3 WHERE id=?").run(hasan);
    r = await admin.post(`/admin/kullanicilar/${hasan}/guvenlik`, { islem: 'kilit' }, `/admin/kullanicilar/${hasan}`);
    assert.strictEqual(db.prepare('SELECT locked_until FROM users WHERE id=?').get(hasan).locked_until, null);
    // Yönetici olmayan erişemez
    assert.strictEqual((await pro.get('/admin/guvenlik')).status, 403);
    assert.strictEqual((await new Client(base).get('/admin/filtre')).status, 302);
    ok('admin: kombo paket yönetimi, güvenlik/filtre sayfaları, kilit açma, yetki');

    // Herkese açık paket sayfası kombo paketleri gösterir
    r = await new Client(base).get('/reklam-paketleri');
    assert.ok(r.text.includes('Profesyonel paket') && r.text.includes('Premium paket'));
    console.log('\nTüm paket testleri geçti.');
  } catch (e) {
    console.error('\nTEST BAŞARISIZ:', e);
    process.exitCode = 1;
  } finally {
    server.close();
    process.exit(process.exitCode || 0);
  }
})();
