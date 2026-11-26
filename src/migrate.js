// Şema göçleri: güvenlik (OTP, denetim günlüğü, onaylar), mesaj filtresi günlüğü ve genişletilmiş paketler.
// db.js'in sonunda bir kez çağrılır; her adım tekrar çalıştırılabilir (idempotent).

// Hazır paket kataloğu (ad ile eşleşen paket yoksa eklenir; admin sonradan düzenleyebilir/pasife alabilir)
// [tür, ad, açıklama, gün, fiyat, sıra, rozet, eski fiyat, içerik]
const PACKAGE_CATALOG = [
  ['listing', 'Standart ilan - 30 gün', 'İlanın 30 gün boyunca arama sonuçlarında yayında kalır.', 30, 149, 10, null, null, null],
  ['listing', 'Standart ilan - 90 gün', '3 ay yayın, %25 indirimli.', 90, 349, 11, 'Avantajlı', 447, null],
  ['listing', 'Standart ilan - 180 gün', '6 ay kesintisiz yayın, %35 indirimli.', 180, 579, 12, null, 894, null],
  ['listing', 'Standart ilan - 365 gün', '1 yıl yayın, %45 indirimli. Yıllık en ucuz yol.', 365, 979, 13, 'En ucuz', 1788, null],
  ['featured', 'Öne çıkan - 3 gün', 'Hafta sonu ya da acil iş için kısa süreli öne çıkarma.', 3, 99, 20, null, null, null],
  ['featured', 'Öne çıkan - 7 gün', 'Kategori ve şehir aramalarında en üstte, "Öne çıkan" rozetiyle.', 7, 199, 21, null, null, null],
  ['featured', 'Öne çıkan - 14 gün', '2 hafta boyunca en üst sıralarda.', 14, 349, 22, 'Önerilen', 398, null],
  ['featured', 'Öne çıkan - 30 gün', '30 gün boyunca en üst sıralarda.', 30, 599, 23, null, 852, null],
  ['showcase', 'Ana sayfa vitrini - 7 gün', 'İlanın ana sayfadaki vitrin alanında görünür.', 7, 399, 30, null, null, null],
  ['showcase', 'Ana sayfa vitrini - 14 gün', '2 hafta ana sayfa vitrininde.', 14, 699, 31, null, 798, null],
  ['showcase', 'Ana sayfa vitrini - 30 gün', '30 gün ana sayfa vitrininde, en yüksek görünürlük.', 30, 1199, 32, 'Maksimum görünürlük', 1710, null],
  ['bump', 'Yukarı taşı', 'İlanın tarihini yeniler, listede en üste çıkar (tek seferlik).', 0, 49, 40, null, null, null],
  // Kombo paketler: tek ödemede birden fazla etki
  ['bundle', 'Başlangıç paketi', '30 gün yayın + 7 gün öne çıkarma. Yeni başlayanlar için.', 30, 299, 5, null, 348,
    { listing: 30, featured: 7 }],
  ['bundle', 'Profesyonel paket', '90 gün yayın + 14 gün öne çıkarma + 7 gün ana sayfa vitrini.', 90, 799, 6, 'Önerilen', 1146,
    { listing: 90, featured: 14, showcase: 7 }],
  ['bundle', 'Premium paket', '180 gün yayın + 30 gün öne çıkarma + 14 gün vitrin + yukarı taşıma. Sezon boyunca zirvede kal.', 180, 1799, 7, 'Sezonluk', 2576,
    { listing: 180, featured: 30, showcase: 14, bump: 1 }],
];

function cols(db, table) { return db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name); }

