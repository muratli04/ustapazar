// Demo verisi: node src/seed.js  (veritabanı boşsa app.js de otomatik çalıştırır)
const bcrypt = require('bcryptjs');
const { db } = require('./db');
const { slugify } = require('./util');

const CITIES = {
  'İstanbul': ['Kadıköy', 'Beşiktaş', 'Üsküdar', 'Ataşehir', 'Kağıthane', 'Esenler', 'Pendik', 'Başakşehir', 'Bakırköy', 'Şişli'],
  'Ankara': ['Çankaya', 'Keçiören', 'Yenimahalle', 'Etimesgut', 'Mamak'],
  'İzmir': ['Konak', 'Karşıyaka', 'Bornova', 'Buca', 'Torbalı'],
  'Bursa': ['Osmangazi', 'Nilüfer', 'Yıldırım'],
  'Antalya': ['Muratpaşa', 'Konyaaltı', 'Kepez'],
  'Uşak': ['Merkez', 'Banaz', 'Eşme'],
};

const CATEGORIES = [
  ['Ev Hizmetleri', 'Ev Temizliği', 80], ['Ev Hizmetleri', 'Ofis Temizliği', 90],
  ['Ev Hizmetleri', 'Koltuk Yıkama', 60], ['Ev Hizmetleri', 'Halı Yıkama', 50],
  ['Tadilat', 'Boya Badana', 120], ['Tadilat', 'Fayans Döşeme', 110],
  ['Tadilat', 'Parke Döşeme', 100], ['Tadilat', 'Alçıpan', 100],
  ['Tadilat', 'Mutfak Dolabı', 120], ['Tadilat', 'Tesisat (Su)', 70],
  ['Tadilat', 'Elektrikçi', 70], ['Tadilat', 'Kombi Bakımı', 60],
  ['Nakliyat', 'Evden Eve Nakliyat', 150], ['Nakliyat', 'Pikap Nakliye', 60],
  ['Özel Ders', 'Direksiyon Dersi', 70], ['Özel Ders', 'Matematik Özel Ders', 50],
  ['Özel Ders', 'İngilizce Özel Ders', 50], ['Özel Ders', 'Gitar Dersi', 40],
  ['Organizasyon', 'Düğün Fotoğrafçısı', 130], ['Organizasyon', 'DJ', 90],
  ['Teknik', 'Bilgisayar Tamiri', 50], ['Teknik', 'Klima Montajı', 70],
  ['Teknik', 'Uydu / TV Kanal Ayarı', 40], ['Sağlık & Güzellik', 'Diyetisyen', 60],
];

const PACKAGES = [
  ['listing', 'Standart ilan - 30 gün', 'İlanın 30 gün boyunca arama sonuçlarında yayında kalır.', 30, 149, 1],
  ['listing', 'Standart ilan - 90 gün', '3 ay yayın, %25 indirimli.', 90, 349, 2],
  ['featured', 'Öne çıkan - 7 gün', 'Kategori ve şehir aramalarında en üstte, "Öne çıkan" rozetiyle.', 7, 199, 3],
  ['featured', 'Öne çıkan - 30 gün', '30 gün boyunca en üst sıralarda.', 30, 599, 4],
  ['showcase', 'Ana sayfa vitrini - 7 gün', 'İlanın ana sayfadaki vitrin alanında görünür.', 7, 399, 5],
  ['bump', 'Yukarı taşı', 'İlanın tarihini yeniler, listede en üste çıkar (tek seferlik).', 0, 49, 6],
];

// Demo ilanlar: [usta e-postası, kategori, başlık, açıklama, fiyat tipi, fiyat, birim, ilçeler, öne çıkan gün, vitrin gün]
const LISTINGS = [
  ['usta@ustapazar.local', 'boya-badana', 'Daire boya badana - temiz, hızlı, garantili işçilik', '3+1 daireler için malzeme dahil komple boya. Eşyalar örtülür, iş sonrası temizlik yapılır. Marshall, Filli Boya, Jotun ile çalışıyoruz.', 'from', 12000, 'daire', ['kadikoy', 'atasehir', 'uskudar'], 7, 7],
  ['usta@ustapazar.local', 'alcipan', 'Alçıpan asma tavan ve bölme duvar', 'Asma tavan, gizli ışık bandı, bölme duvar uygulamaları. Ücretsiz keşif.', 'from', 450, 'm²', ['kadikoy'], 0, 0],
  ['temizlik@ustapazar.local', 'ev-temizligi', 'Detaylı ev temizliği - 2 kişilik ekip', 'Mutfak, banyo, cam, dolap içleri dahil detaylı temizlik. Malzemeler bizden.', 'fixed', 2500, 'gün', ['besiktas', 'sisli'], 30, 0],
  ['temizlik@ustapazar.local', 'koltuk-yikama', 'Yerinde koltuk yıkama', 'Profesyonel makinelerle yerinde koltuk ve yatak yıkama.', 'from', 900, 'takım', [], 0, 0],
  ['nakliyat@ustapazar.local', 'evden-eve-nakliyat', 'Asansörlü evden eve nakliyat - sigortalı', 'Ambalaj, söküm-takım, asansörlü taşıma. Şehir içi ve şehirler arası.', 'quote', null, null, [], 0, 7],
];

