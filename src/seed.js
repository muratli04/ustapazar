// KKTC demo verisi: node src/seed.js  (veritabanı boşsa app.js de otomatik çalıştırır)
// Demo görselleri gerçek fotoğraf değildir; src/demo-images.js SVG sahneleri üretir (demo-photos/ klasörüne konan fotoğraflar önceliklidir).
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const { db, uploadDir, recalcProviderRating } = require('./db');
const { slugify } = require('./util');
const { demoImage, demoAvatar } = require('./demo-images');

const CITIES = {
  'Lefkoşa': ['Dereboyu', 'Gönyeli', 'Hamitköy', 'Kumsal', 'Küçükkaymaklı', 'Yenikent', 'Surlariçi', 'Ortaköy', 'Haspolat', 'Alayköy', 'Kermiya'],
  'Girne': ['Girne Merkez', 'Karaoğlanoğlu', 'Alsancak', 'Lapta', 'Çatalköy', 'Esentepe', 'Ozanköy', 'Bellapais', 'Edremit', 'Karşıyaka'],
  'Gazimağusa': ['Mağusa Merkez', 'Tuzla', 'Mutluyaka', 'Çanakkale', 'Yeni Boğaziçi', 'Sakarya', 'Gülseren', 'Salamis'],
  'Güzelyurt': ['Güzelyurt Merkez', 'Yeşilırmak', 'Serdarlı', 'Gaziveren'],
  'İskele': ['İskele Merkez', 'Long Beach', 'Boğaz', 'Bafra', 'Yeni Erenköy', 'Mehmetçik'],
  'Lefke': ['Lefke Merkez', 'Yeşilyurt', 'Gemikonağı'],
};

// [grup, ad, teklif ücreti TL]
const CATEGORIES = [
  ['Ev Hizmetleri', 'Ev Temizliği', 80], ['Ev Hizmetleri', 'Villa Temizliği', 100], ['Ev Hizmetleri', 'Ofis Temizliği', 90],
  ['Ev Hizmetleri', 'Koltuk Yıkama', 60], ['Ev Hizmetleri', 'Haşere İlaçlama', 70],
  ['Tadilat', 'Boya Badana', 120], ['Tadilat', 'Fayans Döşeme', 110], ['Tadilat', 'Alçıpan', 100],
  ['Tadilat', 'Mutfak Dolabı', 120], ['Tadilat', 'Marangoz', 100], ['Tadilat', 'Alüminyum Doğrama', 100],
  ['Tadilat', 'Çatı ve Yalıtım', 110], ['Tadilat', 'Tesisat (Su)', 70], ['Tadilat', 'Elektrikçi', 70],
  ['Klima & Enerji', 'Klima Montaj ve Servis', 70], ['Klima & Enerji', 'Güneş Enerjisi (Solar)', 150],
  ['Klima & Enerji', 'Jeneratör ve UPS', 90], ['Klima & Enerji', 'Su Tankı ve Hidrofor', 70],
  ['Bahçe & Havuz', 'Havuz Bakımı', 90], ['Bahçe & Havuz', 'Bahçe ve Peyzaj', 90], ['Bahçe & Havuz', 'Ağaç Budama', 60],
  ['Nakliyat', 'Evden Eve Nakliyat', 150], ['Nakliyat', 'Pikap Nakliye', 60],
  ['Özel Ders', 'İngilizce Özel Ders', 50], ['Özel Ders', 'Matematik Özel Ders', 50], ['Özel Ders', 'Direksiyon Dersi', 70], ['Özel Ders', 'Gitar Dersi', 40],
  ['Organizasyon', 'Düğün Fotoğrafçısı', 130], ['Organizasyon', 'DJ', 90],
  ['Teknik', 'Bilgisayar Tamiri', 50], ['Teknik', 'Güvenlik Kamerası', 80], ['Teknik', 'Uydu / TV Kanal Ayarı', 40],
  ['Oto', 'Oto Elektrik', 70], ['Oto', 'Oto Yıkama (Yerinde)', 40],
  ['Sağlık & Güzellik', 'Diyetisyen', 60],
  // Randevu sistemini kullanan işletme türleri
  ['Sağlık & Güzellik', 'Kuaför', 40],
  ['Sağlık & Güzellik', 'Berber', 40],
  ['Sağlık & Güzellik', 'Güzellik Salonu', 50],
  ['Sağlık & Güzellik', 'Tırnak ve Kirpik', 40],
  ['Sağlık & Güzellik', 'Masaj ve Spa', 50],
  ['Sağlık & Güzellik', 'Diş Hekimi', 100],
  ['Sağlık & Güzellik', 'Psikolog ve Terapist', 80],
  ['Sağlık & Güzellik', 'Fizyoterapist', 70],
  ['Evcil Hayvan', 'Veteriner', 70],
  ['Evcil Hayvan', 'Pet Kuaför', 40],
  ['Oto', 'Oto Servis', 70],
  ['Oto', 'Lastik ve Balans', 50],
  ['Danışmanlık', 'Avukat', 120],
  ['Danışmanlık', 'Mali Müşavir / Muhasebe', 90],
];

