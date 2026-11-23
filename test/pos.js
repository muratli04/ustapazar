// Banka sanal POS (3D Secure, Nestpay tarzı) - ADVERSARYAL test: imza, tutar, idempotency, sahte callback
const path = require('path');
const os = require('os');
const fs = require('fs');
const crypto = require('crypto');
const assert = require('assert');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ustada-pos-test-'));
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.UPLOAD_DIR = path.join(tmp, 'uploads');
process.env.NODE_ENV = 'test';
process.env.OTP_DEV = '0';
const KEY = 'test-store-key-GİZLİ|\\x';
process.env.POS_URL = 'https://pos.test/gate';
process.env.POS_CLIENT_ID = '700655000200';
process.env.POS_STORE_KEY = KEY;

const app = require('../src/app');
const { db, setSetting } = require('../src/db');
const pos = require('../src/payments/pos');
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
    return { status: res.status, location: res.headers.get('location'), text: await res.text(), headers: res.headers };
  }
  get(url) { return this.req('GET', url); }
  async token() {
    for (const from of ['/giris', '/']) { const r = await this.get(from); const m = r.text.match(/name="_csrf" value="([a-f0-9]+)"/); if (m) return m[1]; }
    return null;
  }
  async post(url, form = {}) { return this.req('POST', url, { _csrf: await this.token(), ...form }); }
}

// Bağımsız (test içi) Nestpay hash v3 uygulaması: ordinal sıralama, "\" ve "|" kaçışı
function refHash(params, key) {
  const keys = Object.keys(params).filter((k) => !['hash', 'encoding'].includes(k.toLowerCase()))
    .sort((a, b) => { const x = a.toLowerCase(), y = b.toLowerCase(); return x < y ? -1 : x > y ? 1 : 0; });
  const esc = (v) => String(v).replace(/\\/g, '\\\\').replace(/\|/g, '\\|');
  return crypto.createHash('sha512').update(keys.map((k) => esc(params[k])).join('|') + '|' + esc(key), 'utf8').digest('base64');
}

