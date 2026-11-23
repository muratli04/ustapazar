const path = require('path');
const fs = require('fs');
const Database = require('./sqlite');

const dataDir = path.join(__dirname, '..', 'data');
const uploadDir = process.env.UPLOAD_DIR || path.join(dataDir, 'uploads');
fs.mkdirSync(uploadDir, { recursive: true });
const NOW = "datetime('now','localtime')";

const db = new Database(process.env.DB_PATH || path.join(dataDir, 'kibris.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
// Türkçe duyarsız arama için: norm('Klima Montajı') = 'klima montaji'
db.function('norm', { deterministic: true }, (s) => require('./util').norm(s));

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  role TEXT NOT NULL CHECK (role IN ('customer','provider','admin')),
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  phone TEXT,
  password_hash TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS cities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS districts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  city_id INTEGER NOT NULL REFERENCES cities(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  slug TEXT NOT NULL,
  UNIQUE(city_id, slug)
);

CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  group_name TEXT NOT NULL DEFAULT 'Diğer',
  description TEXT,
  quote_fee INTEGER NOT NULL DEFAULT 50,
  is_active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS providers (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  business_name TEXT NOT NULL,
  bio TEXT,
  city_id INTEGER REFERENCES cities(id),
  years_experience INTEGER DEFAULT 0,
  balance INTEGER NOT NULL DEFAULT 0,
  approved INTEGER NOT NULL DEFAULT 0,
  rating_avg REAL NOT NULL DEFAULT 0,
  rating_count INTEGER NOT NULL DEFAULT 0,
  jobs_done INTEGER NOT NULL DEFAULT 0,
  whatsapp TEXT,
  free_used INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS provider_categories (
  provider_id INTEGER NOT NULL REFERENCES providers(user_id) ON DELETE CASCADE,
  category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  PRIMARY KEY (provider_id, category_id)
);

CREATE TABLE IF NOT EXISTS provider_cities (
  provider_id INTEGER NOT NULL REFERENCES providers(user_id) ON DELETE CASCADE,
  city_id INTEGER NOT NULL REFERENCES cities(id) ON DELETE CASCADE,
  PRIMARY KEY (provider_id, city_id)
);

CREATE TABLE IF NOT EXISTS requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category_id INTEGER NOT NULL REFERENCES categories(id),
  city_id INTEGER NOT NULL REFERENCES cities(id),
  district_id INTEGER REFERENCES districts(id),
  details TEXT NOT NULL,
  when_text TEXT,
  budget TEXT,
  max_quotes INTEGER NOT NULL DEFAULT 5,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','hired','completed','cancelled')),
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS quotes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id INTEGER NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
  provider_id INTEGER NOT NULL REFERENCES providers(user_id) ON DELETE CASCADE,
  price INTEGER NOT NULL,
  message TEXT NOT NULL,
  fee_paid INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'sent' CHECK (status IN ('sent','accepted','rejected','refunded')),
  viewed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  UNIQUE(request_id, provider_id)
);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  quote_id INTEGER NOT NULL REFERENCES quotes(id) ON DELETE CASCADE,
  sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS listings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider_id INTEGER NOT NULL REFERENCES providers(user_id) ON DELETE CASCADE,
  category_id INTEGER NOT NULL REFERENCES categories(id),
  city_id INTEGER NOT NULL REFERENCES cities(id),
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  price_type TEXT NOT NULL DEFAULT 'from' CHECK (price_type IN ('fixed','from','quote')),
  price INTEGER,
  price_unit TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','pending','active','paused','rejected')),
  reject_reason TEXT,
  expires_at TEXT,
  featured_until TEXT,
  showcase_until TEXT,
  bumped_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  views INTEGER NOT NULL DEFAULT 0,
  phone_clicks INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS listing_districts (
  listing_id INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  district_id INTEGER NOT NULL REFERENCES districts(id) ON DELETE CASCADE,
  PRIMARY KEY (listing_id, district_id)
);
CREATE TABLE IF NOT EXISTS listing_photos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  listing_id INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS packages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL CHECK (type IN ('listing','featured','showcase','bump')),
  name TEXT NOT NULL,
  description TEXT,
  days INTEGER NOT NULL DEFAULT 0,
  price INTEGER NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  provider_id INTEGER NOT NULL REFERENCES providers(user_id) ON DELETE CASCADE,
  listing_id INTEGER REFERENCES listings(id) ON DELETE SET NULL,
  package_id INTEGER REFERENCES packages(id),
  package_name TEXT NOT NULL,
  package_type TEXT NOT NULL,
  days INTEGER NOT NULL DEFAULT 0,
  amount INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','failed','refunded','cancelled')),
  gateway TEXT NOT NULL,
  gateway_token TEXT,
  gateway_ref TEXT,
  error TEXT,
  paid_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS threads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  listing_id INTEGER REFERENCES listings(id) ON DELETE SET NULL,
  provider_id INTEGER NOT NULL REFERENCES providers(user_id) ON DELETE CASCADE,
  customer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  last_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  UNIQUE(listing_id, customer_id)
);
CREATE TABLE IF NOT EXISTS thread_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  thread_id INTEGER NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  read_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS favorites (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  listing_id INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  PRIMARY KEY (user_id, listing_id)
);
CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  listing_id INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reason TEXT NOT NULL, body TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved')),
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

-- Yorum iki kaynaktan gelir: teklifle yapılan iş (request_id) ya da ilan üzerinden yazışma (listing_id)
CREATE TABLE IF NOT EXISTS reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id INTEGER UNIQUE REFERENCES requests(id) ON DELETE CASCADE,
  listing_id INTEGER REFERENCES listings(id) ON DELETE SET NULL,
  provider_id INTEGER NOT NULL REFERENCES providers(user_id) ON DELETE CASCADE,
  customer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment TEXT,
  reply TEXT,
  is_visible INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider_id INTEGER NOT NULL REFERENCES providers(user_id) ON DELETE CASCADE,
  amount INTEGER NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('topup','quote_fee','refund','adjust')),
  quote_id INTEGER REFERENCES quotes(id) ON DELETE SET NULL,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS complaints (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  request_id INTEGER REFERENCES requests(id) ON DELETE SET NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved')),
  admin_note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);

