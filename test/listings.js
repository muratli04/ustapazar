// Uçtan uca test (geçici veritabanı). npm test
const path = require('path');
const os = require('os');
const fs = require('fs');
const crypto = require('crypto');
const assert = require('assert');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ustapazar-ilan-test-'));
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.UPLOAD_DIR = path.join(tmp, 'uploads');
process.env.NODE_ENV = 'test';
process.env.OTP_DEV = '0'; // bu testlerde doğrulama kodu akışı kapalı (test/auth.js ayrıca sınar)
// Test için sahte PayTR anahtarları (bildirim imzası doğrulamasını denemek için)
process.env.PAYTR_MERCHANT_ID = '123456';
process.env.PAYTR_MERCHANT_KEY = 'testkey';
process.env.PAYTR_MERCHANT_SALT = 'testsalt';

const app = require('../src/app');
require('../src/db').setSetting('guarantee_limit', '10000'); // garanti sayfası açıkken sınanır (varsayılan kapalı)
const { db } = require('../src/db');
const pay = require('../src/payments');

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
    const text = await res.text();
    return { status: res.status, location: res.headers.get('location'), text };
  }
  get(url) { return this.req('GET', url); }
  async token(from = '/giris') { const r = await this.get(from); const m = r.text.match(/name="_csrf" value="([a-f0-9]+)"/); return m && m[1]; }
  async post(url, form, from) { return this.req('POST', url, { _csrf: await this.token(from), ...form }); }
}

// 1x1 PNG
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');

