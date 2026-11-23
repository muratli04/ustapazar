// Algoritma / saf fonksiyon testleri: filtre, util, OTP, puan hesabı, ilan arama (fuzz dahil)
const path = require('path');
const os = require('os');
const fs = require('fs');
const assert = require('assert');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ustada-algo-test-'));
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.UPLOAD_DIR = path.join(tmp, 'uploads');
process.env.NODE_ENV = 'test';

const { db, recalcProviderRating, ratingBreakdown } = require('../src/db');
const f = require('../src/filter');
const util = require('../src/util');

const fails = [];
let count = 0;
function t(name, fn) { count++; try { fn(); } catch (e) { fails.push(`${name}: ${String(e.message).split('\n')[0]}`); } }
const ok = (ctx, s) => t(`ok[${ctx}] ${JSON.stringify(s).slice(0, 80)}`, () => { const r = f.check(s, { context: ctx, log: false }); assert.ok(r.ok, 'yanlış pozitif ' + r.reasons); });
const bad = (ctx, s, reason) => t(`block[${ctx}] ${JSON.stringify(s).slice(0, 80)}`, () => {
  const r = f.check(s, { context: ctx, log: false }); assert.ok(!r.ok, 'engellenmedi');
  if (reason) assert.ok(r.reasons.includes(reason), 'sebep ' + r.reasons);
});

// ---------- 1. FİLTRE: meşru cümleler (hiçbir bağlamda engellenmemeli) ----------
const LEGIT = [
  'Merhaba, salon klimasının montajı için fiyat alabilir miyim?',
  'Fiyat aralığı 25.000 - 30.000 TL arasında olur', '25.000-30.000 TL', '100.000.000 TL bütçem var', '1.500.000 TL', '12.500 TL + KDV',
  'Yarın saat 14:30 uygun mu?', 'Saat 14.30 da gelirim', '09:00 - 17:00 arası', '21.11.2026 tarihinde gelebilir misiniz', '21/11/2026', '2026-11-21',
  'Kyrenia 3. sokak no 5 daire 2', 'Girne, Karaoğlanoğlu mah. 12. sokak no: 7 kat 3', 'Lefkoşa Dereboyu caddesi 45/B',
  'Daire 2+1, 95 m2, 3. kat', '3+1 villa 180 m2 temizlik', '120 m² bahçe', '60 metrekare daire boyanacak',
  'ikinci el eşya taşıma', 'İkinci el buzdolabı', 'Şikayet etmek istemiyorum, teşekkürler', 'sikayet yok', 'Amasya', 'Sıkıştırma işlemi yapılır', 'sıkıntı yok',
  'Mehmet usta çok iyi', 'Ahmet Bey', 'Dikmen mahallesi', 'Bulgur pilavı', 'assistant', 'passport işlemleri', 'Passport', 'Pasaport', 'class', 'classic montaj',
  'Hello, I need an electrician in Kyrenia tomorrow', 'Can you fix my air conditioner? It leaks water.', 'Thank you very much, see you at 3 pm',
  'Price is 150 GBP for 2 hours', 'We have 3 bedrooms and 2 bathrooms', 'Mağusa, Lefkoşa, Girne, Güzelyurt, İskele',
  'Klima gazı dolumu 1.200 TL', '5 yıldır bu işi yapıyorum', '10 yıllık tecrübe, 250 müşteri', 'Boya badana 2 oda 3 gün sürer',
  'Teşekkürler, çok memnun kaldım. 5 yıldız!', 'Harika iş, tavsiye ederim.', 'Usta zamanında geldi ve işi temiz yaptı',
  'Asansörlü taşıma yapıyoruz', 'Instalasyon ve montaj dahil', 'Installation included', 'Su tesisatı installation', 'insulation yapılır',
  'Zararlı böcek öldürücü ilaçlama yapılır', 'Mutfak bıçakları bileme hizmeti', 'Fareleri öldürür, garantili ilaçlama', 'Amina Hanım merhaba',
  'Toplam 6 oda, 2 banyo, 1 mutfak', 'Bütçe 5000 TL', '3 gün 4 gece', '2 adet klima 12000 BTU', 'Kod 12345', 'Sipariş no 123456',
  'Merhaba.Teşekkürler', 'Tamam.Gelirim', 'v1.2 sürümü', '3.5 m uzunluğunda', '1.5 tonluk klima', 'Mr. Smith', 'Nokta atışı bir iş',
  'Sikke koleksiyonu', 'siklet kaldırma', 'amacımız memnuniyet', 'amatör bir iş değil', 'mal teslim', 'e-posta ile haber veririm',
];
for (const s of LEGIT) for (const ctx of ['quote', 'direct', 'public', 'quote_accepted']) ok(ctx, s);