const PACKAGES = [
  ['listing', 'Standart ilan - 30 gün', 'İlanın 30 gün boyunca arama sonuçlarında yayında kalır.', 30, 149, 1],
  ['listing', 'Standart ilan - 90 gün', '3 ay yayın, %25 indirimli.', 90, 349, 2],
  ['featured', 'Öne çıkan - 7 gün', 'Kategori ve şehir aramalarında en üstte, "Öne çıkan" rozetiyle.', 7, 199, 3],
  ['featured', 'Öne çıkan - 30 gün', '30 gün boyunca en üst sıralarda.', 30, 599, 4],
  ['showcase', 'Ana sayfa vitrini - 7 gün', 'İlanın ana sayfadaki vitrin alanında görünür.', 7, 399, 5],
  ['bump', 'Yukarı taşı', 'İlanın tarihini yeniler, listede en üste çıkar (tek seferlik).', 0, 49, 6],
];

// Demo ustalar
// [ad, e-posta, firma, slogan, bio, tecrübe, şehir, kategoriler, hizmet şehirleri, tema, portföy başlıkları]
const PROS = [
  ['Hasan Usta', 'usta@ustapazar.local', 'Akdeniz Boya & Dekorasyon', 'Villa ve daire boyasında temiz, hızlı, garantili işçilik',
    'Lefkoşa ve çevresinde 18 yıldır boya, badana ve alçı işleri yapıyoruz. Marshall, Filli Boya ve Jotun ile çalışıyoruz. Eşyalarınızı örter, iş bitiminde temizlik yaparız. Ücretsiz keşif.',
    18, 'lefkosa', ['boya-badana', 'alcipan'], ['lefkosa', 'girne'], 'boya',
    ['Gönyeli 3+1 daire komple boya', 'Girne villa dış cephe', 'Alçıpan asma tavan ve led bant', 'Yenikent salon dekoratif boya', 'Ofis boya badana (hafta sonu teslim)']],
  ['Emine Hanım', 'temizlik@ustapazar.local', 'Pırıl Temizlik Girne', 'Villa, daire ve Airbnb temizliğinde güvenilir ekip',
    'Girne ve İskele bölgesinde sigortalı, eğitimli ekibimizle villa, daire, ofis ve kısa dönem kiralık (Airbnb) temizliği yapıyoruz. Temizlik malzemeleri bizden.',
    9, 'girne', ['ev-temizligi', 'villa-temizligi', 'ofis-temizligi', 'koltuk-yikama'], ['girne', 'iskele'], 'temizlik',
    ['Esentepe villa detaylı temizlik', 'Koltuk ve yatak yıkama', 'İnşaat sonrası temizlik', 'Airbnb apartman hazırlık']],
  ['Ali Karaman', 'nakliyat@ustapazar.local', 'Karaman Nakliyat', 'Asansörlü, sigortalı evden eve nakliyat',
    'Kıbrıs genelinde evden eve nakliyat. Ambalaj, söküm-takım, asansörlü taşıma. Lefkoşa-Girne-Mağusa arası her gün sefer.',
    14, 'lefkosa', ['evden-eve-nakliyat', 'pikap-nakliye'], ['lefkosa', 'girne', 'gazimagusa', 'guzelyurt'], 'nakliyat',
    ['Lefkoşa – Girne 3+1 taşıma', 'Asansörlü mobilya indirme', 'Ofis taşıma', 'Ambalaj ve paketleme']],
  ['Serkan Aydın', 'serkan@ustapazar.local', 'Serkan Klima & Soğutma', 'Yazın klimasız kalma: aynı gün servis',
    'Gazimağusa ve İskele bölgesinde klima montajı, gaz dolumu, bakım ve arıza servisi. Tüm marka ve modeller. Yaz aylarında aynı gün servis.',
    11, 'gazimagusa', ['klima-montaj-ve-servis', 'elektrikci'], ['gazimagusa', 'iskele'], 'klima',
    ['Inverter klima montajı', 'Mutluyaka site klima bakımı', 'Multi split sistem kurulumu', 'Gaz dolumu ve kaçak tespiti']],
  ['Cemil Ersoy', 'cemil@ustapazar.local', 'Güneş Enerji KKTC', 'Elektrik faturanıza son: çatı tipi güneş enerjisi',
    'Konut ve işyerleri için çatı tipi solar sistem, akülü sistem ve güneşli su ısıtıcı kurulumu. Ücretsiz keşif ve geri dönüş süresi hesabı. 120+ kurulum.',
    8, 'lefkosa', ['gunes-enerjisi-solar', 'jenerator-ve-ups'], ['lefkosa', 'girne', 'gazimagusa', 'guzelyurt', 'lefke'], 'solar',
    ['5 kW çatı tipi solar sistem', 'Akülü sistem kurulumu', 'Villa çatı paneli', 'Güneşli su ısıtıcı']],
  ['Derya Polat', 'derya@ustapazar.local', 'Mavi Havuz Bakım', 'Havuzunuz tertemiz, siz sadece yüzün',
    'Villa ve site havuzları için haftalık bakım, kimyasal dengeleme, filtre ve pompa servisi. Girne ve İskele sahil şeridinde 60+ havuz bakımı yapıyoruz. Bahçe düzenleme de yaparız.',
    7, 'girne', ['havuz-bakimi', 'bahce-ve-peyzaj'], ['girne', 'iskele'], 'havuz',
    ['Lapta villa havuz bakımı', 'Filtre ve pompa yenileme', 'Bahçe peyzaj düzenleme', 'Long Beach site havuzu']],
  ['Mustafa Özer', 'mustafa@ustapazar.local', 'Özer Tesisat & Su', 'Su kaçağı, tesisat ve hidrofor çözümleri',
    'Güzelyurt ve Lefke bölgesinde su tesisatı, kaçak tespiti, hidrofor ve su tankı montajı. Bölgeye aynı gün gelirim.',
    16, 'guzelyurt', ['tesisat-su', 'su-tanki-ve-hidrofor'], ['guzelyurt', 'lefke', 'lefkosa'], 'tesisat',
    ['Banyo komple tesisat yenileme', 'Hidrofor montajı', 'Su tankı yerleştirme']],
  ['Burak Yıldız', 'burak@ustapazar.local', 'Bellapais Fotoğrafçılık', 'Düğün, nişan ve etkinliklerinizi sanata çeviriyoruz',
    'Girne merkezli düğün, nişan, bebek ve etkinlik fotoğrafçısı. Dron çekimi opsiyonu. Albüm ve tüm ham dosyalar teslim.',
    10, 'girne', ['dugun-fotografcisi', 'dj'], ['girne', 'lefkosa', 'gazimagusa', 'iskele'], 'foto',
    ['Bellapais Manastırı düğün çekimi', 'Plaj nişan çekimi', 'Dron ile düğün', 'Kına gecesi']],
  ['Selin Arı', 'selin@ustapazar.local', 'Selin İngilizce Özel Ders', 'Konuşarak öğreten İngilizce: çocuk, YDS ve iş İngilizcesi',
    'Lefkoşa’da yüz yüze ve online İngilizce özel ders. İlkokuldan yetişkine, IELTS/TOEFL hazırlığı ve iş İngilizcesi. İlk ders deneme.',
    12, 'lefkosa', ['ingilizce-ozel-ders', 'matematik-ozel-ders'], ['lefkosa', 'girne'], 'ders',
    ['Grup dersi', 'IELTS hazırlık kursu', 'Çocuklar için oyunla İngilizce']],
  ['İsmail Kaya', 'ismail@ustapazar.local', 'Kaya Marangoz & Mutfak', 'Ölçüye özel mutfak dolabı, gardırop ve doğrama',
    'Gazimağusa ve Lefkoşa’da ölçüye özel mutfak dolabı, gömme dolap, kapı ve alüminyum doğrama. Keşif ve 3D çizim ücretsiz, 2 yıl işçilik garantisi.',
    20, 'gazimagusa', ['mutfak-dolabi', 'marangoz', 'aluminyum-dograma'], ['gazimagusa', 'lefkosa', 'iskele'], 'marangoz',
    ['Akrilik mutfak dolabı', 'Gömme gardırop', 'Alüminyum cam balkon', 'Ceviz TV ünitesi', 'Banyo dolabı']],
];