(async () => {
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const ok = (m) => console.log('  ✓', m);
  try {
    const anon = new Client(base);
    for (const u of ['/', '/hizmetler', '/ara', '/ara?q=ekip', '/boya-badana', '/lefkosa/boya-badana', '/lefkosa/dereboyu/boya-badana',
      '/ilan/1', '/ilan/1/slug', '/usta/' + db.prepare("SELECT id FROM users WHERE email='usta@ustapazar.local'").get().id,
      '/reklam-paketleri', '/nasil-calisir', '/garanti', '/mesafeli-satis-sozlesmesi', '/iptal-iade', '/kvkk', '/sitemap.xml', '/robots.txt', '/hizmet-ver']) {
      const r = await anon.get(u); assert.strictEqual(r.status, 200, u + ' -> ' + r.status + r.text.slice(0, 300));
    }
    ok('herkese açık sayfalar');
    let r = await anon.get('/ara?q=Boya%20Badana');
    assert.strictEqual(r.location, '/boya-badana');
    r = await anon.get('/lefkosa/boya-badana');
    assert.ok(r.text.indexOf('ÖNE ÇIKAN') > -1, 'öne çıkan rozet');
    const ph3 = db.prepare('SELECT u.phone FROM listings l JOIN users u ON u.id=l.provider_id WHERE l.id=3').get().phone;
    assert.ok(!(await anon.get('/ilan/3')).text.includes(ph3), 'telefon sayfada açık yazmamalı');
    assert.strictEqual((await anon.get('/ilan/1/telefon')).status, 401, 'misafir telefon göremez');
    const pc = new Client(base); await pc.post('/giris', { email: 'musteri@ustapazar.local', password: 'demo123' });
    r = await pc.get('/ilan/1/telefon');
    assert.ok(JSON.parse(r.text).phone);
    await pc.get('/ilan/1/telefon');
    assert.strictEqual(db.prepare('SELECT phone_clicks FROM listings WHERE id=1').get().phone_clicks, 1, 'tekrar tıklama sayılmamalı');
    ok('arama yönlendirme, öne çıkan sıralama, telefon gösterme sayacı');

    // Usta kaydı + ilan + fotoğraf
    const pro = new Client(base);
    const ist = db.prepare("SELECT id FROM cities WHERE slug='lefkosa'").get().id;
    const elek = String(db.prepare("SELECT id FROM categories WHERE slug='elektrikci'").get().id);
    r = await pro.post('/hizmet-ver', { name: 'Kemal Usta', business_name: 'Kemal Elektrik', email: 'kemal@example.com', phone: '05351112233', password: 'secret123', city_id: String(ist), cats: [elek], kvkk: '1' }, '/hizmet-ver');
    assert.strictEqual(r.location, '/pro', r.text.slice(0, 200));
    const kemalId = db.prepare("SELECT id FROM users WHERE email='kemal@example.com'").get().id;
    const tok = await pro.token('/pro/ilan/yeni');
    const cat = db.prepare("SELECT id FROM categories WHERE slug='elektrikci'").get().id;
    const kad = db.prepare("SELECT id FROM districts WHERE slug='dereboyu'").get().id;
    const fd = new FormData();
    Object.entries({ title: 'Elektrik arıza ve tesisat - 7/24 servis', description: 'Sigorta atması, priz, aydınlatma, komple elektrik tesisatı yenileme. Aynı gün servis.', category_id: String(cat), city_id: String(ist), price_type: 'from', price: '750', price_unit: 'servis' })
      .forEach(([k, v]) => fd.append(k, v));
    fd.append('districts', String(kad));
    fd.append('photos', new Blob([PNG], { type: 'image/png' }), 'a.png');
    fd.append('photos', new Blob([Buffer.from('not an image')], { type: 'image/png' }), 'fake.png');
    r = await pro.req('POST', `/pro/ilan/yeni?_csrf=${tok}`, fd);
    assert.ok(/\/pro\/ilan\/\d+\/reklam/.test(r.location), r.status + r.text.slice(0, 300));
    const lid = Number(r.location.split('/')[3]);
    assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM listing_photos WHERE listing_id=?').get(lid).c, 1, 'sahte resim reddedilmeli');
    assert.strictEqual((await anon.get('/ilan/' + lid)).status, 404, 'taslak ilan herkese kapalı');
    assert.strictEqual((await pro.get('/ilan/' + lid)).status, 200, 'sahibi önizleyebilir');
    const fdBad = new FormData(); fdBad.append('title', 'x');
    assert.strictEqual((await pro.req('POST', '/pro/ilan/yeni', fdBad)).status, 403, 'multipart CSRF');
    for (const u of ['/pro', '/pro/ilanlar', `/pro/ilan/${lid}/duzenle`, `/pro/ilan/${lid}/reklam`, '/pro/bakiye', '/pro/siparisler', '/pro/profil', '/pro/yorumlar', '/mesajlar']) {
      const x = await pro.get(u); assert.strictEqual(x.status, 200, u + ' ' + x.text.slice(0, 200));
    }
    ok('usta kaydı, ilan, fotoğraf doğrulama, önizleme, CSRF, usta sayfaları');

    // Onaysız usta ilan yayınlayamaz
    r = await pro.post(`/pro/ilan/${lid}/ucretsiz`, {}, `/pro/ilan/${lid}/reklam`);
    assert.strictEqual(db.prepare('SELECT status FROM listings WHERE id=?').get(lid).status, 'draft');
    const admin = new Client(base);
    r = await admin.post('/giris', { email: 'admin@ustapazar.local', password: 'admin123' });
    assert.strictEqual(r.location, '/admin');
    await admin.post(`/admin/kullanicilar/${kemalId}/onay`, {}, '/admin');
    // Ücretsiz yayın -> moderasyon -> admin onayı
    r = await pro.post(`/pro/ilan/${lid}/ucretsiz`, {}, `/pro/ilan/${lid}/reklam`);
    assert.strictEqual(db.prepare('SELECT status FROM listings WHERE id=?').get(lid).status, 'pending');
    r = await pro.post(`/pro/ilan/${lid}/ucretsiz`, {}, `/pro/ilan/${lid}/reklam`);
    assert.strictEqual(db.prepare('SELECT free_used FROM providers WHERE user_id=(SELECT id FROM users WHERE email=?)').get('kemal@example.com').free_used, 1, 'ücretsiz hak bir kez');
    await admin.post(`/admin/ilanlar/${lid}/onayla`, {}, '/admin');
    assert.strictEqual(db.prepare('SELECT status FROM listings WHERE id=?').get(lid).status, 'active');
    assert.strictEqual((await anon.get('/ilan/' + lid)).status, 200);
    assert.ok((await anon.get('/lefkosa/dereboyu/elektrikci')).text.includes('Elektrik arıza'));
    assert.ok(!(await anon.get('/lefkosa/gonyeli/elektrikci')).text.includes('Elektrik arıza'), 'ilçe filtresi');
    ok('ücretsiz yayın, moderasyon, ilçe filtresi');

    // Demo ödeme: başarısız sonra başarılı öne çıkarma
    const featPkg = db.prepare("SELECT * FROM packages WHERE type='featured' ORDER BY days LIMIT 1").get();
    r = await pro.post('/pro/satin-al', { listing_id: String(lid), package_id: String(featPkg.id), sozlesme: '1' }, `/pro/ilan/${lid}/reklam`);
    assert.ok(r.location.startsWith('/odeme/demo/'), r.location);
    let code = r.location.split('/').pop();
    r = await pro.post('/odeme/demo/' + code, { card: '4000 0000 0000 0002' }, '/odeme/demo/' + code);
    assert.strictEqual(db.prepare('SELECT status FROM orders WHERE code=?').get(code).status, 'failed');
    assert.ok((await pro.get('/odeme/sonuc/' + code)).text.includes('Ödeme alınamadı'));
    r = await pro.post('/pro/satin-al', { listing_id: String(lid), package_id: String(featPkg.id), sozlesme: '1' }, `/pro/ilan/${lid}/reklam`);
    code = r.location.split('/').pop();
    r = await pro.post('/odeme/demo/' + code, { card: '4242424242424242' }, '/odeme/demo/' + code);
    assert.strictEqual(db.prepare('SELECT status FROM orders WHERE code=?').get(code).status, 'paid');
    const lf = db.prepare("SELECT featured_until > datetime('now','localtime') f FROM listings WHERE id=?").get(lid);
    assert.strictEqual(lf.f, 1);
    r = await pro.get('/odeme/sonuc/' + code); assert.ok(r.text.includes('Ödeme başarılı'));
    r = await pro.get('/pro/siparis/' + code); assert.ok(r.text.includes('KDV'));
    r = await anon.get('/lefkosa/elektrikci'); assert.ok(r.text.includes('ÖNE ÇIKAN'));
    // Başka kullanıcı siparişe erişemez
    const other = new Client(base);
    await other.post('/giris', { email: 'usta@ustapazar.local', password: 'demo123' });
    assert.strictEqual((await other.get('/odeme/sonuc/' + code)).status, 404);
    assert.strictEqual((await other.post('/pro/satin-al', { listing_id: String(lid), package_id: String(featPkg.id), sozlesme: '1' }, '/pro/ilanlar')).location, '/pro/ilanlar');
    ok('demo ödeme (başarısız/başarılı), öne çıkarma, makbuz, sipariş yetkisi');

    // Taslak ilana öne çıkarma alınamaz
    const t2 = await pro.token('/pro/ilan/yeni');
    const fd2 = new FormData();
    Object.entries({ title: 'İkinci ilan deneme başlığı', description: 'Bu ikinci ilanın açıklaması, en az otuz karakter olmalı.', category_id: String(cat), city_id: String(ist), price_type: 'quote' }).forEach(([k, v]) => fd2.append(k, v));
    r = await pro.req('POST', `/pro/ilan/yeni?_csrf=${t2}`, fd2);
    const lid2 = Number(r.location.split('/')[3]);
    r = await pro.post('/pro/satin-al', { listing_id: String(lid2), package_id: String(featPkg.id), sozlesme: '1' }, '/pro');
    assert.strictEqual(r.location, `/pro/ilan/${lid2}/reklam`);
    assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM orders WHERE listing_id=?').get(lid2).c, 0);
    // Yayın paketi satın al -> pending (moderasyon)
    const lp = db.prepare("SELECT * FROM packages WHERE type='listing' ORDER BY days LIMIT 1").get();
    r = await pro.post('/pro/satin-al', { listing_id: String(lid2), package_id: String(lp.id), sozlesme: '1' }, '/pro');
    code = r.location.split('/').pop();
    await pro.post('/odeme/demo/' + code, { card: '4242424242424242' }, '/odeme/demo/' + code);
    assert.strictEqual(db.prepare('SELECT status FROM listings WHERE id=?').get(lid2).status, 'pending');
    ok('taslak ilana reklam engeli, yayın paketi satın alma');

    // PayTR bildirimi (imza doğrulama + idempotent)
    const order = pay.createOrder(db.prepare("SELECT id FROM users WHERE email='kemal@example.com'").get().id, lid, db.prepare("SELECT * FROM packages WHERE type='showcase'").get());
    db.prepare("UPDATE orders SET gateway='paytr' WHERE id=?").run(order.id);
    const total = String(order.amount * 100);
    const hash = (st) => crypto.createHmac('sha256', 'testkey').update(order.code + 'testsalt' + st + total).digest('base64');
    r = await anon.req('POST', '/odeme/paytr/bildirim', { merchant_oid: order.code, status: 'success', total_amount: total, hash: 'yanlis' });
    assert.strictEqual(r.status, 400);
    assert.strictEqual(db.prepare('SELECT status FROM orders WHERE id=?').get(order.id).status, 'pending');
    r = await anon.req('POST', '/odeme/paytr/bildirim', { merchant_oid: order.code, status: 'success', total_amount: total, hash: hash('success') });
    assert.strictEqual(r.text, 'OK');
    r = await anon.req('POST', '/odeme/paytr/bildirim', { merchant_oid: order.code, status: 'success', total_amount: total, hash: hash('success') });
    assert.strictEqual(r.text, 'OK');
    assert.strictEqual(db.prepare('SELECT status FROM orders WHERE id=?').get(order.id).status, 'paid');
    assert.ok((await anon.get('/')).text.includes('VİTRİN'));
    ok('PayTR bildirimi: imza kontrolü, tekrar bildirime dayanıklılık, vitrin');

    // iyzico callback (doğrulama taklit edilir)
    const o2 = pay.createOrder(order.provider_id, lid, db.prepare("SELECT * FROM packages WHERE type='bump'").get());
    db.prepare("UPDATE orders SET gateway='iyzico', gateway_token='tok123' WHERE id=?").run(o2.id);
    const realVerify = pay.gateways.iyzico.verify;
    pay.gateways.iyzico.verify = async (t) => ({ ok: t === 'tok123', orderCode: o2.code, paidPrice: o2.amount, ref: 'IYZ1' });
    r = await anon.req('POST', '/odeme/iyzico/callback', { token: 'tok123' });
    assert.strictEqual(r.location, '/odeme/sonuc/' + o2.code);
    assert.strictEqual(db.prepare('SELECT status FROM orders WHERE id=?').get(o2.id).status, 'paid');
    const o3 = pay.createOrder(order.provider_id, lid, db.prepare("SELECT * FROM packages WHERE type='bump'").get());
    db.prepare("UPDATE orders SET gateway='iyzico', gateway_token='tok999' WHERE id=?").run(o3.id);
    pay.gateways.iyzico.verify = async () => ({ ok: true, orderCode: o3.code, paidPrice: 1, ref: 'X' });
    await anon.req('POST', '/odeme/iyzico/callback', { token: 'tok999' });
    assert.strictEqual(db.prepare('SELECT status FROM orders WHERE id=?').get(o3.id).status, 'failed', 'tutar uyuşmazlığı reddedilmeli');
    pay.gateways.iyzico.verify = realVerify;
    ok('iyzico callback: başarılı, tutar uyuşmazlığı reddi');

    // Müşteri: mesaj, cevap, yorum, favori, şikayet
    const cust = new Client(base);
    r = await cust.post('/kayit', { name: 'Deniz Ak', email: 'deniz@example.com', phone: '05367778899', password: 'secret123', kvkk: '1' }, '/kayit');
    r = await cust.post(`/ilan/${lid}/mesaj`, { body: 'Merhaba, yarın sabah gelebilir misiniz?' }, '/ilan/' + lid);
    assert.ok(r.location.startsWith('/mesajlar/'));
    const tid = Number(r.location.split('/').pop());
    r = await cust.post(`/mesajlar/${tid}/yorum`, { rating: '5', comment: 'erken' }, '/mesajlar/' + tid);
    assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM reviews WHERE customer_id=(SELECT id FROM users WHERE email=?)').get('deniz@example.com').c, 0, 'cevapsız yorum yok');
    r = await pro.get('/mesajlar'); assert.ok(r.text.includes('Deniz Ak'));
    await pro.post('/mesajlar/' + tid, { body: 'Tabii, 09:00 uygun mu?' }, '/mesajlar/' + tid);
    assert.strictEqual((await other.get('/mesajlar/' + tid)).status, 404);
    await cust.post(`/mesajlar/${tid}/yorum`, { rating: '4', comment: 'Hızlı geldi, işini bildi.' }, '/mesajlar/' + tid);
    const kp = db.prepare("SELECT rating_avg, rating_count FROM providers WHERE user_id=(SELECT id FROM users WHERE email='kemal@example.com')").get();
    assert.deepStrictEqual([kp.rating_avg, kp.rating_count], [4, 1]);
    await cust.post(`/ilan/${lid}/favori`, {}, '/ilan/' + lid);
    assert.ok((await cust.get('/favorilerim')).text.includes('Elektrik arıza'));
    await anon.post(`/ilan/${lid}/sikayet`, { reason: 'Diğer', body: 'test' }, '/ilan/' + lid);
    assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM reports').get().c, 1);
    const stats = db.prepare('SELECT views FROM listings WHERE id=?').get(lid);
    assert.ok(stats.views >= 1);
    ok('mesajlaşma, yorum kuralı, favori, şikayet, görüntülenme');

    // Admin sayfaları ve işlemler
    for (const u of ['/admin', '/admin/ilanlar', '/admin/ilanlar?durum=pending', '/admin/siparisler', '/admin/siparisler?durum=paid', '/admin/paketler', '/admin/kullanicilar',
      '/admin/kullanicilar?rol=provider&bekleyen=1', '/admin/kategoriler', '/admin/sehirler', '/admin/yorumlar', '/admin/sikayetler', '/admin/ayarlar',
      '/admin/kullanicilar/' + kemalId, '/admin/islemler']) {
      const x = await admin.get(u); assert.strictEqual(x.status, 200, u + ' ' + x.text.slice(0, 300));
    }
    await admin.post(`/admin/paketler/${featPkg.id}`, { type: 'featured', name: featPkg.name, description: '', days: '7', price: '249', sort: '3', is_active: '1' }, '/admin/paketler');
    assert.strictEqual(db.prepare('SELECT price FROM packages WHERE id=?').get(featPkg.id).price, 249);
    await admin.post(`/admin/ilanlar/${lid2}/reddet`, { reason: 'Fotoğraf ekleyin' }, '/admin');
    assert.strictEqual(db.prepare('SELECT status FROM listings WHERE id=?').get(lid2).status, 'rejected');
    r = await admin.post('/admin/ayarlar', { payment_gateway: 'iyzico' }, '/admin/ayarlar');
    assert.notStrictEqual(require('../src/db').getSetting('payment_gateway'), 'iyzico', 'anahtarsız sağlayıcı seçilememeli');
    await admin.post('/admin/ayarlar', { payment_gateway: 'paytr' }, '/admin/ayarlar');
    assert.strictEqual(require('../src/db').getSetting('payment_gateway'), 'paytr');
    assert.strictEqual((await pro.get('/admin')).status, 403);
    assert.strictEqual((await anon.get('/admin')).status, 302);
    ok('admin sayfaları, paket fiyatı, red, ödeme sağlayıcı seçimi, yetki');

    console.log('\nTüm testler geçti.');
  } catch (e) {
    console.error('\nTEST BAŞARISIZ:', e);
    process.exitCode = 1;
  } finally {
    server.close(); db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
    process.exit();
  }
})();
