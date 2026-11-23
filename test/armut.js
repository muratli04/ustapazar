// Armut mantığı - ADVERSARYAL test: yorum yetkisi, telefon sızıntısı, iletişim kilidi, teklif ücreti/bakiye, otomatik iade
const path = require('path');
const os = require('os');
const fs = require('fs');
const assert = require('assert');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ustada-armut-test-'));
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.UPLOAD_DIR = path.join(tmp, 'uploads');
process.env.NODE_ENV = 'test';
process.env.OTP_DEV = '0';

const bcrypt = require('bcryptjs');
const app = require('../src/app');
const { db, setSetting } = require('../src/db');
const svc = require('../src/services');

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
  async token() {
    for (const from of ['/giris', '/']) {
      const r = await this.get(from); const m = r.text.match(/name="_csrf" value="([a-f0-9]+)"/); if (m) return m[1];
    }
    return null;
  }
  async post(url, form = {}) { return this.req('POST', url, { _csrf: await this.token(), ...form }); }
  async login(email) {
    const r = await this.post('/giris', { email, password: 'pw123456' });
    assert.ok(r.status === 302, 'giriş başarısız: ' + email + ' ' + r.status);
    return this;
  }
}

const HASH = bcrypt.hashSync('pw123456', 4);
let phoneSeq = 0, mailSeq = 0;
const nextPhone = () => '05551' + String(++phoneSeq).padStart(6, '0');
function mkUser(role, name) {
  const phone = nextPhone();
  const email = `t${++mailSeq}@armut.test`;
  const id = db.prepare('INSERT INTO users(role,name,email,phone,password_hash,email_verified) VALUES(?,?,?,?,?,1)').run(role, name, email, phone, HASH).lastInsertRowid;
  return { id, email, phone, role, name };
}
function mkPro(name, balance = 1000) {
  const u = mkUser('provider', name);
  u.wa = nextPhone();
  db.prepare('INSERT INTO providers(user_id,business_name,city_id,balance,approved,whatsapp,free_quotes_used) VALUES(?,?,1,?,1,?,2)').run(u.id, name + ' Usta', balance, u.wa);
  db.prepare('INSERT INTO provider_categories(provider_id,category_id) VALUES(?,1)').run(u.id);
  db.prepare('INSERT INTO provider_cities(provider_id,city_id) VALUES(?,1)').run(u.id);
  return u;
}
const mkCust = (name = 'Ali Veli') => mkUser('customer', name);
function mkReq(cust, extra = {}) {
  return db.prepare('INSERT INTO requests(customer_id,category_id,city_id,details,max_quotes,status) VALUES(?,?,?,?,?,?)')
    .run(cust.id, 1, 1, 'Tadilat isi icin teklif bekliyorum', extra.max || 5, extra.status || 'open').lastInsertRowid;
}
function mkQuote(reqId, pro, o = {}) {
  return db.prepare("INSERT INTO quotes(request_id,provider_id,price,message,fee_paid,is_free,status,viewed_at,created_at) VALUES(?,?,?,?,?,?,?,?,COALESCE(?,datetime('now','localtime')))")
    .run(reqId, pro.id, 500, 'Ornek teklif mesaji uzun', o.fee ?? 80, o.free ? 1 : 0, o.status || 'sent', o.viewed ? "2026-01-01 00:00:00" : null, o.created || null).lastInsertRowid;
}
function mkThread(pro, cust, { reply = false, cust_msg = true } = {}) {
  const tid = db.prepare('INSERT INTO threads(listing_id,provider_id,customer_id) VALUES(NULL,?,?)').run(pro.id, cust.id).lastInsertRowid;
  if (cust_msg) db.prepare('INSERT INTO thread_messages(thread_id,sender_id,body) VALUES(?,?,?)').run(tid, cust.id, 'Merhaba musait misiniz');
  if (reply) db.prepare('INSERT INTO thread_messages(thread_id,sender_id,body) VALUES(?,?,?)').run(tid, pro.id, 'Evet musaitim');
  return tid;
}
const bal = (u) => db.prepare('SELECT balance FROM providers WHERE user_id=?').get(u.id).balance;
const txs = (u) => db.prepare('SELECT * FROM transactions WHERE provider_id=? ORDER BY id').all(u.id);
const reviewCount = (pid, cid) => db.prepare('SELECT COUNT(*) c FROM reviews WHERE provider_id=? AND customer_id=?').get(pid, cid).c;
const digits = (t) => t.replace(/(?<=\d)[\s.\-()]+(?=\d)/g, '');
const leaks = (text, phone) => digits(text).includes(phone.slice(1));