-- Ustanın yaptığı işlerin fotoğrafları (portföy)
CREATE TABLE IF NOT EXISTS portfolio (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider_id INTEGER NOT NULL REFERENCES providers(user_id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  caption TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
-- Yorumlara eklenen fotoğraflar
CREATE TABLE IF NOT EXISTS review_photos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  review_id INTEGER NOT NULL REFERENCES reviews(id) ON DELETE CASCADE,
  filename TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_review_photos ON review_photos(review_id);
CREATE INDEX IF NOT EXISTS idx_portfolio_provider ON portfolio(provider_id);

CREATE INDEX IF NOT EXISTS idx_requests_status ON requests(status, category_id, city_id);
CREATE INDEX IF NOT EXISTS idx_quotes_provider ON quotes(provider_id);
CREATE INDEX IF NOT EXISTS idx_messages_quote ON messages(quote_id);
CREATE INDEX IF NOT EXISTS idx_listings_pub ON listings(status, category_id, city_id, expires_at);
CREATE INDEX IF NOT EXISTS idx_orders_provider ON orders(provider_id);
CREATE INDEX IF NOT EXISTS idx_tm_thread ON thread_messages(thread_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_listing_review ON reviews(provider_id, customer_id) WHERE request_id IS NULL;
`);

// Eski veritabanları için sütun ekleme
(function migrate() {
  const cols = db.prepare('PRAGMA table_info(providers)').all().map((c) => c.name);
  if (!cols.includes('avatar')) db.exec('ALTER TABLE providers ADD COLUMN avatar TEXT');
  if (!cols.includes('tagline')) db.exec('ALTER TABLE providers ADD COLUMN tagline TEXT');
  // İlk teklifler ücretsiz: kullanılan ücretsiz teklif hakkı
  if (!cols.includes('free_quotes_used')) db.exec('ALTER TABLE providers ADD COLUMN free_quotes_used INTEGER NOT NULL DEFAULT 0');
  if (!cols.includes('instagram')) db.exec('ALTER TABLE providers ADD COLUMN instagram TEXT');
  // Ustanın fiyat listesi: "Klima montajı - 1.500 TL / adet"
  db.exec(`CREATE TABLE IF NOT EXISTS provider_services (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    provider_id INTEGER NOT NULL REFERENCES providers(user_id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    price INTEGER,
    price_type TEXT NOT NULL DEFAULT 'fixed' CHECK (price_type IN ('fixed','from','quote')),
    unit TEXT,
    note TEXT,
    sort INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS idx_psvc ON provider_services(provider_id, sort);`);
  const qcols = db.prepare('PRAGMA table_info(quotes)').all().map((c) => c.name);
  if (!qcols.includes('is_free')) db.exec('ALTER TABLE quotes ADD COLUMN is_free INTEGER NOT NULL DEFAULT 0');
  // Misafirlerin de gönderebildiği iletişim formu mesajları
  db.exec(`CREATE TABLE IF NOT EXISTS contact_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT NOT NULL,
    subject TEXT NOT NULL,
    message TEXT NOT NULL,
    ip TEXT,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    status TEXT NOT NULL DEFAULT 'new',
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );`);
})();

function getSetting(key, def) {
  const r = db.prepare('SELECT value FROM settings WHERE key=?').get(key);
  return r ? r.value : def;
}
function setSetting(key, value) {
  db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, String(value));
}

function recalcProviderRating(providerId) {
  const r = db.prepare('SELECT AVG(rating) a, COUNT(*) c FROM reviews WHERE provider_id=? AND is_visible=1').get(providerId);
  db.prepare('UPDATE providers SET rating_avg=?, rating_count=? WHERE user_id=?')
    .run(r.a ? Math.round(r.a * 10) / 10 : 0, r.c, providerId);
}

// Yıldız dağılımı: { 5: n, 4: n, ... }
function ratingBreakdown(providerId) {
  const out = { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 };
  db.prepare('SELECT rating, COUNT(*) n FROM reviews WHERE provider_id=? AND is_visible=1 GROUP BY rating').all(providerId)
    .forEach((r) => { out[r.rating] = r.n; });
  return out;
}

// Herkese açık ilan koşulu (tablo takma adları: l = listings, p = providers, u = users)
const PUBLIC_WHERE = `l.status='active' AND l.expires_at > ${NOW} AND p.approved=1 AND u.is_active=1`;

// Şema göçleri (güvenlik tabloları, paketler vb.)
require('./migrate').run(db);

module.exports = { db, getSetting, setSetting, recalcProviderRating, ratingBreakdown, uploadDir, PUBLIC_WHERE, NOW };
