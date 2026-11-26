// Yasal ve kurumsal sayfalar, SSS, iletişim formu testleri (geçici veritabanı)
const path = require('path');
const os = require('os');
const fs = require('fs');
const assert = require('assert');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ustapazar-legal-test-'));
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.UPLOAD_DIR = path.join(tmp, 'uploads');
process.env.NODE_ENV = 'test';

const app = require('../src/app');
require('../src/db').setSetting('guarantee_limit', '10000'); // garanti sayfası açıkken sınanır (varsayılan kapalı)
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

const PAGES = ['/nasil-calisir', '/garanti', '/reklam-paketleri', '/kullanim-kosullari', '/hizmet-veren-sozlesmesi', '/mesafeli-satis-sozlesmesi',
  '/iptal-iade', '/kvkk', '/cerez-politikasi', '/topluluk-kurallari', '/hakkimizda', '/sss', '/iletisim'];
const BAD = ['Örnek şablondur', 'undefined', '[object', '-,', 'NaN', '<%', '%>', 'null TL'];

(async () => {
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const ok = (m) => console.log('  ✓', m);
  try {
    const anon = new Client(base);

    for (const u of PAGES) {
      const r = await anon.get(u);
      assert.strictEqual(r.status, 200, u + ' ' + r.status);
      const body = r.text.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<style[\s\S]*?<\/style>/g, '');
      for (const b of BAD) assert.ok(!body.includes(b), `${u} bozuk metin içeriyor: ${b}`);
      assert.ok(/<title>[^<]+ \| /.test(r.text), u + ' title');
      assert.ok(/<meta name="description" content="[^"]{30,}"/.test(r.text), u + ' meta description');
    }
    ok(`${PAGES.length} sayfa 200 döner, bozuk metin yok, title ve meta var`);

    // Belge sayfaları: içindekiler, yürürlük tarihi
    let r = await anon.get('/kullanim-kosullari');
    assert.ok(r.text.includes('Yürürlük tarihi') && r.text.includes('lg-toc') && r.text.includes('id="mesajlasma"'));
    assert.ok(r.text.includes('otomatik filtreden'));
    r = await anon.get('/hizmet-veren-sozlesmesi');
    assert.ok(r.text.includes('72 saat') && r.text.includes('ilk 2 teklifi ücretsiz'), 'dinamik değerler');
    r = await anon.get('/kvkk');
    assert.ok(r.text.includes('Gizlilik ve Kişisel Verilerin Korunması'));
    r = await anon.get('/cerez-politikasi');
    assert.ok(r.text.includes('up.sid'));
    ok('belge düzeni ve dinamik değerler');

    // Şirket bilgisi "-" ise gösterilmez, varsayılan kullanılır
    const { setSetting } = require('../src/db');
    setSetting('company_address', '-'); setSetting('company_tax', '-'); setSetting('company_mersis', '');
    r = await anon.get('/mesafeli-satis-sozlesmesi');
    assert.ok(!/<td>-<\/td>/.test(r.text) && !r.text.includes('Vergi bilgisi') && !r.text.includes('Mersis'), 'boş bilgi satırı gösterilmez');
    setSetting('company_mersis', '12345'); setSetting('company_city', 'Girne');
    r = await anon.get('/mesafeli-satis-sozlesmesi');
    assert.ok(r.text.includes('12345') && r.text.includes('Girne, KKTC'));
    ok('şirket bilgileri');

    // /gizlilik 301
    r = await anon.get('/gizlilik');
    assert.strictEqual(r.status, 301); assert.strictEqual(r.location, '/kvkk');
    ok('/gizlilik 301');

    // SSS: en az 18 soru ve FAQPage şeması
    r = await anon.get('/sss');
    assert.ok((r.text.match(/<details>/g) || []).length >= 18, 'en az 18 soru');
    const ld = JSON.parse(r.text.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
    assert.strictEqual(ld['@type'], 'FAQPage'); assert.ok(ld.mainEntity.length >= 18);
    ok('SSS ve FAQPage şeması');

    // Fiyat sayfası paketleri veritabanından gösterir
    const pk = db.prepare('SELECT name FROM packages WHERE is_active=1 ORDER BY id LIMIT 1').get();
    r = await anon.get('/reklam-paketleri');
    if (pk) assert.ok(r.text.includes(pk.name), 'paket adı');
    assert.ok(r.text.includes('KDV dahil'));
    ok('paket sayfası');

    // Sitemap
    r = await anon.get('/sitemap.xml');
    for (const u of ['/sss', '/iletisim', '/hizmet-veren-sozlesmesi', '/cerez-politikasi', '/topluluk-kurallari', '/kvkk']) assert.ok(r.text.includes(`${u}</loc>`), 'sitemap ' + u);
    ok('sitemap');

    // İletişim formu
    const count = () => db.prepare('SELECT COUNT(*) c FROM contact_messages').get().c;
    const form = { name: 'Test Kişi', email: 'test@example.com', subject: 'Genel soru', message: 'Merhaba, bu bir deneme mesajıdır.' };
    let c0 = count();
    // CSRF'siz gönderim reddedilir
    r = await anon.req('POST', '/iletisim', form);
    assert.ok(r.status === 403 && count() === c0, 'csrf zorunlu');
    // Geçersiz e-posta
    r = await anon.post('/iletisim', { ...form, email: 'yanlis' }, '/iletisim');
    assert.strictEqual(r.status, 400); assert.strictEqual(count(), c0);
    // Geçerli gönderim
    r = await anon.post('/iletisim', form, '/iletisim');
    assert.strictEqual(r.status, 302); assert.strictEqual(count(), c0 + 1);
    const row = db.prepare('SELECT * FROM contact_messages ORDER BY id DESC LIMIT 1').get();
    assert.strictEqual(row.email, 'test@example.com'); assert.strictEqual(row.user_id, null);
    assert.ok((await anon.get('/iletisim')).text.includes('Mesajın bize ulaştı'));
    // Honeypot dolu: kaydedilmez
    c0 = count();
    r = await anon.post('/iletisim', { ...form, website: 'http://spam.example' }, '/iletisim');
    assert.strictEqual(r.status, 302); assert.strictEqual(count(), c0, 'honeypot kaydetmemeli');
    ok('iletişim formu: csrf, doğrulama, kayıt, honeypot');

    // Saatlik limit: IP başına 5 gönderim
    for (let i = 0; i < 6; i++) await anon.post('/iletisim', form, '/iletisim');
    r = await anon.post('/iletisim', form, '/iletisim');
    assert.strictEqual(r.status, 429);
    ok('iletişim formu saatlik limit');

    console.log('\nlegal testleri geçti');
  } catch (e) {
    console.error('\nTEST BAŞARISIZ:', e);
    process.exitCode = 1;
  } finally {
    server.close();
    process.exit(process.exitCode || 0);
  }
})();
