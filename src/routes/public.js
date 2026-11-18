const express = require('express');
const { db, getSetting } = require('../db');
const { slugify } = require('../util');
const router = express.Router();

const allCats = () => db.prepare('SELECT * FROM categories WHERE is_active=1 ORDER BY group_name, name').all();
const allCities = () => db.prepare('SELECT * FROM cities ORDER BY name').all();

function groupCats(cats) {
  const g = {};
  cats.forEach((c) => { (g[c.group_name] = g[c.group_name] || []).push(c); });
  return g;
}

router.get('/', (req, res) => {
  const popular = db.prepare(`SELECT c.*, COUNT(r.id) n FROM categories c LEFT JOIN requests r ON r.category_id=c.id
    WHERE c.is_active=1 GROUP BY c.id ORDER BY n DESC, c.name LIMIT 8`).all();
  const reviews = db.prepare(`SELECT rv.*, u.name customer_name, p.business_name, p.user_id pid, c.name cat_name, ci.name city_name
    FROM reviews rv JOIN users u ON u.id=rv.customer_id JOIN providers p ON p.user_id=rv.provider_id
    JOIN requests r ON r.id=rv.request_id JOIN categories c ON c.id=r.category_id JOIN cities ci ON ci.id=r.city_id
    WHERE rv.is_visible=1 AND rv.rating>=4 ORDER BY rv.id DESC LIMIT 6`).all();
  const counts = {
    providers: db.prepare('SELECT COUNT(*) c FROM providers WHERE approved=1').get().c,
    requests: db.prepare('SELECT COUNT(*) c FROM requests').get().c,
    categories: db.prepare('SELECT COUNT(*) c FROM categories WHERE is_active=1').get().c,
  };
  res.render('public/home', { title: null, popular, reviews, counts, cats: allCats(), cities: allCities(), groups: groupCats(allCats()) });
});

router.get('/ara', (req, res) => {
  const q = String(req.query.q || '').trim();
  const city = db.prepare('SELECT slug FROM cities WHERE id=?').get(Number(req.query.sehir) || 0);
  const s = slugify(q);
  let cat = db.prepare('SELECT * FROM categories WHERE is_active=1 AND (slug=? OR name=?)').get(s, q);
  if (!cat && s) cat = db.prepare("SELECT * FROM categories WHERE is_active=1 AND slug LIKE ? ORDER BY length(slug) LIMIT 1").get(`%${s}%`);
  if (cat) return res.redirect(city ? `/${city.slug}/${cat.slug}` : `/${cat.slug}`);
  const like = `%${q}%`;
  const results = q ? db.prepare('SELECT * FROM categories WHERE is_active=1 AND (name LIKE ? OR group_name LIKE ? OR description LIKE ?)').all(like, like, like) : [];
  res.render('public/search', { title: `"${q}" araması`, q, results });
});

router.get('/hizmetler', (req, res) => {
  res.render('public/categories', { title: 'Tüm hizmetler', groups: groupCats(allCats()) });
});

const PAGES = {
  'nasil-calisir': 'Nasıl çalışır?',
  garanti: 'Garanti',
  'kullanim-kosullari': 'Kullanım koşulları',
  kvkk: 'KVKK aydınlatma metni',
  hakkimizda: 'Hakkımızda',
};
Object.entries(PAGES).forEach(([slug, title]) => {
  router.get('/' + slug, (req, res) => res.render('public/page', {
    title, slug, guaranteeLimit: Number(getSetting('guarantee_limit', 10000)),
    refundHours: Number(getSetting('refund_unviewed_hours', 72)), maxQuotes: Number(getSetting('max_quotes', 5)),
    sitePhone: getSetting('site_phone', ''), siteEmail: getSetting('site_email', ''),
  }));
});

router.get('/usta/:id', (req, res) => {
  const p = db.prepare(`SELECT p.*, u.name, u.created_at member_since, ci.name city_name FROM providers p
    JOIN users u ON u.id=p.user_id LEFT JOIN cities ci ON ci.id=p.city_id
    WHERE p.user_id=? AND p.approved=1 AND u.is_active=1`).get(Number(req.params.id));
  if (!p) return res.status(404).render('error', { title: 'Bulunamadı', message: 'Hizmet veren bulunamadı.' });
  const cats = db.prepare('SELECT c.* FROM provider_categories pc JOIN categories c ON c.id=pc.category_id WHERE provider_id=?').all(p.user_id);
  const cities = db.prepare('SELECT c.* FROM provider_cities pc JOIN cities c ON c.id=pc.city_id WHERE provider_id=?').all(p.user_id);
  const reviews = db.prepare(`SELECT rv.*, u.name customer_name, c.name cat_name FROM reviews rv JOIN users u ON u.id=rv.customer_id
    JOIN requests r ON r.id=rv.request_id JOIN categories c ON c.id=r.category_id
    WHERE rv.provider_id=? AND rv.is_visible=1 ORDER BY rv.id DESC`).all(p.user_id);
  res.render('public/provider', { title: p.business_name, metaDesc: (p.bio || '').slice(0, 155), p, cats, cities, reviews });
});