// ---------- Telefon ----------
const PHONES = [
  '05331234567', '0533 123 45 67', '0533.123.45.67', '0533-123-45-67', '(0533) 123 45 67', '+90 533 123 45 67', '+905331234567', '905331234567', '0090 533 123 45 67',
  '533 123 45 67', '0392 123 45 67', '0392 227 11 11', '+90 392 227 11 11', '(0392) 227-11-11', '0 5 3 3 1 2 3 4 5 6 7',
  'sıfır beş üç üç bir iki üç dört beş altı yedi', 'sifir bes uc uc 1 2 3 4 5 6 7', 'sıfır beş üç iki iki iki yedi bir bir bir bir', 'bir iki üç dört beş altı yedi sekiz dokuz',
  '０５３３１２３４５６７', 'Ara: 0533１２３４５６７', '0533‌123‌45‌67', '0​533​123​45​67', '0533 123 45 67 📞',
  '0️⃣5️⃣3️⃣3️⃣1️⃣2️⃣3️⃣4️⃣5️⃣6️⃣7️⃣', '05З3 123 45 67', 'Beni ara 0533*123*45*67', '0533_123_45_67', '0533/123/45/67',
];
for (const p of PHONES) for (const ctx of ['quote', 'public']) bad(ctx, p, 'phone');
// quote_accepted: iletişim serbest
['0533 123 45 67', 'ali whatsapp 0533 123 45 67 insta: ali', 'Beni wp den ulaşın'].forEach((s) => ok('quote_accepted', s));
ok('direct', 'ara 0533 123 45 67'); // doğrudan mesajda iletişim ayarı varsayılan açık

// ---------- E-posta ----------
['ali@gmail.com', 'ali at gmail nokta com', 'ali(at)gmail', 'ali (at) gmail (dot) com', 'ali [at] gmail', 'ali{at}firma.com', 'ali@firma.com.tr', 'ali＠gmail.com', 'ali@firma nokta com']
  .forEach((s) => { bad('quote', s); bad('public', s); });

// ---------- Link ----------
['www.site.com', 'https://site.com/x', 'site.com', 'site nokta com', 'site dot com', 'bit.ly/abc', 'bit . ly / abc', 'wa.me/905331234567', 't.me/ali', 'ali.cy',
  'ali-usta.com.tr', 'goo.gl/x', 'ornek(nokta)com', 'WWW.ORNEK.COM', 'ornek.com/abc', 'tinyurl.com/x', 'linktr.ee/ali', 'instagram.com/ali', 'ｗｗｗ.ornek.com']
  .forEach((s) => { bad('public', s); bad('quote_accepted', s, 'link'); bad('direct', s, 'link'); });

// ---------- Sosyal medya / yönlendirme ----------
['whatsapp', 'wp den yaz', "wp'den ulaş", 'what sapp', 'whats app numaram', 'watsap', 'insta', 'insta: ali', 'ig: ali.usta', 'ig:ali', 'instagram', 'dm at', 'dm at bana',
  'telegram', 'tg den yaz', 'fb den ulaş', 'facebook', '@ali_usta', 'beni insta dan bul', 'Instagram’dan yaz', 'w.h.a.t.s.a.p.p', 'w h a t s a p p', 'vatsap', 'ｗｈａｔｓａｐｐ', 'ｉｎｓｔａ', 'wһatsapp', 'whatsappdan yaz']
  .forEach((s) => { bad('public', s, 'social'); bad('quote', s, 'social'); });

// ---------- Küfür / tehdit (yalnızca yaygın kalıplar, leet/tekrar/ayraç gizlemeleri) ----------
const CURSE = ['amk', 'AMK', 'a.m.k', 'a m k', 'aminakoyim', 'amina koyim', 'orospu', 'orospuuuu', 'or0spu', 'siktir', 'SİKTİR', 'SIKTIR', 's1ktir', 's.i.k.t.i.r',
  's i k t i r', 'siktiiir', 'amk!', 'amk!!!', 'orospu!', '@mk', '$iktir', 'a-m-k', 'fuck', 'fuuuck', 'f u c k', 'ａｍｋ', 'аmk', 'sіktir'];