const CUSTOMERS = [
  ['Ayşe Demirel', 'musteri@ustapazar.local'], ['Hüseyin Altan', 'huseyin@ustapazar.local'], ['Derya Çelik', 'derya.c@ustapazar.local'],
  ['Cenk Tunç', 'cenk@ustapazar.local'], ['Gülay Başaran', 'gulay@ustapazar.local'], ['Murat Soyer', 'murat@ustapazar.local'],
  ['Neslihan Koç', 'neslihan@ustapazar.local'], ['Ozan Er', 'ozan@ustapazar.local'],
];

// usta e-postası -> [[müşteri indeksi, puan, yorum, usta cevabı?]]
const REVIEWS = {
  'usta@ustapazar.local': [
    [0, 5, 'Gönyeli’deki 3+1 dairemizi 3 günde bitirdi. Eşyaları örttü, hiçbir leke bırakmadı. Kesinlikle tavsiye ederim.', 'Teşekkür ederiz Ayşe Hanım, yine bekleriz!'],
    [1, 5, 'Verdiği fiyat nettir, sonradan sürpriz yok. Işçilik çok temiz.'], [2, 4, 'Çok güzel iş çıkardı, sadece bir gün geç başladı ama haber verdi.'],
    [3, 5, 'Villa dış cephesini yeniledi, Girne rüzgarına dayanıklı boya önerdi. Harika.'],
  ],
  'temizlik@ustapazar.local': [
    [4, 5, 'Airbnb dairemizi her misafir öncesi bu ekip hazırlıyor, hiç aksatmadılar. Çok güvenilirler.', 'Güveniniz için sağ olun Gülay Hanım.'],
    [5, 5, 'Taşınma sonrası villa temizliği için çağırdık, ışıl ışıl oldu.'], [0, 4, 'Koltuk yıkama çok başarılı, kurutma biraz uzun sürdü.'], [6, 5, 'Dakik, güleryüzlü ve titizler.'],
  ],
  'nakliyat@ustapazar.local': [
    [1, 5, 'Lefkoşa’dan Girne’ye taşındık, tek bir bardak bile kırılmadı. Asansör çok işimizi kolaylaştırdı.'],
    [7, 4, 'Zamanında geldiler, fiyat uygundu. Ambalaj malzemesi biraz daha fazla olabilirdi.'], [3, 5, 'Profesyonel ekip, kesinlikle tavsiye.'],
  ],
  'serkan@ustapazar.local': [
    [2, 5, 'Sıcak bir ağustos günü klimam bozuldu, aynı gün geldi ve çözdü. Elinize sağlık.', 'Sağ olun Derya Hanım.'],
    [5, 5, 'Üç klimayı montajladı, kablo ve boruları çok düzgün gizledi.'], [6, 4, 'İşini biliyor, fiyat karşılaştırmasında en uygunu oydu.'], [4, 5, 'Bakım için çağırdım, gaz kaçağını buldu. Teşekkürler.'],
  ],
  'cemil@ustapazar.local': [
    [3, 5, 'Solar sistem kurdurduk, fatura yarıdan fazla düştü. Keşifte dürüstçe anlattı.', 'Memnuniyetiniz bizim için en büyük gurur.'],
    [1, 5, 'Akülü sistemde elektrik kesintisinde bile rahatız. Çok memnunuz.'], [7, 4, 'Kurulum temiz, sadece panel teslimi biraz gecikti.'],
  ],
  'derya@ustapazar.local': [
    [4, 5, 'Havuzumuz hiç bu kadar berrak olmamıştı. Her hafta düzenli geliyor.'], [0, 5, 'Bahçeyi de düzenlediler, harika bir iş.'], [2, 4, 'Güvenilir ve işini biliyor.'],
  ],
  'mustafa@ustapazar.local': [
    [5, 5, 'Gizli su kaçağını bulup tamir etti. Duvarı en az bozarak halletti.'], [6, 4, 'Hidrofor montajı sorunsuz, aynı gün geldi.'],
  ],
  'burak@ustapazar.local': [
    [7, 5, 'Düğün fotoğraflarımız muhteşem, Bellapais’te çekim fikri çok iyi oldu. Dron çekimleri ayrı güzel.', 'Mutluluklar dileriz!'],
    [4, 5, 'Nişanımızı çok doğal çekti, herkes bayıldı.'], [3, 5, 'Profesyonel ve sabırlı, albümler çok kaliteli.'],
  ],
  'selin@ustapazar.local': [
    [2, 5, 'Kızımın İngilizce notları 2 ayda yükseldi. Dersleri çok eğlenceli.'], [5, 5, 'IELTS’te 7 aldım, hazırlık çok planlıydı.'],
  ],
  'ismail@ustapazar.local': [
    [1, 5, 'Mutfak dolabımızı ölçüye göre yaptı, işçilik kusursuz. Zamanında teslim etti.', 'Hayırlı olsun, kullanın güle güle!'],
    [6, 4, 'Gömme gardırop çok şık oldu, montaj bir gün uzadı.'], [0, 5, 'Alüminyum doğramalar çok kaliteli, sıcak-soğuk yalıtımı belirgin.'],
  ],
};

