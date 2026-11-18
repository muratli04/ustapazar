const express = require('express');
const { db, getSetting, PUBLIC_WHERE } = require('../db');
const { search, showcase, latest, getPublic, BASE_SELECT } = require('../listings');
const { slugify } = require('../util');
const router = express.Router();

const allCats = () => db.prepare('SELECT * FROM categories WHERE is_active=1 ORDER BY group_name, name').all();
const allCities = () => db.prepare('SELECT * FROM cities ORDER BY name').all();
const groupCats = (cats) => cats.reduce((g, c) => ((g[c.group_name] = g[c.group_name] || []).push(c), g), {});
const PER_PAGE = 20;

router.get('/', (req, res) => {
  const popular = db.prepare(`SELECT c.*, COUNT(r.id) n FROM categories c LEFT JOIN requests r ON r.category_id=c.id
    WHERE c.is_active=1 GROUP BY c.id ORDER BY n DESC, c.name LIMIT 8`).all();
  const reviews = db.prepare(`SELECT rv.*, u.name customer_name, p.business_name, p.user_id pid
    FROM reviews rv JOIN users u ON u.id=rv.customer_id JOIN providers p ON p.user_id=rv.provider_id
    WHERE rv.is_visible=1 AND rv.rating>=4 ORDER BY rv.id DESC LIMIT 6`).all();
  const counts = {
    providers: db.prepare('SELECT COUNT(*) c FROM providers WHERE approved=1').get().c,
    requests: db.prepare('SELECT COUNT(*) c FROM requests').get().c,
    listings: db.prepare(`SELECT COUNT(*) c FROM listings l JOIN providers p ON p.user_id=l.provider_id JOIN users u ON u.id=l.provider_id WHERE ${PUBLIC_WHERE}`).get().c,
  };
  res.render('public/home', { popular, reviews, counts, showcase: showcase(8), latest: latest(8), cats: allCats(), cities: allCities(), groups: groupCats(allCats()) });
});

router.get('/hizmetler', (req, res) => res.render('public/categories', { title: 'Tüm hizmetler', groups: groupCats(allCats()) }));

// Kategori / şehir / ilçe sayfası: ilanlar + "teklif al" + gerçek tekliflerden fiyat aralığı
function renderSearch(req, res, { cat, city, district }) {
  const q = String(req.query.q || '').trim().slice(0, 80);
  const sort = String(req.query.sirala || 'default');
  const page = Math.max(1, Number(req.query.sayfa) || 1);
  const { total, rows } = search({ q, categoryId: cat && cat.id, cityId: city && city.id, districtId: district && district.id, sort, limit: PER_PAGE, offset: (page - 1) * PER_PAGE });
  const place = district ? `${city.name} ${district.name}` : city ? city.name : '';
  const heading = cat ? `${place ? place + ' ' : ''}${cat.name}` : q ? `"${q}" için sonuçlar` : place ? `${place} hizmet ilanları` : 'Tüm ilanlar';
  let prices = null, reviews = [];
  if (cat) {
    prices = db.prepare(`SELECT MIN(q.price) mn, MAX(q.price) mx, AVG(q.price) av, COUNT(*) n FROM quotes q
      JOIN requests r ON r.id=q.request_id WHERE r.category_id=? ${city ? 'AND r.city_id=?' : ''}`).get(...(city ? [cat.id, city.id] : [cat.id]));
    reviews = db.prepare(`SELECT rv.*, u.name customer_name, p.business_name, p.user_id pid FROM reviews rv
      JOIN users u ON u.id=rv.customer_id JOIN providers p ON p.user_id=rv.provider_id
      LEFT JOIN requests r ON r.id=rv.request_id LEFT JOIN listings l ON l.id=rv.listing_id
      WHERE rv.is_visible=1 AND COALESCE(r.category_id, l.category_id)=? ORDER BY rv.id DESC LIMIT 6`).all(cat.id);
  }
  res.render('public/listing-search', {
    title: cat ? `${heading} Fiyatları, Ustalar ve İlanlar` : heading,
    metaDesc: cat ? `${place ? place + ' ' : ''}${cat.name}: ${total} ilan. Ücretsiz teklif al ya da ustaya doğrudan ulaş, fiyatları ve yorumları karşılaştır.` : null,
    heading, place, cat, city, district, q, sort, page, total, rows, pages: Math.ceil(total / PER_PAGE), prices, reviews,
    cats: allCats(), cities: allCities(),
    districts: city ? db.prepare('SELECT * FROM districts WHERE city_id=? ORDER BY name').all(city.id) : [],
  });
}