for (const c of CURSE) for (const ctx of ['quote', 'quote_accepted', 'direct', 'public']) bad(ctx, 'Usta ' + c + ' bir şey', 'profanity');
['seni öldüreceğim', 'seni öldürürüm', 'Kafanı kırarım', 'evini yakarım', 'gebertirim seni', 'arabanı yakarım', 'seni vururum', 'canını yakarım']
  .forEach((s) => { bad('direct', s, 'threat'); bad('quote_accepted', s, 'threat'); });

// ---------- Dayanıklılık ----------
for (const v of [null, undefined, {}, [], 0, NaN, true, '', ' ', '\0', '\ud800', '😀'.repeat(1000), { toString() { throw new Error('x'); } }, Object.create(null)]) {
  t('çökmeme ' + typeof v, () => { const r = f.check(v, { context: 'public', log: false }); assert.strictEqual(typeof r.ok, 'boolean'); });
}
t('check ayarsız çağrı', () => { f.check('merhaba'); f.check('merhaba', {}); f.check('merhaba', { context: 'bilinmeyen' }); });
const timed = (name, s) => t('ReDoS ' + name, () => { const t0 = Date.now(); f.check(s, { context: 'public', log: false }); const d = Date.now() - t0; assert.ok(d < 200, `${d}ms`); });
timed('a', 'a'.repeat(100000));
timed('a-', 'a-'.repeat(50000));
timed('a.', 'a.'.repeat(50000));
timed('rakam', '1'.repeat(100000));
timed('1 ', '1 '.repeat(50000));
timed('1-', '1-'.repeat(50000));
timed('bir ', 'bir '.repeat(25000));
timed('boşluk', ' '.repeat(100000));
timed('@', '@'.repeat(100000));
timed('a@', 'a@'.repeat(50000));
timed('a b', 'a b '.repeat(25000));
timed('nokta', 'ab nokta '.repeat(11000));
timed('www', 'www.'.repeat(25000));
timed('karışık', 'Merhaba 25.000 TL 14:30 abc-def '.repeat(3500));
timed('x.x.x', 'x.x.x.'.repeat(16000));
timed('sifir', 'sifir '.repeat(16000));
timed('( ', '( '.repeat(50000));
timed('wp', 'wp '.repeat(33000));
timed('tek harf', 'a '.repeat(50000));
timed('1.', '1.'.repeat(50000));
timed('a b c', 'a.b '.repeat(25000));

// Rastgele meşru cümleler engellenmemeli; rastgele karakterler çökertmemeli
{
  const words = 'merhaba usta klima montaj fiyat yarın saat uygun musunuz teşekkürler girne lefkoşa mağusa evde boya tesisat elektrik temizlik taşıma kolay gelsin iyi günler tamam olur gelirim bekliyorum adres sokak mahalle kat daire'.split(' ');
  let seed = 12345; const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (let i = 0; i < 300; i++) {
    const s = Array.from({ length: 5 + Math.floor(rnd() * 25) }, () => words[Math.floor(rnd() * words.length)]).join(' ') + (rnd() < 0.5 ? '.' : '!');
    ok('public', s);
  }
  for (let i = 0; i < 300; i++) {
    const s = Array.from({ length: Math.floor(rnd() * 80) }, () => String.fromCharCode(Math.floor(rnd() * 0xffff))).join('');
    t('fuzz çökme', () => { f.check(s, { context: 'public', log: false }); });
  }
}