router.get('/robots.txt', (req, res) => {
  res.type('text/plain').send(`User-agent: *\nDisallow: /admin\nDisallow: /pro\nDisallow: /talep\nSitemap: ${req.protocol}://${req.get('host')}/sitemap.xml\n`);
});

router.get('/sitemap.xml', (req, res) => {
  const base = `${req.protocol}://${req.get('host')}`;
  const urls = ['/', '/hizmetler', '/nasil-calisir', '/garanti'];
  const cats = allCats();
  const cities = allCities();
  cats.forEach((c) => urls.push('/' + c.slug));
  cities.forEach((ci) => cats.forEach((c) => urls.push(`/${ci.slug}/${c.slug}`)));
  db.prepare('SELECT user_id FROM providers WHERE approved=1').all().forEach((p) => urls.push('/usta/' + p.user_id));
  res.type('application/xml').send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `<url><loc>${base}${u}</loc></url>`).join('\n')}\n</urlset>`);
});

// SEO sayfaları: /boya-badana, /istanbul/boya-badana, /istanbul/kadikoy/boya-badana
function renderCategoryPage(res, cat, city, district) {
  const place = district ? `${city.name} ${district.name}` : city ? city.name : '';
  const args = [cat.id];
  let where = 'pc.category_id=? AND p.approved=1 AND u.is_active=1';
  if (city) { where += ' AND p.user_id IN (SELECT provider_id FROM provider_cities WHERE city_id=?)'; args.push(city.id); }
  const providers = db.prepare(`SELECT p.*, u.name, ci.name city_name FROM providers p JOIN users u ON u.id=p.user_id
    JOIN provider_categories pc ON pc.provider_id=p.user_id LEFT JOIN cities ci ON ci.id=p.city_id
    WHERE ${where} ORDER BY p.rating_avg DESC, p.rating_count DESC, p.jobs_done DESC LIMIT 30`).all(...args);
  const rArgs = [cat.id];
  let rWhere = 'r.category_id=? AND rv.is_visible=1';
  if (city) { rWhere += ' AND r.city_id=?'; rArgs.push(city.id); }
  const reviews = db.prepare(`SELECT rv.*, u.name customer_name, p.business_name, p.user_id pid, ci.name city_name, d.name district_name
    FROM reviews rv JOIN requests r ON r.id=rv.request_id JOIN users u ON u.id=rv.customer_id
    JOIN providers p ON p.user_id=rv.provider_id JOIN cities ci ON ci.id=r.city_id LEFT JOIN districts d ON d.id=r.district_id
    WHERE ${rWhere} ORDER BY rv.id DESC LIMIT 10`).all(...rArgs);
  const prices = db.prepare(`SELECT MIN(q.price) mn, MAX(q.price) mx, AVG(q.price) av, COUNT(*) n FROM quotes q
    JOIN requests r ON r.id=q.request_id WHERE r.category_id=? ${city ? 'AND r.city_id=?' : ''}`).get(...(city ? [cat.id, city.id] : [cat.id]));
  const districts = city ? db.prepare('SELECT * FROM districts WHERE city_id=? ORDER BY name').all(city.id) : [];
  const related = db.prepare('SELECT * FROM categories WHERE group_name=? AND id!=? AND is_active=1 LIMIT 8').all(cat.group_name, cat.id);
  const title = `${place ? place + ' ' : ''}${cat.name} Fiyat Teklifi Al, Karşılaştır`;
  res.render('public/category', {
    title, metaDesc: `${place ? place + ' civarında ' : ''}${providers.length} ${cat.name} hizmet vereni hazır. Ücretsiz teklif al, yorumları oku, en uygununu seç.`,
    cat, city, district, place, providers, reviews, prices, districts, related, cities: city ? [] : allCities(),
  });
}

router.get('/:cat', (req, res, next) => {
  const cat = db.prepare('SELECT * FROM categories WHERE slug=? AND is_active=1').get(req.params.cat);
  if (!cat) return next();
  renderCategoryPage(res, cat, null, null);
});

router.get('/:city/:cat', (req, res, next) => {
  const city = db.prepare('SELECT * FROM cities WHERE slug=?').get(req.params.city);
  const cat = db.prepare('SELECT * FROM categories WHERE slug=? AND is_active=1').get(req.params.cat);
  if (!city || !cat) return next();
  renderCategoryPage(res, cat, city, null);
});

router.get('/:city/:district/:cat', (req, res, next) => {
  const city = db.prepare('SELECT * FROM cities WHERE slug=?').get(req.params.city);
  if (!city) return next();
  const district = db.prepare('SELECT * FROM districts WHERE city_id=? AND slug=?').get(city.id, req.params.district);
  const cat = db.prepare('SELECT * FROM categories WHERE slug=? AND is_active=1').get(req.params.cat);
  if (!district || !cat) return next();
  renderCategoryPage(res, cat, city, district);
});

module.exports = router;
