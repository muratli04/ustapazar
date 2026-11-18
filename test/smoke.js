// Uçtan uca duman testi: geçici veritabanıyla tüm ana akışı dener.  npm test
const path = require('path');
const os = require('os');
const fs = require('fs');
const assert = require('assert');

const dbFile = path.join(os.tmpdir(), `ustapazar-test-${Date.now()}.db`);
process.env.DB_PATH = dbFile;
process.env.UPLOAD_DIR = path.join(os.tmpdir(), `ustapazar-up-${Date.now()}`);
process.env.NODE_ENV = 'test';
const app = require('../src/app');

class Client {
  constructor(base) { this.base = base; this.cookies = {}; }
  async req(method, url, form) {
    const headers = { cookie: Object.entries(this.cookies).map(([k, v]) => `${k}=${v}`).join('; ') };
    let body;
    if (form) {
      headers['content-type'] = 'application/x-www-form-urlencoded';
      const p = new URLSearchParams();
      for (const [k, v] of Object.entries(form)) (Array.isArray(v) ? v : [v]).forEach((x) => p.append(k, x));
      body = p.toString();
    }
    const res = await fetch(this.base + url, { method, headers, body, redirect: 'manual' });
    (res.headers.getSetCookie ? res.headers.getSetCookie() : []).forEach((c) => {
      const [kv] = c.split(';'); const i = kv.indexOf('=');
      this.cookies[kv.slice(0, i)] = kv.slice(i + 1);
    });
    const text = await res.text();
    return { status: res.status, location: res.headers.get('location'), text };
  }
  get(url) { return this.req('GET', url); }
  async csrf(url = '/giris') {
    const r = await this.get(url);
    const m = r.text.match(/name="_csrf" value="([a-f0-9]+)"/);
    return m && m[1];
  }
  async post(url, form, from) { return this.req('POST', url, { _csrf: await this.csrf(from), ...form }); }
  async follow(r) { while (r.location) r = await this.get(r.location); return r; }
}