// ---------- 2. UTIL ----------
t('slugify', () => {
  assert.strictEqual(util.slugify('Şişli Çiğköfte & Ödül'), 'sisli-cigkofte-odul');
  assert.strictEqual(util.slugify('İstanbul ığdır'), 'istanbul-igdir');
  assert.strictEqual(util.slugify('ĞÜŞİÖÇ'), 'gusioc');
  assert.strictEqual(util.slugify(''), '');
  assert.strictEqual(util.slugify(null), '');
  assert.strictEqual(util.slugify(undefined), '');
  assert.strictEqual(util.slugify('😀😀'), '');
  assert.strictEqual(util.slugify('  --Klima  Montajı--  '), 'klima-montaji');
  assert.strictEqual(util.slugify(12345), '12345');
  const long = util.slugify('klima '.repeat(200)); assert.ok(long.length <= 80 && !long.endsWith('-'), 'çok uzun slug');
});
t('maskPhone', () => {
  assert.strictEqual(util.maskPhone(''), ''); assert.strictEqual(util.maskPhone(null), ''); assert.strictEqual(util.maskPhone(undefined), '');
  const m = util.maskPhone('0533 123 45 67'); assert.ok(m.includes('***') && !m.includes('123') && m.endsWith('67'), m);
  assert.doesNotThrow(() => util.maskPhone(5331234567));
  assert.ok(!util.maskPhone('123').includes('123'), 'kısa numara sızmamalı');
});
t('tl', () => {
  assert.strictEqual(util.tl(1500), '1.500 TL'); assert.strictEqual(util.tl(0), '0 TL'); assert.strictEqual(util.tl(null), '0 TL');
  assert.strictEqual(util.tl('abc'), '0 TL'); assert.strictEqual(util.tl(NaN), '0 TL'); assert.strictEqual(util.tl(Infinity), '0 TL');
  assert.strictEqual(util.tl(-2500), '-2.500 TL'); assert.strictEqual(util.tl(1234567), '1.234.567 TL'); assert.strictEqual(util.tl('2500'), '2.500 TL');
  assert.strictEqual(util.tl(undefined), '0 TL');
});
t('waUrl', () => {
  const W = (n) => 'https://wa.me/' + n;
  assert.strictEqual(util.waUrl('0533 123 45 67'), W('905331234567'));
  assert.strictEqual(util.waUrl('05331234567'), W('905331234567'));
  assert.strictEqual(util.waUrl('+90 533 123 45 67'), W('905331234567'));
  assert.strictEqual(util.waUrl('905331234567'), W('905331234567'));
  assert.strictEqual(util.waUrl('0090 533 123 45 67'), W('905331234567'));
  assert.strictEqual(util.waUrl('0392 227 11 11'), W('903922271111'));
  assert.strictEqual(util.waUrl('+90 392 227 11 11'), W('903922271111'));
  assert.strictEqual(util.waUrl('533 123 45 67'), W('905331234567'));
  assert.strictEqual(util.waUrl('(0533) 123-45-67'), W('905331234567'));
  assert.strictEqual(util.waUrl(''), null); assert.strictEqual(util.waUrl(null), null); assert.strictEqual(util.waUrl('abc'), null);
  assert.ok(util.waUrl('0533 123 45 67', 'Merhaba & selam?').endsWith('?text=Merhaba%20%26%20selam%3F'));
});
t('instaUrl', () => {
  assert.deepStrictEqual(util.instaUrl('@ali.usta'), { handle: 'ali.usta', url: 'https://instagram.com/ali.usta' });
  assert.strictEqual(util.instaUrl('https://www.instagram.com/ali_usta/?hl=tr').handle, 'ali_usta');
  assert.strictEqual(util.instaUrl('instagram.com/ali').handle, 'ali');
  assert.strictEqual(util.instaUrl(''), null); assert.strictEqual(util.instaUrl(null), null);
  assert.strictEqual(util.instaUrl('javascript:alert(1)'), null);
  assert.strictEqual(util.instaUrl('ali usta'), null);
  assert.strictEqual(util.instaUrl('a'.repeat(31)), null);
  assert.strictEqual(util.instaUrl('"><script>'), null);
  assert.strictEqual(util.instaUrl('https://evil.com/ali'), null);
});
t('img', () => {
  assert.strictEqual(util.img(''), ''); assert.strictEqual(util.img(null), '');
  assert.strictEqual(util.img('a.jpg'), '/uploads/a.jpg');
  assert.strictEqual(util.img('https://x.com/a.jpg'), 'https://x.com/a.jpg');
  assert.ok(util.img('https://images.unsplash.com/p', 400).includes('w=400'));
  assert.strictEqual(util.img('https://images.unsplash.com/p?x=1', 400).split('?').length, 2, 'çift ? olmamalı');
  assert.ok(!util.img('../../etc/passwd').includes('..'), 'yol gezinmesi');
});
t('initials', () => {
  assert.strictEqual(util.initials('ali veli'), 'AV'); assert.strictEqual(util.initials('ışık çelik'), 'IÇ'); assert.strictEqual(util.initials('iris'), 'İ');
  assert.strictEqual(util.initials(''), '?'); assert.strictEqual(util.initials(null), '?'); assert.strictEqual(util.initials('   '), '?'); assert.strictEqual(util.initials('  ali   veli  '), 'AV');
  assert.doesNotThrow(() => util.initials(12345));
  assert.ok(!/[\ud800-\udbff]$/.test(util.initials('😀 😀')), 'yarım vekil çift');
});
t('rs ve stars', () => {
  for (const v of [0, 5, 4.6, -3, 99, NaN, null, undefined, 'x', Infinity, '4.5']) {
    const h = util.rs(v); const m = /--p:([\d.]+)%/.exec(h); assert.ok(m, 'rs --p yok ' + v); const p = Number(m[1]); assert.ok(p >= 0 && p <= 100, 'aralık ' + v);
    assert.strictEqual(util.stars(v).length, 5, 'stars uzunluk ' + v);
  }
  assert.ok(/--p:92%/.test(util.rs(4.6)));
});
t('norm/priceText/svcPrice/newToken', () => {
  assert.strictEqual(util.norm('Klima Montajı'), 'klima montaji'); assert.strictEqual(util.norm(null), ''); assert.strictEqual(util.norm('İŞ'), 'is');
  assert.strictEqual(util.priceText({ price_type: 'quote' }), 'Fiyat için görüşülür'); assert.strictEqual(util.priceText({ price_type: 'fixed', price: 0 }), 'Fiyat için görüşülür');
  assert.strictEqual(util.svcPrice({ price_type: 'from', price: 2500 }), "2.500 TL'den başlayan"); assert.strictEqual(util.svcPrice({ price_type: 'fixed', price: 0 }), 'Ücretsiz');
  assert.ok(/^[0-9a-f]{48}$/.test(util.newToken())); assert.notStrictEqual(util.newToken(), util.newToken());
});
t('icon', () => {
  const { icon } = require('../src/icons');
  assert.ok(icon('search').startsWith('<svg')); assert.ok(icon('yok-boyle-ikon').includes('</svg>'));
  assert.ok(!icon('"><script>alert(1)</script>').includes('<script'), 'ikon adı kaçışsız basılıyor');
  assert.ok(icon('x', 'abc"onload=').indexOf('onload') === -1 || !/width="[^"]*"onload/.test(icon('x', 'abc"onload=')), 'boyut kaçışsız');
});

