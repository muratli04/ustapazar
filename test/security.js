// Otomatik güvenlik testi (savunma amaçlı pentest): yetki atlama / IDOR, CSRF, XSS, SQL enjeksiyonu, açık yönlendirme,
// dosya yükleme, oturum, hız sınırı / kilit, kullanıcı numaralandırma, OTP kaba kuvvet, başlıklar, hata sızıntısı,
// mass assignment, sayı parametreleri, yol parametreleri ve canlı (production) mod başlıkları.
const path = require('path');
const os = require('os');
const fs = require('fs');
const http = require('http');
const assert = require('assert');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const root = path.join(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ustada-sec-test-'));
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.UPLOAD_DIR = path.join(tmp, 'uploads');
process.env.NODE_ENV = 'test';

const app = require('../src/app');
require('../src/db').setSetting('guarantee_limit', '10000'); // garanti sayfası açıkken sınanır (varsayılan kapalı)
const { db, uploadDir } = require('../src/db');
const sec = require('../src/security');
const otp = require('../src/otp');
const bcrypt = require('bcryptjs');

// ------------------------------------------------------------------ mini istemci
class Client {
  constructor(base) { this.base = base; this.cookies = {}; }
  async req(method, url, body, headers = {}) {
    headers = { ...headers };
    headers.cookie = Object.entries(this.cookies).map(([k, v]) => `${k}=${v}`).join('; ');
    if (body && typeof body === 'object' && !(body instanceof FormData)) {
      headers['content-type'] = 'application/x-www-form-urlencoded';
      const p = new URLSearchParams();
      for (const [k, v] of Object.entries(body)) (Array.isArray(v) ? v : [v]).forEach((x) => p.append(k, x));
      body = p.toString();
    }
    const res = await fetch(this.base + url, { method, headers, body, redirect: 'manual' });
    (res.headers.getSetCookie ? res.headers.getSetCookie() : []).forEach((c) => {
      const [kv] = c.split(';'); const i = kv.indexOf('='); this.cookies[kv.slice(0, i)] = kv.slice(i + 1);
    });
    return { status: res.status, location: res.headers.get('location'), text: await res.text(), headers: res.headers };
  }
  get(url) { return this.req('GET', url); }
  async token(from = '/iletisim') { const r = await this.get(from); const m = r.text.match(/name="_csrf" value="([a-f0-9]+)"/); return m && m[1]; }
  async post(url, form, from) { return this.req('POST', url, { _csrf: await this.token(from), ...form }); }
  async postQ(url, fd, from) { const t = await this.token(from); return this.req('POST', url + (url.includes('?') ? '&' : '?') + '_csrf=' + t, fd); }
}
const devCode = (html) => { const m = html.match(/Geliştirme modu[\s\S]*?letter-spacing:4px[^>]*>(\d{6})</); return m && m[1]; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rawGet = (port, rawPath) => new Promise((resolve, reject) => {
  const rq = http.request({ host: '127.0.0.1', port, path: rawPath, method: 'GET' }, (res) => {
    let b = ''; res.on('data', (d) => { b += d; if (b.length > 200000) rq.destroy(); }); res.on('end', () => resolve({ status: res.statusCode, text: b, headers: res.headers }));
  });
  rq.on('error', reject); rq.end();
});

// ------------------------------------------------------------------ veri
const PW = 'Test-Parola-91x';
const HASH = bcrypt.hashSync(PW, 4);
const HASH12 = bcrypt.hashSync(PW, 12);
let seq = 0;
function mkUser(role, name, email, { hash = HASH, verified = 1 } = {}) {
  return db.prepare('INSERT INTO users(role,name,email,phone,password_hash,email_verified) VALUES(?,?,?,?,?,?)')
    .run(role, name, email, '053311' + String(10000 + ++seq), hash, verified).lastInsertRowid;
}
const clearLimits = () => {
  for (const em of ['admin', 'c1', 'c2', 'p1', 'p2', 'ask', 'zaman']) sec.clear(`login-em:${em}@sec.test`);
  for (const ip of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) {
    for (const k of ['login-ip', 'otp-verify', 'code-ip', 'forgot-ip', 'register-ip', 'reset-ip']) sec.clear(`${k}:${ip}`);
  }
};
const FILES0 = () => new Set(fs.readdirSync(uploadDir));
const newFiles = (before) => fs.readdirSync(uploadDir).filter((f) => !before.has(f));
const jpeg = (extra = '') => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]), Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0'), Buffer.from(extra), Buffer.alloc(64, 1)]);
const png = () => Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(64, 2)]);
const mp = (files, fields = {}) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  for (const f of files) fd.append(f.field || 'photos', new Blob([f.buf], { type: f.type }), f.name);
  return fd;
};

