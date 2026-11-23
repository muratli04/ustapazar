// Demo ustalar için örnek fiyat listeleri (yalnızca @ustapazar.local hesapları, bir kez)
const { db, getSetting, setSetting } = require('./db');

// [ad, fiyat, tür (fixed/from/quote), birim, not]
const LISTS = {
  boya: [['Oda boyası (tavan dahil)', 2500, 'from', 'oda', 'Malzeme dahil, 1 günde teslim'], ['3+1 daire komple boya', 18000, 'from', 'daire', 'Eşya koruma ve temizlik dahil'], ['Villa dış cephe boyası', 45000, 'from', 'villa', 'İskele kurulumu dahil'], ['Alçıpan asma tavan', 650, 'fixed', 'm²', 'Led bant hariç'], ['Ücretsiz keşif', 0, 'fixed', null, 'Lefkoşa ve Girne']],
  temizlik: [['Daire temizliği (3+1)', 2200, 'fixed', 'seferlik', '2 kişilik ekip, malzeme dahil'], ['Villa detaylı temizlik', 4500, 'from', 'villa', 'Cam ve balkonlar dahil'], ['Airbnb çıkış temizliği', 1500, 'fixed', 'daire', 'Çarşaf değişimi dahil'], ['Koltuk yıkama', 400, 'fixed', 'kişilik', 'Yerinde, aynı gün kurur'], ['İnşaat sonrası temizlik', 0, 'quote', null, 'Keşif sonrası fiyat']],
  nakliyat: [['1+1 evden eve', 9000, 'from', 'taşıma', 'Şehir içi, ambalaj dahil'], ['3+1 evden eve', 18000, 'from', 'taşıma', 'Asansörlü, sigortalı'], ['Şehirlerarası taşıma', 0, 'quote', null, 'Lefkoşa-Girne-Mağusa'], ['Pikap ile parça eşya', 1200, 'from', 'sefer', 'Aynı gün']],
  klima: [['Split klima montajı', 2500, 'fixed', 'adet', '3 metre bakır boru dahil'], ['Klima bakım ve temizlik', 900, 'fixed', 'adet', 'İç ve dış ünite'], ['Gaz dolumu', 1500, 'from', 'adet', 'Kaçak testi dahil'], ['Klima söküm', 800, 'fixed', 'adet', null]],
  solar: [['5 kW çatı tipi sistem', 0, 'quote', null, 'Ücretsiz keşif ve projelendirme'], ['Güneşli su ısıtıcı montajı', 6500, 'from', 'adet', 'Tank dahil'], ['Panel temizliği', 150, 'fixed', 'panel', 'Verim ölçümü dahil']],
  havuz: [['Haftalık havuz bakımı', 3500, 'fixed', 'ay', 'Kimyasallar dahil'], ['Havuz ilk açılış temizliği', 4000, 'from', 'havuz', null], ['Filtre ve pompa değişimi', 0, 'quote', null, 'Parçaya göre fiyat'], ['Bahçe düzenleme', 1800, 'from', 'gün', null]],
  tesisat: [['Su kaçağı tespiti', 1500, 'fixed', 'adet', 'Cihazla, kırmadan'], ['Musluk / batarya değişimi', 600, 'fixed', 'adet', 'Malzeme hariç'], ['Hidrofor montajı', 2500, 'from', 'adet', null], ['Banyo komple tesisat', 0, 'quote', null, 'Keşif sonrası fiyat']],
  foto: [['Düğün çekimi (tam gün)', 22000, 'from', 'çekim', 'Albüm ve ham dosyalar dahil'], ['Nişan / kına çekimi', 9000, 'from', 'çekim', null], ['Dron çekimi', 4000, 'fixed', 'saat', 'Lisanslı pilot'], ['Dış çekim (Bellapais, sahil)', 6000, 'fixed', '2 saat', '50 rötuşlu fotoğraf']],
  ders: [['Birebir İngilizce dersi', 700, 'fixed', 'saat', 'Yüz yüze veya online'], ['IELTS hazırlık paketi', 9000, 'fixed', '16 ders', 'Deneme sınavları dahil'], ['Çocuklar için İngilizce', 600, 'fixed', 'saat', 'Oyunla öğrenme'], ['İlk deneme dersi', 0, 'fixed', null, 'Ücretsiz']],
  marangoz: [['Ölçüye özel mutfak dolabı', 45000, 'from', 'mutfak', '3D çizim ücretsiz'], ['Gömme gardırop', 1800, 'from', 'm²', null], ['Banyo dolabı', 9000, 'from', 'adet', null], ['Kapı ayarı ve tamir', 500, 'from', 'adet', null]],
};

function seedDemoServices(catThemeOf) {
  if (getSetting('demo_services_done') === '1') return;
  if (db.prepare('SELECT COUNT(*) c FROM provider_services').get().c > 0) { setSetting('demo_services_done', '1'); return; }
  const pros = db.prepare("SELECT p.user_id FROM providers p JOIN users u ON u.id=p.user_id WHERE u.email LIKE '%@ustapazar.local'").all();
  const ins = db.prepare('INSERT INTO provider_services(provider_id,name,price,price_type,unit,note,sort) VALUES(?,?,?,?,?,?,?)');
  db.transaction(() => {
    for (const { user_id: id } of pros) {
      const slugs = db.prepare('SELECT c.slug FROM provider_categories pc JOIN categories c ON c.id=pc.category_id WHERE pc.provider_id=?').all(id).map((r) => r.slug);
      const theme = slugs.map(catThemeOf).find((t) => LISTS[t]);
      if (theme) LISTS[theme].forEach(([n, pr, t, u, note], i) => ins.run(id, n, pr || null, pr ? t : (t === 'quote' ? 'quote' : 'fixed'), u, note, i));
    }
    // WhatsApp ve Instagram örnekleri
    db.prepare("UPDATE providers SET whatsapp=COALESCE(whatsapp,(SELECT phone FROM users WHERE id=user_id)) WHERE user_id IN (SELECT id FROM users WHERE email LIKE '%@ustapazar.local')").run();
  })();
  setSetting('demo_services_done', '1');
}

module.exports = { seedDemoServices };