// Demo ilanlar: [usta e-postası, kategori, başlık, açıklama, fiyat tipi, fiyat, birim, ilçeler (şehir=usta şehri), öne çıkan gün, vitrin gün]
const LISTINGS = [
  ['usta@ustapazar.local', 'boya-badana', 'Daire ve villa boya badana - malzeme dahil, garantili', '3+1 daireler için malzeme dahil komple boya. Eşyalar örtülür, iş sonrası temizlik yapılır. Marshall, Filli Boya ve Jotun ile çalışıyoruz. Ücretsiz keşif.', 'from', 18000, 'daire', ['dereboyu', 'gonyeli', 'hamitkoy', 'kucukkaymakli'], 7, 7],
  ['usta@ustapazar.local', 'alcipan', 'Alçıpan asma tavan, gizli ışık ve bölme duvar', 'Asma tavan, gizli ışık bandı ve bölme duvar uygulamaları. Ücretsiz keşif.', 'from', 650, 'm²', [], 0, 0],
  ['temizlik@ustapazar.local', 'villa-temizligi', 'Detaylı villa ve Airbnb temizliği - 3 kişilik ekip', 'Mutfak, banyo, cam ve dolap içleri dahil detaylı temizlik. Misafir değişimi için hızlı hazırlık. Malzemeler bizden.', 'fixed', 3500, 'ziyaret', ['girne-merkez', 'esentepe', 'lapta', 'alsancak'], 30, 7],
  ['temizlik@ustapazar.local', 'koltuk-yikama', 'Yerinde koltuk ve yatak yıkama', 'Profesyonel makinelerle yerinde koltuk ve yatak yıkama, hızlı kuruma.', 'from', 1200, 'takım', [], 0, 0],
  ['nakliyat@ustapazar.local', 'evden-eve-nakliyat', 'Asansörlü evden eve nakliyat - Kıbrıs geneli, sigortalı', 'Ambalaj, söküm-takım, asansörlü taşıma. Lefkoşa, Girne, Mağusa ve Güzelyurt arası her gün sefer.', 'quote', null, null, [], 0, 7],
  ['serkan@ustapazar.local', 'klima-montaj-ve-servis', 'Klima montajı, bakım, gaz dolumu - aynı gün servis', 'Tüm marka klima montajı, yıllık bakım, gaz dolumu ve arıza servisi. Yaz aylarında aynı gün servis garantisi.', 'from', 2500, 'montaj', [], 30, 0],
  ['cemil@ustapazar.local', 'gunes-enerjisi-solar', 'Çatı tipi güneş enerjisi (solar) sistemleri - ücretsiz keşif', 'Konut ve işyeri için 3-30 kW solar sistem, akülü sistem opsiyonu, 10 yıl panel garantisi, anahtar teslim.', 'quote', null, null, [], 30, 7],
  ['derya@ustapazar.local', 'havuz-bakimi', 'Villa ve site havuz bakımı - haftalık/aylık', 'Kimyasal dengeleme, süzgeç temizliği, filtre ve pompa kontrolü. Girne ve İskele bölgesi.', 'from', 2800, 'ay', ['lapta', 'alsancak', 'catalkoy', 'long-beach', 'bogaz'], 7, 0],
  ['mustafa@ustapazar.local', 'tesisat-su', 'Su tesisatı, kaçak tespiti ve hidrofor', 'Gizli su kaçağı tespiti, banyo/mutfak tesisat yenileme ve hidrofor montajı. Aynı gün servis.', 'from', 1500, 'iş', [], 0, 0],
  ['burak@ustapazar.local', 'dugun-fotografcisi', 'Düğün, nişan ve dron çekimi - Bellapais, Girne', 'Tam gün düğün çekimi, albüm ve tüm ham dosyalar teslim. Dron çekimi opsiyonel.', 'from', 22000, 'çekim', [], 0, 7],
  ['selin@ustapazar.local', 'ingilizce-ozel-ders', 'İngilizce özel ders: çocuk, IELTS ve iş İngilizcesi', 'Yüz yüze (Lefkoşa) ve online dersler. İlk ders deneme.', 'fixed', 700, 'saat', [], 0, 0],
  ['ismail@ustapazar.local', 'mutfak-dolabi', 'Ölçüye özel mutfak dolabı ve gömme dolap', 'Akrilik, membran ve lake seçenekleri. Ücretsiz keşif ve 3D çizim. 2 yıl işçilik garantisi.', 'from', 45000, 'mutfak', [], 7, 0],
];