router.get('/ara', (req, res) => {
  const cat = req.query.kategori ? db.prepare('SELECT * FROM categories WHERE id=? AND is_active=1').get(Number(req.query.kategori)) : null;
  const city = req.query.sehir ? db.prepare('SELECT * FROM cities WHERE id=?').get(Number(req.query.sehir)) : null;
  const district = city && req.query.ilce ? db.prepare('SELECT * FROM districts WHERE id=? AND city_id=?').get(Number(req.query.ilce), city.id) : null;
  let q = String(req.query.q || '').trim();
  let c = cat;
  if (!c && q) {
    const s = slugify(q);
    c = db.prepare('SELECT * FROM categories WHERE is_active=1 AND (slug=? OR name=?)').get(s, q)
      || db.prepare('SELECT * FROM categories WHERE is_active=1 AND slug LIKE ? ORDER BY length(slug) LIMIT 1').get(`%${s}%`);
    if (c) q = '';
  }
  if (c && !q) {
    const qs = req.query.sirala ? `?sirala=${encodeURIComponent(req.query.sirala)}` : '';
    return res.redirect('/' + [city && city.slug, district && district.slug, c.slug].filter(Boolean).join('/') + qs);
  }
  req.query.q = q;
  renderSearch(req, res, { cat: c, city, district });
});

router.get('/ilan/:id{/:slug}', (req, res) => {
  const l = getPublic(Number(req.params.id));
  const isOwnerOrAdmin = (x) => req.user && (req.user.role === 'admin' || (x && req.user.id === x.provider_id));
  let listing = l;
  if (!listing) {
    const raw = db.prepare(`${BASE_SELECT} WHERE l.id=?`).get(Number(req.params.id));
    if (raw && isOwnerOrAdmin(raw)) listing = raw;
    else return res.status(404).render('error', { title: 'İlan bulunamadı', message: 'Bu ilan yayından kaldırılmış ya da süresi dolmuş olabilir.' });
  }
  req.session.viewed = req.session.viewed || [];
  if (l && !req.session.viewed.includes(l.id) && !isOwnerOrAdmin(l)) {
    req.session.viewed = req.session.viewed.slice(-200).concat(l.id);
    db.prepare('UPDATE listings SET views=views+1 WHERE id=?').run(l.id);
  }
  const photos = db.prepare('SELECT * FROM listing_photos WHERE listing_id=? ORDER BY sort, id').all(listing.id);
  const districts = db.prepare('SELECT d.* FROM listing_districts ld JOIN districts d ON d.id=ld.district_id WHERE ld.listing_id=? ORDER BY d.name').all(listing.id);
  const p = db.prepare('SELECT p.*, u.created_at member_since FROM providers p JOIN users u ON u.id=p.user_id WHERE user_id=?').get(listing.provider_id);
  const reviews = db.prepare(`SELECT rv.*, u.name customer_name FROM reviews rv JOIN users u ON u.id=rv.customer_id
    WHERE rv.provider_id=? AND rv.is_visible=1 ORDER BY rv.id DESC LIMIT 10`).all(listing.provider_id);
  const similar = search({ categoryId: listing.category_id, cityId: listing.city_id, limit: 5 }).rows.filter((x) => x.id !== listing.id).slice(0, 4);
  const fav = req.user ? !!db.prepare('SELECT 1 FROM favorites WHERE user_id=? AND listing_id=?').get(req.user.id, listing.id) : false;
  const thread = req.user ? db.prepare('SELECT id FROM threads WHERE listing_id=? AND customer_id=?').get(listing.id, req.user.id) : null;
  res.render('public/listing', { title: listing.title, metaDesc: listing.description.slice(0, 155), l: listing, preview: !l, photos, districts, p, reviews, similar, fav, thread });
});

router.get('/usta/:id', (req, res) => {
  const p = db.prepare(`SELECT p.*, u.name, u.created_at member_since, ci.name city_name FROM providers p
    JOIN users u ON u.id=p.user_id LEFT JOIN cities ci ON ci.id=p.city_id
    WHERE p.user_id=? AND p.approved=1 AND u.is_active=1`).get(Number(req.params.id));
  if (!p) return res.status(404).render('error', { title: 'Bulunamadı', message: 'Hizmet veren bulunamadı.' });
  const cats = db.prepare('SELECT c.* FROM provider_categories pc JOIN categories c ON c.id=pc.category_id WHERE provider_id=?').all(p.user_id);
  const cities = db.prepare('SELECT c.* FROM provider_cities pc JOIN cities c ON c.id=pc.city_id WHERE provider_id=?').all(p.user_id);
  const listings = db.prepare(`${BASE_SELECT} WHERE l.provider_id=? AND ${PUBLIC_WHERE} ORDER BY is_featured DESC, l.bumped_at DESC`).all(p.user_id);
  const reviews = db.prepare(`SELECT rv.*, u.name customer_name, COALESCE(c.name, l.title) cat_name FROM reviews rv JOIN users u ON u.id=rv.customer_id
    LEFT JOIN requests r ON r.id=rv.request_id LEFT JOIN categories c ON c.id=r.category_id LEFT JOIN listings l ON l.id=rv.listing_id
    WHERE rv.provider_id=? AND rv.is_visible=1 ORDER BY rv.id DESC`).all(p.user_id);
  res.render('public/provider', { title: p.business_name, metaDesc: (p.bio || '').slice(0, 155), p, cats, cities, listings, reviews });
});