function seed() {
  const has = db.prepare('SELECT COUNT(*) c FROM users').get().c;
  if (has > 0) return false;

  const tx = db.transaction(() => {
    const insCity = db.prepare('INSERT INTO cities(name,slug) VALUES(?,?)');
    const insDist = db.prepare('INSERT INTO districts(city_id,name,slug) VALUES(?,?,?)');
    for (const [city, dists] of Object.entries(CITIES)) {
      const cid = insCity.run(city, slugify(city)).lastInsertRowid;
      for (const d of dists) insDist.run(cid, d, slugify(d));
    }
    const insCat = db.prepare('INSERT INTO categories(group_name,name,slug,quote_fee,description) VALUES(?,?,?,?,?)');
    for (const [g, n, fee] of CATEGORIES) {
      insCat.run(g, n, slugify(n), fee, `${n} için güvenilir profesyonellerden ücretsiz teklif al, karşılaştır, en uygununu seç.`);
    }

    const hash = (p) => bcrypt.hashSync(p, 10);
    const insUser = db.prepare('INSERT INTO users(role,name,email,phone,password_hash) VALUES(?,?,?,?,?)');
    insUser.run('admin', 'Yönetici', 'admin@ustapazar.local', '05000000000', hash('admin123'));
    const cust = insUser.run('customer', 'Ayşe Yılmaz', 'musteri@ustapazar.local', '05551112233', hash('demo123')).lastInsertRowid;

    const ist = db.prepare("SELECT id FROM cities WHERE slug='istanbul'").get().id;
    const catId = (slug) => db.prepare('SELECT id FROM categories WHERE slug=?').get(slug).id;
    const insProv = db.prepare('INSERT INTO providers(user_id,business_name,bio,city_id,years_experience,balance,approved) VALUES(?,?,?,?,?,?,1)');
    const insPC = db.prepare('INSERT INTO provider_categories VALUES(?,?)');
    const insPCity = db.prepare('INSERT INTO provider_cities VALUES(?,?)');
    const insTx = db.prepare("INSERT INTO transactions(provider_id,amount,type,note) VALUES(?,?,'topup','Açılış bakiyesi')");

    const pros = [
      ['Mehmet Usta', 'usta@ustapazar.local', 'Usta Boya Dekorasyon', '15 yıllık tecrübeyle boya, badana ve alçı işleri. Temiz ve zamanında teslim.', 15, ['boya-badana', 'alcipan']],
      ['Zeynep Kaya', 'temizlik@ustapazar.local', 'Pırıl Temizlik', 'Ev ve ofis temizliğinde sigortalı, eğitimli ekip.', 6, ['ev-temizligi', 'ofis-temizligi', 'koltuk-yikama']],
      ['Ali Demir', 'nakliyat@ustapazar.local', 'Demir Nakliyat', 'Asansörlü, sigortalı evden eve nakliyat. Ambalaj dahil.', 10, ['evden-eve-nakliyat', 'pikap-nakliye']],
    ];
    for (const [name, email, biz, bio, yrs, cats] of pros) {
      const uid = insUser.run('provider', name, email, '0553' + Math.floor(1000000 + Math.random() * 8999999), hash('demo123')).lastInsertRowid;
      insProv.run(uid, biz, bio, ist, yrs, 1000);
      insTx.run(uid, 1000);
      insPCity.run(uid, ist);
      for (const c of cats) insPC.run(uid, catId(c));
    }

    const insPkg = db.prepare('INSERT INTO packages(type,name,description,days,price,sort) VALUES(?,?,?,?,?,?)');
    PACKAGES.forEach((p) => insPkg.run(...p));
    const plus = (d) => (d ? db.prepare(`SELECT datetime('now','localtime','+${d} days') t`).get().t : null);
    const insL = db.prepare(`INSERT INTO listings(provider_id,category_id,city_id,title,description,price_type,price,price_unit,status,expires_at,featured_until,showcase_until)
      VALUES(?,?,?,?,?,?,?,?,'active',datetime('now','localtime','+30 days'),?,?)`);
    const insLD = db.prepare("INSERT INTO listing_districts SELECT ?, id FROM districts WHERE city_id=? AND slug=?");
    for (const [email, catSlug, title, desc, pt, price, unit, dists, feat, show] of LISTINGS) {
      const uid = db.prepare('SELECT id FROM users WHERE email=?').get(email).id;
      db.prepare('UPDATE providers SET free_used=1, whatsapp=(SELECT phone FROM users WHERE id=?) WHERE user_id=?').run(uid, uid);
      const lid = insL.run(uid, catId(catSlug), ist, title, desc, pt, price, unit, plus(feat), plus(show)).lastInsertRowid;
      dists.forEach((d) => insLD.run(lid, ist, d));
    }

    const kad = db.prepare("SELECT id FROM districts WHERE slug='kadikoy'").get().id;
    db.prepare('INSERT INTO requests(customer_id,category_id,city_id,district_id,details,when_text,budget) VALUES(?,?,?,?,?,?,?)')
      .run(cust, catId('boya-badana'), ist, kad, '3+1 daire, tavanlar dahil tüm odalar boyanacak. Boya malzemesi ustadan olsun.', '2 hafta içinde', '15.000 - 25.000 TL');
  });
  tx();
  return true;
}

module.exports = { seed };
if (require.main === module) {
  console.log(seed() ? 'Demo verisi yüklendi.' : 'Veritabanı zaten dolu, seed atlandı.');
}
