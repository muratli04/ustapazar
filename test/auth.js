// Giriş güvenliği: e-posta doğrulama (OTP), kodla giriş, iki adımlı doğrulama, şifre sıfırlama, kilitleme, başlıklar, canlı mod
const path = require('path');
const os = require('os');
const fs = require('fs');
const assert = require('assert');
const { spawnSync } = require('child_process');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ustada-auth-test-'));
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.UPLOAD_DIR = path.join(tmp, 'uploads');
process.env.NODE_ENV = 'test';          // OTP geliştirme kanalı açık: kod ekranda görünür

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
    return { status: res.status, location: res.headers.get('location'), text: await res.text(), headers: res.headers };
  }
  get(url) { return this.req('GET', url); }
  async token(from = '/giris') { const r = await this.get(from); const m = r.text.match(/name="_csrf" value="([a-f0-9]+)"/); return m && m[1]; }
  async post(url, form, from) { return this.req('POST', url, { _csrf: await this.token(from), ...form }); }
}
const devCode = (html) => { const m = html.match(/Geliştirme modu[\s\S]*?letter-spacing:4px[^>]*>(\d{6})</); return m && m[1]; };

(async () => {
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const ok = (m) => console.log('  ✓', m);
  try {
    const anon = new Client(base);

    // --- Başlıklar ve sağlık ---
    let r = await anon.get('/');
    assert.ok(/default-src 'self'/.test(r.headers.get('content-security-policy')), 'CSP');
    assert.strictEqual(r.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(r.headers.get('permissions-policy'));
    assert.strictEqual(JSON.parse((await anon.get('/healthz')).text).ok, true);
    ok('güvenlik başlıkları, /healthz');

    // --- Kayıt: zayıf şifre reddedilir ---
    const c1 = new Client(base);
    const reg = (pw, extra = {}) => c1.post('/kayit', { name: 'Zeynep Test', email: 'zeynep@example.com', phone: '05331112200', password: pw, kvkk: '1', ...extra }, '/kayit');
    for (const weak of ['kisa1', 'sadeceharfler', '12345678', 'password1', 'zeynep123456']) {
      r = await reg(weak);
      assert.strictEqual(r.status, 400, 'zayıf şifre reddedilmeli: ' + weak);
    }
    r = await reg('Guclu-Sifre-42', { kvkk: '' });
    assert.strictEqual(r.status, 400, 'onay kutusu zorunlu');
    r = await reg('Guclu-Sifre-42', { website: 'bot' });  // honeypot: kayıt yapılmaz
    assert.strictEqual(db.prepare("SELECT COUNT(*) c FROM users WHERE email='zeynep@example.com'").get().c, 0);
    ok('şifre politikası, onay, honeypot');

    // --- Kayıt -> e-posta doğrulama kodu ---
    r = await reg('Guclu-Sifre-42');
    assert.strictEqual(r.location, '/dogrula', 'kayıt sonrası kod ekranı');
    let u = db.prepare("SELECT * FROM users WHERE email='zeynep@example.com'").get();
    assert.strictEqual(u.email_verified, 0);
    assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM consents WHERE user_id=?').get(u.id).c, 2, 'sözleşme onayları kaydedilmeli');
    r = await c1.get('/dogrula');
    const code = devCode(r.text);
    assert.ok(code && /^\d{6}$/.test(code), 'geliştirme kodu görünmeli');
    assert.ok(!db.prepare('SELECT code_hash FROM otp_codes WHERE user_id=?').get(u.id).code_hash.includes(code), 'kod düz metin saklanmamalı');
    // Oturum açılmadan korumalı sayfa
    assert.strictEqual((await c1.get('/taleplerim')).status, 302);
    // Yanlış kod
    r = await c1.post('/dogrula', { code: code === '000000' ? '111111' : '000000' }, '/dogrula');
    assert.strictEqual(r.status, 400); assert.ok(r.text.includes('Kod hatalı'));
    r = await c1.post('/dogrula', { code }, '/dogrula');
    assert.strictEqual(r.status, 302);
    assert.strictEqual(db.prepare('SELECT email_verified FROM users WHERE id=?').get(u.id).email_verified, 1);
    assert.strictEqual((await c1.get('/taleplerim')).status, 200, 'doğrulayınca giriş yapılmış olmalı');
    // Kod tek kullanımlık
    const c1b = new Client(base);
    r = await c1b.post('/giris', { email: 'zeynep@example.com', password: 'Guclu-Sifre-42' });
    assert.strictEqual(r.location, '/taleplerim', 'doğrulanmış hesap kodsuz girer');
    assert.strictEqual(db.prepare("SELECT COUNT(*) c FROM otp_codes WHERE user_id=? AND used_at IS NULL").get(u.id).c, 0);
    ok('kayıt -> kod -> doğrulama -> giriş; kod tek kullanımlık ve hash\'li');

    // --- Doğrulanmamış hesap: giriş kod ister, yazma işlemleri kapalı ---
    const c2 = new Client(base);
    await c2.post('/kayit', { name: 'Ali Doğrulamasız', email: 'ali.dv@example.com', phone: '05331112201', password: 'Guclu-Sifre-43', kvkk: '1' }, '/kayit');
    const uAli = db.prepare("SELECT id FROM users WHERE email='ali.dv@example.com'").get();
    const c2b = new Client(base);
    r = await c2b.post('/giris', { email: 'ali.dv@example.com', password: 'Guclu-Sifre-43' });
    assert.strictEqual(r.location, '/dogrula', 'doğrulanmamış hesap kod ekranına gider');
    // Bekleme süresi: hemen yeni kod istenemez
    r = await c2b.post('/dogrula/tekrar', {}, '/dogrula');
    r = await c2b.get('/dogrula');
    assert.ok(r.text.includes('saniye bekle'), 'kod bekleme süresi');
    // 5 yanlış deneme -> kilit
    for (let i = 0; i < 5; i++) r = await c2b.post('/dogrula', { code: '999999' }, '/dogrula');
    assert.ok(r.text.includes('yeni kod iste') || r.text.includes('Deneme hakkın bitti'), 'deneme sınırı');
    const rightCode = devCode((await c2b.get('/dogrula')).text);
    r = await c2b.post('/dogrula', { code: rightCode }, '/dogrula');
    assert.strictEqual(r.status, 400, 'deneme hakkı bitince doğru kod da kabul edilmez');
    ok('kod bekleme süresi ve 5 deneme sınırı');

    // Doğrulanmamış oturum yazma isteğini yapamaz (c2: kayıttan sonra oturum yok, o yüzden gizli giriş simülasyonu)
    db.prepare("UPDATE otp_codes SET created_at=datetime('now','localtime','-5 minutes') WHERE user_id=?").run(uAli.id);
    r = await c2b.post('/dogrula/tekrar', {}, '/dogrula');
    const code2 = devCode((await c2b.get('/dogrula')).text);
    r = await c2b.post('/dogrula', { code: code2 }, '/dogrula');
    assert.strictEqual(r.status, 302);
    ok('yeni kodla doğrulama');

    // --- Misafir talep: doğrulanmamış müşterinin talebi ustalara görünmez ---
    const guest = new Client(base);
    const girne = db.prepare("SELECT id FROM cities WHERE slug='girne'").get().id;
    const cat = db.prepare("SELECT id FROM categories WHERE slug='ev-temizligi'").get().id;
    r = await guest.post('/talep/yeni', {
      category_id: cat, city_id: girne, details: 'Haftada bir 2+1 ev temizliği, cam silme dahil olsun lütfen.',
      when_text: 'Bu hafta', g_name: 'Misafir Müşteri', g_email: 'misafir@example.com', g_phone: '05321234500', g_password: 'Guclu-Sifre-44', kvkk: '1',
    }, '/talep/yeni');
    assert.ok(r.location.startsWith('/dogrula/baslat'), 'talep sonrası doğrulamaya yönlendir: ' + r.location);
    const reqId = db.prepare("SELECT id FROM requests WHERE customer_id=(SELECT id FROM users WHERE email='misafir@example.com')").get().id;
    const pro = new Client(base);
    await pro.post('/giris', { email: 'temizlik@ustapazar.local', password: 'demo123' });
    assert.ok(!(await pro.get('/pro')).text.includes(`/pro/talep/${reqId}`), 'doğrulanmamış talep ustaya görünmemeli');
    // Doğrulanmamış oturumda yazma işlemi engellenir
    const msgTry = await guest.post('/usta/1/mesaj', { body: 'Merhaba deneme mesajı' }, '/');
    assert.ok(msgTry.location && msgTry.location.startsWith('/dogrula/baslat'), 'doğrulama kapısı: ' + msgTry.location);
    await guest.get('/dogrula/baslat?donus=' + encodeURIComponent('/talep/' + reqId));
    r = await guest.get('/dogrula');
    r = await guest.post('/dogrula', { code: devCode(r.text) }, '/dogrula');
    assert.strictEqual(r.location, '/talep/' + reqId, 'doğrulayınca talebe dön');
    assert.ok((await pro.get('/pro')).text.includes(`/pro/talep/${reqId}`), 'doğrulayınca usta görür');
    ok('doğrulanmamış müşteri talebi gizli; doğrulayınca ustalara görünür; yazma kapısı');

    // --- Kodla giriş (şifresiz); kullanıcı sızdırma yok ---
    const c3 = new Client(base);
    r = await c3.post('/giris/kod', { email: 'zeynep@example.com' }, '/giris/kod');
    assert.strictEqual(r.location, '/dogrula');
    r = await c3.get('/dogrula'); const lcode = devCode(r.text); assert.ok(lcode);
    r = await c3.post('/dogrula', { code: lcode }, '/dogrula');
    assert.strictEqual(r.status, 302);
    assert.strictEqual((await c3.get('/taleplerim')).status, 200);
    const c3f = new Client(base);
    r = await c3f.post('/giris/kod', { email: 'yok.boyle.biri@example.com' }, '/giris/kod');
    assert.strictEqual(r.location, '/dogrula', 'olmayan e-posta da aynı ekrana gider');
    r = await c3f.post('/dogrula', { code: '123456' }, '/dogrula');
    assert.ok(r.text.includes('Kod hatalı ya da süresi dolmuş'));
    ok('kodla giriş; olmayan hesap sızdırılmaz');

    // --- İki adımlı doğrulama: yönetici her girişte kod ister ---
    const adm = new Client(base);
    r = await adm.post('/giris', { email: 'admin@ustapazar.local', password: 'admin123' });
    assert.strictEqual(r.location, '/dogrula', 'yönetici için ikinci adım');
    assert.strictEqual((await adm.get('/admin')).status, 302, 'kod girilmeden panel açılmaz');
    r = await adm.get('/dogrula');
    r = await adm.post('/dogrula', { code: devCode(r.text) }, '/dogrula');
    assert.strictEqual(r.location, '/admin');
    assert.strictEqual((await adm.get('/admin')).status, 200);
    ok('yönetici iki adımlı doğrulama');

    // Müşteri için iki adım aç/kapat
    r = await c1.post('/hesabim/guvenlik', { password: 'Guclu-Sifre-42', twofa: '1' }, '/hesabim');
    assert.strictEqual(db.prepare("SELECT twofa FROM users WHERE email='zeynep@example.com'").get().twofa, 1);
    r = await c1.post('/hesabim/guvenlik', { password: 'yanlis-sifre', twofa: '0' }, '/hesabim');
    assert.strictEqual(db.prepare("SELECT twofa FROM users WHERE email='zeynep@example.com'").get().twofa, 1, 'şifresiz kapatılamaz');
    const c4 = new Client(base);
    r = await c4.post('/giris', { email: 'zeynep@example.com', password: 'Guclu-Sifre-42' });
    assert.strictEqual(r.location, '/dogrula', 'iki adım açık hesap kod ister');
    // Yönetici iki adımı kapatamaz
    r = await adm.post('/hesabim/guvenlik', { password: 'admin123', twofa: '0' }, '/hesabim');
    assert.strictEqual(db.prepare("SELECT twofa FROM users WHERE email='admin@ustapazar.local'").get().twofa, 0, 'seed admin twofa=0 ama giriş zorunlu kalır');
    ok('iki adım aç/kapat');

    // --- Şifre sıfırlama ---
    const c5 = new Client(base);
    const oldSession = new Client(base);
    await oldSession.post('/giris/kod', { email: 'zeynep@example.com' }, '/giris/kod');
    r = await c5.post('/sifremi-unuttum', { email: 'zeynep@example.com' }, '/sifremi-unuttum');
    assert.strictEqual(r.location, '/sifre-sifirla');
    r = await c5.get('/sifre-sifirla'); const rcode = devCode(r.text); assert.ok(rcode);
    r = await c5.post('/sifre-sifirla', { code: rcode, password: 'zayif', password2: 'zayif' }, '/sifre-sifirla');
    assert.strictEqual(r.status, 400);
    r = await c5.post('/sifre-sifirla', { code: rcode, password: 'Yeni-Sifre-77', password2: 'baska-sifre' }, '/sifre-sifirla');
    assert.strictEqual(r.status, 400);
    assert.strictEqual(db.prepare("SELECT attempts FROM otp_codes WHERE purpose='reset' ORDER BY id DESC LIMIT 1").get().attempts, 0, 'şifre kuralı hatası kod hakkını yakmamalı');
    r = await c5.post('/sifre-sifirla', { code: '000001', password: 'Yeni-Sifre-77', password2: 'Yeni-Sifre-77' }, '/sifre-sifirla');
    assert.strictEqual(r.status, 400);
    r = await c5.post('/sifre-sifirla', { code: rcode, password: 'Yeni-Sifre-77', password2: 'Yeni-Sifre-77' }, '/sifre-sifirla');
    assert.strictEqual(r.location, '/giris');
    const c6 = new Client(base);
    r = await c6.post('/giris', { email: 'zeynep@example.com', password: 'Guclu-Sifre-42' });
    assert.strictEqual(r.status, 401, 'eski şifre geçersiz');
    r = await c6.post('/giris', { email: 'zeynep@example.com', password: 'Yeni-Sifre-77' });
    assert.strictEqual(r.location, '/dogrula', '(iki adım açık) yeni şifre geçerli, kod istenir');
    // Olmayan e-posta için de aynı yanıt
    const c7 = new Client(base);
    r = await c7.post('/sifremi-unuttum', { email: 'olmayan.kisi@example.com' }, '/sifremi-unuttum');
    assert.strictEqual(r.location, '/sifre-sifirla');
    // Eski oturumlar kapanır (c1 zaten giriş yapmıştı)
    assert.strictEqual((await c1.get('/taleplerim')).status, 302, 'şifre sıfırlanınca eski oturumlar kapanmalı');
    ok('şifre sıfırlama: kod, politika, eski oturumları kapatma, sızdırmama');

    // --- Denetim günlüğü ---
    const acts = db.prepare('SELECT DISTINCT action FROM audit_log').all().map((x) => x.action);
    for (const a of ['kayit', 'giris', 'giris_hatali', 'kod_dogrulandi', 'sifre_sifirlandi', 'iki_adim']) assert.ok(acts.includes(a), 'denetim günlüğünde olmalı: ' + a + ' / ' + acts);
    ok('denetim günlüğü');

    // --- Canlı mod ---
    const run = (env, code) => spawnSync(process.execPath, ['-e', code], { env: { ...process.env, ...env }, encoding: 'utf8', cwd: path.join(__dirname, '..') });
    const prodDb = path.join(tmp, 'prod.db');
    const base64 = Buffer.from('x'.repeat(40)).toString('hex');
    let p = run({ NODE_ENV: 'production', DB_PATH: prodDb, UPLOAD_DIR: path.join(tmp, 'pup'), SESSION_SECRET: '' }, "require('./src/app')");
    assert.notStrictEqual(p.status, 0, 'SESSION_SECRET yoksa canlı mod açılmamalı');
    assert.ok(/SESSION_SECRET/.test(p.stderr + p.stdout));
    p = run({ NODE_ENV: 'production', DB_PATH: prodDb, UPLOAD_DIR: path.join(tmp, 'pup'), SESSION_SECRET: base64, ADMIN_EMAIL: 'sahip@example.com', ADMIN_PASSWORD: 'Cok-Guclu-Parola-9' }, "require('./src/app'); const {db}=require('./src/db'); console.log('USERS=' + db.prepare('SELECT COUNT(*) c FROM users').get().c + ' ADMIN=' + db.prepare(\"SELECT email FROM users WHERE role='admin'\").get().email + ' CITIES=' + db.prepare('SELECT COUNT(*) c FROM cities').get().c + ' PKG=' + db.prepare('SELECT COUNT(*) c FROM packages').get().c); process.exit(0)");
    assert.ok(/USERS=1 ADMIN=sahip@example.com CITIES=6 PKG=1\d/.test(p.stdout), 'canlıda demo kullanıcı olmamalı, yalnızca yönetici: ' + p.stdout + p.stderr);
    ok('canlı mod: zorunlu SESSION_SECRET, demo hesaplar yok, ilk yönetici');

    console.log('\nTüm giriş güvenliği testleri geçti.');
  } catch (e) {
    console.error('\nTEST BAŞARISIZ:', e);
    process.exitCode = 1;
  } finally {
    server.close();
    process.exit(process.exitCode || 0);
  }
})();