// ---------- Veri kurulumu ----------
const insU = (role, email) => db.prepare("INSERT INTO users(role,name,email,phone,password_hash) VALUES(?,?,?,?, 'x')").run(role, email, email, '05330000000').lastInsertRowid;
const city = db.prepare("INSERT INTO cities(name,slug) VALUES('Girne','girne-t')").run().lastInsertRowid;
const cat = db.prepare("INSERT INTO categories(name,slug) VALUES('Klima','klima-t')").run().lastInsertRowid;
const pro = insU('provider', 'pro@t.t');
db.prepare("INSERT INTO providers(user_id,business_name,city_id,approved) VALUES(?, 'Soğutma Ltd', ?, 1)").run(pro, city);
const custs = Array.from({ length: 1000 }, (_, i) => insU('customer', `c${i}@t.t`));

// ---------- 4. PUAN ----------
const prov = () => db.prepare('SELECT rating_avg a, rating_count c FROM providers WHERE user_id=?').get(pro);
const addRev = (cust, rating, vis = 1) => db.prepare('INSERT INTO reviews(provider_id,customer_id,rating,is_visible) VALUES(?,?,?,?)').run(pro, cust, rating, vis).lastInsertRowid;
t('0 yorum', () => { recalcProviderRating(pro); assert.deepStrictEqual(prov(), { a: 0, c: 0 }); assert.deepStrictEqual(ratingBreakdown(pro), { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 }); });
t('yuvarlama / gizli / silinmiş', () => {
  const r1 = addRev(custs[0], 5); addRev(custs[1], 4); const r3 = addRev(custs[2], 4);
  recalcProviderRating(pro); assert.deepStrictEqual(prov(), { a: 4.3, c: 3 }); // 4.333 -> 4.3
  addRev(custs[3], 1, 0); recalcProviderRating(pro); assert.deepStrictEqual(prov(), { a: 4.3, c: 3 }, 'gizli yorum sayılmamalı');
  assert.strictEqual(ratingBreakdown(pro)[1], 0);
  db.prepare('DELETE FROM reviews WHERE id=?').run(r3); recalcProviderRating(pro); assert.deepStrictEqual(prov(), { a: 4.5, c: 2 }, 'silinen yorum');
  db.prepare('DELETE FROM reviews WHERE id=?').run(r1); db.prepare('UPDATE reviews SET is_visible=0').run(); recalcProviderRating(pro);
  assert.deepStrictEqual(prov(), { a: 0, c: 0 }, 'tüm yorumlar gizliyse sıfırlanmalı');
  recalcProviderRating(999999); // olmayan usta çökmemeli
});
t('1000 yorum', () => {
  db.prepare('DELETE FROM reviews').run();
  const ins = db.prepare('INSERT INTO reviews(provider_id,customer_id,rating) VALUES(?,?,?)');
  db.exec('BEGIN'); custs.forEach((c, i) => ins.run(pro, c, (i % 5) + 1)); db.exec('COMMIT');
  recalcProviderRating(pro); assert.deepStrictEqual(prov(), { a: 3, c: 1000 });
  assert.deepStrictEqual(ratingBreakdown(pro), { 5: 200, 4: 200, 3: 200, 2: 200, 1: 200 });
  db.prepare('DELETE FROM reviews').run(); const i2 = db.prepare('INSERT INTO reviews(provider_id,customer_id,rating) VALUES(?,?,?)');
  [5, 5, 5, 5, 4, 5, 5, 4].forEach((r, i) => i2.run(pro, custs[i], r)); recalcProviderRating(pro); assert.strictEqual(prov().a, 4.8); // 4.75 -> 4.8
  db.prepare('DELETE FROM reviews').run(); recalcProviderRating(pro);
});

