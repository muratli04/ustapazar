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
  ['featured', 'Öne çıkan - 14 gün', '2 hafta boyunca en üst sıralarda.', 14, 349, 22, 'Popüler', 398, null],
  ['featured', 'Öne çıkan - 30 gün', '30 gün boyunca en üst sıralarda.', 30, 599, 23, null, 852, null],
  ['showcase', 'Ana sayfa vitrini - 7 gün', 'İlanın ana sayfadaki vitrin alanında görünür.', 7, 399, 30, null, null, null],
  ['showcase', 'Ana sayfa vitrini - 14 gün', '2 hafta ana sayfa vitrininde.', 14, 699, 31, null, 798, null],
  ['showcase', 'Ana sayfa vitrini - 30 gün', '30 gün ana sayfa vitrininde, en yüksek görünürlük.', 30, 1199, 32, 'Maksimum görünürlük', 1710, null],
  ['bump', 'Yukarı taşı', 'İlanın tarihini yeniler, listede en üste çıkar (tek seferlik).', 0, 49, 40, null, null, null],
  // Kombo paketler: tek ödemede birden fazla etki
  ['bundle', 'Başlangıç paketi', '30 gün yayın + 7 gün öne çıkarma. Yeni başlayanlar için.', 30, 299, 5, null, 348,
    { listing: 30, featured: 7 }],
  ['bundle', 'Profesyonel paket', '90 gün yayın + 14 gün öne çıkarma + 7 gün ana sayfa vitrini. En çok tercih edilen.', 90, 799, 6, 'En çok tercih edilen', 1146,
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
  `);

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
}

// Katalogdaki paketlerden eksik olanları (ada göre) ekler. Var olan paketlerin fiyatına/adına dokunmaz.
function ensurePackages(db) {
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
