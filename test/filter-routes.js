// Mesaj filtresinin gerçek akışlardaki davranışı (teklif, doğrudan mesaj, yorum, profil, susturma)
const path = require('path');
const os = require('os');
const fs = require('fs');
const assert = require('assert');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ustada-filtre-test-'));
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
    const uid = (e) => db.prepare('SELECT id FROM users WHERE email=?').get(e).id;
    const hasan = uid('usta@ustapazar.local');
    const page = `/usta/${hasan}/x`;
    const cust = new Client(base);
    await cust.post('/giris', { email: 'huseyin@ustapazar.local', password: 'demo123' });
    const msgCount = () => db.prepare('SELECT COUNT(*) c FROM thread_messages').get().c;

    // Doğrudan mesaj: küfür ve link engellenir, mesaj kaydedilmez, metin geri gelir (draft)
    let r = await cust.post(`/usta/${hasan}/mesaj`, { body: 'siktir git sen ne biçim ustasın' }, page);
    assert.strictEqual(msgCount(), 0);
    let pg = await cust.get(page);
    assert.ok(pg.text.includes('hakaret veya küfür'), 'engel nedeni gösterilmeli');
    r = await cust.post(`/usta/${hasan}/mesaj`, { body: 'Fiyat için şu siteye bak https://ornek.com/teklif' }, page);
    assert.strictEqual(msgCount(), 0);
    // Telefon doğrudan mesajda serbest (ilan sayfasında zaten görünür), temiz mesaj gider
    r = await cust.post(`/usta/${hasan}/mesaj`, { body: 'Merhaba, Gönyeli’de 3+1 daire için fiyat alabilir miyim? 0533 111 22 33' }, page);
    assert.ok(/^\/mesajlar\/\d+$/.test(r.location), r.location);
    assert.strictEqual(msgCount(), 1);
    ok('doğrudan mesaj: küfür/link engelli, telefon serbest, temiz mesaj gider');

    // Yorum: telefon ve küfür engelli
    r = await cust.post(`/usta/${hasan}/yorum`, { rating: '5', comment: 'Harika iş, bu numaradan ulaşın 05331234567' }, page);
    assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM reviews WHERE customer_id=? AND provider_id=?').get(uid('huseyin@ustapazar.local'), hasan).c, 1, 'seed yorumu dışında yenisi olmamalı (güncelleme de yapılmamalı)');
    const seedComment = db.prepare('SELECT comment FROM reviews WHERE customer_id=? AND provider_id=?').get(uid('huseyin@ustapazar.local'), hasan).comment;
    assert.ok(!seedComment.includes('0533'), 'telefonlu yorum kaydedilmemeli');
    ok('yorumda telefon engelli');

    // Teklif akışı: talep -> teklif mesajı; kabul edilene kadar iletişim bilgisi engelli
    const girne = db.prepare("SELECT id FROM cities WHERE slug='girne'").get().id;
    const cat = db.prepare("SELECT id FROM categories WHERE slug='ev-temizligi'").get().id;
    r = await cust.post('/talep/yeni', { category_id: cat, city_id: girne, details: 'Haftada bir 2+1 ev temizliği, 0533 111 22 33 numaramdan arayın.', when_text: 'bu hafta' }, '/talep/yeni');
    assert.strictEqual(r.status, 400, 'talep metninde telefon engelli');
    assert.ok(r.text.includes('telefon numarası'), 'neden yazılmalı');
    r = await cust.post('/talep/yeni', { category_id: cat, city_id: girne, details: 'Haftada bir 2+1 ev temizliği, cam silme dahil olsun lütfen.', when_text: 'bu hafta' }, '/talep/yeni');
    const reqId = Number(r.location.split('/').pop());
    assert.ok(reqId > 0, r.location);
    const pro = new Client(base);
    await pro.post('/giris', { email: 'temizlik@ustapazar.local', password: 'demo123' });
    r = await pro.post(`/pro/talep/${reqId}/teklif`, { price: '1500', message: 'Merhaba, beni 0533 222 33 44 numarasından arayın, daha rahat anlaşırız.' }, `/pro/talep/${reqId}`);
    assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM quotes WHERE request_id=?').get(reqId).c, 0, 'telefonlu teklif mesajı gönderilmemeli');
    r = await pro.post(`/pro/talep/${reqId}/teklif`, { price: '1500', message: 'Merhaba, 4 saatte ekip olarak hallederiz, malzeme bizden.' }, `/pro/talep/${reqId}`);
    const qid = db.prepare('SELECT id FROM quotes WHERE request_id=?').get(reqId).id;
    r = await pro.post(`/teklif/${qid}/mesaj`, { body: 'WhatsApp tan yazın, 05332223344' }, `/pro/teklif/${qid}`);
    assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM messages WHERE quote_id=?').get(qid).c, 0, 'teklif aşamasında iletişim bilgisi engelli');
    r = await pro.post(`/teklif/${qid}/mesaj`, { body: 'Cumartesi sabah uygun mu?' }, `/pro/teklif/${qid}`);
    assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM messages WHERE quote_id=?').get(qid).c, 1);
    await cust.post(`/talep/${reqId}/kabul/${qid}`, {}, `/talep/${reqId}`);
    r = await pro.post(`/teklif/${qid}/mesaj`, { body: 'Teşekkürler, numaram 0533 222 33 44, adrese gelince arayın.' }, `/pro/teklif/${qid}`);
    assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM messages WHERE quote_id=?').get(qid).c, 2, 'kabul sonrası iletişim bilgisi serbest');
    r = await pro.post(`/teklif/${qid}/mesaj`, { body: 'Detaylar için www.firmam.com adresine bakın' }, `/pro/teklif/${qid}`);
    assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM messages WHERE quote_id=?').get(qid).c, 2, 'link yine engelli');
    ok('teklif aşamasında iletişim engeli, kabul sonrası serbest, link her zaman engelli');

    // Profil ve ilan: telefon engelli
    r = await pro.post('/pro/profil', { business_name: 'Pırıl Temizlik', bio: 'Bizi 05331234567 den arayın', city_id: String(girne), cats: [String(cat)] }, '/pro/profil');
    assert.ok(!db.prepare('SELECT bio FROM providers WHERE user_id=?').get(uid('temizlik@ustapazar.local')).bio.includes('0533'), 'profilde telefon engelli');
    ok('profil metninde telefon engelli');

    // Tekrarlı ihlal -> geçici susturma
    const bad = new Client(base);
    await bad.post('/giris', { email: 'cenk@ustapazar.local', password: 'demo123' });
    for (let i = 0; i < 5; i++) await bad.post(`/usta/${hasan}/mesaj`, { body: 'amk ne biçim iş bu' }, page);
    const before = msgCount();
    r = await bad.post(`/usta/${hasan}/mesaj`, { body: 'Özür dilerim, nazik bir mesaj yazıyorum.' }, page);
    assert.strictEqual(msgCount(), before, 'susturulmuş kullanıcı mesaj gönderemez');
    pg = await bad.get(page);
    assert.ok(pg.text.includes('kısıtlandı'), 'kısıt bilgisi gösterilmeli');
    ok('5 ihlalde mesaj kısıtı');

    // Günlük kayıtları
    const n = db.prepare('SELECT COUNT(*) c FROM filter_log').get().c;
    assert.ok(n >= 10, 'engellenenler günlüğe yazılmalı: ' + n);
    console.log('\nTüm filtre akış testleri geçti.');
  } catch (e) {
    console.error('\nTEST BAŞARISIZ:', e);
    process.exitCode = 1;
  } finally {
    server.close();
    process.exit(process.exitCode || 0);
  }
})();