const PAGES = {
  'nasil-calisir': 'Nasıl çalışır?',
  garanti: 'Garanti',
  'reklam-paketleri': 'Ustalar için fiyatlar',
  'kullanim-kosullari': 'Kullanım koşulları',
  kvkk: 'KVKK aydınlatma metni',
  'mesafeli-satis-sozlesmesi': 'Mesafeli satış sözleşmesi',
  'iptal-iade': 'İptal ve iade koşulları',
  hakkimizda: 'Hakkımızda',
};
Object.entries(PAGES).forEach(([slug, title]) => {
  router.get('/' + slug, (req, res) => res.render('public/page', {
    title, slug,
    guaranteeLimit: Number(getSetting('guarantee_limit', 10000)),
    refundHours: Number(getSetting('refund_unviewed_hours', 72)), maxQuotes: Number(getSetting('max_quotes', 5)),
    packages: db.prepare('SELECT * FROM packages WHERE is_active=1 ORDER BY sort, price').all(),
    fees: db.prepare('SELECT MIN(quote_fee) mn, MAX(quote_fee) mx FROM categories WHERE is_active=1').get(),
    free: Number(getSetting('free_listings', 1)), freeDays: Number(getSetting('free_listing_days', 30)), bonus: Number(getSetting('signup_bonus', 200)),
    company: { name: getSetting('company_name', 'UstaPazar Teknoloji A.Ş.'), address: getSetting('company_address', '-'), tax: getSetting('company_tax', '-'),
      phone: getSetting('site_phone', ''), email: getSetting('site_email', '') },
  }));
});

router.get('/robots.txt', (req, res) => {
  res.type('text/plain').send(`User-agent: *\nDisallow: /admin\nDisallow: /pro\nDisallow: /talep\nDisallow: /mesajlar\nDisallow: /odeme\nSitemap: ${req.protocol}://${req.get('host')}/sitemap.xml\n`);
});

router.get('/sitemap.xml', (req, res) => {
  const base = process.env.BASE_URL || `${req.protocol}://${req.get('host')}`;
  const urls = ['/', '/hizmetler', '/nasil-calisir', '/garanti', '/reklam-paketleri'];
  const cats = allCats();
  cats.forEach((c) => urls.push('/' + c.slug));
  allCities().forEach((ci) => cats.forEach((c) => urls.push(`/${ci.slug}/${c.slug}`)));
  db.prepare(`SELECT l.id, l.title FROM listings l JOIN providers p ON p.user_id=l.provider_id JOIN users u ON u.id=l.provider_id WHERE ${PUBLIC_WHERE}`)
    .all().forEach((l) => urls.push(`/ilan/${l.id}/${slugify(l.title)}`));
  db.prepare('SELECT user_id FROM providers WHERE approved=1').all().forEach((p) => urls.push('/usta/' + p.user_id));
  res.type('application/xml').send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `<url><loc>${base}${u}</loc></url>`).join('\n')}\n</urlset>`);
});

router.get('/:cat', (req, res, next) => {
  const cat = db.prepare('SELECT * FROM categories WHERE slug=? AND is_active=1').get(req.params.cat);
  if (!cat) return next();
  renderSearch(req, res, { cat });
});
router.get('/:city/:cat', (req, res, next) => {
  const city = db.prepare('SELECT * FROM cities WHERE slug=?').get(req.params.city);
  const cat = db.prepare('SELECT * FROM categories WHERE slug=? AND is_active=1').get(req.params.cat);
  if (!city || !cat) return next();
  renderSearch(req, res, { cat, city });
});
router.get('/:city/:district/:cat', (req, res, next) => {
  const city = db.prepare('SELECT * FROM cities WHERE slug=?').get(req.params.city);
  if (!city) return next();
  const district = db.prepare('SELECT * FROM districts WHERE city_id=? AND slug=?').get(city.id, req.params.district);
  const cat = db.prepare('SELECT * FROM categories WHERE slug=? AND is_active=1').get(req.params.cat);
  if (!district || !cat) return next();
  renderSearch(req, res, { cat, city, district });
});

module.exports = router;
