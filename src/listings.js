// İlan sorguları ve sıralama kuralları
const { db, PUBLIC_WHERE, NOW } = require('./db');
const { parse, whereFor } = require('./search');

const BASE_SELECT = `SELECT l.*, c.name cat_name, c.slug cat_slug, ci.name city_name, ci.slug city_slug,
    p.business_name, p.rating_avg, p.rating_count, p.years_experience,
    (l.featured_until IS NOT NULL AND l.featured_until > ${NOW}) is_featured,
    (l.showcase_until IS NOT NULL AND l.showcase_until > ${NOW}) is_showcase,
    (SELECT filename FROM listing_photos ph WHERE ph.listing_id=l.id ORDER BY sort, id LIMIT 1) photo
  FROM listings l
  JOIN providers p ON p.user_id=l.provider_id
  JOIN users u ON u.id=l.provider_id
  JOIN categories c ON c.id=l.category_id
  JOIN cities ci ON ci.id=l.city_id`;

// Ücretli "Öne çıkan" ilanlar her zaman üstte; kendi içlerinde ve diğerleri "yukarı taşı" tarihine göre
const ORDER = {
  default: 'is_featured DESC, l.bumped_at DESC',
  price_asc: "is_featured DESC, CASE WHEN l.price_type='quote' OR l.price IS NULL THEN 1 ELSE 0 END, l.price ASC",
  price_desc: "is_featured DESC, CASE WHEN l.price_type='quote' OR l.price IS NULL THEN 1 ELSE 0 END, l.price DESC",
  rating: 'is_featured DESC, p.rating_avg DESC, p.rating_count DESC',
};

const intOr = (v, d) => { const n = Math.floor(Number(v)); return Number.isFinite(n) ? n : d; };

function search({ q, categoryId, cityId, districtId, sort, limit = 24, offset = 0 } = {}) {
  // Uç değerler: NaN/negatif/aşırı büyük sayfa; negatif LIMIT SQLite'ta "sınırsız" demektir
  limit = Math.min(100, Math.max(1, intOr(limit, 24)));
  offset = Math.min(1e9, Math.max(0, intOr(offset, 0)));
  categoryId = intOr(categoryId, 0); cityId = intOr(cityId, 0); districtId = intOr(districtId, 0);
  q = typeof q === 'string' ? q.slice(0, 200) : '';
  sort = typeof sort === 'string' && Object.prototype.hasOwnProperty.call(ORDER, sort) ? sort : 'default';
  const where = [PUBLIC_WHERE];
  const args = [];
  if (categoryId) { where.push('l.category_id=?'); args.push(categoryId); }
  if (cityId) { where.push('l.city_id=?'); args.push(cityId); }
  if (districtId) {
    // İlçe seçili değilse ilan tüm şehre hizmet veriyor kabul edilir
    where.push('(NOT EXISTS (SELECT 1 FROM listing_districts ld WHERE ld.listing_id=l.id) OR EXISTS (SELECT 1 FROM listing_districts ld WHERE ld.listing_id=l.id AND ld.district_id=?))');
    args.push(districtId);
  }
  if (q) {
    const { terms } = parse(q);
    if (terms.length) {
      const w = whereFor(terms, ['l.title', 'l.description', 'c.name', 'p.business_name']);
      where.push(w.sql); args.push(...w.args);
    }
  }
  const w = where.join(' AND ');
  const total = db.prepare(`SELECT COUNT(*) n FROM (${BASE_SELECT} WHERE ${w})`).get(...args).n;
  const rows = db.prepare(`${BASE_SELECT} WHERE ${w} ORDER BY ${ORDER[sort]}, l.id DESC LIMIT ? OFFSET ?`).all(...args, limit, offset);
  return { total, rows };
}

function showcase(limit = 8) {
  return db.prepare(`${BASE_SELECT} WHERE ${PUBLIC_WHERE} AND l.showcase_until > ${NOW} ORDER BY RANDOM() LIMIT ?`).all(limit);
}

function latest(limit = 8) {
  return db.prepare(`${BASE_SELECT} WHERE ${PUBLIC_WHERE} ORDER BY l.bumped_at DESC LIMIT ?`).all(limit);
}

function getPublic(id) {
  return db.prepare(`${BASE_SELECT} WHERE l.id=? AND ${PUBLIC_WHERE}`).get(id);
}

function isLive(l) {
  return l.status === 'active' && l.expires_at && db.prepare(`SELECT ? > ${NOW} ok`).get(l.expires_at).ok === 1;
}

module.exports = { search, showcase, latest, getPublic, isLive, BASE_SELECT };