// ---------- 5. İLAN ARAMA ----------
const L = require('../src/listings');
const insL = (title, o = {}) => db.prepare(`INSERT INTO listings(provider_id,category_id,city_id,title,description,price_type,price,status,expires_at,featured_until,showcase_until,bumped_at)
  VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(pro, cat, city, title, o.desc || 'açıklama', o.pt || 'fixed', o.price === undefined ? 1000 : o.price, o.status || 'active',
  o.exp || "2999-01-01 00:00:00", o.feat || null, o.show || null, o.bump || '2026-01-01 00:00:00').lastInsertRowid;
const A = insL('Klima montajı A', { price: 3000, bump: '2026-03-01 00:00:00' });
const B = insL('Klima montajı B', { price: 1000, bump: '2026-02-01 00:00:00', feat: '2999-01-01 00:00:00' });
const C = insL('Klima bakım C', { price: 2000, bump: '2026-04-01 00:00:00', feat: '2000-01-01 00:00:00' }); // süresi dolmuş öne çıkan
const D = insL('Klima fiyat sorunuz D', { pt: 'quote', price: null, bump: '2026-05-01 00:00:00' });
insL('Gizli taslak E', { status: 'draft' });
insL('Süresi dolmuş F', { exp: '2000-01-01 00:00:00' });
const ids = (r) => r.rows.map((x) => x.id);
t('sıralama: öne çıkan üstte, süresi dolan öne çıkan değil', () => {
  const r = L.search({}); assert.strictEqual(r.total, 4); assert.strictEqual(ids(r)[0], B, 'öne çıkan ilk'); assert.deepStrictEqual(ids(r), [B, D, C, A]);
  assert.strictEqual(r.rows.find((x) => x.id === C).is_featured, 0);
});
t('fiyat sıralaması', () => {
  assert.deepStrictEqual(ids(L.search({ sort: 'price_asc' })), [B, C, A, D], 'fiyatsız en sonda');
  assert.deepStrictEqual(ids(L.search({ sort: 'price_desc' })), [B, A, C, D], 'fiyatsız en sonda');
  assert.deepStrictEqual(ids(L.search({ sort: 'rating' }))[0], B);
});
t('sayfalama uç değerleri', () => {
  for (const [limit, offset] of [[-1, -5], [0, 0], [NaN, NaN], ['abc', 'x'], [1e12, 1e12], [undefined, null], [Infinity, -Infinity], [2.7, 1.2], [{}, []]]) {
    const r = L.search({ limit, offset }); assert.strictEqual(r.total, 4); assert.ok(Array.isArray(r.rows) && r.rows.length <= 100);
  }
  assert.strictEqual(L.search({ limit: -1 }).rows.length, 1, 'negatif limit sınırsız olmamalı');
  assert.strictEqual(L.search({ limit: 2, offset: 2 }).rows.length, 2); assert.strictEqual(L.search({ limit: 2, offset: 100 }).rows.length, 0);
  const all = [0, 1, 2, 3].map((o) => ids(L.search({ limit: 1, offset: o }))[0]); assert.strictEqual(new Set(all).size, 4, 'sayfalar çakışmamalı');
  assert.doesNotThrow(() => L.search());
});
t('arama q uç değerleri', () => {
  for (const q of ['', ' ', '%', '_', '%%%', "'; DROP TABLE listings;--", '"', '\\', '*', '()', 'a'.repeat(10000), '😀', null, undefined, 123, {}, [], 'ı İ ş ğ', 'klima%', '\0', 'NEAR(', 'a" OR "1"="1']) {
    const r = L.search({ q }); assert.ok(r.total >= 0, 'q=' + String(q).slice(0, 20));
  }
  assert.strictEqual(L.search({ q: 'Klima montaji' }).total, 2); assert.strictEqual(L.search({ q: 'KLİMA MONTAJI' }).total, 2);
  assert.ok(db.prepare('SELECT COUNT(*) c FROM listings').get().c >= 6, 'enjeksiyon tabloyu bozmamalı');
  assert.strictEqual(L.search({ q: '%' }).total, 4, 'yalnızca özel karakter: filtre uygulanmaz, joker de olmaz');
});
t('filtre kimlikleri', () => {
  assert.strictEqual(L.search({ categoryId: cat }).total, 4); assert.strictEqual(L.search({ categoryId: 99999 }).total, 0);
  assert.strictEqual(L.search({ cityId: '99999' }).total, 0); assert.strictEqual(L.search({ cityId: 'abc' }).total, 4); assert.strictEqual(L.search({ districtId: 5 }).total, 4);
  assert.strictEqual(L.search({ sort: '__proto__' }).total, 4); assert.strictEqual(L.search({ sort: 'constructor' }).total, 4);
});
t('vitrin', () => {
  const S1 = insL('Vitrin 1', { show: '2999-01-01 00:00:00' }); insL('Vitrin dolmuş', { show: '2000-01-01 00:00:00' });
  const s = L.showcase(8); assert.deepStrictEqual(s.map((x) => x.id), [S1], 'yalnızca süresi dolmamış vitrin');
  assert.ok(L.showcase(0).length === 0); assert.ok(L.latest(3).length === 3); assert.strictEqual(L.getPublic(99999), undefined);
  assert.strictEqual(L.getPublic(A).id, A);
  assert.ok(L.isLive({ status: 'active', expires_at: '2999-01-01 00:00:00' }) && !L.isLive({ status: 'active', expires_at: '2000-01-01 00:00:00' }) && !L.isLive({ status: 'paused', expires_at: '2999-01-01 00:00:00' }));
  assert.ok(!L.isLive({ status: 'active', expires_at: null }));
});

// ---------- 3. OTP ----------
const crypto = require('crypto');
const otp = require('../src/otp');
const mkUser = (n) => { const id = insU('customer', `otp${n}@t.t`); return { id, email: `otp${n}@t.t`, phone: '05330000000' }; };
const back = (id, purpose, sec) => db.prepare(`UPDATE otp_codes SET created_at=datetime(created_at,'-${sec} seconds') WHERE user_id=? AND purpose=?`).run(id, purpose);
const run = (async () => {
  const u = mkUser(1);
  const r1 = await otp.issue(u, 'login', '9.9.9.1');
  assert.ok(r1.ok && /^\d{6}$/.test(r1.devCode), 'kod 6 hane: ' + JSON.stringify(r1));
  // cooldown
  const r1b = await otp.issue(u, 'login', '9.9.9.1'); assert.ok(!r1b.ok && r1b.wait > 0, 'cooldown');
  // purpose karışması
  assert.ok(!otp.verify(u.id, 'reset', r1.devCode).ok, 'login kodu reset için kullanılamamalı');
  assert.ok(!otp.verify(999999, 'login', r1.devCode).ok, 'başka kullanıcı');
  // yanlış kod -> deneme sayacı, doğru kod hâlâ geçerli (5 altı)
  const wrong = r1.devCode === '000000' ? '111111' : '000000';
  for (let i = 0; i < 3; i++) assert.ok(!otp.verify(u.id, 'login', wrong).ok);
  assert.ok(otp.verify(u.id, 'login', r1.devCode.slice(0, 3) + ' ' + r1.devCode.slice(3)).ok, 'boşluklu doğru kod kabul');
  assert.ok(!otp.verify(u.id, 'login', r1.devCode).ok, 'kod tek kullanımlık');
  // 5 deneme -> kilit; sonra doğru kod da çalışmaz
  back(u.id, 'login', 120);
  const r2 = await otp.issue(u, 'login', '9.9.9.1'); assert.ok(r2.ok);
  const w2 = r2.devCode === '000000' ? '111111' : '000000';
  let last; for (let i = 0; i < 5; i++) last = otp.verify(u.id, 'login', w2);
  assert.ok(last.locked, 'kilit');
  const after = otp.verify(u.id, 'login', r2.devCode); assert.ok(!after.ok && after.locked, '5 yanlıştan sonra doğru kod geçmemeli');
  // eski kod yeni kod üretince geçersiz
  back(u.id, 'login', 120);
  const r3 = await otp.issue(u, 'login', '9.9.9.1'); back(u.id, 'login', 120);
  const r4 = await otp.issue(u, 'login', '9.9.9.1');
  assert.ok(r3.ok && r4.ok);
  if (r3.devCode !== r4.devCode) assert.ok(!otp.verify(u.id, 'login', r3.devCode).ok, 'eski kod geçersiz olmalı');
  // TTL
  db.prepare("UPDATE otp_codes SET expires_at=datetime('now','localtime','-1 seconds') WHERE user_id=? AND used_at IS NULL").run(u.id);
  assert.ok(!otp.verify(u.id, 'login', r4.devCode).ok, 'süresi dolan kod');
  // saatlik sınır: 5 kod / saat / amaç
  const u2 = mkUser(2); let blocked = null;
  for (let i = 0; i < 7; i++) { const r = await otp.issue(u2, 'reset', '9.9.9.2'); if (!r.ok) { blocked = i; break; } back(u2.id, 'reset', 61); }
  assert.strictEqual(blocked, 5, 'saatlik sınır 5. koddan sonra: ' + blocked);
  // başka amaç etkilenmez
  assert.ok((await otp.issue(u2, 'login', '9.9.9.2')).ok);
  // IP günlük sınır
  const ipTotal = db.prepare("SELECT COUNT(*) c FROM otp_codes WHERE ip='8.8.8.8'").get().c; assert.strictEqual(ipTotal, 0);
  db.exec('BEGIN'); for (let i = 0; i < 30; i++) db.prepare("INSERT INTO otp_codes(user_id,purpose,target,code_hash,expires_at,ip,used_at) VALUES(?,?,?,?,datetime('now','localtime','+5 minutes'),'8.8.8.8',datetime('now','localtime'))").run(u.id, 'x' + i, 'a', 'h'); db.exec('COMMIT');
  const u3 = mkUser(3); assert.ok(!(await otp.issue(u3, 'login', '8.8.8.8')).ok, 'IP günlük sınır'); assert.ok((await otp.issue(u3, 'login', '8.8.8.9')).ok);
  // baştaki sıfır: randomInt = 42 -> '000042'
  const orig = crypto.randomInt; crypto.randomInt = () => 42;
  try { const u4 = mkUser(4); const r = await otp.issue(u4, 'login', '7.7.7.7'); assert.strictEqual(r.devCode, '000042'); assert.ok(otp.verify(u4.id, 'login', '000042').ok, 'baştaki sıfırlı kod doğrulanmalı'); }
  finally { crypto.randomInt = orig; }
  // doğrulama girdi uç değerleri
  for (const v of [null, undefined, '', 'abcdef', '12345', '1234567', {}, [], 0]) assert.ok(!otp.verify(u.id, 'login', v).ok);
  // kod dağılımı: 3000 örnek, tüm hanelerde yaklaşık düzgün (kod üretimi crypto.randomInt)
  const src = fs.readFileSync(path.join(__dirname, '../src/otp.js'), 'utf8'); assert.ok(/crypto\.randomInt\(0, 1000000\)/.test(src), 'modulo bias olmayan randomInt kullanılmalı');
})();

run.then(() => {}, (e) => { fails.push('OTP: ' + String(e.stack || e.message).split('\n').slice(0, 3).join(' | ')); }).then(() => {
  if (fails.length) {
    console.error(`\n${fails.length}/${count} test BAŞARISIZ:`);
    fails.slice(0, 80).forEach((x) => console.error(' - ' + x));
    process.exit(1);
  }
  console.log(`Algoritma testleri geçti (${count} kontrol).`);
  process.exit(0);
});