// Canlıda (NODE_ENV=production) demo kullanıcı/usta/ilan oluşturulmaz; yalnızca şehir, kategori ve paketler yüklenir.
// Demo verisi istenirse SEED_DEMO=1 verin.
const demoAllowed = () => process.env.SEED_DEMO === '1' || process.env.NODE_ENV !== 'production';

function seed() {
  const has = db.prepare('SELECT COUNT(*) c FROM users').get().c;
  const hasCities = db.prepare('SELECT COUNT(*) c FROM cities').get().c;
  if (has > 0 || (hasCities > 0 && !demoAllowed())) return false;
  fs.mkdirSync(uploadDir, { recursive: true });

  const tx = db.transaction(() => {
    const insCity = db.prepare('INSERT INTO cities(name,slug) VALUES(?,?)');
    const insDist = db.prepare('INSERT INTO districts(city_id,name,slug) VALUES(?,?,?)');
    for (const [city, dists] of Object.entries(CITIES)) {
      const cid = insCity.run(city, slugify(city)).lastInsertRowid;
      for (const d of dists) insDist.run(cid, d, slugify(d));
    }
    const insCat = db.prepare('INSERT INTO categories(group_name,name,slug,quote_fee,description) VALUES(?,?,?,?,?)');
    for (const [g, n, fee] of CATEGORIES) {
      insCat.run(g, n, slugify(n), fee, `Kıbrıs'ta ${n} için güvenilir profesyonellerden ücretsiz teklif al, karşılaştır, en uygununu seç.`);
    }

    if (!demoAllowed()) return;

    const hash = (p) => bcrypt.hashSync(p, 10);
    const insUser = db.prepare('INSERT INTO users(role,name,email,phone,password_hash,email_verified) VALUES(?,?,?,?,?,1)');
    insUser.run('admin', 'Yönetici', 'admin@ustapazar.local', '05330000000', hash('admin123'));
    const custIds = CUSTOMERS.map(([n, e], i) => insUser.run('customer', n, e, `05428${String(100000 + i * 7311).slice(0, 6)}`, hash('demo123')).lastInsertRowid);

    const cityId = (slug) => db.prepare('SELECT id FROM cities WHERE slug=?').get(slug).id;
    const catId = (slug) => {
      const r = db.prepare('SELECT id FROM categories WHERE slug=?').get(slug);
      if (!r) throw new Error('Kategori yok: ' + slug);
      return r.id;
    };
    const insProv = db.prepare('INSERT INTO providers(user_id,business_name,tagline,bio,city_id,years_experience,balance,approved,jobs_done) VALUES(?,?,?,?,?,?,?,1,?)');
    const insPC = db.prepare('INSERT INTO provider_categories VALUES(?,?)');
    const insPCity = db.prepare('INSERT INTO provider_cities VALUES(?,?)');
    const insTx = db.prepare("INSERT INTO transactions(provider_id,amount,type,note) VALUES(?,?,'topup','Açılış bakiyesi')");
    const insPort = db.prepare('INSERT INTO portfolio(provider_id,filename,caption,created_at) VALUES(?,?,?,datetime(\'now\',\'localtime\',?))');
    const uid = {};

    PROS.forEach(([name, email, biz, tagline, bio, yrs, city, cats, serves, theme, shots], i) => {
      const phone = ['0533', '0542', '0548', '0392'][i % 3] + String(2000000 + i * 137913).slice(0, 7);
      const id = insUser.run('provider', name, email, phone, hash('demo123')).lastInsertRowid;
      uid[email] = id;
      insProv.run(id, biz, tagline, bio, cityId(city), yrs, 1000, 20 + yrs * 6 + i * 3);
      insTx.run(id, 1000);
      new Set([city, ...serves]).forEach((c) => insPCity.run(id, cityId(c)));
      for (const c of cats) insPC.run(id, catId(c));
      db.prepare('UPDATE providers SET avatar=? WHERE user_id=?').run(demoAvatar(i), id);
      shots.forEach((cap, n) => insPort.run(id, demoImage(theme, cap, n), cap, `-${(n + 1) * 9 + i} days`));
    });

    // Yorumlar
    const insRP = db.prepare('INSERT INTO review_photos(review_id,filename) VALUES(?,?)');
    const insRv = db.prepare("INSERT INTO reviews(provider_id,customer_id,rating,comment,reply,created_at) VALUES(?,?,?,?,?,datetime('now','localtime',?))");
    Object.entries(REVIEWS).forEach(([email, list]) => {
      list.forEach(([ci, rating, comment, reply], n) => {
        const rid = insRv.run(uid[email], custIds[ci], rating, comment, reply || null, `-${3 + n * 11 + ci} days`).lastInsertRowid;
        // Her ustanın ilk yorumuna, 5 yıldızlı bir yorumuna daha fotoğraf ekle
        if (n === 0 || (n === 2 && rating === 5)) {
          const theme = PROS.find((p) => p[1] === email)[9];
          const k = n === 0 ? 2 : 1;
          for (let j = 0; j < k; j++) insRP.run(rid, demoImage(theme, n === 0 ? 'Müşteri fotoğrafı' : 'İş sonrası', 40 + n * 3 + j));
        }
      });
      recalcProviderRating(uid[email]);
    });

    // Paketler src/migrate.js içindeki katalogdan gelir (db.js yüklenirken eklenir)
    const plus = (d) => (d ? db.prepare(`SELECT datetime('now','localtime','+${d} days') t`).get().t : null);
    const insL = db.prepare(`INSERT INTO listings(provider_id,category_id,city_id,title,description,price_type,price,price_unit,status,expires_at,featured_until,showcase_until)
      VALUES(?,?,?,?,?,?,?,?,'active',datetime('now','localtime','+30 days'),?,?)`);
    const insLD = db.prepare('INSERT INTO listing_districts SELECT ?, id FROM districts WHERE city_id=? AND slug=?');
    const insLP = db.prepare('INSERT INTO listing_photos(listing_id,filename,sort) VALUES(?,?,?)');
    const themeOf = Object.fromEntries(PROS.map((p) => [p[1], [p[9], p[6]]]));
    LISTINGS.forEach(([email, catSlug, title, desc, pt, price, unit, dists, feat, show], n) => {
      const [theme, city] = themeOf[email];
      const pid = uid[email];
      db.prepare('UPDATE providers SET free_used=1, whatsapp=(SELECT phone FROM users WHERE id=?) WHERE user_id=?').run(pid, pid);
      const lid = insL.run(pid, catId(catSlug), cityId(city), title, desc, pt, price, unit, plus(feat), plus(show)).lastInsertRowid;
      dists.forEach((d) => insLD.run(lid, cityId(city), d));
      insLP.run(lid, demoImage(theme, title.split(' - ')[0].slice(0, 40), 20 + n), 0);
    });

    const dere = db.prepare("SELECT id FROM districts WHERE slug='dereboyu'").get().id;
    db.prepare('INSERT INTO requests(customer_id,category_id,city_id,district_id,details,when_text,budget) VALUES(?,?,?,?,?,?,?)')
      .run(custIds[0], catId('boya-badana'), cityId('lefkosa'), dere, '3+1 daire, tavanlar dahil tüm odalar boyanacak. Boya malzemesi ustadan olsun.', '2 hafta içinde', '15.000 - 25.000 TL');
  });
  tx();
  return true;
}

module.exports = { seed };
if (require.main === module) {
  console.log(seed() ? 'KKTC demo verisi yüklendi.' : 'Veritabanı zaten dolu, seed atlandı.');
}