function run(db) {
  // --- users: doğrulama ve güvenlik alanları ---
  const uc = cols(db, 'users');
  const addU = (name, def) => { if (!uc.includes(name)) db.exec(`ALTER TABLE users ADD COLUMN ${name} ${def}`); };
  const firstRun = !uc.includes('email_verified');
  addU('email_verified', 'INTEGER NOT NULL DEFAULT 0');
  addU('phone_verified', 'INTEGER NOT NULL DEFAULT 0');
  addU('twofa', 'INTEGER NOT NULL DEFAULT 0');
  addU('failed_logins', 'INTEGER NOT NULL DEFAULT 0');
  addU('locked_until', 'TEXT');
  addU('last_login_at', 'TEXT');
  addU('last_login_ip', 'TEXT');
  addU('password_changed_at', 'TEXT');
  addU('muted_until', 'TEXT');
  // Bildirim tercihleri (usta: yeni talep e-postası varsayılan açık, SMS isteğe bağlı) ve talep bildirim damgası
  addU('notify_email', 'INTEGER NOT NULL DEFAULT 1');
  addU('notify_sms', 'INTEGER NOT NULL DEFAULT 0');
  if (!cols(db, 'requests').includes('notified_at')) {
    db.exec('ALTER TABLE requests ADD COLUMN notified_at TEXT');
    db.exec("UPDATE requests SET notified_at=datetime('now','localtime')"); // mevcut talepler için geriye dönük bildirim gitmesin
  }
  // Usta istatistikleri: günlük sayaçlar (profil/ilan görüntüleme, arama/WhatsApp tıklaması)
  db.exec(`CREATE TABLE IF NOT EXISTS pro_stats (
    provider_id INTEGER NOT NULL, day TEXT NOT NULL, kind TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (provider_id, day, kind)) WITHOUT ROWID`);
  // Göçten önceki hesaplar doğrulanmış sayılır (yalnızca ilk çalıştırmada)
  if (firstRun) db.exec('UPDATE users SET email_verified=1');

  db.exec(`
  CREATE TABLE IF NOT EXISTS otp_codes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
    purpose TEXT NOT NULL,
    target TEXT NOT NULL,
    code_hash TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    expires_at TEXT NOT NULL,
    used_at TEXT,
    ip TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );
  CREATE INDEX IF NOT EXISTS idx_otp_user ON otp_codes(user_id, purpose, created_at);

  CREATE TABLE IF NOT EXISTS audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER,
    actor TEXT,
    action TEXT NOT NULL,
    detail TEXT,
    ip TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );
  CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_log(created_at);
  CREATE INDEX IF NOT EXISTS idx_audit_action ON audit_log(action, created_at);

  CREATE TABLE IF NOT EXISTS filter_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER,
    context TEXT NOT NULL,
    reasons TEXT NOT NULL,
    excerpt TEXT,
    ip TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );
  CREATE INDEX IF NOT EXISTS idx_filter_user ON filter_log(user_id, created_at);

  CREATE TABLE IF NOT EXISTS consents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    doc TEXT NOT NULL,
    version TEXT NOT NULL,
    ip TEXT,
    user_agent TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );
  CREATE INDEX IF NOT EXISTS idx_consents_user ON consents(user_id);

  -- Doğrudan mesajda müşterinin telefonunu açmak için ustanın ödediği ücret (Armut mantığı)
  CREATE TABLE IF NOT EXISTS contact_unlocks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    provider_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    customer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    fee INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    UNIQUE(provider_id, customer_id)
  );

  -- ===== Randevu sistemi =====
  CREATE TABLE IF NOT EXISTS booking_settings (
    provider_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    enabled INTEGER NOT NULL DEFAULT 0,
    slug TEXT UNIQUE,
    title TEXT,
    intro TEXT,
    address TEXT,
    slot_step INTEGER NOT NULL DEFAULT 15,       -- saat ızgarası (dk)
    min_notice_hours INTEGER NOT NULL DEFAULT 2, -- en az kaç saat önceden
    max_days_ahead INTEGER NOT NULL DEFAULT 60,
    cancel_hours INTEGER NOT NULL DEFAULT 4,     -- müşteri en geç kaç saat önce iptal/erteleyebilir
    auto_confirm INTEGER NOT NULL DEFAULT 1,     -- 0 = işletme onaylar
    block_no_show INTEGER NOT NULL DEFAULT 3,    -- bu kadar gelmemeden sonra yeni randevu alamaz (0 = kapalı)
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );
  CREATE TABLE IF NOT EXISTS booking_services (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    provider_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    description TEXT,
    duration_min INTEGER NOT NULL DEFAULT 30,
    buffer_min INTEGER NOT NULL DEFAULT 0,
    price INTEGER,
    is_active INTEGER NOT NULL DEFAULT 1,
    sort INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS booking_staff (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    provider_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    title TEXT,
    is_active INTEGER NOT NULL DEFAULT 1,
    sort INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS booking_staff_services (
    staff_id INTEGER NOT NULL REFERENCES booking_staff(id) ON DELETE CASCADE,
    service_id INTEGER NOT NULL REFERENCES booking_services(id) ON DELETE CASCADE,
    PRIMARY KEY (staff_id, service_id)
  );
  CREATE TABLE IF NOT EXISTS booking_hours (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    staff_id INTEGER NOT NULL REFERENCES booking_staff(id) ON DELETE CASCADE,
    weekday INTEGER NOT NULL CHECK (weekday BETWEEN 0 AND 6), -- 0 = Pazartesi
    start_time TEXT NOT NULL,
    end_time TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS booking_timeoff (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    provider_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    staff_id INTEGER REFERENCES booking_staff(id) ON DELETE CASCADE, -- NULL = tüm işletme
    date_from TEXT NOT NULL,
    date_to TEXT NOT NULL,
    note TEXT
  );
  CREATE TABLE IF NOT EXISTS appointments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT NOT NULL UNIQUE,
    provider_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    staff_id INTEGER NOT NULL REFERENCES booking_staff(id),
    service_id INTEGER NOT NULL REFERENCES booking_services(id),
    customer_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    customer_name TEXT NOT NULL,
    customer_phone TEXT NOT NULL,
    customer_email TEXT,
    note TEXT,
    service_name TEXT NOT NULL,
    price INTEGER,
    start_at TEXT NOT NULL,   -- 'YYYY-MM-DD HH:MM' (yerel saat)
    end_at TEXT NOT NULL,     -- hizmet bitişi
    block_end TEXT NOT NULL,  -- tampon dahil bitiş
    status TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN ('pending','confirmed','cancelled','completed','no_show')),
    cancelled_by TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    reminded INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS idx_appt_provider_start ON appointments(provider_id, start_at);
  CREATE INDEX IF NOT EXISTS idx_appt_staff_start ON appointments(staff_id, start_at);
  CREATE INDEX IF NOT EXISTS idx_appt_customer ON appointments(customer_id);
  -- Aynı çalışan aynı başlangıç saatinde iki aktif randevu alamaz (çakışma kontrolüne ek veritabanı güvencesi)
  CREATE UNIQUE INDEX IF NOT EXISTS uq_appt_active_slot ON appointments(staff_id, start_at) WHERE status IN ('pending','confirmed');
  `);

  // --- Randevu: hatırlatma ayarı, plan, askıya alma, planlar kataloğu, e-posta sınır günlüğü (yalnızca ekleme) ---
  const bs = cols(db, 'booking_settings');
  if (!bs.includes('reminders_on')) db.exec('ALTER TABLE booking_settings ADD COLUMN reminders_on INTEGER NOT NULL DEFAULT 1');
  if (!bs.includes('plan_id')) db.exec('ALTER TABLE booking_settings ADD COLUMN plan_id INTEGER');
  if (!bs.includes('plan_until')) db.exec('ALTER TABLE booking_settings ADD COLUMN plan_until TEXT');
  if (!bs.includes('admin_suspended')) db.exec('ALTER TABLE booking_settings ADD COLUMN admin_suspended INTEGER NOT NULL DEFAULT 0');
  if (!bs.includes('suspend_reason')) db.exec('ALTER TABLE booking_settings ADD COLUMN suspend_reason TEXT');
  // Hizmet yeri (işletmede / müşterinin adresinde), çoklu hizmet, saat bazlı kapatma
  const bsv = cols(db, 'booking_services');
  if (!bsv.includes('at_customer')) db.exec('ALTER TABLE booking_services ADD COLUMN at_customer INTEGER NOT NULL DEFAULT 0');
  const ap = cols(db, 'appointments');
  if (!ap.includes('location_type')) db.exec("ALTER TABLE appointments ADD COLUMN location_type TEXT NOT NULL DEFAULT 'business'");
  if (!ap.includes('customer_address')) db.exec('ALTER TABLE appointments ADD COLUMN customer_address TEXT');
  if (!ap.includes('service_ids')) db.exec('ALTER TABLE appointments ADD COLUMN service_ids TEXT');
  const to = cols(db, 'booking_timeoff');
  if (!to.includes('start_time')) db.exec('ALTER TABLE booking_timeoff ADD COLUMN start_time TEXT');
  if (!to.includes('end_time')) db.exec('ALTER TABLE booking_timeoff ADD COLUMN end_time TEXT');
  db.exec(`
  CREATE TABLE IF NOT EXISTS booking_plans (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    max_staff INTEGER,            -- NULL = sınırsız
    max_appts INTEGER,            -- aylık randevu; NULL = sınırsız
    price_month INTEGER NOT NULL DEFAULT 0,
    price_year INTEGER NOT NULL DEFAULT 0,
    is_active INTEGER NOT NULL DEFAULT 1,
    sort INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS booking_mail_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL,
    kind TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );
  CREATE INDEX IF NOT EXISTS idx_bml_email ON booking_mail_log(email, created_at);
  `);
  if (!db.prepare('SELECT 1 FROM booking_plans LIMIT 1').get()) {
    const ins = db.prepare('INSERT INTO booking_plans(code,name,max_staff,max_appts,price_month,price_year,sort) VALUES(?,?,?,?,?,?,?)');
    [['free', 'Ücretsiz', 1, 30, 0, 0, 0], ['starter', 'Başlangıç', 3, 200, 199, 1990, 1], ['pro', 'Profesyonel', 10, 1000, 499, 4990, 2], ['unlimited', 'Sınırsız', null, null, 999, 9990, 3]]
      .forEach((r) => ins.run(...r));
  }

  // 6 aylık fiyat + ilk 2 ay ücretsiz deneme (eski 'Ücretsiz' plan satırı deneme planına dönüşür)
  if (!cols(db, 'booking_plans').includes('price_half')) {
    db.exec('ALTER TABLE booking_plans ADD COLUMN price_half INTEGER NOT NULL DEFAULT 0');
    db.exec("UPDATE booking_plans SET price_half=1090 WHERE code='starter'; UPDATE booking_plans SET price_half=2690 WHERE code='pro'; UPDATE booking_plans SET price_half=5490 WHERE code='unlimited';");
    db.exec("UPDATE booking_plans SET name='Ücretsiz deneme', max_staff=NULL, max_appts=NULL WHERE code='free'");
  }

  // Randevu odaklı işletme kategorileri (kuaför, klinik, veteriner...). Mevcut veritabanlarına bir kez eklenir; yeni kurulumda seed ekler.
  if (db.prepare('SELECT 1 FROM categories LIMIT 1').get()) {
    const insCat = db.prepare('INSERT OR IGNORE INTO categories(group_name,name,slug,quote_fee,description) VALUES(?,?,?,?,?)');
    const { slugify } = require('./util');
    [['Sağlık & Güzellik', 'Kuaför', 40], ['Sağlık & Güzellik', 'Berber', 40], ['Sağlık & Güzellik', 'Güzellik Salonu', 50], ['Sağlık & Güzellik', 'Tırnak ve Kirpik', 40], ['Sağlık & Güzellik', 'Masaj ve Spa', 50], ['Sağlık & Güzellik', 'Diş Hekimi', 100], ['Sağlık & Güzellik', 'Psikolog ve Terapist', 80], ['Sağlık & Güzellik', 'Fizyoterapist', 70], ['Evcil Hayvan', 'Veteriner', 70], ['Evcil Hayvan', 'Pet Kuaför', 40], ['Oto', 'Oto Servis', 70], ['Oto', 'Lastik ve Balans', 50], ['Danışmanlık', 'Avukat', 120], ['Danışmanlık', 'Mali Müşavir / Muhasebe', 90]].forEach(([g, n, fee]) => insCat.run(g, n, slugify(n), fee, `Kıbrıs'ta ${n} için güvenilir profesyonellerden randevu al ya da ücretsiz teklif iste.`));
  }

  // --- paketler: yeni türler ('bundle') + rozet / eski fiyat / içerik ---
  const pkgSql = (db.prepare("SELECT sql FROM sqlite_master WHERE name='packages'").get() || {}).sql || '';
  if (!pkgSql.includes("'bundle'")) {
    db.exec('PRAGMA foreign_keys=OFF');
    try {
      db.exec('BEGIN');
      db.exec(`CREATE TABLE packages_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        type TEXT NOT NULL CHECK (type IN ('listing','featured','showcase','bump','bundle')),
        name TEXT NOT NULL,
        description TEXT,
        days INTEGER NOT NULL DEFAULT 0,
        price INTEGER NOT NULL,
        is_active INTEGER NOT NULL DEFAULT 1,
        sort INTEGER NOT NULL DEFAULT 0,
        badge TEXT,
        old_price INTEGER,
        includes TEXT
      )`);
      db.exec('INSERT INTO packages_new(id,type,name,description,days,price,is_active,sort) SELECT id,type,name,description,days,price,is_active,sort FROM packages');
      db.exec('DROP TABLE packages');
      db.exec('ALTER TABLE packages_new RENAME TO packages');
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; } finally { db.exec('PRAGMA foreign_keys=ON'); }
  }
  const oc = cols(db, 'orders');
  if (!oc.includes('includes')) db.exec('ALTER TABLE orders ADD COLUMN includes TEXT');

  ensurePackages(db);
  ensureExtras(db);
}

