// Usta sayfası, portföy, yorum/yıldız ve doğrudan mesaj testleri (geçici veritabanı)
const path = require('path');
const os = require('os');
const fs = require('fs');
const assert = require('assert');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ustapazar-usta-test-'));
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.UPLOAD_DIR = path.join(tmp, 'uploads');
process.env.NODE_ENV = 'test';
process.env.OTP_DEV = '0'; // bu testlerde doğrulama kodu akışı kapalı (test/auth.js ayrıca sınar)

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

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');

(async () => {
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const ok = (m) => console.log('  ✓', m);
  try {
    const anon = new Client(base);
    const uid = (email) => db.prepare('SELECT id FROM users WHERE email=?').get(email).id;
    const hasan = uid('usta@ustapazar.local');
    const page = `/usta/${hasan}/akdeniz-boya-dekorasyon`;

    // Herkese açık sayfalar
    for (const u of ['/', '/ustalar', '/ustalar?sehir=1&sirala=reviews', `/usta/${hasan}`, page]) {
      const r = await anon.get(u);
      assert.strictEqual(r.status, 200, u + ' ' + r.status);
    }
    let r = await anon.get(page);
    assert.ok(r.text.includes('Onaylı usta') && r.text.includes('Yapılan işler') && r.text.includes('Gönyeli 3+1 daire komple boya'), 'usta sayfası portföy');
    assert.ok(r.text.includes('Yorumu yazmak') === false);
    assert.ok(r.text.includes('Bu ustayla çalıştın mı?'), 'misafire giriş çağrısı');
    assert.strictEqual((await anon.get('/usta/99999')).status, 404);
    ok('anasayfa, usta listesi, usta sayfası');

    // Misafir yorum yazamaz
    r = await anon.post('/usta/' + hasan + '/yorum', { rating: '5', comment: 'Giriş yapmadan yorum' }, '/giris');
    assert.strictEqual(r.location, '/giris');
    ok('yorum için giriş zorunlu');

    // Müşteri yorum yazar: puan ortalaması güncellenir, tekrar yazınca güncellenir (çift kayıt olmaz)
    const cust = new Client(base);
    await cust.post('/giris', { email: 'musteri@ustapazar.local', password: 'demo123' });
    const before = db.prepare('SELECT rating_avg, rating_count FROM providers WHERE user_id=?').get(hasan);
    const hasReviewed = db.prepare('SELECT COUNT(*) c FROM reviews WHERE provider_id=? AND customer_id=? AND request_id IS NULL').get(hasan, uid('musteri@ustapazar.local')).c;
    assert.strictEqual(hasReviewed, 1, 'seed: bu müşteri zaten yorum yazmış');
    r = await cust.post(`/usta/${hasan}/yorum`, { rating: '9', comment: 'Geçersiz puan denemesi burada' }, page);
    assert.ok(db.prepare('SELECT rating FROM reviews WHERE provider_id=? AND customer_id=?').get(hasan, uid('musteri@ustapazar.local')).rating !== 9);
    r = await cust.post(`/usta/${hasan}/yorum`, { rating: '3', comment: 'Kısa' }, page);
    assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM reviews WHERE provider_id=?').get(hasan).c, before.rating_count, 'kısa yorum reddedilmeli');
    r = await cust.post(`/usta/${hasan}/yorum`, { rating: '3', comment: 'Güncellenmiş yorum: zamanlama biraz aksadı.' }, page);
    const after = db.prepare('SELECT rating_avg, rating_count FROM providers WHERE user_id=?').get(hasan);
    assert.strictEqual(after.rating_count, before.rating_count, 'aynı müşteri tekrar yorumlayınca sayı artmamalı');
    assert.ok(after.rating_avg < before.rating_avg, 'ortalama düşmeli');
    assert.ok((await anon.get(page)).text.includes('Güncellenmiş yorum'));

    // Yeni müşteri: yeni yorum eklenir
    const c2 = new Client(base);
    r = await c2.post('/kayit', { name: 'Yeni Müşteri', email: 'yeni.musteri@example.com', phone: '05338887766', password: 'secret123', kvkk: '1' }, '/kayit');
    assert.strictEqual(r.status, 302, r.text.slice(0, 200));
    // İlişkisi olmayan müşteri yorum yapamaz; ustadan cevap alınca yapabilir
    r = await c2.post(`/usta/${hasan}/yorum`, { rating: '5', comment: 'Çok memnun kaldım, tavsiye ederim.' }, page);
    assert.strictEqual(db.prepare('SELECT rating_count FROM providers WHERE user_id=?').get(hasan).rating_count, before.rating_count, 'ilişkisiz müşteri yorum yapamaz');
    assert.ok(!(await c2.get(page)).text.includes('Yorumu yayınla'), 'ilişkisiz müşteri formu görmez');
    const c2id = uid('yeni.musteri@example.com');
    const tid2 = db.prepare('INSERT INTO threads(listing_id,provider_id,customer_id) VALUES(NULL,?,?)').run(hasan, c2id).lastInsertRowid;
    db.prepare('INSERT INTO thread_messages(thread_id,sender_id,body) VALUES(?,?,?)').run(tid2, hasan, 'Merhaba, yardımcı olabilirim.');
    r = await c2.post(`/usta/${hasan}/yorum`, { rating: '5', comment: 'Çok memnun kaldım, tavsiye ederim.' }, page);
    assert.strictEqual(db.prepare('SELECT rating_count FROM providers WHERE user_id=?').get(hasan).rating_count, before.rating_count + 1);
    // Yorum fotoğrafı: gerçek resim eklenir, sahte reddedilir, en fazla 4, kaldırılabilir
    const rid = db.prepare('SELECT id FROM reviews WHERE provider_id=? AND customer_id=?').get(hasan, uid('yeni.musteri@example.com')).id;
    const tokR = await c2.token(page);
    const fr = new FormData();
    fr.append('rating', '5'); fr.append('comment', 'Fotoğraflı yorum: iş çok temiz bitti.');
    fr.append('photos', new Blob([PNG], { type: 'image/png' }), 'a.png');
    fr.append('photos', new Blob([Buffer.from('resim degil')], { type: 'image/png' }), 'fake.png');
    r = await c2.req('POST', `/usta/${hasan}/yorum?_csrf=${tokR}`, fr);
    assert.strictEqual(r.status, 302);
    let rph = db.prepare('SELECT * FROM review_photos WHERE review_id=?').all(rid);
    assert.strictEqual(rph.length, 1, 'sahte resim reddedilmeli');
    assert.ok((await anon.get(page)).text.includes('/uploads/' + rph[0].filename), 'yorum fotoğrafı sayfada');
    const f5 = new FormData(); f5.append('rating', '5'); f5.append('comment', 'Altı fotoğraf deniyorum burada.');
    for (let i = 0; i < 4; i++) f5.append('photos', new Blob([PNG], { type: 'image/png' }), `p${i}.png`);
    await c2.req('POST', `/usta/${hasan}/yorum?_csrf=${tokR}`, f5);
    assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM review_photos WHERE review_id=?').get(rid).c, 4, 'en fazla 4 fotoğraf');
    const f6 = new FormData(); f6.append('rating', '5'); f6.append('comment', 'Bir fotoğrafı kaldırıyorum.');
    f6.append('remove_photo', String(db.prepare('SELECT id FROM review_photos WHERE review_id=? LIMIT 1').get(rid).id));
    await c2.req('POST', `/usta/${hasan}/yorum?_csrf=${tokR}`, f6);
    assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM review_photos WHERE review_id=?').get(rid).c, 3);
    // Başkasının yorum fotoğrafını kaldıramaz
    const otherPh = db.prepare('SELECT id FROM review_photos WHERE review_id!=? LIMIT 1').get(rid).id;
    const f7 = new FormData(); f7.append('rating', '5'); f7.append('comment', 'Başkasının fotoğrafını silmeye çalışıyorum.'); f7.append('remove_photo', String(otherPh));
    await c2.req('POST', `/usta/${hasan}/yorum?_csrf=${tokR}`, f7);
    assert.ok(db.prepare('SELECT 1 FROM review_photos WHERE id=?').get(otherPh), 'başkasının fotoğrafı silinmemeli');
    ok('yorum fotoğrafı: ekleme, doğrulama, limit, kaldırma, yetki');
    r = await c2.post(`/usta/${hasan}/yorum/sil`, {}, page);
    assert.strictEqual(db.prepare('SELECT rating_count FROM providers WHERE user_id=?').get(hasan).rating_count, before.rating_count, 'silince geri düşmeli');
    assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM review_photos WHERE review_id=?').get(rid).c, 0, 'yorum silinince fotoğraflar da silinmeli');
    ok('müşteri yorumu: ekle, güncelle, sil, puan ortalaması');

    // Usta kendi sayfasına yorum yazamaz
    const pro = new Client(base);
    await pro.post('/giris', { email: 'usta@ustapazar.local', password: 'demo123' });
    const n0 = db.prepare('SELECT COUNT(*) c FROM reviews WHERE provider_id=?').get(hasan).c;
    await pro.post(`/usta/${hasan}/yorum`, { rating: '5', comment: 'Kendime yorum yazıyorum işte.' }, page);
    assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM reviews WHERE provider_id=?').get(hasan).c, n0);
    assert.ok((await pro.get(page)).text.includes('Portföyü yönet'));
    ok('usta kendine yorum yazamaz, kendi sayfasında yönetim bağlantısı görür');

    // Doğrudan mesaj
    r = await cust.post(`/usta/${hasan}/mesaj`, { body: 'Merhaba, Gönyeli’de 2+1 daire için fiyat alabilir miyim?' }, page);
    assert.ok(/^\/mesajlar\/\d+$/.test(r.location), r.location);
    await cust.post(`/usta/${hasan}/mesaj`, { body: 'Bir de cevap bekliyorum, teşekkürler.' }, page);
    assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM threads WHERE provider_id=? AND listing_id IS NULL AND customer_id=?').get(hasan, uid('musteri@ustapazar.local')).c, 1, 'tek konuşma');
    assert.ok((await pro.get(r.location)).text.includes('Gönyeli'));
    ok('ilansız doğrudan mesaj');

    // Portföy: yükle (gerçek + sahte resim), başlık, sil
    const fd = new FormData();
    fd.append('caption', 'Test iş fotoğrafı');
    fd.append('photos', new Blob([PNG], { type: 'image/png' }), 'a.png');
    fd.append('photos', new Blob([Buffer.from('resim degil')], { type: 'image/png' }), 'fake.png');
    const tok = await pro.token('/pro/portfoy');
    r = await pro.req('POST', `/pro/portfoy?_csrf=${tok}`, fd);
    assert.strictEqual(r.status, 302);
    const pf = db.prepare("SELECT * FROM portfolio WHERE provider_id=? AND caption='Test iş fotoğrafı'").all(hasan);
    assert.strictEqual(pf.length, 1, 'sahte resim reddedilmeli');
    assert.ok((await anon.get(page)).text.includes('/uploads/' + pf[0].filename));
    r = await pro.req('POST', '/pro/portfoy', fd);
    assert.strictEqual(r.status, 403, 'CSRF');
    await pro.post(`/pro/portfoy/${pf[0].id}/baslik`, { caption: 'Yeni başlık' }, '/pro/portfoy');
    assert.strictEqual(db.prepare('SELECT caption FROM portfolio WHERE id=?').get(pf[0].id).caption, 'Yeni başlık');
    // Başka ustanın fotoğrafını silemez
    const other = new Client(base);
    await other.post('/giris', { email: 'temizlik@ustapazar.local', password: 'demo123' });
    await other.post(`/pro/portfoy/${pf[0].id}/sil`, {}, '/pro/portfoy');
    assert.ok(db.prepare('SELECT 1 FROM portfolio WHERE id=?').get(pf[0].id), 'başkasının fotoğrafı silinmemeli');
    await pro.post(`/pro/portfoy/${pf[0].id}/sil`, {}, '/pro/portfoy');
    assert.ok(!db.prepare('SELECT 1 FROM portfolio WHERE id=?').get(pf[0].id));
    // Müşteri portföy paneline giremez
    assert.strictEqual((await cust.get('/pro/portfoy')).status, 403);
    ok('portföy: yükleme doğrulaması, CSRF, yetki, silme');

    // Profil resmi
    const fa = new FormData(); fa.append('avatar', new Blob([PNG], { type: 'image/png' }), 'me.png');
    await pro.req('POST', `/pro/profil-resmi?_csrf=${await pro.token('/pro/portfoy')}`, fa);
    assert.ok(db.prepare('SELECT avatar FROM providers WHERE user_id=?').get(hasan).avatar);
    ok('profil resmi');

    // Telefon
    assert.strictEqual((await anon.get(`/usta/${hasan}/telefon`)).status, 401);
    assert.strictEqual((await pro.get(`/usta/${uid('temizlik@ustapazar.local')}/telefon`)).status, 403, 'usta başka ustanın telefonunu görmez');
    r = JSON.parse((await cust.get(`/usta/${hasan}/telefon`)).text);
    assert.ok(r.phone);
    ok('telefon göster');

    console.log('\nTüm usta sayfası testleri geçti.');
  } catch (e) {
    console.error('\nTEST BAŞARISIZ:', e);
    process.exitCode = 1;
  } finally {
    server.close();
    process.exit(process.exitCode || 0);
  }
})();