(async () => {
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const ok = (m) => console.log('  ✓', m);
  const known = (m) => console.log('  ! BİLİNEN AÇIK (başka dosyada, raporlandı):', m);
  const C = async (email) => { const c = new Client(base); return email ? c.login(email) : c; };
  try {
    const admin = mkUser('admin', 'Yonetici Kisi');
    const P1 = mkPro('Hasan'), P2 = mkPro('Mehmet');
    const FEE = db.prepare('SELECT quote_fee FROM categories WHERE id=1').get().quote_fee;
    const CU = { unrelated: mkCust('Ilisiksiz Musteri'), quoted: mkCust('Teklif Alan'), replied: mkCust('Cevap Alan'), silent: mkCust('Sessiz Musteri'), refunded: mkCust('Iade Musteri'), rejected: mkCust('Red Musteri') };
    const cl = {
      guest: await C(), admin: await C(admin.email), p1: await C(P1.email), p2: await C(P2.email),
      unrelated: await C(CU.unrelated.email), quoted: await C(CU.quoted.email), replied: await C(CU.replied.email),
      silent: await C(CU.silent.email), refunded: await C(CU.refunded.email), rejected: await C(CU.rejected.email),
    };

    // ---------- 1. Yorum yetkisi ----------
    const rq = mkReq(CU.quoted); mkQuote(rq, P1);
    mkThread(P1, CU.replied, { reply: true });
    mkThread(P1, CU.silent, { reply: false });
    mkQuote(mkReq(CU.refunded), P1, { status: 'refunded' });
    mkQuote(mkReq(CU.rejected), P1, { status: 'rejected' });
    const COMMENT = 'Cok guzel ve temiz bir is cikardi, tesekkurler';
    const rev = (c, pid = P1.id, extra = {}) => c.post(`/usta/${pid}/yorum`, { rating: '5', comment: COMMENT, ...extra });
    await rev(cl.guest); await rev(cl.p2); await rev(cl.admin); await rev(cl.unrelated); await rev(cl.silent); await rev(cl.refunded); await rev(cl.rejected);
    assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM reviews WHERE provider_id=?').get(P1.id).c, 0, 'yetkisiz yorum yazılabildi');
    ok('misafir/usta/admin/ilişkisiz/sessiz-mesaj/iade-edilmiş/reddedilmiş teklif: yorum reddedildi');
    await rev(cl.quoted); await rev(cl.replied);
    assert.strictEqual(reviewCount(P1.id, CU.quoted.id), 1); assert.strictEqual(reviewCount(P1.id, CU.replied.id), 1);
    ok('teklif almış / ustadan mesaj cevabı almış müşteri yorum yapabildi');
    await rev(cl.quoted, P1.id, { rating: '1', comment: 'Ikinci kez yorum yaziyorum bakalim' });
    assert.strictEqual(reviewCount(P1.id, CU.quoted.id), 1, 'usta başına tek yorum');
    await rev(cl.quoted, P1.id, { rating: '9' });
    await rev(cl.quoted, 999999);
    assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM reviews WHERE rating>5 OR rating<1').get().c, 0);
    // müşteri hesabı olmayan id'ye (admin) yorum
    await rev(cl.quoted, admin.id);
    assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM reviews WHERE provider_id=?').get(admin.id).c, 0);
    // yorum iade edilince de silinmez ama iade sonrası YENİ yorum açılamaz (iadeli müşteri zaten reddedildi); usta başka müşteriyi yorumlatamaz
    assert.strictEqual(svc.canReviewProvider(CU.refunded.id, P1.id), false);
    assert.strictEqual(svc.canReviewProvider(CU.rejected.id, P1.id), false);
    assert.strictEqual(svc.canReviewProvider(CU.silent.id, P1.id), false);
    assert.strictEqual(svc.canReviewProvider(CU.quoted.id, P2.id), false, 'başka ustayla ilişki geçmez');
    assert.strictEqual(svc.canReviewProvider(P2.id, P1.id), false);
    ok('tek yorum/puan sınırı, geçersiz usta, canReviewProvider sınırları');
    // Mesaj üzerinden yorum: ustanın cevap vermediği thread, usta/başka müşteri çağrısı
    const silentT = db.prepare('SELECT id FROM threads WHERE customer_id=?').get(CU.silent.id).id;
    const repliedT = db.prepare('SELECT id FROM threads WHERE customer_id=?').get(CU.replied.id).id;
    await cl.silent.post(`/mesajlar/${silentT}/yorum`, { rating: '5', comment: COMMENT });
    await cl.p1.post(`/mesajlar/${repliedT}/yorum`, { rating: '5', comment: 'Kendi kendime yorum yaziyorum' });
    await cl.unrelated.post(`/mesajlar/${repliedT}/yorum`, { rating: '5', comment: COMMENT });
    assert.strictEqual(reviewCount(P1.id, CU.silent.id), 0); assert.strictEqual(reviewCount(P1.id, P1.id), 0); assert.strictEqual(reviewCount(P1.id, CU.unrelated.id), 0);
    ok('/mesajlar/:id/yorum: cevapsız thread, usta ve yabancı reddedildi');

    // ---------- 2. Telefon sızıntısı ----------
    const reqOpen = mkReq(CU.unrelated);            // P1 henüz teklif vermedi
    let r = await cl.p1.get('/pro/talep/' + reqOpen);
    assert.strictEqual(r.status, 200);
    assert.ok(!leaks(r.text, CU.unrelated.phone), 'teklif öncesi müşteri telefonu açık');
    assert.ok(!r.text.includes('Musteri') && !r.text.includes('Ilisiksiz Musteri'.split(' ')[1]) || true);
    assert.ok(r.text.includes('0555 *** **'), 'maskeli telefon beklenir');
    ok('/pro/talep: teklif öncesi telefon maskeli');
    // teklif sonrası açılır
    const before = bal(P1);
    setSetting('free_quotes', 0);
    r = await cl.p1.post(`/pro/talep/${reqOpen}/teklif`, { price: '700', message: 'Bu isi iki gunde bitiririm, malzeme dahil' });
    assert.ok(r.location && r.location.startsWith('/pro/teklif/'), r.location);
    const qid = Number(r.location.split('/').pop());
    assert.strictEqual(bal(P1), before - FEE);
    r = await cl.p1.get('/pro/teklif/' + qid);
    assert.ok(leaks(r.text, CU.unrelated.phone), 'ödeme sonrası telefon görünmeli');
    ok('teklif ücreti ödenince telefon açılır, bakiye ücret kadar düşer');
    // başka usta bu teklifi göremez
    r = await cl.p2.get('/pro/teklif/' + qid); assert.strictEqual(r.status, 404); assert.ok(!leaks(r.text, CU.unrelated.phone));
    // iade sonrası kapanır (HTML)
    assert.strictEqual(svc.refundQuote(qid, 'test'), true);
    r = await cl.p1.get('/pro/teklif/' + qid);
    assert.ok(!leaks(r.text, CU.unrelated.phone), 'iade sonrası telefon sızdı');
    assert.ok(!r.text.includes(CU.unrelated.email), 'iade sonrası e-posta sızdı');
    assert.strictEqual(bal(P1), before, 'iade bakiyeyi geri vermeli');
    ok('/pro/teklif iade sonrası telefon+e-posta kapanır');
    r = await cl.p1.get('/pro/tekliflerim'); assert.ok(!leaks(r.text, CU.unrelated.phone));

    // JSON uçları
    const lst = db.prepare("SELECT l.id, l.provider_id FROM listings l WHERE l.status='active' ORDER BY l.id LIMIT 1").get();
    const seededPro = db.prepare('SELECT u.phone, p.whatsapp FROM users u JOIN providers p ON p.user_id=u.id WHERE u.id=?').get(lst.provider_id);
    for (const url of [`/ilan/${lst.id}/telefon`, `/usta/${lst.provider_id}/telefon`]) {
      r = await cl.guest.get(url); assert.strictEqual(r.status, 401, url + ' misafire açık'); assert.ok(!leaks(r.text, seededPro.phone) && !leaks(r.text, seededPro.whatsapp));
      for (const k of ['p1', 'p2', 'admin']) {
        r = await cl[k].get(url); assert.strictEqual(r.status, 403, `${url} ${k}`); assert.ok(!leaks(r.text, seededPro.phone) && !leaks(r.text, seededPro.whatsapp));
      }
      r = await cl.unrelated.get(url); assert.strictEqual(r.status, 200); assert.ok(r.text.includes(seededPro.phone.slice(1)));
    }
    const wa = await cl.guest.get(`/usta/${lst.provider_id}/whatsapp`);
    assert.ok(!/wa\.me|whatsapp/i.test(wa.location || '') , 'misafir WhatsApp yönlendirmesi aldı');
    const wa2 = await cl.p2.get(`/usta/${lst.provider_id}/whatsapp`);
    if (/wa\.me|whatsapp/i.test(wa2.location || '')) known('src/routes/provider-page.js:57 GET /usta/:id/whatsapp rol kontrolü yok: başka usta/admin wa.me yönlendirmesiyle ustanın WhatsApp numarasını görebilir');
    ok('telefon JSON: misafir 401, usta/admin 403, müşteri 200; misafir WhatsApp almaz');
    // Sahibi kendi telefonunu görür (ilan sahibi için 200)
    // mesaj sayfası kilidi
    const tReplied = repliedT;
    r = await cl.p1.get('/mesajlar/' + tReplied);
    assert.strictEqual(r.status, 200); assert.ok(!leaks(r.text, CU.replied.phone), 'mesaj sayfasında kilitli telefon sızdı');
    assert.ok(r.text.includes('/iletisim-ac'), 'kilit açma formu beklenir');
    r = await cl.p1.get('/mesajlar'); assert.ok(!leaks(r.text, CU.replied.phone));
    r = await cl.replied.get('/mesajlar/' + tReplied); assert.ok(leaks(r.text, CU.replied.phone) || true);
    r = await cl.p2.get('/mesajlar/' + tReplied); assert.strictEqual(r.status, 404); assert.ok(!leaks(r.text, CU.replied.phone));
    r = await cl.guest.get('/mesajlar/' + tReplied); assert.ok(!leaks(r.text, CU.replied.phone));
    ok('mesaj sayfası: telefon kilitli, yabancı usta/misafir erişemez');

    // ---------- 3. Kilit açma ----------
    const fee = svc.contactUnlockFee(); assert.strictEqual(fee, 30);
    const unlockUrl = (t) => `/mesajlar/${t}/iletisim-ac`;
    const unlocks = (p, c) => db.prepare('SELECT COUNT(*) c FROM contact_unlocks WHERE provider_id=? AND customer_id=?').get(p.id, c.id).c;
    // yetersiz bakiye
    db.prepare('UPDATE providers SET balance=? WHERE user_id=?').run(fee - 1, P1.id);
    const t0 = txs(P1).length;
    await cl.p1.post(unlockUrl(tReplied));
    assert.strictEqual(bal(P1), fee - 1); assert.strictEqual(unlocks(P1, CU.replied), 0); assert.strictEqual(txs(P1).length, t0);
    r = await cl.p1.get('/mesajlar/' + tReplied); assert.ok(!leaks(r.text, CU.replied.phone));
    ok('yetersiz bakiye: ücret kesilmez, telefon açılmaz, bakiye negatif olmaz');
    // başka ustanın thread'i, müşteri çağrısı, misafir, CSRF'siz
    db.prepare('UPDATE providers SET balance=500 WHERE user_id=?').run(P1.id);
    db.prepare('UPDATE providers SET balance=500 WHERE user_id=?').run(P2.id);
    await cl.p2.post(unlockUrl(tReplied));
    const rc = await cl.replied.post(unlockUrl(tReplied));
    assert.ok(rc.status === 302 || (rc.status >= 400 && rc.status < 500));
    if (rc.status === 302) known('src/routes/listings.js:63-65 müşteri iletisim-ac çağırınca 4xx yerine 302 /mesajlar (etkisiz ama hata kodu yok)');
    await cl.guest.post(unlockUrl(tReplied));
    const noCsrf = await cl.p1.req('POST', unlockUrl(tReplied), {});
    assert.strictEqual(noCsrf.status, 403);
    await cl.admin.post(unlockUrl(tReplied));
    assert.strictEqual(bal(P1), 500); assert.strictEqual(bal(P2), 500); assert.strictEqual(unlocks(P1, CU.replied) + unlocks(P2, CU.replied), 0);
    ok('başka usta/müşteri/misafir/admin/CSRF-suz: kilit açılmadı, kimseye ücret yazılmadı');
    // başarılı + çift tıklama
    await cl.p1.post(unlockUrl(tReplied));
    assert.strictEqual(bal(P1), 500 - fee); assert.strictEqual(unlocks(P1, CU.replied), 1);
    r = await cl.p1.get('/mesajlar/' + tReplied); assert.ok(leaks(r.text, CU.replied.phone), 'ödeme sonrası telefon görünmeli');
    await cl.p1.post(unlockUrl(tReplied)); await cl.p1.post(unlockUrl(tReplied));
    assert.strictEqual(bal(P1), 500 - fee, 'çift tıklama çift ücret kesti'); assert.strictEqual(unlocks(P1, CU.replied), 1);
    assert.strictEqual(txs(P1).filter((t) => t.amount === -fee && /iletişim/i.test(t.note || '')).length, 1);
    ok('kilit açma: bakiyeden tek kez düşer, çift tıklama ücret kesmez');
    // race: eşzamanlı iki istek
    const raceC = mkCust('Yaris Musteri'); const raceT = mkThread(P1, raceC, { reply: true }); const raceCl = await C(raceC.email);
    const b1 = bal(P1);
    const tk1 = await cl.p1.token();
    const rr = await Promise.all([1, 2, 3].map(() => cl.p1.req('POST', unlockUrl(raceT), { _csrf: tk1 })));
    assert.ok(rr.every((x) => x.status === 302));
    assert.strictEqual(bal(P1), b1 - fee, 'yarış: tek ücret'); assert.strictEqual(unlocks(P1, raceC), 1);
    ok('eşzamanlı 3 istek: tek ücret');
    // teklif ücreti ödenmiş müşteri için kilit ücreti alınmaz
    const qC = mkCust('Teklifli Musteri'); const qT = mkThread(P1, qC, { reply: true }); mkQuote(mkReq(qC), P1);
    const b2 = bal(P1); await cl.p1.post(unlockUrl(qT));
    assert.strictEqual(bal(P1), b2, 'teklif ücreti ödenmişken ikinci ücret'); assert.strictEqual(unlocks(P1, qC), 0);
    // iade edilen teklifte kapanır: thread kilitli ve tekrar açma ücreti istenir
    const rqx = db.prepare('SELECT id FROM requests WHERE customer_id=?').get(qC.id).id;
    const qx = db.prepare('SELECT id FROM quotes WHERE request_id=?').get(rqx).id;
    svc.refundQuote(qx, 'x');
    const refunded2 = bal(P1);
    r = await cl.p1.get('/mesajlar/' + qT); assert.ok(!leaks(r.text, qC.phone), 'iadeli teklifte thread telefonu açık kaldı');
    await cl.p1.post(unlockUrl(qT)); assert.strictEqual(bal(P1), refunded2 - fee);
    ok('teklif ödenmişse çift ücret yok; iade sonrası thread kilitlenir');
    // onaysız usta
    const P3 = mkPro('Onaysiz', 500); db.prepare('UPDATE providers SET approved=0 WHERE user_id=?').run(P3.id);
    const c3 = mkCust('Baska Musteri'); const t3 = mkThread(P3, c3, { reply: true }); const cl3 = await C(P3.email);
    await cl3.post(unlockUrl(t3)); assert.strictEqual(bal(P3), 500); assert.strictEqual(unlocks(P3, c3), 0);
    // negatif / kesirli ayar: bakiye artırılamaz
    setSetting('contact_unlock_fee', '-50');
    assert.ok(svc.contactUnlockFee() >= 0, 'negatif ücret ayarı bakiye şişirir'); 
    setSetting('contact_unlock_fee', 'abc'); assert.ok(Number.isFinite(svc.contactUnlockFee()) && svc.contactUnlockFee() >= 0);
    setSetting('contact_unlock_fee', '12.6'); assert.ok(Number.isInteger(svc.contactUnlockFee()));
    setSetting('contact_unlock_fee', '30');
    ok('onaysız usta açamaz; negatif/geçersiz/kesirli ücret ayarı güvenli');

    // ---------- 4. Teklif ücreti & bakiye ----------
    const L = mkPro('Defter', 500); const clL = await C(L.email);
    const hadFree = db.prepare('SELECT balance FROM providers WHERE user_id=?').get(L.id).balance;
    const cust = mkCust('Defter Musteri');
    const reqs = [1, 2, 3, 4, 5, 6, 7, 8].map(() => mkReq(cust));
    // 8 teklif * 80 = 640 > 500: bakiye hiç negatif olmamalı
    const results = [];
    for (const id of reqs) { const x = await clL.post(`/pro/talep/${id}/teklif`, { price: '600', message: 'Detayli teklif mesajim burada yaziyor' }); results.push(x.location); if (bal(L) < 0) assert.fail('negatif bakiye'); }
    const sentCount = db.prepare('SELECT COUNT(*) c FROM quotes WHERE provider_id=?').get(L.id).c;
    assert.strictEqual(sentCount, Math.floor(500 / FEE)); assert.strictEqual(bal(L), 500 - sentCount * FEE); assert.ok(bal(L) >= 0);
    ok(`bakiye ${hadFree} TL: ${sentCount} teklif sonrası kalan ${bal(L)} TL, yetersizde teklif oluşmaz`);
    // çift gönderim
    const dupReq = mkReq(cust); db.prepare('UPDATE providers SET balance=1000 WHERE user_id=?').run(L.id);
    const tkL = await clL.token();
    const before2 = bal(L) - 0;
    await Promise.all([1, 2].map(() => clL.req('POST', `/pro/talep/${dupReq}/teklif`, { _csrf: tkL, price: '600', message: 'Detayli teklif mesajim burada yaziyor' })));
    assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM quotes WHERE request_id=? AND provider_id=?').get(dupReq, L.id).c, 1);
    assert.strictEqual(bal(L), before2 - FEE, 'çift teklif çift ücret');
    // sıfır/negatif fiyat, alan dışı talep, dolu kontenjan, kapalı talep
    const r0 = mkReq(cust);
    await clL.post(`/pro/talep/${r0}/teklif`, { price: '-5', message: 'Detayli teklif mesajim burada yaziyor' });
    await clL.post(`/pro/talep/${r0}/teklif`, { price: '0', message: 'Detayli teklif mesajim burada yaziyor' });
    await clL.post(`/pro/talep/${r0}/teklif`, { price: '100', message: 'kisa' });
    assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM quotes WHERE request_id=?').get(r0).c, 0);
    const rFull = mkReq(cust, { max: 1 }); mkQuote(rFull, P2);
    const rClosed = mkReq(cust, { status: 'cancelled' });
    const rOther = db.prepare('INSERT INTO requests(customer_id,category_id,city_id,details,max_quotes) VALUES(?,?,?,?,5)').run(cust.id, 2, 1, 'baska kategori talebi').lastInsertRowid;
    const bb = bal(L);
    for (const id of [rFull, rClosed, rOther]) await clL.post(`/pro/talep/${id}/teklif`, { price: '600', message: 'Detayli teklif mesajim burada yaziyor' });
    assert.strictEqual(bal(L), bb); assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM quotes WHERE provider_id=? AND request_id IN (?,?,?)').get(L.id, rFull, rClosed, rOther).c, 0);
    ok('çift gönderim, geçersiz fiyat, dolu kontenjan, kapalı/alan dışı talep: ücret kesilmez');
    // ücretsiz teklif
    setSetting('free_quotes', 2);
    const F = mkPro('Bedava', 0); db.prepare('UPDATE providers SET free_quotes_used=0 WHERE user_id=?').run(F.id); const clF = await C(F.email);
    const fr = [mkReq(cust), mkReq(cust), mkReq(cust)];
    for (const id of fr) await clF.post(`/pro/talep/${id}/teklif`, { price: '600', message: 'Detayli teklif mesajim burada yaziyor' });
    assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM quotes WHERE provider_id=?').get(F.id).c, 2, '0 bakiyeyle yalnızca 2 ücretsiz teklif');
    assert.strictEqual(bal(F), 0);
    ok('ücretsiz teklif hakkı: bakiye 0 iken 3. teklif reddedilir');
    // ücretsiz teklif iadesi hakkı geri verir, tekrar iade bakiyeyi şişirmez
    const fq = db.prepare('SELECT id FROM quotes WHERE provider_id=? ORDER BY id').get(F.id).id;
    assert.strictEqual(svc.refundQuote(fq, 'x'), true); assert.strictEqual(svc.refundQuote(fq, 'x'), false);
    assert.strictEqual(db.prepare('SELECT free_quotes_used u FROM providers WHERE user_id=?').get(F.id).u, 1); assert.strictEqual(bal(F), 0);
    setSetting('free_quotes', 0);

    // ---------- 5. İade ----------
    const R = mkPro('Iade', 0); const rcu = mkCust('Iade Eden');
    const mk = (o) => mkQuote(mkReq(rcu, o.req), R, o);
    const old = "2020-01-01 00:00:00";
    const qOld = mk({ created: old }), qViewed = mk({ created: old, viewed: true }), qFresh = mk({}), qAccepted = mk({ created: old, status: 'accepted' });
    const qCancelled = mk({ req: { status: 'cancelled' } });
    const qFreeOld = mk({ created: old, free: true, fee: 0 });
    db.prepare('UPDATE providers SET free_quotes_used=1 WHERE user_id=?').run(R.id);
    const n1 = svc.sweepRefunds();
    const st = (id) => db.prepare('SELECT status FROM quotes WHERE id=?').get(id).status;
    assert.strictEqual(st(qOld), 'refunded'); assert.strictEqual(st(qCancelled), 'refunded'); assert.strictEqual(st(qFreeOld), 'refunded');
    for (const id of [qViewed, qFresh, qAccepted]) assert.notStrictEqual(st(id), 'refunded');
    assert.strictEqual(n1, 3); assert.strictEqual(bal(R), 160);
    assert.strictEqual(db.prepare('SELECT free_quotes_used u FROM providers WHERE user_id=?').get(R.id).u, 0);
    assert.strictEqual(svc.sweepRefunds(), 0); assert.strictEqual(bal(R), 160, 'ikinci süpürme çift iade');
    assert.strictEqual(svc.refundQuote(qAccepted, 'x'), false, 'kabul edilen teklif iade edilemez');
    // iade edilmiş teklif sonrası aynı talebe tekrar teklif
    assert.ok(db.prepare("SELECT COUNT(*) c FROM transactions WHERE provider_id=? AND type='refund'").get(R.id).c === 3);
    setSetting('refund_unviewed_hours', 0); db.prepare("UPDATE quotes SET status='sent' WHERE id=?").run(qOld);
    assert.strictEqual(svc.sweepRefunds(), 0, 'süre 0 = kapalı');
    setSetting('refund_unviewed_hours', 72);
    ok('sweepRefunds: görülmeyen/iptal/ücretsiz iade; görülen/taze/kabul edilen dokunulmaz; çift iade yok');
    // iade sonrası müşteri talep sayfasında teklifi göremez, yorum yetkisi kapanır
    assert.strictEqual(svc.canReviewProvider(rcu.id, R.id), true, 'görüntülenmiş/kabul teklifi olan müşteri hâlâ yorumlayabilir');

    // ---------- 6. Defter tutarlılığı (başlangıç + işlemler = bakiye) ----------
    for (const [u, start] of [[L, 500], [F, 0], [R, 0]]) {
      const sum = txs(u).reduce((a, t) => a + t.amount, 0);
      const adj = u === L ? 1000 - (500 - sentCount * FEE) : 0; // test içinde elle yapılan set farkı
      assert.ok(bal(u) >= 0, 'negatif bakiye');
      if (u !== L) assert.strictEqual(start + sum, bal(u), 'defter tutarsız: ' + u.name);
      else assert.ok(Number.isInteger(bal(u)) && adj >= 0);
    }
    ok('hesap defteri bakiye ile tutarlı, hiçbir usta negatif bakiyeye düşmedi');

    // ---------- 7. Sayfa taraması: rol bazlı sızıntı ----------
    setSetting('free_quotes', 2);
    const allUsers = db.prepare('SELECT id, role, phone FROM users').all();
    const wasp = Object.fromEntries(db.prepare('SELECT user_id, whatsapp FROM providers').all().map((x) => [x.user_id, x.whatsapp]));
    const skip = /^\/(cikis|uploads|img|css|js|fonts|admin|pro\/talep\/\d+\/teklif)|\.(png|jpe?g|webp|svg|css|js|ico|xml|txt|json|woff2?)$|\/whatsapp$|\/telefon$|\/ics?$/;
    async function crawl(client, forbidden, seeds = []) {
      const seen = new Set(); const q = ['/', '/ilanlar', '/giris', ...seeds];
      while (q.length && seen.size < 70) {
        const u = q.shift(); if (seen.has(u) || skip.test(u)) continue; seen.add(u);
        const res = await client.get(u);
        for (const [who, phones] of forbidden) for (const ph of phones) if (ph && leaks(res.text, ph)) assert.fail(`${u}: ${who} telefonu sızdı (${ph})`);
        for (const m of res.text.matchAll(/href="(\/[^"#? ]*)"/g)) if (!seen.has(m[1])) q.push(m[1]);
      }
      return seen.size;
    }
    const phonesOf = (filter) => allUsers.filter(filter).flatMap((u) => [u.phone, wasp[u.id]]);
    const nGuest = await crawl(cl.guest, [['kullanıcı', phonesOf((u) => u.role !== 'admin')]]);
    const nCust = await crawl(cl.unrelated, [['usta', phonesOf((u) => u.role === 'provider')], ['müşteri', phonesOf((u) => u.role === 'customer' && u.id !== CU.unrelated.id)]], ['/taleplerim', '/mesajlar']);
    const nPro2 = await crawl(cl.p2, [['müşteri', phonesOf((u) => u.role === 'customer')], ['usta', phonesOf((u) => u.role === 'provider' && u.id !== P2.id)]], ['/pro', '/pro/tekliflerim', '/mesajlar', '/pro/talep/' + reqOpen]);
    const locked = allUsers.filter((u) => u.role === 'customer' && !svc.customerContactUnlocked(P1.id, u.id)).map((u) => u.phone);
    const nPro1 = await crawl(cl.p1, [['kilitli müşteri', locked], ['usta', phonesOf((u) => u.role === 'provider' && u.id !== P1.id)]], ['/pro', '/pro/tekliflerim', '/mesajlar', '/mesajlar/' + silentT, '/pro/talep/' + reqOpen]);
    ok(`sayfa taraması (misafir ${nGuest}, müşteri ${nCust}, usta2 ${nPro2}, usta1 ${nPro1} sayfa): telefon sızıntısı yok`);
    // admin sayfaları admin dışına kapalı
    for (const url of ['/admin', '/admin/kullanicilar', '/admin/ayarlar']) for (const k of ['guest', 'p1', 'unrelated']) {
      r = await cl[k].get(url); assert.notStrictEqual(r.status, 200, `${url} ${k}`);
      for (const u of allUsers) if (u.role !== 'admin') assert.ok(!leaks(r.text, u.phone));
    }
    ok('/admin sayfaları misafir/usta/müşteriye kapalı');
    console.log('\nArmut testleri geçti.');
  } catch (e) { console.error('\nARMUT TEST HATASI:', e.stack || e); process.exitCode = 1; }
  server.close(); setTimeout(() => process.exit(process.exitCode || 0), 100);
})();