(async () => {
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const { db } = require('../src/db');
  const ok = (name) => console.log('  ✓', name);
  try {
    const anon = new Client(base);
    for (const u of ['/', '/hizmetler', '/boya-badana', '/istanbul/boya-badana', '/istanbul/kadikoy/boya-badana', '/nasil-calisir', '/garanti', '/sitemap.xml', '/robots.txt', '/talep/yeni']) {
      const r = await anon.get(u); assert.strictEqual(r.status, 200, u);
    }
    ok('herkese açık sayfalar');
    assert.strictEqual((await anon.get('/olmayan-sayfa')).status, 404);
    assert.strictEqual((await anon.req('POST', '/giris', { email: 'x', password: 'y' })).status, 403);
    ok('404 ve CSRF koruması');
    assert.strictEqual((await anon.get('/admin')).status, 302);
    ok('admin giriş zorunlu');

    // Misafir talep oluşturur + aynı anda kayıt olur
    const cust = new Client(base);
    const ist = db.prepare("SELECT id FROM cities WHERE slug='istanbul'").get().id;
    const cat = db.prepare("SELECT * FROM categories WHERE slug='ev-temizligi'").get();
    let r = await cust.post('/talep/yeni', {
      category_id: cat.id, city_id: ist, details: 'Haftada bir 2+1 ev temizliği, cam silme dahil olsun lütfen.',
      when_text: 'Bu hafta içinde', g_name: 'Test Müşteri', g_email: 'test@example.com', g_phone: '05321234567', g_password: 'secret1', kvkk: '1',
    }, '/talep/yeni');
    assert.strictEqual(r.status, 302, r.text.slice(0, 300));
    const reqId = Number(r.location.split('/').pop());
    assert.ok(reqId > 0);
    ok('misafir talep + kayıt');

    // Hizmet veren (seed: temizlik@) talebi görür ve teklif verir
    const pro = new Client(base);
    r = await pro.post('/giris', { email: 'temizlik@ustapazar.local', password: 'demo123' });
    assert.strictEqual(r.location, '/pro');
    r = await pro.get('/pro');
    assert.ok(r.text.includes(`/pro/talep/${reqId}`), 'talep listede görünmeli');
    r = await pro.get(`/pro/talep/${reqId}`);
    assert.ok(!r.text.includes('05321234567'), 'telefon maskeli olmalı');
    const before = db.prepare('SELECT balance FROM providers WHERE user_id=(SELECT id FROM users WHERE email=?)').get('temizlik@ustapazar.local').balance;
    r = await pro.post(`/pro/talep/${reqId}/teklif`, { price: '1500', message: 'Merhaba, 4 saatte ekip olarak hallederiz, malzeme bizden.' }, `/pro/talep/${reqId}`);
    assert.ok(r.location.startsWith('/pro/teklif/'), r.location);
    const qid = Number(r.location.split('/').pop());
    const after = db.prepare('SELECT balance FROM providers WHERE user_id=(SELECT id FROM users WHERE email=?)').get('temizlik@ustapazar.local').balance;
    assert.strictEqual(before - after, cat.quote_fee);
    r = await pro.get(`/pro/teklif/${qid}`);
    assert.ok(r.text.includes('05321234567'), 'teklif sonrası telefon açılmalı');
    r = await pro.post(`/pro/talep/${reqId}/teklif`, { price: '1000', message: 'ikinci teklif denemesi burada yazıyor' }, `/pro/teklif/${qid}`);
    assert.strictEqual(r.status, 302);
    assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM quotes WHERE request_id=?').get(reqId).c, 1);
    ok('teklif, ücret düşümü, telefon açılması, çift teklif engeli');

    // Başka hizmet veren yetkisiz talebi göremez
    const pro2 = new Client(base);
    await pro2.post('/giris', { email: 'nakliyat@ustapazar.local', password: 'demo123' });
    assert.strictEqual((await pro2.get(`/pro/talep/${reqId}`)).status, 404);
    assert.strictEqual((await pro2.get(`/pro/teklif/${qid}`)).status, 404);
    ok('hizmet alanı dışı erişim engeli');

    // Mesajlaşma
    r = await pro.post(`/teklif/${qid}/mesaj`, { body: 'Hangi gün uygunsunuz?' }, `/pro/teklif/${qid}`);
    r = await cust.post(`/teklif/${qid}/mesaj`, { body: 'Cumartesi olur.' }, `/talep/${reqId}`);
    assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM messages WHERE quote_id=?').get(qid).c, 2);
    assert.strictEqual((await pro2.post(`/teklif/${qid}/mesaj`, { body: 'hack' }, '/pro')).status, 403);
    ok('mesajlaşma ve yetki');

    // Müşteri görür, kabul eder, değerlendirir
    r = await cust.get(`/talep/${reqId}`);
    assert.ok(r.text.includes('1.500 TL'));
    assert.ok(db.prepare('SELECT viewed_at FROM quotes WHERE id=?').get(qid).viewed_at);
    r = await cust.post(`/talep/${reqId}/kabul/${qid}`, {}, `/talep/${reqId}`);
    assert.strictEqual(db.prepare('SELECT status FROM requests WHERE id=?').get(reqId).status, 'hired');
    r = await cust.post(`/talep/${reqId}/yorum`, { rating: '5', comment: 'Harika iş çıkardılar, çok temiz!' }, `/talep/${reqId}`);
    const prov = db.prepare("SELECT * FROM providers WHERE user_id=(SELECT id FROM users WHERE email='temizlik@ustapazar.local')").get();
    assert.strictEqual(prov.rating_count, 1); assert.strictEqual(prov.rating_avg, 5); assert.strictEqual(prov.jobs_done, 1);
    r = await anon.get('/usta/' + prov.user_id);
    assert.ok(r.text.includes('Harika iş çıkardılar'));
    ok('kabul, tamamlama, puanlama, profil yorumu');

    // Otomatik iade: görülmemiş teklif + iptal
    const usta = db.prepare("SELECT user_id FROM providers WHERE business_name='Usta Boya Dekorasyon'").get().user_id;
    const seedReq = db.prepare("SELECT id FROM requests WHERE details LIKE '3+1 daire%'").get().id;
    const pro3 = new Client(base);
    await pro3.post('/giris', { email: 'usta@ustapazar.local', password: 'demo123' });
    const b0 = db.prepare('SELECT balance FROM providers WHERE user_id=?').get(usta).balance;
    await pro3.post(`/pro/talep/${seedReq}/teklif`, { price: '20000', message: 'Tüm daireyi 4 günde boyarız, malzeme dahil.' }, `/pro/talep/${seedReq}`);
    assert.ok(db.prepare('SELECT balance FROM providers WHERE user_id=?').get(usta).balance < b0);
    const demoCust = new Client(base);
    await demoCust.post('/giris', { email: 'musteri@ustapazar.local', password: 'demo123' });
    await demoCust.post(`/talep/${seedReq}/iptal`, {}, '/taleplerim');
    assert.strictEqual(db.prepare('SELECT balance FROM providers WHERE user_id=?').get(usta).balance, b0);
    ok('iptal edilen talepte görülmemiş teklif iadesi');

    // Hizmet veren kaydı + admin onayı + bakiye
    const np = new Client(base);
    const cats = db.prepare("SELECT id FROM categories WHERE slug IN ('elektrikci','tesisat-su')").all().map((c) => String(c.id));
    r = await np.post('/hizmet-ver', {
      name: 'Yeni Usta', business_name: 'Yeni Elektrik', email: 'yeni@example.com', phone: '05339998877', password: 'secret1',
      city_id: String(ist), cats, years: '5', bio: 'Elektrik işleri', kvkk: '1',
    }, '/hizmet-ver');
    assert.strictEqual(r.location, '/pro');
    const nid = db.prepare("SELECT id FROM users WHERE email='yeni@example.com'").get().id;
    assert.strictEqual(db.prepare('SELECT approved FROM providers WHERE user_id=?').get(nid).approved, 0);
    const admin = new Client(base);
    r = await admin.post('/giris', { email: 'admin@ustapazar.local', password: 'admin123' });
    assert.strictEqual(r.location, '/admin');
    for (const u of ['/admin', '/admin/talepler', `/admin/talepler/${reqId}`, '/admin/kullanicilar', `/admin/kullanicilar/${nid}`, `/admin/kullanicilar/${prov.user_id}`,
      '/admin/kategoriler', '/admin/sehirler', '/admin/yorumlar', '/admin/islemler', '/admin/siparisler', '/admin/destek', '/admin/ayarlar', '/admin/ilanlar', '/admin/paketler', '/admin/sikayetler']) {
      const x = await admin.get(u); assert.strictEqual(x.status, 200, u + ' ' + x.text.slice(0, 300));
    }
    await admin.post(`/admin/kullanicilar/${nid}/onay`, {}, '/admin');
    await admin.post(`/admin/kullanicilar/${nid}/bakiye`, { amount: '300', note: 'test' }, '/admin');
    const np2 = db.prepare('SELECT * FROM providers WHERE user_id=?').get(nid);
    assert.strictEqual(np2.approved, 1); assert.strictEqual(np2.balance, 500);
    assert.strictEqual((await np.get('/admin')).status, 403);
    ok('hizmet veren kaydı, admin onayı, bakiye, admin sayfaları');

    // Kategori ücreti güncelleme + ayar
    await admin.post(`/admin/kategoriler/${cat.id}`, { name: cat.name, group_name: cat.group_name, quote_fee: '99', description: 'x', is_active: '1' }, '/admin/kategoriler');
    assert.strictEqual(db.prepare('SELECT quote_fee FROM categories WHERE id=?').get(cat.id).quote_fee, 99);
    await admin.post('/admin/ayarlar', { site_name: 'TestPazar' }, '/admin/ayarlar');
    assert.ok((await anon.get('/')).text.includes('TestPazar'));
    ok('kategori ücreti ve ayarlar');

    // Destek + havale modu
    await cust.post('/destek', { subject: 'Garanti başvurusu (hasar / eksik iş)', body: 'Vazom kırıldı, fotoğraf ekleyeceğim.', request_id: String(reqId) }, '/destek');
    assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM complaints').get().c, 1);
    // Kartla bakiye yükleme (demo ödeme)
    r = await np.post('/pro/bakiye/yukle', { amount: '500' }, '/pro/bakiye');
    assert.ok(r.location.startsWith('/odeme/demo/'), r.location);
    const tcode = r.location.split('/').pop();
    r = await np.post('/odeme/demo/' + tcode, { card: '4242424242424242' }, '/odeme/demo/' + tcode);
    assert.strictEqual(db.prepare('SELECT balance FROM providers WHERE user_id=?').get(nid).balance, 1000);
    assert.ok((await np.get('/odeme/sonuc/' + tcode)).text.includes('teklif bakiyene eklendi'));
    ok('destek başvurusu ve kartla bakiye yükleme');

    // Yanlış şifre limiti
    const bad = new Client(base);
    for (let i = 0; i < 10; i++) await bad.post('/giris', { email: 'admin@ustapazar.local', password: 'yanlis' });
    r = await bad.post('/giris', { email: 'admin@ustapazar.local', password: 'admin123' });
    assert.strictEqual(r.status, 429);
    ok('brute-force limiti');

    console.log('\nTüm testler geçti.');
  } catch (e) {
    console.error('\nTEST BAŞARISIZ:', e);
    process.exitCode = 1;
  } finally {
    server.close();
    db.close();
    for (const f of [dbFile, dbFile + '-wal', dbFile + '-shm']) try { fs.unlinkSync(f); } catch (_) {}
    process.exit();
  }
})();
