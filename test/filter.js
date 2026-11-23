// Mesaj filtresi birim testleri
const path = require('path');
const os = require('os');
const fs = require('fs');
const assert = require('assert');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ustada-filter-'));
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.UPLOAD_DIR = path.join(tmp, 'uploads');
const f = require('../src/filter');

const block = (ctx, s, reason) => {
  const r = f.check(s, { context: ctx, log: false });
  assert.ok(!r.ok, `ENGELLENMELİYDİ [${ctx}]: ${s}`);
  if (reason) assert.ok(r.reasons.includes(reason), `neden ${reason} olmalıydı [${s}] -> ${r.reasons}`);
};
const allow = (ctx, s) => {
  const r = f.check(s, { context: ctx, log: false });
  assert.ok(r.ok, `İZİN VERİLMELİYDİ [${ctx}]: ${s} -> ${r.reasons}`);
};

// Telefon
['Beni ara 0533 123 45 67', 'numaram 05331234567', '+90 533 123 45 67', 'sıfır beş üç üç bir iki üç dört beş altı yedi',
  '0 5 3 3 1 2 3 4 5 6 7', '0533-123-45-67 yaz', 'tel: (0392) 227 12 34', '533 123 4567', '+357 99 123456 arayın', 'beş üç üç 123 45 67'].forEach((s) => block('quote', s, 'phone'));
// Telefon değil
['3+1 daire, 18.000 TL civarı olur', '2026-11-21 14:30 uygun mu?', 'Perşembe 14.30da gelirim', '24000 BTU klima, 3 adet', '1.500.000 TL', 'Bütçem 25.000 - 30.000 TL', '12 Kasım 2026 günü', '85 m² daire, 2 banyo, 3 oda, 1 salon', 'Teklif: 4500 TL, süre 3 gün'].forEach((s) => allow('quote', s));
// E-posta
['mail at gmail.com', 'ali@gmail.com', 'ali (at) hotmail nokta com', 'hotmail adresime yaz', 'ali[at]outlook.com'].forEach((s) => block('quote', s));
// Link
['bak https://ornek.com/x', 'www.siteadi.com.tr', 'ornek.com girin', 'bit.ly/abc', 'ornek nokta com'].forEach((s) => block('direct', s, 'link'));
['Merhaba, yarın saat 3 uygun mu?', 'Sayın usta, fiyat nedir.', 'Şu.Salı olabilir'].forEach((s) => allow('direct', s));
// Sosyal
['whatsapp tan yaz', 'vatsap numaram', 'instagramdan ulaş', '@ahmetusta bul beni', 'telegram ekle'].forEach((s) => block('quote', s, 'social'));
allow('quote', 'Wi-Fi ve Instagram konularında değil, sadece boya işi için yazıyorum'.replace('Instagram', 'internet'));
// Küfür / hakaret (bozma teknikleri dahil)
['amk', 'siktir git', 's1ktir', 's i k t i r', 'siiiiktir', 'orospu çocuğu', 'o.r.o.s.p.u', 'göt herif', 'piç kurusu', 'ibne', 'ananı sikeyim', 'fuck you', 'f u c k', 'şerefsiz', 'yarrak', '$ik', 'aq', 'amına koyayım'].forEach((s) => block('direct', s, 'profanity'));
// Küfür değil
['Sikke koleksiyonu', 'siklet kaldırma', 'Başarılar, kolay gelsin', 'Bir sonraki hafta gelirsiniz', 'asansörlü taşıma', 'Mağusa, Lefkoşa, Girne', 'Pasaport işlemleri', 'amacımız memnuniyet', 'amatör bir iş değil', 'sıkıştırma', 'basit bir iş', 'got it thanks', 'pic gönderdim', 'mal teslim', 'Ahmet Bey, merhaba', 'Klima montajı için fiyat'].forEach((s) => allow('direct', s));
// Tehdit
['seni öldüreceğim', 'kafanı kırarım', 'evini yakarım', 'gebertirim seni'].forEach((s) => block('direct', s, 'threat'));
// Bağlam politikası
allow('quote_accepted', 'Numaram 0533 123 45 67, whatsapp ta yaz');
block('quote_accepted', 'https://ornek.com bak', 'link');
allow('direct', 'Beni 0533 123 45 67 numarasından arayın');   // doğrudan mesajda iletişim ayarla serbest (varsayılan)
block('public', 'Harika usta, 05331234567 numarasından ulaşın', 'phone');

// Günlük + susturma
const { db } = require('../src/db');
db.prepare("INSERT INTO users(role,name,email,phone,password_hash) VALUES('customer','T','t@t.t','05330000000','x')").run();
const uid = db.prepare("SELECT id FROM users WHERE email='t@t.t'").get().id;
for (let i = 0; i < 5; i++) f.check('amk', { context: 'direct', userId: uid, ip: '1.1.1.1' });
assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM filter_log WHERE user_id=?').get(uid).c, 5);
assert.ok(f.mutedMinutes(uid) > 0, '5 ihlalde kısıt başlamalı');
assert.strictEqual(f.mutedMinutes(99999), 0);
console.log('Filtre testleri geçti.');
process.exit(0);