(async () => {
  const server = app.listen(0);
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  const ok = (m) => console.log('  ✓', m);
  const noErr = (r, label) => assert.ok(r.status < 500, `${label}: sunucu hatası ${r.status}`);
  try {
    const cat = db.prepare('SELECT id FROM categories WHERE is_active=1 ORDER BY id LIMIT 2').all();
    const cities = db.prepare('SELECT id FROM cities ORDER BY id LIMIT 2').all();
    const [cat1, cat2] = [cat[0].id, cat[1].id], [city1, city2] = [cities[0].id, cities[1].id];

    const PAY = '<script>alert("XSSMARK")</script>"><img src=x onerror=alert(1)>\'><svg/onload=alert(2)> javascript:alert(3)';
    const adminId = mkUser('admin', 'Yonetici Test', 'admin@sec.test');
    const c1 = mkUser('customer', 'Musteri Bir ' + PAY, 'c1@sec.test');
    const c2 = mkUser('customer', 'Musteri Iki', 'c2@sec.test');
    const p1 = mkUser('provider', 'Usta Bir ' + PAY, 'p1@sec.test');
    const p2 = mkUser('provider', 'Usta Iki', 'p2@sec.test');
    const mkPro = (id, name, c, ct) => {
      db.prepare('INSERT INTO providers(user_id,business_name,bio,tagline,city_id,approved,balance) VALUES(?,?,?,?,?,1,1000)').run(id, name, 'Hakkinda ' + PAY, 'Slogan ' + PAY, ct);
      db.prepare('INSERT INTO provider_categories VALUES(?,?)').run(id, c);
      db.prepare('INSERT INTO provider_cities VALUES(?,?)').run(id, ct);
    };
    mkPro(p1, 'Usta Bir Firma ' + PAY, cat1, city1);
    mkPro(p2, 'Usta Iki Firma', cat2, city2);
    const mkReq = (cust, details) => db.prepare('INSERT INTO requests(customer_id,category_id,city_id,details,when_text,budget) VALUES(?,?,?,?,?,?)').run(cust, cat1, city1, details, 'Yarin ' + PAY, 'Butce ' + PAY).lastInsertRowid;
    const R1 = mkReq(c1, 'Talep ayrintisi en az yirmi karakter ' + PAY);
    const R2 = mkReq(c2, 'Ikinci talep ayrintisi yirmi karakter ' + PAY);
    const Q1 = db.prepare('INSERT INTO quotes(request_id,provider_id,price,message) VALUES(?,?,?,?)').run(R1, p1, 500, 'Teklif mesaji ' + PAY).lastInsertRowid;
    db.prepare('INSERT INTO messages(quote_id,sender_id,body) VALUES(?,?,?)').run(Q1, p1, 'Teklif ici mesaj ' + PAY);
    const L1 = db.prepare("INSERT INTO listings(provider_id,category_id,city_id,title,description,price_type,price,status,expires_at) VALUES(?,?,?,?,?,'fixed',100,'active',datetime('now','localtime','+30 days'))")
      .run(p1, cat1, city1, 'Ilan baslik ' + PAY, 'Ilan aciklama ' + PAY).lastInsertRowid;
    const T1 = db.prepare('INSERT INTO threads(listing_id,provider_id,customer_id) VALUES(?,?,?)').run(L1, p1, c1).lastInsertRowid;
    db.prepare('INSERT INTO thread_messages(thread_id,sender_id,body) VALUES(?,?,?)').run(T1, c1, 'Merhaba mesaj ' + PAY);
    db.prepare('INSERT INTO thread_messages(thread_id,sender_id,body) VALUES(?,?,?)').run(T1, p1, 'Cevap mesaj ' + PAY);
    const PF1 = db.prepare('INSERT INTO portfolio(provider_id,filename,caption) VALUES(?,?,?)').run(p1, 'demo-x.jpg', 'Portfoy ' + PAY).lastInsertRowid;
    db.prepare('INSERT INTO provider_services(provider_id,name,price,price_type,unit,note,sort) VALUES(?,?,?,?,?,?,0)').run(p1, 'Hizmet ' + PAY, 100, 'fixed', 'adet', 'Not ' + PAY);
    const RV1 = db.prepare('INSERT INTO reviews(provider_id,customer_id,rating,comment,reply) VALUES(?,?,?,?,?)').run(p1, c1, 5, 'Yorum ' + PAY, 'Cevap ' + PAY).lastInsertRowid;
    const O1 = 'UPSECTEST01';
    db.prepare("INSERT INTO orders(code,provider_id,listing_id,package_name,package_type,days,amount,gateway,status) VALUES(?,?,?,?,?,30,100,'demo','pending')").run(O1, p1, L1, 'Paket ' + PAY, 'listing');
    db.prepare('INSERT INTO complaints(user_id,subject,body) VALUES(?,?,?)').run(c1, 'Konu ' + PAY, 'Govde ' + PAY);
    db.prepare('INSERT INTO contact_messages(name,email,subject,message) VALUES(?,?,?,?)').run('Ad ' + PAY, 'x@y.zz', 'Konu ' + PAY, 'Mesaj ' + PAY);
    db.prepare('INSERT INTO reports(listing_id,user_id,reason,body) VALUES(?,?,?,?)').run(L1, c1, 'Neden ' + PAY, 'Govde ' + PAY);
    db.prepare("INSERT INTO filter_log(user_id,context,reasons,excerpt,ip) VALUES(?,?,?,?,?)").run(c1, 'public', 'link', PAY, '1.1.1.1');

    // ----- oturumlar
    const login = async (email, pw = PW) => {
      clearLimits();
      const c = new Client(base);
      const r = await c.post('/giris', { email, password: pw }, '/giris');
      assert.ok(r.status === 302, `giriş ${email}: ${r.status}`);
      return { c, r };
    };
    const loginAdmin = async () => {
      clearLimits();
      const c = new Client(base);
      let r = await c.post('/giris', { email: 'admin@sec.test', password: PW }, '/giris');
      if (r.location === '/dogrula') {
        const code = devCode((await c.get('/dogrula')).text);
        assert.ok(code, 'yönetici için geliştirme kodu');
        r = await c.post('/dogrula', { code }, '/dogrula');
      }
      assert.strictEqual(r.location, '/admin', 'yönetici girişi');
      return c;
    };
    const cust1 = (await login('c1@sec.test')).c, cust2 = (await login('c2@sec.test')).c;
    const pro1 = (await login('p1@sec.test')).c, pro2 = (await login('p2@sec.test')).c;
    const admin = await loginAdmin();
    const guest = new Client(base);
    ok('test verisi ve oturumlar hazır');

    // ================================================================== 1) Başlıklar, çerezler, bilgi sızıntısı
    let r = await guest.get('/giris');
    const csp = r.headers.get('content-security-policy');
    for (const d of ["default-src 'self'", "object-src 'none'", "frame-ancestors 'self'", "base-uri 'self'", "form-action 'self'"]) assert.ok(csp.includes(d), 'CSP: ' + d);
    assert.strictEqual(r.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(/SAMEORIGIN|DENY/.test(r.headers.get('x-frame-options')));
    assert.ok(r.headers.get('referrer-policy'));
    assert.strictEqual(r.headers.get('x-powered-by'), null, 'X-Powered-By olmamalı');
    assert.ok(!r.headers.get('server') || !/express/i.test(r.headers.get('server')));
    const sc = r.headers.getSetCookie().find((c) => c.startsWith('up.sid='));
    assert.ok(sc && /HttpOnly/i.test(sc) && /SameSite=Lax/i.test(sc), 'oturum çerezi HttpOnly + SameSite: ' + sc);
    assert.ok(!r.headers.get('strict-transport-security') || true);
    r = await cust1.get('/taleplerim');
    assert.ok(/no-store/.test(r.headers.get('cache-control') || ''), 'giriş yapmış sayfalar önbelleğe alınmamalı');
    for (const p of ['/.env', '/package.json', '/data/kibris.db', '/src/app.js', '/static/../package.json', '/node_modules/express/package.json', '/.git/config']) {
      r = await guest.get(p);
      assert.strictEqual(r.status, 404, p + ' erişilemez olmalı');
      assert.ok(!/"name":\s*"ustapazar"|SESSION_SECRET|require\(/.test(r.text), p + ' içerik sızmamalı');
    }
    for (const p of ['/static/%2e%2e/package.json', '/static/..%2fpackage.json', '/static/..%5cpackage.json', '/uploads/%2e%2e/%2e%2e/package.json', '/uploads/..%2f..%2fpackage.json', '/uploads/..%5c..%5cpackage.json', '/static/%2e%2e/%2e%2e/src/app.js', '/uploads/%252e%252e/package.json']) {
      r = await rawGet(port, p);
      assert.ok(r.status >= 400 && r.status < 500, p + ' → ' + r.status);
      assert.ok(!/"name":\s*"ustapazar"|require\(/.test(r.text), p + ' içerik sızmamalı');
    }
    for (const p of ['/uploads/', '/uploads', '/static/', '/static/img/']) {
      r = await guest.get(p);
      assert.ok(!/Index of|<a href="[^"]*\.(jpg|png|svg)"/i.test(r.text), p + ' dizin listesi vermemeli');
    }
    ok('güvenlik başlıkları, çerez bayrakları, önbellek, statik dosya / yol gezinme / dizin listeleme');

    // ================================================================== 2) CSRF
    const routeFiles = { 'auth.js': '', 'payment.js': '', 'customer.js': '', 'provider.js': '/pro', 'provider-listings.js': '/pro', 'provider-portfolio.js': '/pro',
      'admin.js': '/admin', 'messages.js': '', 'listings.js': '', 'provider-page.js': '', 'public.js': '' };
    const EXEMPT = ['/odeme/iyzico/callback', '/odeme/paytr/bildirim', '/odeme/pos/sonuc'];
    const posts = [];
    const routesOf = {}; // dosya -> [{method, path, line}]
    for (const [f, mount] of Object.entries(routeFiles)) {
      const src = fs.readFileSync(path.join(root, 'src', 'routes', f), 'utf8');
      routesOf[f] = [];
      for (const m of src.matchAll(/router\.(get|post)\(\s*'([^']+)'([^\n]*)/g)) {
        const p = (mount + (m[2] === '/' && mount ? '' : m[2])).replace(/\{[^}]*\}/g, '').replace(/:\w+/g, '1');
        routesOf[f].push({ method: m[1].toUpperCase(), path: p, line: m[3] });
        if (m[1] === 'post') posts.push(p);
      }
    }
    assert.ok(posts.length > 60, 'POST rotaları bulunmalı: ' + posts.length);
    const allPosts = [...new Set(posts)];
    clearLimits();
    for (const actor of [['misafir', guest], ['müşteri', cust1], ['usta', pro1], ['yönetici', admin]]) {
      for (const p of allPosts) {
        if (EXEMPT.includes(p)) continue;
        r = await actor[1].req('POST', p, { x: '1' });
        assert.strictEqual(r.status, 403, `${actor[0]} tokensiz POST ${p} → ${r.status}`);
        r = await actor[1].req('POST', p, { _csrf: 'a'.repeat(48) });
        assert.strictEqual(r.status, 403, `${actor[0]} yanlış tokenli POST ${p} → ${r.status}`);
      }
    }
    // başka oturumun tokeni geçersiz; PUT / DELETE / PATCH de korunur
    const tok1 = await cust1.token('/talep/yeni');
    r = await cust2.req('POST', '/talep/' + R2 + '/iptal', { _csrf: tok1 });
    assert.strictEqual(r.status, 403, 'başka oturumun CSRF tokeni geçmemeli');
    for (const m of ['PUT', 'DELETE', 'PATCH']) { r = await cust1.req(m, '/hesabim', { x: '1' }); assert.strictEqual(r.status, 403, m + ' tokensiz reddedilmeli'); }
    // token dizi olarak (tekrarlı alan) gönderilirse geçmez
    r = await cust1.req('POST', '/hesabim', { _csrf: [tok1, tok1], name: 'Yeni Ad Soyad', phone: '05331234567' });
    assert.strictEqual(r.status, 403, 'dizi biçimli token geçmemeli');
    // doğru token ile çalışır (başlık ve sorgu dizesi dahil); multipart için sorgu dizesi
    r = await cust1.req('POST', '/destek', { subject: 'Konu', body: 'kısa' }, { 'x-csrf-token': tok1 });
    assert.strictEqual(r.status, 302, 'x-csrf-token ile geçmeli');
    // muaf uç noktalar yalnızca üç adet ve CSRF'den değil kendi doğrulamasından döner
    r = await guest.req('POST', '/odeme/iyzico/callback', { token: 'yok' });
    assert.strictEqual(r.status, 404);
    r = await guest.req('POST', '/odeme/paytr/bildirim', { merchant_oid: 'x', hash: 'bad' });
    assert.strictEqual(r.status, 400);
    r = await guest.req('POST', '/odeme/pos/sonuc', { orderCode: 'x' });
    assert.strictEqual(r.status, 400);
    for (const p of ['/odeme/iyzico/callback/', '/odeme/demo/' + O1, '/odeme/havale/' + O1 + '/bildir', '/pro/bakiye/yukle', '/pro/satin-al']) {
      r = await guest.req('POST', p, { token: 'x' });
      assert.strictEqual(r.status, 403, p + ' muaf olmamalı');
    }
    assert.ok(/exempt = \['\/odeme\/iyzico\/callback', '\/odeme\/paytr\/bildirim', '\/odeme\/pos\/sonuc'\]/.test(fs.readFileSync(path.join(root, 'src/middleware.js'), 'utf8')), 'CSRF muaf listesi değişmemeli');
    ok(`CSRF: ${allPosts.length} POST rotası × 4 rol tokensiz/yanlış tokenle 403; muafiyet yalnızca 3 ödeme dönüşü`);

    // ================================================================== 3) Yetki atlama / IDOR
    const snap = () => crypto.createHash('sha1').update(JSON.stringify(['users', 'providers', 'categories', 'cities', 'settings', 'orders', 'listings', 'quotes', 'requests', 'reviews',
      'threads', 'thread_messages', 'messages', 'portfolio', 'transactions', 'packages', 'favorites'].map((t) => db.prepare('SELECT * FROM ' + t + ' ORDER BY rowid').all()))).digest('hex');
    const before = snap();
    const hit = async (client, method, p) => (method === 'GET' ? client.get(p) : client.post(p, { x: '1', amount: '100', name: 'x', body: 'x' }, '/iletisim'));
    // 3a) /admin: misafir -> giriş, müşteri / usta -> 403
    const adminRoutes = routesOf['admin.js'];
    assert.ok(adminRoutes.length > 40);
    for (const rt of adminRoutes) {
      r = await hit(guest, rt.method, rt.path); assert.ok(r.status === 302 && r.location === '/giris', `misafir ${rt.method} ${rt.path} → ${r.status} ${r.location}`);
      for (const [n, cl] of [['müşteri', cust1], ['usta', pro1]]) { r = await hit(cl, rt.method, rt.path); assert.strictEqual(r.status, 403, `${n} ${rt.method} ${rt.path} → ${r.status}`); }
    }
    // 3b) /pro ve /odeme (usta): misafir -> giriş, müşteri / yönetici -> 403
    const proRoutes = [...routesOf['provider.js'], ...routesOf['provider-listings.js'], ...routesOf['provider-portfolio.js'], ...routesOf['payment.js'].filter((x) => /onlyPro/.test(x.line))]
      .filter((x) => !EXEMPT.includes(x.path));
    assert.ok(proRoutes.length > 35, 'usta rotaları: ' + proRoutes.length);
    for (const rt of proRoutes) {
      r = await hit(guest, rt.method, rt.path); assert.ok(r.status === 302 && r.location === '/giris', `misafir ${rt.method} ${rt.path} → ${r.status} ${r.location}`);
      for (const [n, cl] of [['müşteri', cust1], ['yönetici', admin]]) { r = await hit(cl, rt.method, rt.path); assert.strictEqual(r.status, 403, `${n} ${rt.method} ${rt.path} → ${r.status}`); }
    }
    // 3c) müşteri rotaları: usta / yönetici 403
    const custRoutes = routesOf['customer.js'].filter((x) => /onlyCustomer/.test(x.line) && x.path !== '/talep/yeni');
    assert.ok(custRoutes.length >= 6);
    for (const rt of custRoutes) {
      r = await hit(guest, rt.method, rt.path); assert.ok(r.status === 302 && r.location === '/giris', `misafir ${rt.method} ${rt.path} → ${r.status}`);
      for (const [n, cl] of [['usta', pro1], ['yönetici', admin]]) { r = await hit(cl, rt.method, rt.path); assert.strictEqual(r.status, 403, `${n} ${rt.method} ${rt.path} → ${r.status}`); }
    }
    // 3d) giriş gerektirenler
    for (const [m, p] of [['GET', '/mesajlar'], ['GET', '/mesajlar/' + T1], ['POST', '/mesajlar/' + T1], ['POST', '/mesajlar/' + T1 + '/yorum'], ['POST', '/mesajlar/' + T1 + '/iletisim-ac'], ['POST', '/teklif/' + Q1 + '/mesaj'],
      ['POST', '/ilan/' + L1 + '/mesaj'], ['POST', '/ilan/' + L1 + '/favori'], ['GET', '/favorilerim'], ['GET', '/destek'], ['POST', '/destek'], ['POST', '/usta/' + p1 + '/yorum'], ['POST', '/usta/' + p1 + '/yorum/sil'],
      ['POST', '/usta/' + p1 + '/mesaj'], ['GET', '/hesabim'], ['POST', '/hesabim'], ['POST', '/hesabim/guvenlik']]) {
      r = await hit(guest, m, p); assert.ok(r.status === 302 && /\/giris/.test(r.location), `misafir ${m} ${p} → ${r.status} ${r.location}`);
    }
    for (const p of ['/ilan/' + L1 + '/telefon', '/usta/' + p1 + '/telefon']) { r = await guest.get(p); assert.strictEqual(r.status, 401, p + ' misafire telefon vermemeli'); assert.ok(!/053311/.test(r.text)); }
    for (const p of ['/ilan/' + L1 + '/telefon', '/usta/' + p1 + '/telefon']) { r = await pro2.get(p); assert.strictEqual(r.status, 403, p + ' başka ustaya telefon vermemeli'); }
    assert.strictEqual(snap(), before, 'yetkisiz denemeler veriyi değiştirmemeli');
    ok(`rol matrisi: ${adminRoutes.length} yönetici, ${proRoutes.length} usta, ${custRoutes.length} müşteri rotası × misafir/yanlış rol`);

    // 3e) nesne düzeyi (IDOR): başka müşteri / başka usta
    const expectDenied = (resp, label) => assert.ok([302, 403, 404].includes(resp.status), label + ' → ' + resp.status);
    const noLeak = (resp, label) => { assert.ok(!/XSSMARK|Talep ayrintisi|Teklif mesaji|Merhaba mesaj|Cevap mesaj/.test(resp.text), label + ' içerik sızdırmamalı'); };
    for (const [m, p] of [['GET', '/talep/' + R1], ['POST', '/talep/' + R1 + '/iptal'], ['POST', '/talep/' + R1 + '/kabul/' + Q1], ['POST', '/talep/' + R1 + '/tamamla'], ['POST', '/talep/' + R1 + '/yorum']]) {
      r = await hit(cust2, m, p); expectDenied(r, `başka müşteri ${m} ${p}`); noLeak(r, p);
    }
    for (const [m, p] of [['GET', '/pro/teklif/' + Q1], ['GET', '/pro/talep/' + R1], ['POST', '/pro/talep/' + R1 + '/teklif']]) {
      r = await hit(pro2, m, p); expectDenied(r, `başka usta ${m} ${p}`); noLeak(r, p);
    }
    for (const [n, cl] of [['müşteri2', cust2], ['usta2', pro2], ['yönetici', admin]]) {
      r = await cl.get('/mesajlar/' + T1); assert.strictEqual(r.status, 404, `${n} GET /mesajlar/T1`); noLeak(r, 'mesajlar');
      r = await hit(cl, 'POST', '/mesajlar/' + T1); assert.strictEqual(r.status, 403, `${n} POST /mesajlar/T1`);
      r = await hit(cl, 'POST', '/mesajlar/' + T1 + '/yorum'); assert.ok([302, 403].includes(r.status));
      r = await hit(cl, 'POST', '/mesajlar/' + T1 + '/iletisim-ac'); assert.strictEqual(r.status, 302); assert.ok(!/mesajlar\/\d+$/.test(r.location) || r.location === '/mesajlar', 'iletişim açma reddedilmeli');
      r = await hit(cl, 'POST', '/teklif/' + Q1 + '/mesaj'); assert.strictEqual(r.status, 403, `${n} POST /teklif/Q1/mesaj`);
    }
    assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM thread_messages WHERE thread_id=?').get(T1).c, 2, 'konuşmaya yetkisiz mesaj eklenmemeli');
    assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM messages WHERE quote_id=?').get(Q1).c, 1, 'teklife yetkisiz mesaj eklenmemeli');
    // portföy / ilan / yorum / sipariş
    await pro2.post('/pro/portfoy/' + PF1 + '/sil', {}, '/iletisim');
    await pro2.post('/pro/portfoy/' + PF1 + '/baslik', { caption: 'ele gecirildi' }, '/iletisim');
    assert.ok(db.prepare('SELECT 1 FROM portfolio WHERE id=? AND caption NOT LIKE ?').get(PF1, 'ele%'), 'başkasının portföy fotoğrafı silinemez / değiştirilemez');
    await cust2.post('/usta/' + p1 + '/yorum/sil', {}, '/iletisim');
    assert.ok(db.prepare('SELECT 1 FROM reviews WHERE id=?').get(RV1), 'başkasının yorumu silinemez');
    await pro2.post('/pro/yorumlar/' + RV1 + '/cevap', { reply: 'sahte cevap' }, '/iletisim');
    assert.ok(!/sahte/.test(db.prepare('SELECT reply FROM reviews WHERE id=?').get(RV1).reply), 'başkasının yorumuna cevap yazılamaz');
    for (const [m, p] of [['GET', `/pro/ilan/${L1}/duzenle`], ['POST', `/pro/ilan/${L1}/duzenle`], ['POST', `/pro/ilan/${L1}/sil`], ['POST', `/pro/ilan/${L1}/durum`], ['POST', `/pro/ilan/${L1}/ucretsiz`],
      ['GET', `/pro/ilan/${L1}/reklam`], ['POST', `/pro/ilan/${L1}/foto/1/sil`], ['POST', `/pro/ilan/${L1}/foto/1/kapak`]]) {
      r = await hit(pro2, m, p); assert.strictEqual(r.status, 302, `başka usta ${m} ${p} → ${r.status}`); assert.strictEqual(r.location, '/pro/ilanlar');
    }
    assert.ok(db.prepare("SELECT 1 FROM listings WHERE id=? AND status='active' AND title LIKE 'Ilan baslik%'").get(L1), 'başkasının ilanı değişmemeli');
    for (const [m, p] of [['GET', `/odeme/demo/${O1}`], ['POST', `/odeme/demo/${O1}`], ['GET', `/odeme/havale/${O1}`], ['POST', `/odeme/havale/${O1}/bildir`], ['GET', `/odeme/sonuc/${O1}`], ['GET', `/pro/siparis/${O1}`], ['GET', `/odeme/pos/${O1}`], ['GET', `/odeme/paytr/${O1}`]]) {
      r = await hit(pro2, m, p); assert.ok([302, 404].includes(r.status), `başka usta ${m} ${p} → ${r.status}`); assert.ok(!/Paket|XSSMARK/.test(r.text), p + ' sipariş sızdırmamalı');
    }
    assert.strictEqual(db.prepare('SELECT status FROM orders WHERE code=?').get(O1).status, 'pending', 'başkasının siparişi ödenemez');
    const ordersBefore = db.prepare('SELECT COUNT(*) c FROM orders WHERE provider_id=?').get(p2).c;
    await pro2.post('/pro/satin-al', { listing_id: L1, package_id: 1, sozlesme: '1' }, '/iletisim');
    assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM orders WHERE provider_id=?').get(p2).c, ordersBefore, 'başkasının ilanı için sipariş açılamaz');
    // Yönetici dışında kimse kullanıcı verisini değiştiremez
    await cust1.post('/admin/kullanicilar/' + p1 + '/bakiye', { amount: '9999' }, '/iletisim');
    await pro1.post('/admin/kullanicilar/' + p1 + '/bakiye', { amount: '9999' }, '/iletisim');
    await pro1.post('/admin/kullanicilar/' + c2 + '/aktif', {}, '/iletisim');
    assert.strictEqual(db.prepare('SELECT balance FROM providers WHERE user_id=?').get(p1).balance, 1000);
    assert.strictEqual(db.prepare('SELECT is_active FROM users WHERE id=?').get(c2).is_active, 1);
    // Usta iletişim bilgisi: yalnızca teklif verdikten sonra
    r = await pro1.get('/pro/talep/' + R2);
    assert.strictEqual(r.status, 200);
    const c2row = db.prepare('SELECT phone, email FROM users WHERE id=?').get(c2);
    assert.ok(!r.text.includes(c2row.phone) && !r.text.includes(c2row.email), 'teklif öncesi müşteri telefonu / e-postası görünmemeli');
    const T2 = db.prepare('INSERT INTO threads(listing_id,provider_id,customer_id) VALUES(?,?,?)').run(L1, p1, c2).lastInsertRowid;
    db.prepare('INSERT INTO thread_messages(thread_id,sender_id,body) VALUES(?,?,?)').run(T2, c2, 'Selam mesaj');
    r = await pro1.get('/mesajlar/' + T2);
    assert.strictEqual(r.status, 200);
    assert.ok(!r.text.includes(c2row.phone), 'ücret ödenmeden müşteri telefonu görünmemeli');
    for (const p of ['/usta/' + p1, '/ilan/' + L1, '/ustalar']) {
      r = await guest.get(p);
      assert.ok(!r.text.includes('p1@sec.test') && !r.text.includes(db.prepare('SELECT phone FROM users WHERE id=?').get(p1).phone), p + ' ustanın e-posta / telefonunu sızdırmamalı');
    }
    // Askıya alınan kullanıcının açık oturumu geçersizleşir
    const victim = mkUser('customer', 'Askiya Alinacak', 'ask@sec.test');
    const vc = (await login('ask@sec.test')).c;
    assert.strictEqual((await vc.get('/taleplerim')).status, 200);
    db.prepare('UPDATE users SET is_active=0 WHERE id=?').run(victim);
    assert.strictEqual((await vc.get('/taleplerim')).status, 302, 'askıdaki hesabın oturumu geçersiz olmalı');
    ok('IDOR: başka müşteri/usta/yönetici dışı kullanıcı talep, teklif, mesaj, portföy, yorum, ilan, sipariş, bakiye üzerinde işlem yapamaz');

    // ================================================================== 4) XSS
    const BAD = [/<script>alert\("XSSMARK"\)/, /<img src=x onerror/i, /<svg\/onload/i, /"><img src=x/i, /href="javascript:/i, /'><svg\/onload/i];
    const pages = {
      guest: ['/', '/ustalar', '/ustalar?q=' + encodeURIComponent(PAY) + '&sirala=' + encodeURIComponent(PAY), '/ara?q=' + encodeURIComponent(PAY), '/ara?q=' + encodeURIComponent(PAY) + '&sehir=' + encodeURIComponent(PAY),
        '/ilan/' + L1, '/usta/' + p1, '/usta/' + p1 + '/x', '/hizmetler', '/giris?donus=' + encodeURIComponent(PAY), '/' + encodeURIComponent(PAY), '/usta/' + encodeURIComponent(PAY),
        '/iletisim?x=' + encodeURIComponent(PAY), '/api/oneri?q=' + encodeURIComponent(PAY), '/sss', '/nasil-calisir', '/reklam-paketleri', '/kvkk', '/garanti', '/sitemap.xml'],
      cust1: ['/taleplerim', '/talep/' + R1, '/mesajlar', '/mesajlar/' + T1, '/hesabim', '/destek', '/favorilerim', '/talep/yeni?kategori=' + encodeURIComponent(PAY), '/usta/' + p1],
      pro1: ['/pro', '/pro/talep/' + R2, '/pro/teklif/' + Q1, '/pro/tekliflerim', '/pro/profil', '/pro/yorumlar', '/pro/portfoy', '/pro/ilanlar', `/pro/ilan/${L1}/duzenle`, `/pro/ilan/${L1}/reklam`,
        '/pro/bakiye', '/pro/siparisler', '/mesajlar', '/mesajlar/' + T1, `/odeme/demo/${O1}`, `/odeme/sonuc/${O1}`, '/hesabim'],
      admin: ['/admin', '/admin/kullanicilar', '/admin/kullanicilar?q=' + encodeURIComponent(PAY), '/admin/kullanicilar/' + p1, '/admin/kullanicilar/' + c1, '/admin/talepler', '/admin/talepler/' + R1, '/admin/ilanlar', '/admin/ilanlar?q=' + encodeURIComponent(PAY),
        '/admin/yorumlar', '/admin/destek', '/admin/sikayetler', '/admin/siparisler', '/admin/islemler', '/admin/paketler', '/admin/kategoriler', '/admin/sehirler', '/admin/guvenlik?q=' + encodeURIComponent(PAY), '/admin/filtre',
        '/admin/iletisim-mesajlari', '/admin/ayarlar', '/ilan/' + L1],
    };
    const actors = { guest, cust1, pro1, admin };
    let crawled = 0, escaped = 0;
    for (const [who, list] of Object.entries(pages)) {
      for (const p of list) {
        r = await actors[who].get(p);
        noErr(r, `${who} ${p}`);
        if (/json/.test(r.headers.get('content-type') || '')) { assert.ok(/nosniff/.test(r.headers.get('x-content-type-options')), p + ' JSON nosniff ile sunulmalı'); crawled++; continue; }
        for (const re of BAD) assert.ok(!re.test(r.text), `XSS: ${who} ${p} kaçışlanmamış içerik: ${re}`);
        assert.ok(!/\$2[aby]\$\d\d\$/.test(r.text), `${who} ${p} parola özeti sızdırmamalı`);
        if (r.text.includes('&lt;script&gt;alert(&#34;XSSMARK&#34;)')) escaped++;
        crawled++;
      }
    }
    assert.ok(escaped >= 20, 'kaçışlanmış yük birçok sayfada görünmeli: ' + escaped);
    // yansıyan XSS: giriş / kayıt formları, 404
    clearLimits();
    r = await guest.post('/giris', { email: PAY, password: 'x' }, '/giris'); for (const re of BAD) assert.ok(!re.test(r.text), 'giriş yansıması ' + re);
    r = await guest.post('/kayit', { name: PAY, email: PAY, phone: PAY, password: 'x' }, '/kayit'); for (const re of BAD) assert.ok(!re.test(r.text), 'kayıt yansıması ' + re);
    r = await guest.post('/sifremi-unuttum', { email: PAY }, '/sifremi-unuttum'); for (const re of BAD) assert.ok(!re.test(r.text), 'şifre sıfırlama yansıması ' + re);
    // gerçek rotalar üzerinden yazılan yük (filtre engellerse bile sayfa güvenli kalmalı)
    await pro1.post('/pro/profil', { business_name: 'Firma ' + PAY, tagline: PAY, bio: PAY, city_id: city1, cats: [cat1], svc_name: [PAY], svc_price: ['10'], svc_type: ['fixed'], svc_unit: [''], svc_note: [PAY] }, '/iletisim');
    await cust1.post('/hesabim', { name: 'Ad Soyad <script>alert("XSSMARK")</script>', phone: '05331234567' }, '/iletisim');
    for (const [cl, p] of [[pro1, '/pro/profil'], [guest, '/usta/' + p1], [cust1, '/hesabim'], [admin, '/admin/kullanicilar/' + c1]]) {
      r = await cl.get(p); for (const re of BAD) assert.ok(!re.test(r.text), `rota yükü ${p} ${re}`);
    }
    // EJS'de kaçışsız çıktı (<%-) yalnızca bilinen güvenli kullanımlar
    const viewFiles = [];
    (function walk(d) { for (const f of fs.readdirSync(d, { withFileTypes: true })) f.isDirectory() ? walk(path.join(d, f.name)) : f.name.endsWith('.ejs') && viewFiles.push(path.join(d, f.name)); })(path.join(root, 'views'));
    const SAFE = [/^include\(/, /^_?p?I\(/, /^util\.(icon|rs)\(/, /^_on\(/, /^body\s*$/, /^JSON\.stringify\(ld\)\.replace\(\/<\/g/];
    const unsafe = [];
    for (const f of viewFiles) {
      for (const m of fs.readFileSync(f, 'utf8').matchAll(/<%-\s*([\s\S]*?)\s*%>/g)) if (!SAFE.some((re) => re.test(m[1].trim()))) unsafe.push(path.relative(root, f) + ': ' + m[1].slice(0, 60));
    }
    assert.deepStrictEqual(unsafe, [], 'doğrulanmamış <%- kullanımları (kullanıcı verisi olabilir): ' + unsafe.join(' | '));
    ok(`XSS: ${crawled} sayfa × rol, ${escaped} sayfada yük kaçışlanmış, yansıyan girdiler, ${viewFiles.length} şablonda <%- denetimi`);

    // ================================================================== 5) SQL enjeksiyonu
    const tablesBefore = db.prepare("SELECT COUNT(*) c FROM sqlite_master WHERE type='table'").get().c;
    const usersBefore = db.prepare('SELECT COUNT(*) c FROM users').get().c;
    const SQLI = ["' OR 1=1--", "'; DROP TABLE users;--", '" OR ""="', "1; DROP TABLE users", "' UNION SELECT password_hash,2,3 FROM users--", "%' OR '1'='1", "1' AND SLEEP(5)--", '\\', '%00', "')); DROP TABLE listings;--"];
    const e = encodeURIComponent;
    for (const s of SQLI) {
      for (const [n, cl] of [['misafir', guest], ['yönetici', admin]]) {
        const paths = ['/ara?q=' + e(s), '/ara?q=' + e(s) + '&sirala=' + e(s) + '&sehir=' + e(s) + '&kategori=' + e(s) + '&ilce=' + e(s) + '&sayfa=' + e(s), '/ustalar?q=' + e(s) + '&sirala=' + e(s) + '&sehir=' + e(s),
          '/api/oneri?q=' + e(s), '/api/ilceler?sehir=' + e(s), '/usta/' + e(s), '/ilan/' + e(s), '/ilan/' + e(s) + '/' + e(s), '/' + e(s), '/' + e(s) + '/' + e(s), '/' + e(s) + '/' + e(s) + '/' + e(s), '/odeme/sonuc/' + e(s),
          '/talep/yeni?kategori=' + e(s) + '&sehir=' + e(s)];
        if (n === 'yönetici') paths.push('/admin/kullanicilar?q=' + e(s) + '&rol=' + e(s) + '&bekleyen=' + e(s), '/admin/ilanlar?q=' + e(s) + '&durum=' + e(s), '/admin/guvenlik?q=' + e(s) + '&islem=' + e(s), '/admin/talepler?durum=' + e(s),
          '/admin/siparisler?durum=' + e(s), '/admin/kullanicilar/' + e(s), '/admin/talepler/' + e(s));
        for (const p of paths) { r = await cl.get(p); noErr(r, `${n} ${p}`); }
      }
      r = await guest.post('/giris', { email: s, password: s }, '/giris'); assert.ok([401, 429, 423].includes(r.status), 'SQLi ile giriş: ' + r.status);
      clearLimits();
    }
    for (const sort of ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'price_asc; DROP TABLE users', 'rating,(SELECT 1)']) {
      for (const p of ['/ara?q=klima&sirala=', '/ustalar?sirala=', '/hizmetler?sirala=', '/klima-montaj-ve-servis?sirala=']) { r = await guest.get(p + e(sort)); noErr(r, p + sort); }
    }
    // yazma yollarında SQL metni düz metin olarak saklanır
    await cust1.post('/destek', { subject: "Konu'; DROP TABLE users;--", body: "' OR 1=1; DROP TABLE users;-- yeterince uzun" }, '/iletisim');
    await cust1.post('/talep/' + R1 + '/yorum', { rating: '5', comment: "'); DROP TABLE reviews;--" }, '/iletisim');
    assert.strictEqual(db.prepare("SELECT COUNT(*) c FROM sqlite_master WHERE type='table'").get().c, tablesBefore, 'tablolar silinmemeli');
    assert.ok(db.prepare('SELECT COUNT(*) c FROM users').get().c >= usersBefore, 'kullanıcılar silinmemeli');
    ok('SQL enjeksiyonu: arama, sıralama, slug, id, yönetici filtreleri, giriş ve yazma alanları (prototip anahtarlı sıralama dahil) 5xx vermedi, tablolar sağlam');

    // ================================================================== 6) Açık yönlendirme
    const BADRED = ['//evil.com', 'https://evil.com', '/\\evil.com', 'javascript:alert(1)', '///evil.com', '/\\/evil.com', '\\\\evil.com', '/%09/evil.com', '//evil.com/%2f..', 'http:evil.com', '/\t/evil.com', '/\n/evil.com', '%2f%2fevil.com', 'data:text/html,x'];
    const homeOk = (loc) => typeof loc === 'string' && loc.startsWith('/') && !loc.startsWith('//') && !loc.includes('\\') && ![...loc].some((ch) => ch.charCodeAt(0) <= 32);
    for (const bad of BADRED) {
      clearLimits();
      const c = new Client(base);
      await c.get('/giris?donus=' + e(bad));
      const resp = await c.post('/giris', { email: 'c2@sec.test', password: PW }, '/giris');
      assert.ok(homeOk(resp.location), `giriş sonrası açık yönlendirme: ${JSON.stringify(bad)} → ${resp.location}`);
      r = await cust1.post('/cikis', { next: bad }, '/iletisim');
      assert.ok(homeOk(r.location), `çıkış next: ${JSON.stringify(bad)} → ${r.location}`);
      // oturum kapandığı için yeniden aç
      const re = await login('c1@sec.test'); Object.assign(cust1.cookies, re.c.cookies);
    }
    clearLimits();
    const cz = new Client(base); await cz.get('/giris?donus=' + e('/hesabim?x=1'));
    r = await cz.post('/giris', { email: 'c2@sec.test', password: PW }, '/giris');
    assert.strictEqual(r.location, '/hesabim?x=1', 'site içi dönüş adresi korunmalı');
    r = await pro1.get('/usta/' + p1 + '/whatsapp'); assert.ok([302, 404].includes(r.status));
    // Referer tabanlı geri dönüş yalnızca aynı site
    const rb = await admin.req('POST', '/admin/yorumlar/' + RV1 + '/gorunurluk', { _csrf: await admin.token('/admin') }, { referer: 'https://evil.com/x' });
    assert.ok(!/evil/.test(rb.location || ''), 'Referer ile dış yönlendirme olmamalı');
    r = await admin.req('POST', '/admin/kullanicilar/' + c2 + '/guvenlik', { _csrf: await admin.token('/admin'), islem: 'kilit' }, { referer: 'https://evil.com/x' });
    assert.ok(!/evil/.test(r.location || '') && r.location.startsWith('/'), 'yönetici geri dönüşü ' + r.location);
    r = await cust1.req('POST', '/ilan/' + L1 + '/favori', { _csrf: await cust1.token('/destek') }, { referer: '//evil.com' });
    assert.ok(!/evil/.test(r.location || ''), 'favori geri dönüşü');
    db.prepare('UPDATE reviews SET is_visible=1 WHERE id=?').run(RV1);
    ok('açık yönlendirme: donus / next / Referer yalnızca site içi');

    // ================================================================== 7) Dosya yükleme
    const portCount = () => db.prepare('SELECT COUNT(*) c FROM portfolio WHERE provider_id=?').get(p1).c;
    const upl = async (files, url = '/pro/portfoy', cl = pro1, fields = {}) => cl.postQ(url, mp(files, fields), '/pro/portfoy');
    let f0 = FILES0(), n0 = portCount();
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(1)</script></svg>');
    for (const [type, name, buf] of [['image/svg+xml', 'x.svg', svg], ['image/png', 'x.png', svg], ['image/jpeg', 'x.jpg', Buffer.from('<?php system($_GET[0]); ?>')], ['text/html', 'x.html', Buffer.from('<script>alert(1)</script>')],
      ['image/png', 'g.png', Buffer.from('GIF89a<script>alert(1)</script>')], ['application/x-php', 'shell.php', Buffer.from('<?php phpinfo(); ?>')], ['constructor', 'c.jpg', jpeg()], ['__proto__', 'p.jpg', jpeg()], ['toString', 't.jpg', jpeg()],
      ['image/jpeg', 'bos.jpg', Buffer.alloc(0)]]) {
      r = await upl([{ buf, type, name }]);
      assert.ok(r.status === 302, `${type} ${name} → ${r.status}`);
    }
    assert.strictEqual(portCount(), n0, 'geçersiz / tehlikeli dosyalar portföye eklenmemeli');
    assert.deepStrictEqual(newFiles(f0), [], 'reddedilen dosyalar diskte kalmamalı: ' + newFiles(f0));
    // geçerli resim: ad rastgele, uzantı yalnızca izinli
    f0 = FILES0();
    r = await upl([{ buf: jpeg(), type: 'image/jpeg', name: 'shell.php' }, { buf: png(), type: 'image/png', name: '../../evil.png' }, { buf: jpeg('<script>alert(1)</script>'), type: 'image/jpeg', name: 'cift.php.jpg' }]);
    const added = newFiles(f0);
    assert.strictEqual(added.length, 3, 'üç geçerli resim kaydedilmeli: ' + added);
    for (const f of added) assert.ok(/^[0-9a-f]{32}\.(jpg|png|webp)$/.test(f), 'dosya adı rastgele ve güvenli olmalı: ' + f);
    assert.ok(!fs.existsSync(path.join(uploadDir, '..', 'evil.png')) && !fs.existsSync(path.join(tmp, 'evil.png')), 'yol gezinme ile dışarı yazılmamalı');
    // sunum: doğru içerik türü, nosniff, kum havuzu CSP
    for (const f of added) {
      r = await guest.get('/uploads/' + f);
      assert.strictEqual(r.status, 200);
      assert.ok(/^image\/(jpeg|png|webp)/.test(r.headers.get('content-type')), 'yüklemeler resim türüyle sunulmalı: ' + r.headers.get('content-type'));
      assert.strictEqual(r.headers.get('x-content-type-options'), 'nosniff');
      assert.ok(/sandbox/.test(r.headers.get('content-security-policy')) && /default-src 'none'/.test(r.headers.get('content-security-policy')), 'yükleme CSP kum havuzu');
    }
    r = await guest.get('/uploads/yok.jpg'); assert.strictEqual(r.status, 404);
    r = await guest.get('/uploads/' + added[0] + '/x'); assert.ok(r.status >= 400 && r.status < 500);
    // devasa dosya ve fazla dosya
    f0 = FILES0(); n0 = portCount();
    r = await upl([{ buf: Buffer.concat([jpeg(), Buffer.alloc(7 * 1024 * 1024, 3)]), type: 'image/jpeg', name: 'dev.jpg' }]);
    assert.strictEqual(r.status, 302, 'devasa dosya 5xx vermemeli'); assert.strictEqual(portCount(), n0);
    r = await upl(Array.from({ length: 12 }, (_, i) => ({ buf: jpeg(), type: 'image/jpeg', name: `a${i}.jpg` })));
    assert.ok(r.status === 302, 'çok dosya 5xx vermemeli: ' + r.status);
    assert.deepStrictEqual(newFiles(f0), [], 'hatalı yüklemelerden dosya kalmamalı: ' + newFiles(f0));
    // profil resmi ve yorum fotoğrafı yolları
    f0 = FILES0();
    r = await upl([{ field: 'avatar', buf: svg, type: 'image/svg+xml', name: 'a.svg' }], '/pro/profil-resmi');
    assert.strictEqual(r.status, 302); assert.deepStrictEqual(newFiles(f0), []);
    r = await upl([{ field: 'avatar', buf: svg, type: 'image/png', name: 'a.png' }], '/pro/profil-resmi');
    assert.strictEqual(r.status, 302); assert.deepStrictEqual(newFiles(f0), []);
    r = await upl([{ buf: svg, type: 'image/jpeg', name: 'i.jpg' }], '/pro/ilan/yeni', pro1, { title: 'Yeterince uzun baslik', description: 'Yeterince uzun bir aciklama metni yazildi burada', category_id: cat1, city_id: city1, price_type: 'quote' });
    assert.ok(r.status < 500); assert.deepStrictEqual(newFiles(f0).filter((f) => !f.startsWith('demo')), [], 'sahte ilan fotoğrafı diskte kalmamalı');
    // rol kontrolü yüklemeden önce
    f0 = FILES0();
    r = await upl([{ buf: jpeg(), type: 'image/jpeg', name: 'm.jpg' }], '/pro/portfoy', cust1); assert.strictEqual(r.status, 403);
    r = await upl([{ buf: jpeg(), type: 'image/jpeg', name: 'm.jpg' }], '/usta/' + p2 + '/yorum', pro1, { rating: '5', comment: 'uzun bir yorum yazisi' }); assert.ok(r.status < 500);
    r = await upl([{ buf: jpeg(), type: 'image/jpeg', name: 'm.jpg' }], '/usta/' + p2 + '/yorum', cust1, { rating: '5', comment: 'uzun bir yorum yazisi' }); assert.ok(r.status < 500);
    assert.deepStrictEqual(newFiles(f0), [], 'yetkisiz / reddedilen yüklemeler dosya bırakmamalı: ' + newFiles(f0));
    ok('yükleme: SVG/HTML/PHP/GIF/boş/prototip MIME reddi, rastgele ad, yol gezinme, nosniff + sandbox, devasa ve fazla dosya');

    // ================================================================== 8) Oturum
    clearLimits();
    const fx = new Client(base);
    await fx.get('/giris');
    const sid1 = fx.cookies['up.sid'];
    r = await fx.post('/giris', { email: 'c2@sec.test', password: PW }, '/giris');
    assert.ok(r.status === 302 && fx.cookies['up.sid'] && fx.cookies['up.sid'] !== sid1, 'giriş sonrası oturum kimliği yenilenmeli (sabitleme)');
    const old = new Client(base); old.cookies['up.sid'] = sid1;
    assert.strictEqual((await old.get('/taleplerim')).status, 302, 'eski (giriş öncesi) oturum kimliği ile erişilememeli');
    // saldırganın dayattığı kimlik kabul edilmez
    const forged = new Client(base); forged.cookies['up.sid'] = 's%3A' + 'a'.repeat(32) + '.' + 'b'.repeat(43);
    r = await forged.post('/giris', { email: 'c2@sec.test', password: PW }, '/giris');
    assert.ok(forged.cookies['up.sid'] !== 's%3A' + 'a'.repeat(32) + '.' + 'b'.repeat(43), 'dayatılan oturum kimliği korunmamalı');
    // çıkış: eski çerez geçersiz
    const lo = (await login('c2@sec.test')).c;
    const stolen = new Client(base); stolen.cookies['up.sid'] = lo.cookies['up.sid'];
    assert.strictEqual((await stolen.get('/taleplerim')).status, 200);
    r = await lo.post('/cikis', {}, '/iletisim'); assert.strictEqual(r.status, 302);
    assert.strictEqual((await stolen.get('/taleplerim')).status, 302, 'çıkıştan sonra eski çerez geçersiz olmalı');
    assert.strictEqual(db.prepare("SELECT COUNT(*) c FROM sessions WHERE sid=?").get(decodeURIComponent(lo.cookies['up.sid']).slice(2).split('.')[0]).c, 0, 'oturum sunucuda silinmeli');
    // kurcalanmış çerez
    const tam = new Client(base); tam.cookies['up.sid'] = lo.cookies['up.sid'].slice(0, -3) + 'xxx';
    assert.strictEqual((await tam.get('/taleplerim')).status, 302);
    // parola değişince diğer oturumlar kapanır
    const A = (await login('c2@sec.test')).c, B = (await login('c2@sec.test')).c;
    assert.strictEqual((await B.get('/taleplerim')).status, 200);
    r = await A.post('/hesabim', { name: 'Musteri Iki', phone: '05331234567', old_password: PW, new_password: 'Yeni-Parola-55z' }, '/hesabim');
    assert.strictEqual(r.status, 302);
    assert.strictEqual((await B.get('/taleplerim')).status, 302, 'parola değişince diğer oturumlar kapanmalı');
    assert.strictEqual((await A.get('/taleplerim')).status, 200, 'işlemi yapan oturum açık kalır');
    // yanlış eski parola ile değişmez; ad/telefon da güncellenmez
    r = await A.post('/hesabim', { name: 'Hacklenmis Ad', phone: '05331234567', old_password: 'yanlis', new_password: 'Baska-Parola-66y' }, '/hesabim');
    assert.strictEqual(db.prepare('SELECT name FROM users WHERE id=?').get(c2).name, 'Musteri Iki', 'yanlış eski parolada hiçbir alan değişmemeli');
    clearLimits();
    const bad = await new Client(base).post('/giris', { email: 'c2@sec.test', password: PW }, '/giris'); assert.strictEqual(bad.status, 401, 'eski parola geçersiz');
    const good = await new Client(base).post('/giris', { email: 'c2@sec.test', password: 'Yeni-Parola-55z' }, '/giris'); assert.strictEqual(good.status, 302);
    db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(HASH, c2);
    ok('oturum: sabitleme, çıkış sonrası geçersizlik, kurcalanmış çerez, parola değişince diğer oturumlar');

    // ================================================================== 9) Hız sınırı ve hesap kilidi
    const fakeRes = () => ({ headers: {}, code: 200, set(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; }, render() { this.rendered = true; return this; }, json() { this.jsoned = true; return this; } });
    const lim = sec.limiter({ name: 'unit-' + Date.now(), windowMs: 60000, max: 3, key: () => 'k1' });
    const outs = [];
    for (let i = 0; i < 5; i++) { const rs = fakeRes(); let passed = false; lim({ method: 'GET', ip: 'x', accepts: () => 'html' }, rs, () => { passed = true; }); outs.push({ passed, code: rs.code, ra: rs.headers['Retry-After'] }); }
    assert.deepStrictEqual(outs.map((o) => o.passed), [true, true, true, false, false], 'limit aşılınca engellenmeli');
    assert.strictEqual(outs[3].code, 429); assert.ok(Number(outs[3].ra) > 0, 'Retry-After');
    const rj = fakeRes(); sec.limiter({ name: 'unit-j', windowMs: 60000, max: 0, key: () => 'j' })({ method: 'GET', ip: 'x', accepts: () => 'json' }, rj, () => {}); assert.ok(rj.jsoned && rj.code === 429, 'JSON istekte JSON 429');
    let pass2 = 0; const postOnly = sec.limiter({ name: 'unit-p', windowMs: 60000, max: 1, key: () => 'p', methods: ['POST'] });
    for (let i = 0; i < 4; i++) postOnly({ method: 'GET', ip: 'x', accepts: () => 'html' }, fakeRes(), () => { pass2++; }); assert.strictEqual(pass2, 4, 'methods dışı istek sayılmamalı');
    const perKey = sec.limiter({ name: 'unit-k', windowMs: 60000, max: 1, key: (rq) => rq.ip }); let ka = 0;
    for (const ip of ['a', 'b', 'c']) perKey({ method: 'GET', ip, accepts: () => 'html' }, fakeRes(), () => { ka++; }); assert.strictEqual(ka, 3, 'anahtar başına ayrı sayaç');
    assert.strictEqual(sec.hit('u-w', { windowMs: 40, max: 1 }).ok, true); assert.strictEqual(sec.hit('u-w', { windowMs: 40, max: 1 }).ok, false);
    await sleep(60); assert.strictEqual(sec.hit('u-w', { windowMs: 40, max: 1 }).ok, true, 'pencere dolunca sayaç sıfırlanmalı');
    // IP başına giriş limiti (25 / 15 dk)
    clearLimits();
    const bf = new Client(base); let lastStatus = 0;
    for (let i = 0; i < 27; i++) { r = await bf.post('/giris', { email: `brute${i}@sec.test`, password: 'x' }, '/giris'); lastStatus = r.status; if (r.status === 429) break; }
    assert.strictEqual(lastStatus, 429, 'IP başına giriş denemesi sınırlanmalı');
    // hesap kilidi: 8 hatalı parola sonrası doğru parola da reddedilir; kayıtsız e-posta aynı davranır
    clearLimits();
    const lockU = mkUser('customer', 'Kilit Test', 'kilit@sec.test'); void lockU;
    const lc = new Client(base), gc = new Client(base);
    const seqOf = async (cl, email) => { const st = []; for (let i = 0; i < 10; i++) { st.push((await cl.post('/giris', { email, password: 'yanlis-parola' }, '/giris')).status); } return st; };
    const realSeq = await seqOf(lc, 'kilit@sec.test'); clearLimits(); sec.clear('login-em:kilit@sec.test');
    const ghostSeq = await seqOf(gc, 'yok-boyle-biri@sec.test');
    assert.deepStrictEqual(realSeq.slice(0, 8), Array(8).fill(401)); assert.strictEqual(realSeq[8], 423, 'kilit 8 hatadan sonra devreye girmeli');
    assert.deepStrictEqual(ghostSeq.slice(0, 9), realSeq.slice(0, 9), 'kayıtsız e-posta, kilit yanıtıyla hesap varlığını sızdırmamalı');
    clearLimits(); sec.clear('login-em:kilit@sec.test');
    r = await new Client(base).post('/giris', { email: 'kilit@sec.test', password: PW }, '/giris'); assert.strictEqual(r.status, 423, 'kilitliyken doğru parola da reddedilir');
    db.prepare("UPDATE users SET locked_until=NULL, failed_logins=0 WHERE email='kilit@sec.test'").run(); clearLimits(); sec.clear('login-em:kilit@sec.test');
    r = await new Client(base).post('/giris', { email: 'kilit@sec.test', password: PW }, '/giris'); assert.strictEqual(r.status, 302, 'kilit açılınca giriş olur');
    // iletişim formu sınırı (5 / saat / IP)
    const cf = new Client(base); let cst = [];
    for (let i = 0; i < 7; i++) cst.push((await cf.post('/iletisim', { name: 'Ad Soyad', email: 'a@b.cc', subject: 'Genel soru', message: 'Yeterince uzun mesaj ' + i }, '/iletisim')).status);
    assert.ok(cst.includes(429), 'iletişim formu sınırlanmalı: ' + cst);
    ok('hız sınırı: limiter birim testi (429, Retry-After, anahtar, pencere), IP giriş limiti, 8 hatada hesap kilidi + kayıtsız e-posta eşitliği, iletişim formu');

    // ================================================================== 10) Kullanıcı numaralandırma
    clearLimits();
    const tUser = mkUser('customer', 'Zamanlama Test', 'zaman@sec.test', { hash: HASH12 });
    const en = new Client(base);
    const a = await en.post('/giris', { email: 'zaman@sec.test', password: 'yanlis-parola-1' }, '/giris');
    const b = await en.post('/giris', { email: 'kayitsiz@sec.test', password: 'yanlis-parola-1' }, '/giris');
    assert.strictEqual(a.status, b.status);
    const strip = (t, em) => t.replace(/value="[^"]*"/g, '').replace(em, '');
    assert.strictEqual(strip(a.text, 'zaman@sec.test'), strip(b.text, 'kayitsiz@sec.test'), 'giriş hata sayfaları aynı olmalı');
    const timeIt = async (email) => { const t = process.hrtime.bigint(); await en.post('/giris', { email, password: 'yanlis-parola-1' }, '/giris'); return Number(process.hrtime.bigint() - t) / 1e6; };
    const kt = [], ut = [];
    for (let i = 0; i < 3; i++) { kt.push(await timeIt('zaman@sec.test')); ut.push(await timeIt('kayitsiz' + i + '@sec.test')); }
    const avg = (x) => x.reduce((s, v) => s + v, 0) / x.length;
    assert.ok(avg(kt) / avg(ut) < 2.2 && avg(ut) / avg(kt) < 2.2, `giriş süresi hesap varlığını sızdırmamalı: kayıtlı ${avg(kt).toFixed(0)}ms / kayıtsız ${avg(ut).toFixed(0)}ms`);
    clearLimits();
    const f1 = new Client(base), f2 = new Client(base);
    const rk = await f1.post('/sifremi-unuttum', { email: 'c1@sec.test' }, '/sifremi-unuttum'), ru = await f2.post('/sifremi-unuttum', { email: 'yok-boyle@sec.test' }, '/sifremi-unuttum');
    assert.strictEqual(rk.status, ru.status); assert.strictEqual(rk.location, ru.location);
    assert.strictEqual((await f1.get('/sifre-sifirla')).status, (await f2.get('/sifre-sifirla')).status, 'şifre sıfırlama ekranı kayıtlı / kayıtsız için aynı durum kodunu vermeli');
    const k1 = new Client(base), k2 = new Client(base);
    const ck = await k1.post('/giris/kod', { email: 'c1@sec.test' }, '/giris/kod'), cu = await k2.post('/giris/kod', { email: 'yok-boyle@sec.test' }, '/giris/kod');
    assert.strictEqual(ck.status, cu.status); assert.strictEqual(ck.location, cu.location);
    r = await guest.get('/usta/999999'); const r2 = await guest.get('/usta/' + victim);
    assert.strictEqual(r.status, r2.status, 'olmayan / askıdaki / müşteri id aynı 404');
    void tUser;
    ok('numaralandırma: giriş / şifre sıfırlama / kodla giriş yanıtları ve giriş süresi hesap varlığını sızdırmıyor (kayıt formundaki "e-posta kayıtlı" mesajı bilinçli)');

    // ================================================================== 11) OTP kaba kuvvet
    clearLimits(); db.prepare('DELETE FROM otp_codes').run();
    const oc = new Client(base);
    await oc.post('/giris/kod', { email: 'c1@sec.test' }, '/giris/kod');
    let code = devCode((await oc.get('/dogrula')).text); assert.ok(code, 'kod');
    const wrong = String((Number(code) + 1) % 1000000).padStart(6, '0');
    for (let i = 0; i < otp.MAX_ATTEMPTS; i++) { r = await oc.post('/dogrula', { code: wrong }, '/dogrula'); assert.strictEqual(r.status, 400); }
    r = await oc.post('/dogrula', { code }, '/dogrula');
    assert.strictEqual(r.status, 400, `${otp.MAX_ATTEMPTS} yanlış denemeden sonra doğru kod da geçersiz olmalı`);
    assert.strictEqual((await oc.get('/taleplerim')).status, 302, 'kilitli kodla giriş yapılamaz');
    // doğru kod bir kez geçer, tekrar kullanılamaz
    const u1 = db.prepare("SELECT * FROM users WHERE email='c1@sec.test'").get();
    db.prepare("UPDATE otp_codes SET created_at=datetime('now','localtime','-5 minutes')").run();
    const iss = await otp.issue(u1, 'login', '9.9.9.9'); assert.ok(iss.ok && iss.devCode);
    assert.strictEqual(otp.verify(u1.id, 'login', iss.devCode).ok, true);
    assert.strictEqual(otp.verify(u1.id, 'login', iss.devCode).ok, false, 'kod tek kullanımlık');
    db.prepare("UPDATE otp_codes SET created_at=datetime('now','localtime','-5 minutes')").run();
    const iss2 = await otp.issue(u1, 'login', '9.9.9.9');
    const early = await otp.issue(u1, 'login', '9.9.9.9'); assert.ok(!early.ok && early.wait > 0, 'kod isteme bekleme süresi');
    assert.strictEqual(otp.verify(u1.id, 'reset', iss2.devCode).ok, false, 'kod başka amaç için kullanılamaz');
    db.prepare("UPDATE otp_codes SET expires_at=datetime('now','localtime','-1 minutes') WHERE used_at IS NULL").run();
    assert.strictEqual(otp.verify(u1.id, 'login', iss2.devCode).ok, false, 'süresi dolan kod geçersiz');
    assert.ok(!db.prepare('SELECT code_hash FROM otp_codes WHERE user_id=? ORDER BY id DESC').get(u1.id).code_hash.includes(iss2.devCode), 'kod düz metin saklanmaz');
    ok('OTP: 5 yanlıştan sonra kod yanar, tek kullanım, amaç ayrımı, süre sonu, bekleme süresi');

    // ================================================================== 12) Mass assignment
    clearLimits();
    const ma = new Client(base);
    r = await ma.post('/kayit', { name: 'Mass Assign', email: 'mass@sec.test', phone: '05331119999', password: 'Guclu-Parola-77q', kvkk: '1', role: 'admin', is_active: '1', email_verified: '1', approved: '1', balance: '99999', twofa: '0' }, '/kayit');
    const mu = db.prepare("SELECT * FROM users WHERE email='mass@sec.test'").get();
    assert.ok(mu && mu.role === 'customer' && mu.email_verified === 0, 'kayıtta role/email_verified gövdeden alınmamalı: ' + JSON.stringify(mu));
    assert.ok(!db.prepare('SELECT 1 FROM providers WHERE user_id=?').get(mu.id), 'müşteri kaydı usta kaydı açmamalı');
    r = await ma.post('/hizmet-ver', { name: 'Usta Mass', business_name: 'Mass Firma', email: 'massp@sec.test', phone: '05331118888', password: 'Guclu-Parola-77q', city_id: city1, cats: [cat1], kvkk: '1',
      role: 'admin', approved: '1', balance: '99999', is_active: '1', email_verified: '1', rating_avg: '5', jobs_done: '500' }, '/hizmet-ver');
    const mp1 = db.prepare("SELECT u.role, u.email_verified, p.approved, p.balance, p.rating_avg, p.jobs_done FROM users u JOIN providers p ON p.user_id=u.id WHERE u.email='massp@sec.test'").get();
    assert.ok(mp1, 'usta kaydı oluşmalı'); assert.strictEqual(mp1.role, 'provider'); assert.strictEqual(mp1.approved, Number(db.prepare("SELECT value FROM settings WHERE key='auto_approve_providers'").get() ? db.prepare("SELECT value FROM settings WHERE key='auto_approve_providers'").get().value : 0));
    assert.ok(mp1.balance <= 1000 && mp1.balance === Number((db.prepare("SELECT value FROM settings WHERE key='signup_bonus'").get() || { value: 0 }).value), 'bakiye gövdeden alınmamalı: ' + mp1.balance);
    assert.strictEqual(mp1.rating_avg, 0); assert.strictEqual(mp1.jobs_done, 0); assert.strictEqual(mp1.email_verified, 0);
    const uBefore = db.prepare('SELECT role,email,is_active,email_verified,twofa FROM users WHERE id=?').get(c1);
    await cust1.post('/hesabim', { name: 'Yeni Adim Soyad', phone: '05331234567', role: 'admin', email: 'hack@evil.test', is_active: '0', email_verified: '0', twofa: '1', balance: '5', password_hash: 'x' }, '/hesabim');
    assert.deepStrictEqual(db.prepare('SELECT role,email,is_active,email_verified,twofa FROM users WHERE id=?').get(c1), uBefore, 'profil güncellemede yetki alanları değişmemeli');
    const pBefore = db.prepare('SELECT approved,balance,rating_avg,rating_count,jobs_done,free_used FROM providers WHERE user_id=?').get(p1);
    await pro1.post('/pro/profil', { business_name: 'Yeni Firma Adi', city_id: city1, cats: [cat1], approved: '0', balance: '123456', rating_avg: '1', rating_count: '77', jobs_done: '999', free_used: '0', user_id: p2 }, '/iletisim');
    assert.deepStrictEqual(db.prepare('SELECT approved,balance,rating_avg,rating_count,jobs_done,free_used FROM providers WHERE user_id=?').get(p1), pBefore, 'usta profilinde bakiye/onay/puan değişmemeli');
    assert.strictEqual(db.prepare('SELECT business_name FROM providers WHERE user_id=?').get(p2).business_name, 'Usta Iki Firma', 'user_id gövdeden alınmamalı');
    const lBefore = db.prepare('SELECT status,expires_at,featured_until,showcase_until,views,phone_clicks,provider_id FROM listings WHERE id=?').get(L1);
    await pro1.postQ(`/pro/ilan/${L1}/duzenle`, mp([], { title: 'Degisen baslik uzun metin', description: 'Degisen aciklama yeterince uzun bir metindir', category_id: cat1, city_id: city1, price_type: 'fixed', price: '200',
      status: 'active', expires_at: '2099-01-01', featured_until: '2099-01-01', showcase_until: '2099-01-01', views: '99999', phone_clicks: '99999', provider_id: String(p2) }), '/pro/portfoy');
    const lAfter = db.prepare('SELECT status,expires_at,featured_until,showcase_until,views,phone_clicks,provider_id FROM listings WHERE id=?').get(L1);
    assert.deepStrictEqual({ ...lAfter, status: undefined }, { ...lBefore, status: undefined }, 'ilan düzenlemede süre / reklam / sayaç / sahip alanları değişmemeli');
    assert.ok(['active', 'pending'].includes(lAfter.status));
    db.prepare("UPDATE listings SET title='Ilan baslik', status='active' WHERE id=?").run(L1);
    // moderasyon: durdurulmuş ilanın metni değişince tekrar onaya düşer (denetimsiz yayına dönemez)
    db.prepare("UPDATE listings SET status='paused' WHERE id=?").run(L1);
    await pro1.postQ(`/pro/ilan/${L1}/duzenle`, mp([], { title: 'Moderasyonu atlayan baslik', description: 'Moderasyonu atlayan aciklama yeterince uzun metin', category_id: cat1, city_id: city1, price_type: 'fixed', price: '200' }), '/pro/portfoy');
    assert.strictEqual(db.prepare('SELECT status FROM listings WHERE id=?').get(L1).status, 'pending', 'durdurulmuş ilanın değişen metni yeniden onaya düşmeli');
    db.prepare("UPDATE listings SET status='active', title='Ilan baslik' WHERE id=?").run(L1);
    const cr = db.prepare('SELECT COUNT(*) c FROM requests').get().c;
    await cust1.post('/talep/yeni', { category_id: cat1, city_id: city1, details: 'Yeterince uzun talep ayrintisi burada yazili', status: 'completed', max_quotes: '99', customer_id: String(c2), id: '1' }, '/talep/yeni');
    const nr = db.prepare('SELECT * FROM requests ORDER BY id DESC LIMIT 1').get();
    assert.ok(db.prepare('SELECT COUNT(*) c FROM requests').get().c === cr + 1 && nr.customer_id === c1 && nr.status === 'open' && nr.max_quotes <= 10, 'talepte status/max_quotes/customer_id gövdeden alınmamalı: ' + JSON.stringify(nr));
    ok('mass assignment: kayıt, usta kaydı, hesap, usta profili, ilan düzenleme, talep (rol/onay/bakiye/süre/sahip alanları yok sayılır)');

    // ================================================================== 13) Sayılar, yol parametreleri, bozuk gövde
    const bal0 = db.prepare('SELECT COUNT(*) c FROM orders WHERE provider_id=?').get(p1).c;
    for (const amount of ['-500', '0', 'NaN', 'Infinity', '1e999', '250abc', '249.99', '', '1e3', ' 250', '0x1F4', '999999999999999999999', '[]', '250.0000001']) {
      r = await pro1.post('/pro/bakiye/yukle', { amount, sozlesme: '1' }, '/pro/bakiye'); assert.ok(r.status < 500, 'bakiye ' + amount);
    }
    const valid = db.prepare('SELECT COUNT(*) c FROM orders WHERE provider_id=?').get(p1).c - bal0;
    assert.ok(valid <= 3, 'yalnızca tanımlı paket tutarları sipariş açabilir (250 / 1e3=1000 / " 250"): ' + valid);
    assert.ok(!db.prepare("SELECT 1 FROM orders WHERE provider_id=? AND amount NOT IN (250,500,1000,2500,5000) AND package_type='topup'").get(p1), 'tanımsız tutarlı sipariş açılmamalı');
    for (const price of ['-5', '0', 'NaN', 'Infinity', '1e999', '9'.repeat(40), '1e12', 'abc', '']) {
      r = await pro1.post('/pro/talep/' + R2 + '/teklif', { price, message: 'Yeterince uzun bir teklif aciklamasi' }, '/pro/talep/' + R2); assert.ok(r.status < 500, 'teklif fiyat ' + price);
    }
    assert.ok(!db.prepare('SELECT 1 FROM quotes WHERE request_id=? AND provider_id=?').get(R2, p1), 'geçersiz fiyatlarla teklif oluşmamalı');
    const lc0 = db.prepare('SELECT COUNT(*) c FROM listings').get().c;
    for (const price of ['-5', '1e999', '9'.repeat(30), 'NaN']) {
      await pro1.postQ('/pro/ilan/yeni', mp([], { title: 'Gecerli baslik uzunlugu', description: 'Gecerli aciklama en az otuz karakter uzunlukta', category_id: cat1, city_id: city1, price_type: 'fixed', price }), '/pro/portfoy');
    }
    assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM listings').get().c, lc0, 'geçersiz fiyatlı ilan oluşmamalı');
    assert.ok(!db.prepare('SELECT 1 FROM listings WHERE price IS NOT NULL AND (price > 1e9 OR price < 0)').get(), 'aşırı / negatif ilan fiyatı saklanmamalı');
    for (const rating of ['0', '6', '-1', 'NaN', '1e999', '4.5', '5.0000001', 'abc', '']) {
      await cust1.post('/mesajlar/' + T1 + '/yorum', { rating, comment: 'deneme yorum metni' }, '/destek');
      await cust1.post('/usta/' + p1 + '/yorum', { rating, comment: 'yeterince uzun deneme yorum metni' }, '/destek');
    }
    assert.ok(!db.prepare('SELECT 1 FROM reviews WHERE rating NOT IN (1,2,3,4,5) OR typeof(rating)!=\'integer\'').get(), 'yalnızca tam sayı puan saklanmalı');
    const bal1 = db.prepare('SELECT balance FROM providers WHERE user_id=?').get(p2).balance;
    for (const amount of ['Infinity', '1e999', '-1e999', 'NaN', '1e300']) await admin.post('/admin/kullanicilar/' + p2 + '/bakiye', { amount }, '/admin');
    assert.strictEqual(db.prepare('SELECT balance FROM providers WHERE user_id=?').get(p2).balance, bal1, 'yönetici bakiyesi sonsuz / dev sayı kabul etmemeli');
    for (const sayfa of ['-1', '0', 'abc', '1e999', '99999999999999999999', '1.5', '[]', 'NaN']) {
      for (const p of ['/ara?sayfa=', '/ustalar?sayfa=', '/hizmetler?sayfa=']) { r = await guest.get(p + e(sayfa)); noErr(r, p + sayfa); }
    }
    const long = 'ü'.repeat(5000), huge = '9'.repeat(400);
    for (const p of ['/usta/' + long, '/ilan/' + long, '/ilan/' + huge, '/usta/' + huge, '/talep/' + huge, '/mesajlar/' + huge, '/pro/teklif/' + huge, '/pro/talep/' + huge, '/odeme/sonuc/' + long, '/' + long, '/' + long + '/' + long, '/usta/-1', '/usta/NaN', '/ilan/1e999',
      '/usta/%00', '/ilan/%00', '/%00', '/usta/%F0%9F%98%80', '/ilan/%E2%80%AE1', '/ara?q=' + long, '/ustalar?q=' + long, '/api/oneri?q=' + long, '/admin/kullanicilar/' + huge, '/ilan/' + L1 + '/' + long]) {
      for (const cl of [guest, cust1, pro1, admin]) { r = await cl.get(p.length > 4000 ? p.slice(0, 6000) : p); assert.ok(r.status < 500, `${p.slice(0, 40)}… → ${r.status}`); }
    }
    for (const p of ['/usta/%E0%A4%A', '/ilan/%', '/%E0%A4%A/x', '/usta/%C0%AF']) { r = await guest.get(p); assert.ok(r.status >= 400 && r.status < 500, p + ' → ' + r.status); assert.ok(!/at .*\(.*:\d+:\d+\)|URIError|node_modules/.test(r.text), p + ' ayrıntı sızdırmamalı'); }
    r = await guest.get('/ara?q=%E0%A4%A'); noErr(r, 'bozuk sorgu kodlaması');
    // bozuk / büyük / uygunsuz gövdeler: 5xx yok, ayrıntı yok
    const tk = await cust1.token('/destek');
    for (const [ct, body] of [['application/json', '{"a":'], ['application/json', '{"_csrf":"' + tk + '"}'], ['text/plain', 'x=1'], ['multipart/form-data; boundary=x', 'bozuk'], ['application/x-www-form-urlencoded', '%E0%A4%A=%'], ['application/x-www-form-urlencoded', 'a'.repeat(300000)],
      ['application/x-www-form-urlencoded', Array.from({ length: 500 }, (_, i) => 'k' + i + '=1').join('&')]]) {
      for (const p of ['/destek', '/giris', '/hesabim', '/talep/yeni', '/pro/profil', '/kayit']) {
        r = await cust1.req('POST', p + '?_csrf=' + tk, body, { 'content-type': ct });
        assert.ok(r.status < 500, `${ct.slice(0, 20)} ${p} → ${r.status}`); assert.ok(!/at .*\(.*:\d+:\d+\)|TypeError|Cannot read/.test(r.text), `ayrıntı sızmamalı (${ct} ${p} ${r.status}): ` + r.text.replace(/\s+/g, ' ').slice(-400));
      }
    }
    r = await guest.req('POST', '/giris', 'a'.repeat(300000), { 'content-type': 'application/x-www-form-urlencoded' }); assert.strictEqual(r.status, 413, 'büyük gövde 413');
    assert.strictEqual(JSON.parse((await guest.get('/healthz')).text).ok, true, 'sunucu ayakta');
    ok('sayılar (bakiye, fiyat, puan, sayfa), uzun / unicode / null yol parametreleri, bozuk URL kodlaması ve gövdeler 5xx vermedi');

    // ================================================================== 14) Canlı (production) mod: HSTS, Secure çerez, hata sızıntısı
    const childCode = `
const app = require(${JSON.stringify(path.join(root, 'src', 'app'))});
const { db } = require(${JSON.stringify(path.join(root, 'src', 'db'))});
(async () => {
  const server = app.listen(0);
  const base = 'http://127.0.0.1:' + server.address().port;
  const H = { 'x-forwarded-proto': 'https' };
  const out = {};
  let r = await fetch(base + '/giris', { headers: H });
  out.hsts = r.headers.get('strict-transport-security'); out.powered = r.headers.get('x-powered-by'); out.csp = r.headers.get('content-security-policy');
  out.cookie = (r.headers.getSetCookie() || []).join('|');
  r = await fetch(base + '/usta/%E0%A4%A', { headers: H }); out.badUri = [r.status, await r.text()];
  r = await fetch(base + '/odeme/demo/ABC', { headers: H, redirect: 'manual' }); out.demo = r.status;
  r = await fetch(base + '/giris/kod', { headers: H, redirect: 'manual' }); out.kod = [r.status, r.headers.get('location')];
  db.exec('ALTER TABLE categories RENAME TO categories_x');
  r = await fetch(base + '/hizmetler', { headers: H }); out.err = [r.status, await r.text()];
  console.log('RESULT=' + JSON.stringify(out));
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(2); });`;
    const prodEnv = { ...process.env, NODE_ENV: 'production', DB_PATH: path.join(tmp, 'prod.db'), UPLOAD_DIR: path.join(tmp, 'pup'), SESSION_SECRET: crypto.randomBytes(32).toString('hex'), TRUST_PROXY: '1', BASE_URL: 'https://ornek.test', OTP_DEV: '' };
    delete prodEnv.SMTP_HOST; delete prodEnv.OTP_DEV;
    const pr = spawnSync(process.execPath, ['-e', childCode], { env: prodEnv, encoding: 'utf8', cwd: root, timeout: 90000 });
    const m = /RESULT=(.*)/.exec(pr.stdout || ''); assert.ok(m, 'canlı mod alt süreci çalışmalı: ' + pr.stderr + pr.stdout);
    const o = JSON.parse(m[1]);
    assert.ok(/max-age=\d{7,}/.test(o.hsts || ''), 'canlıda HSTS: ' + o.hsts);
    assert.strictEqual(o.powered, null);
    assert.ok(/up\.sid=/.test(o.cookie) && /Secure/i.test(o.cookie) && /HttpOnly/i.test(o.cookie) && /SameSite=Lax/i.test(o.cookie), 'canlıda çerez Secure + HttpOnly + SameSite: ' + o.cookie);
    assert.ok(/default-src 'self'/.test(o.csp));
    assert.ok(o.badUri[0] >= 400 && o.badUri[0] < 500, 'bozuk URL 4xx: ' + o.badUri[0]);
    assert.ok(!/at .*:\d+:\d+|URIError|node_modules/.test(o.badUri[1]));
    assert.strictEqual(o.err[0], 500);
    assert.ok(!/no such table|categories_x|SqliteError|at .*:\d+:\d+|node_modules/.test(o.err[1]), 'canlıda hata sayfası ayrıntı / stack sızdırmamalı');
    assert.ok(/Beklenmeyen bir hata/.test(o.err[1]), 'genel hata mesajı');
    assert.ok([302, 404].includes(o.demo));
    assert.ok(o.kod[0] === 302 && o.kod[1] === '/giris', 'canlıda kod kanalı yoksa kodla giriş kapalı (ekranda kod gösterilmez)');
    ok('canlı mod: HSTS, Secure çerez, genel hata sayfası (stack / SQL sızmaz), geliştirme OTP kanalı kapalı');

    console.log('\nTüm güvenlik testleri geçti.');
  } catch (e) {
    console.error('\nTEST BAŞARISIZ:', e);
    process.exitCode = 1;
  } finally {
    server.close();
    process.exit(process.exitCode || 0);
  }
})();
