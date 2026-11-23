// Usta listeleme sorgusu (ana sayfa ve /ustalar için)
const { db } = require('./db');
const { parse, whereFor } = require('./search');

function listPros({ q, cityId, catId, sort = 'rating', limit = 12, offset = 0 } = {}) {
  const where = ['p.approved=1', 'u.is_active=1'];
  const args = [];
  if (cityId) { where.push('EXISTS (SELECT 1 FROM provider_cities pc WHERE pc.provider_id=p.user_id AND pc.city_id=?)'); args.push(cityId); }
  if (catId) { where.push('EXISTS (SELECT 1 FROM provider_categories pc WHERE pc.provider_id=p.user_id AND pc.category_id=?)'); args.push(catId); }
  if (q) {
    const { terms } = parse(q);
    if (terms.length) {
      const cats = "(SELECT GROUP_CONCAT(c.name, ' ') FROM provider_categories pc JOIN categories c ON c.id=pc.category_id WHERE pc.provider_id=p.user_id)";
      const w = whereFor(terms, ['p.business_name', 'p.tagline', 'p.bio', cats]);
      where.push(w.sql); args.push(...w.args);
    }
  }
  const ORDERS = { rating: 'p.rating_avg DESC, p.rating_count DESC', reviews: 'p.rating_count DESC, p.rating_avg DESC', jobs: 'p.jobs_done DESC', new: 'p.user_id DESC' };
  const order = Object.hasOwn(ORDERS, sort) ? ORDERS[sort] : 'p.rating_avg DESC';
  const w = where.join(' AND ');
  const base = `FROM providers p JOIN users u ON u.id=p.user_id LEFT JOIN cities ci ON ci.id=p.city_id WHERE ${w}`;
  const total = db.prepare(`SELECT COUNT(*) n ${base}`).get(...args).n;
  const rows = db.prepare(`SELECT p.*, u.name, ci.name city_name,
      (SELECT GROUP_CONCAT(c.name, ' · ') FROM (SELECT c.name FROM provider_categories pc JOIN categories c ON c.id=pc.category_id WHERE pc.provider_id=p.user_id LIMIT 2) c) cat_names
    ${base} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...args, limit, offset);
  const shots = db.prepare('SELECT filename FROM portfolio WHERE provider_id=? ORDER BY id DESC LIMIT 3');
  rows.forEach((r) => { r.shots = shots.all(r.user_id).map((s) => s.filename); });
  return { total, rows };
}

module.exports = { listPros };