// Ek özellikler: günlük döviz kuru kaydı ve rehber (blog) yazıları
function ensureExtras(db) {
  db.exec(`
  CREATE TABLE IF NOT EXISTS exchange_rates (
    day TEXT NOT NULL,                 -- YYYY-MM-DD
    code TEXT NOT NULL,                -- GBP | EUR | USD
    try_per_unit REAL NOT NULL,        -- 1 birim yabancı paranın TL karşılığı
    source TEXT,
    fetched_at TEXT NOT NULL,          -- ISO zaman
    PRIMARY KEY (day, code)
  );
  CREATE TABLE IF NOT EXISTS blog_posts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slug TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    excerpt TEXT,
    body TEXT NOT NULL,                -- sade metin / basit markdown (sunumda temizlenir)
    cover TEXT,                        -- yükleme dosya adı ya da https adresi
    read_min INTEGER NOT NULL DEFAULT 3,
    is_published INTEGER NOT NULL DEFAULT 1,
    published_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );
  CREATE INDEX IF NOT EXISTS idx_blog_pub ON blog_posts(is_published, published_at);
  `);
}

// Katalogdaki paketlerden eksik olanları (ada göre) ekler. Var olan paketlerin fiyatına/adına dokunmaz.
function ensurePackages(db) {
  // satış verisine dayanmayan iddialar kaldırılır (var olan veritabanlarında da)
  db.exec("UPDATE packages SET badge='Önerilen' WHERE badge IN ('Popüler','En çok tercih edilen'); UPDATE packages SET description=REPLACE(description,' En çok tercih edilen.','') WHERE description LIKE '%En çok tercih edilen.%'");
  const has = db.prepare('SELECT 1 FROM packages WHERE name=?');
  const ins = db.prepare('INSERT INTO packages(type,name,description,days,price,sort,badge,old_price,includes) VALUES(?,?,?,?,?,?,?,?,?)');
  // İlk kurulumda eski basit varsayılan paketlerle çakışmasın diye: tablo boşsa tüm katalog, doluysa eksikler eklenir
  for (const [type, name, desc, days, price, sort, badge, oldPrice, inc] of PACKAGE_CATALOG) {
    if (!has.get(name)) ins.run(type, name, desc, days, price, sort, badge, oldPrice, inc ? JSON.stringify(inc) : null);
  }
  // Eski seed paketlerine rozet/eski fiyat bilgisi ekle (yalnızca boşsa)
  for (const [, name, , , , , badge, oldPrice] of PACKAGE_CATALOG) {
    if (badge || oldPrice) db.prepare('UPDATE packages SET badge=COALESCE(badge,?), old_price=COALESCE(old_price,?) WHERE name=?').run(badge, oldPrice, name);
  }
}

module.exports = { run, ensurePackages, PACKAGE_CATALOG };