(async () => {
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const ok = (m) => console.log('  ✓', m);
  try {
    setSetting('payment_gateway', 'pos');
    assert.strictEqual(pay.activeGatewayName(), 'pos'); assert.ok(pos.isConfigured());
    const bank = new Client(base); // bankanın sunucusu: oturumsuz
    const pro = new Client(base), other = new Client(base);
    await pro.post('/giris', { email: 'usta@ustapazar.local', password: 'demo123' });
    await other.post('/giris', { email: 'temizlik@ustapazar.local', password: 'demo123' });
    const proId = db.prepare("SELECT id FROM users WHERE email='usta@ustapazar.local'").get().id;
    const balance = () => db.prepare('SELECT balance FROM providers WHERE user_id=?').get(proId).balance;
    const orderOf = (c) => db.prepare('SELECT * FROM orders WHERE code=?').get(c);
    const topupTx = () => db.prepare("SELECT COUNT(*) c FROM transactions WHERE provider_id=? AND type='topup'").get(proId).c;

    async function newOrder(amount = 1000) {
      const r = await pro.post('/pro/bakiye/yukle', { amount: String(amount), sozlesme: '1' });
      assert.ok(r.location && r.location.startsWith('/odeme/pos/'), 'POS yönlendirmesi beklenir: ' + r.location);
      return r.location.split('/').pop();
    }
    // Bankanın döndüreceği imzalı callback
    function cb(code, over = {}, { sign = true, key = KEY } = {}) {
      const o = orderOf(code);
      const p = {
        clientid: process.env.POS_CLIENT_ID, oid: code, amount: Number(o.amount).toFixed(2), currency: '949',
        Response: 'Approved', ProcReturnCode: '00', mdStatus: '1', TransId: 'TR' + crypto.randomBytes(4).toString('hex'),
        AuthCode: 'A1', rnd: 'abc123', hashAlgorithm: 'ver3', ...over,
      };
      for (const k of Object.keys(p)) if (p[k] === undefined) delete p[k];
      if (sign) p.HASH = refHash(p, key);
      return p;
    }
    const send = (p) => bank.req('POST', '/odeme/pos/sonuc', p);
    const untouched = (code, b0, t0) => {
      const o = orderOf(code);
      assert.strictEqual(o.status, 'pending', 'sipariş dokunulmamış kalmalı: ' + o.status); assert.strictEqual(balance(), b0); assert.strictEqual(topupTx(), t0);
    };

    // ---- hash uyumu: üretim kodu bağımsız referansla aynı olmalı ----
    const sample = { Zeta: 'a|b', alpha: 'c\\d', Beta: '', oid: 'X1', hash: 'ignored', ENCODING: 'utf-8' };
    assert.strictEqual(pos.computeHash(sample, KEY), refHash(sample, KEY));
    assert.notStrictEqual(pos.computeHash(sample, KEY), pos.computeHash({ ...sample, alpha: 'c' }, KEY));
    ok('computeHash bağımsız Nestpay v3 referansıyla uyumlu (sıralama, | ve \\ kaçışı)');

    // ---- GET /odeme/pos/:code ----
    const code = await newOrder(1000);
    const o0 = orderOf(code); assert.strictEqual(o0.status, 'pending'); assert.strictEqual(o0.gateway, 'pos'); assert.strictEqual(o0.amount, 1000);
    let r = await pro.get('/odeme/pos/' + code);
    assert.strictEqual(r.status, 200);
    assert.ok(/no-store/.test(r.headers.get('cache-control') || ''));
    assert.ok(r.text.includes('action="https://pos.test/gate"'), 'form bankaya post etmeli');
    assert.ok(/name="hash" value="[A-Za-z0-9+\/=]{80,}"/.test(r.text), 'imza alanı');
    assert.ok(r.text.includes('name="amount" value="1000.00"') && r.text.includes('name="oid" value="' + code + '"'));
    assert.ok(!/name="(card|cardnumber|pan|cv2|cvv|cvc|expiry|Ecom_Payment_Card)[^"]*"/i.test(r.text), 'kart alanı olmamalı');
    assert.ok(!/type="(text|tel|number|password)"/i.test(r.text), 'girdi alanı olmamalı');
    assert.ok(!r.text.includes(KEY) && !r.text.includes(encodeURIComponent(KEY)), 'store key sayfada sızdı');
    // sayfadaki hash bağımsız hesapla aynı olmalı
    const fields = {}; const formHtml = (r.text.match(/<form[^>]*id="posform"[\s\S]*?<\/form>/) || [""])[0];
    assert.ok(formHtml && !formHtml.includes("_csrf"), "banka formuna CSRF/oturum belirteci gitmemeli");
    for (const m of formHtml.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)"/g)) fields[m[1]] = m[2].replace(/&#34;|&quot;/g, '"').replace(/&amp;/g, '&');
    assert.strictEqual(fields.hash, refHash(fields, KEY), 'form imzası geçerli değil');
    assert.strictEqual(fields.clientid, process.env.POS_CLIENT_ID);
    r = await other.get('/odeme/pos/' + code); assert.strictEqual(r.status, 404, 'başkasının siparişi 404');
    r = await bank.get('/odeme/pos/' + code); assert.notStrictEqual(r.status, 200); assert.ok(!r.text.includes('name="hash"'));
    r = await pro.get('/odeme/pos/UPYOKTUR'); assert.strictEqual(r.status, 404);
    ok('bank formu: kart alanı yok, imzalı (hash), başkası 404, misafir erişemez');

    // ---- yanlış imza: sipariş DOKUNULMAZ ----
    const b0 = balance(), t0 = topupTx();
    for (const [name, p] of [
      ['yanlış anahtar', cb(code, {}, { key: 'baska-anahtar' })],
      ['imzasız', cb(code, {}, { sign: false })],
      ['boş imza', { ...cb(code, {}, { sign: false }), HASH: '' }],
      ['bozuk imza', { ...cb(code), HASH: 'AAAA' }],
      ['imza sonrası tutar değişti', { ...cb(code), amount: '1.00' }],
      ['imza sonrası Response değişti', { ...cb(code, { Response: 'Declined' }), Response: 'Approved' }],
      ['imza sonrası oid değişti', { ...cb(code), oid: code + 'X' }],
      ['küçük harf hash alanı', (() => { const p = cb(code, {}, { key: 'x' }); p.hash = p.HASH; delete p.HASH; return p; })()],
      ['hash dizisi (çift parametre)', { ...cb(code, {}, { sign: false }), HASH: ['x', cb(code).HASH] }],
    ]) {
      r = await send(p);
      assert.strictEqual(r.status, 400, name + ' -> ' + r.status);
      untouched(code, b0, t0);
    }
    r = await send({}); assert.strictEqual(r.status, 400);
    r = await send({ oid: code, Response: 'Approved', amount: '1000.00' }); assert.strictEqual(r.status, 400); untouched(code, b0, t0);
    ok('yanlış/eksik/bozuk imza: 400, sipariş pending, bakiye ve işlem defteri değişmedi');

    // ---- HASHPARAMS yolu ----
    {
      const p = cb(code, { HASHPARAMS: 'clientid:oid:Response:mdStatus:', HASHPARAMSVAL: '' }, { sign: false });
      const vals = ['clientid', 'oid', 'Response', 'mdStatus'].map((n) => p[n]).join('');
      p.HASHPARAMSVAL = vals;
      const good = { ...p, HASH: crypto.createHash('sha512').update(vals + KEY, 'utf8').digest('base64') };
      // listedeki alanı kurcala -> red
      for (const t of [{ ...good, oid: code + '1' }, { ...good, Response: 'Declined' }, { ...good, mdStatus: '0' }]) { r = await send(t); assert.strictEqual(r.status, 400); untouched(code, b0, t0); }
      // HASHPARAMS ile anahtarsız imza -> red
      r = await send({ ...good, HASH: crypto.createHash('sha512').update(vals, 'utf8').digest('base64') }); assert.strictEqual(r.status, 400); untouched(code, b0, t0);
      // boş HASHPARAMS ile "sadece anahtar" imzası -> red (anahtarı bilmeden hesaplanamaz)
      r = await send({ ...p, HASHPARAMS: '', HASHPARAMSVAL: '', HASH: crypto.createHash('sha512').update('wrong', 'utf8').digest('base64') }); assert.strictEqual(r.status, 400); untouched(code, b0, t0);
    }
    ok('HASHPARAMS yolu: listedeki alan değişirse / anahtarsız imzada red');

    // ---- başarısız ödeme türleri (geçerli imzalı) başka siparişlerde ----
    const failCases = [
      ['Declined', { Response: 'Declined', ErrMsg: 'Yetersiz bakiye' }],
      ['ProcReturnCode 51', { ProcReturnCode: '51' }],
      ['Error', { Response: 'Error' }],
      ['mdStatus 0', { mdStatus: '0' }], ['mdStatus 5', { mdStatus: '5' }], ['mdStatus 7', { mdStatus: '7' }], ['mdStatus 8', { mdStatus: '8' }],
      ['tutar uyuşmaz (düşük)', { amount: '1.00' }], ['tutar uyuşmaz (fazla)', { amount: '9999.00' }], ['tutar sayı değil', { amount: 'abc' }],
      ['tutar boş', { amount: '' }], ['tutar negatif', { amount: '-1000.00' }], ['TR biçimli tutar', { amount: '1.000,00' }],
    ];
    for (const [name, over] of failCases) {
      const c = await newOrder(500);
      const b = balance(), t = topupTx();
      r = await send(cb(c, over));
      assert.ok(r.status === 302 && r.location === '/odeme/sonuc/' + c, name + ' ' + r.status);
      const o = orderOf(c); assert.strictEqual(o.status, 'failed', name + ': ' + o.status);
      assert.strictEqual(balance(), b, name + ' bakiye değişti'); assert.strictEqual(topupTx(), t);
      // aynı siparişte sonradan bankanın imzalı ONAYI gelirse (3D tekrar deneme) para alınmıştır: uygulanır, bir kez
      await send(cb(c)); await send(cb(c)); assert.strictEqual(orderOf(c).status, 'paid', name + ': sonraki onay'); assert.strictEqual(balance(), b + 525);
    }
    ok(`${failCases.length} başarısızlık senaryosu (Declined, kod, mdStatus, tutar) -> failed, bakiye değişmez; sonradan imzalı onay gelirse bir kez uygulanır`);

    // ---- sahte "başka sipariş" oid'leri ----
    {
      const cheap = await newOrder(250), exp = await newOrder(5000);
      const b = balance();
      // pahalı siparişin oid'si, ucuz siparişin tutarıyla (imzalı) -> tutar uyuşmaz
      r = await send(cb(exp, { amount: '250.00' })); assert.strictEqual(orderOf(exp).status, 'failed'); assert.strictEqual(balance(), b);
      // olmayan sipariş
      r = await send(cb(cheap, { oid: 'UPNOTEXIST' })); assert.strictEqual(r.status, 400); assert.strictEqual(orderOf(cheap).status, 'pending');
      // başka ağ geçidinin siparişi (demo) POS callback ile ödenemez
      const demoId = db.prepare("INSERT INTO orders(code,provider_id,package_name,package_type,days,amount,gateway) VALUES('UPDEMO1',?,'t','topup',0,250,'demo')").run(proId).lastInsertRowid;
      r = await send({ ...cb(cheap), oid: 'UPDEMO1', HASH: undefined }); // imzasız
      const sp = cb(cheap, { oid: 'UPDEMO1', amount: '250.00' }); r = await send(sp);
      assert.strictEqual(r.status, 400); assert.strictEqual(db.prepare('SELECT status FROM orders WHERE id=?').get(demoId).status, 'pending'); assert.strictEqual(balance(), b);
      // oid ucuz siparişte, başka sipariş etiketli alan (OrderId) ile karışıklık: oid önceliklidir
      r = await send(cb(cheap, { OrderId: exp })); assert.strictEqual(orderOf(cheap).status, 'paid'); assert.strictEqual(orderOf(exp).status, 'failed');
      assert.strictEqual(balance(), b + 250);
    }
    ok('başka siparişin oid\'si/tutarı, olmayan sipariş, demo siparişi: yanlış sipariş ödenmez');

    // ---- geçerli ödeme + idempotency ----
    const good = cb(code);
    const bb = balance(), tb = topupTx();
    r = await send(good);
    assert.strictEqual(r.status, 302); assert.strictEqual(r.location, '/odeme/sonuc/' + code);
    let o = orderOf(code); assert.strictEqual(o.status, 'paid'); assert.ok(/^POS-/.test(o.gateway_ref));
    assert.strictEqual(balance(), bb + 1100, '1000 TL + 100 TL bonus');
    assert.strictEqual(topupTx(), tb + 1);
    // aynı callback iki kez, farklı TransId ile yeniden imzalı, mdStatus/Declined replay
    await send(good); await send(good);
    await send(cb(code)); await send(cb(code, { Response: 'Declined' })); await send(cb(code, { amount: '1.00' }));
    assert.strictEqual(balance(), bb + 1100, 'çift kredi'); assert.strictEqual(topupTx(), tb + 1); assert.strictEqual(orderOf(code).status, 'paid');
    assert.strictEqual(orderOf(code).gateway_ref, o.gateway_ref);
    // fulfillOrder doğrudan iki kez
    pay.fulfillOrder(o.id, 'x'); pay.fulfillOrder(o.id, 'y'); assert.strictEqual(balance(), bb + 1100);
    r = await pro.get('/odeme/sonuc/' + code); assert.strictEqual(r.status, 200); assert.ok(r.text.includes('1.100'));
    ok('geçerli callback: paid + bakiye(+bonus) bir kez; tekrar/replay çift kredi vermez');

    // ---- eşzamanlı çift callback ----
    {
      const c = await newOrder(500); const b = balance();
      const same = cb(c);
      const rs = await Promise.all([send(same), send(same), send(cb(c))]);
      assert.ok(rs.every((x) => x.status === 302)); assert.strictEqual(balance(), b + 525, 'eşzamanlı callback çift kredi'); assert.strictEqual(orderOf(c).status, 'paid');
    }
    ok('eşzamanlı 3 callback: tek kredi');

    // ---- mdStatus yok / 2-4 kabul, onaylı ----
    {
      for (const md of [undefined, '2', '3', '4']) {
        const c = await newOrder(250); const b = balance();
        await send(cb(c, { mdStatus: md })); assert.strictEqual(orderOf(c).status, 'paid', 'mdStatus ' + md); assert.strictEqual(balance(), b + 250);
      }
    }
    ok('mdStatus 1-4 ya da yok: onaylı ödeme kabul');

    // ---- paket (ilan) siparişi: callback ile uygulanır, tekrar uzatmaz ----
    {
      const listing = db.prepare('SELECT * FROM listings WHERE provider_id=? ORDER BY id LIMIT 1').get(proId);
      const pkg = db.prepare("SELECT * FROM packages WHERE type='featured' AND is_active=1 ORDER BY id LIMIT 1").get();
      const rr = await pro.post('/pro/satin-al', { listing_id: String(listing.id), package_id: String(pkg.id), sozlesme: '1' });
      assert.ok(rr.location.startsWith('/odeme/pos/'), rr.location);
      const c = rr.location.split('/').pop();
      const f0 = db.prepare('SELECT featured_until FROM listings WHERE id=?').get(listing.id).featured_until;
      await send(cb(c, { amount: undefined, ...{ amount: Number(orderOf(c).amount).toFixed(2) } }, { key: 'yanlis' }));
      assert.strictEqual(db.prepare('SELECT featured_until FROM listings WHERE id=?').get(listing.id).featured_until, f0, 'yanlış imza ilanı değiştirdi'); assert.strictEqual(orderOf(c).status, 'pending');
      await send(cb(c));
      const f1 = db.prepare('SELECT featured_until FROM listings WHERE id=?').get(listing.id).featured_until;
      assert.ok(f1 && f1 !== f0 && orderOf(c).status === 'paid');
      await send(cb(c)); await send(cb(c));
      assert.strictEqual(db.prepare('SELECT featured_until FROM listings WHERE id=?').get(listing.id).featured_until, f1, 'paket tekrar uzatıldı');
    }
    ok('paket siparişi: yanlış imza değiştirmez, geçerli bir kez uygular, replay uzatmaz');

    // ---- yapılandırılmamış POS: forged callback reddi ----
    {
      const c = await newOrder(500); const b = balance(), t = topupTx();
      const forged = cb(c);                       // gerçek anahtarla imzalı bile olsa
      const saved = { ...process.env };
      delete process.env.POS_STORE_KEY;
      assert.strictEqual(pos.isConfigured(), false);
      for (const p of [forged, cb(c, {}, { key: '' }), cb(c, {}, { key: 'undefined' }), cb(c, {}, { sign: false }), { ...cb(c, {}, { sign: false }), HASH: crypto.createHash('sha512').update('', 'utf8').digest('base64') }]) {
        r = await send(p); assert.strictEqual(r.status, 400, 'yapılandırılmamış POS callback kabul etti'); untouched(c, b, t);
      }
      process.env.POS_STORE_KEY = KEY;
      // http:// adres de yapılandırılmamış sayılır
      process.env.POS_URL = 'http://pos.test/gate'; assert.strictEqual(pos.isConfigured(), false);
      r = await send(cb(c)); assert.strictEqual(r.status, 400); untouched(c, b, t);
      r = await pro.get('/odeme/pos/' + c); assert.strictEqual(r.status, 404);
      process.env.POS_URL = 'https://pos.test/gate'; delete process.env.POS_CLIENT_ID; assert.strictEqual(pos.isConfigured(), false);
      r = await send(cb(c)); assert.strictEqual(r.status, 400); untouched(c, b, t);
      process.env.POS_CLIENT_ID = saved.POS_CLIENT_ID;
      assert.ok(pos.isConfigured());
      r = await send(cb(c)); assert.strictEqual(orderOf(c).status, 'paid'); // yapılandırma dönünce geçerli callback çalışır
    }
    ok('yapılandırılmamış POS (anahtar/http/clientid yok): forged callback reddedilir, sipariş pending kalır');

    // ---- CSRF muafiyeti yalnız sonuç yolunda ----
    r = await bank.req('POST', '/odeme/pos/baska', { x: '1' }); assert.strictEqual(r.status, 403);
    ok('CSRF muafiyeti yalnızca /odeme/pos/sonuc');
    console.log('\nPOS testleri geçti.');
  } catch (e) { console.error('\nPOS TEST HATASI:', e.stack || e); process.exitCode = 1; }
  server.close(); setTimeout(() => process.exit(process.exitCode || 0), 100);
})();
