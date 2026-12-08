const express = require('express');
const { db, getSetting, PUBLIC_WHERE } = require('../db');
const { search, showcase, latest, getPublic, BASE_SELECT } = require('../listings');
const { slugify, catPhoto } = require('../util');
const { listPros } = require('../pros');
const { parse, matchCategory, suggest } = require('../search');
const router = express.Router();

const allCats = () => db.prepare('SELECT * FROM categories WHERE is_active=1 ORDER BY group_name, name').all();
const allCities = () => db.prepare('SELECT * FROM cities ORDER BY name').all();
const groupCats = (cats) => cats.reduce((g, c) => ((g[c.group_name] = g[c.group_name] || []).push(c), g), {});
const PER_PAGE = 20;
// Ana sayfada öncelikli gösterilecek hizmetler (Kıbrıs'ta en çok ihtiyaç duyulanlar)
const TOP = ['havuz-bakimi', 'klima-montaj-ve-servis', 'gunes-enerjisi-solar', 'boya-badana', 'villa-temizligi', 'evden-eve-nakliyat', 'tesisat-su', 'mutfak-dolabi', 'dugun-fotografcisi'];

router.get('/', (req, res) => {
  // Fotoğrafı olan, en çok ustası bulunan hizmetler
  const popular = db.prepare(`SELECT c.*, (SELECT COUNT(*) FROM provider_categories pc JOIN providers p ON p.user_id=pc.provider_id
      WHERE pc.category_id=c.id AND p.approved=1) pros, (SELECT COUNT(*) FROM requests r WHERE r.category_id=c.id) reqs
    FROM categories c WHERE c.is_active=1 ORDER BY pros DESC, reqs DESC, c.name`).all()
    .filter((c) => catPhoto(c.slug))
    .sort((a, b) => (TOP.indexOf(a.slug) + 1 || 99) - (TOP.indexOf(b.slug) + 1 || 99))
    .slice(0, 9);
  const rv = db.prepare('SELECT AVG(rating) a, COUNT(*) n FROM reviews WHERE is_visible=1').get();
  const reviews = db.prepare(`SELECT rv.*, u.name customer_name, p.business_name, p.user_id pid
    FROM reviews rv JOIN users u ON u.id=rv.customer_id JOIN providers p ON p.user_id=rv.provider_id
    WHERE rv.is_visible=1 AND rv.rating>=4 ORDER BY rv.id DESC LIMIT 6`).all();
  const counts = {
    providers: db.prepare('SELECT COUNT(*) c FROM providers WHERE approved=1').get().c,
    requests: db.prepare('SELECT COUNT(*) c FROM requests').get().c,
    listings: db.prepare(`SELECT COUNT(*) c FROM listings l JOIN providers p ON p.user_id=l.provider_id JOIN users u ON u.id=l.provider_id WHERE ${PUBLIC_WHERE}`).get().c,
  };
  const topPros = listPros({ sort: 'rating', limit: 4 }).rows;
  const cityCounts = db.prepare('SELECT c.*, (SELECT COUNT(*) FROM provider_cities pc JOIN providers p ON p.user_id=pc.provider_id WHERE pc.city_id=c.id AND p.approved=1) n FROM cities c ORDER BY n DESC, c.name').all();
  res.render('public/home', { seoLd: require('../seo').siteGraph(res.locals.baseUrl, res.locals.siteName || 'yapacayik'), avgRating: rv.a || 0, reviewCount: rv.n, topPros, cityCounts, popular, reviews, counts, showcase: showcase(8), latest: latest(8), cats: allCats(), cities: allCities(), groups: groupCats(allCats()) });
});

router.get('/ustalar', (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 80);
  const cityId = Number(req.query.sehir) || null, catId = Number(req.query.kategori) || null;
  const sort = String(req.query.sirala || 'rating');
  const page = Math.min(10000, Math.max(1, Math.floor(Number(req.query.sayfa)) || 1));
  const { total, rows } = listPros({ q, cityId, catId, sort, limit: 20, offset: (page - 1) * 20 });
  const qs = new URLSearchParams({ q, sehir: cityId || '', kategori: catId || '', sirala: sort }).toString();
  res.render('public/pros', { title: "Kıbrıs'ın ustaları", total, rows, q, cityId, catId, sort, page, pages: Math.ceil(total / 20), qs, cats: allCats(), cities: allCities() });
});

router.get('/hizmetler', (req, res) => res.render('public/categories', { title: 'Tüm hizmetler', groups: groupCats(allCats()) }));

// Kategori / şehir / ilçe sayfası: ilanlar + "teklif al" + gerçek tekliflerden fiyat aralığı
function renderSearch(req, res, { cat, city, district }) {
  const q = String(req.query.q || '').trim().slice(0, 80);
  const sort = String(req.query.sirala || 'default');
  const page = Math.min(10000, Math.max(1, Math.floor(Number(req.query.sayfa)) || 1));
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
    related: !total && q ? suggest(q).cats : [], heading, place, cat, city, district, q, sort, page, total, rows, pages: Math.ceil(total / PER_PAGE), prices, reviews,
    cats: allCats(), cities: allCities(),
    districts: city ? db.prepare('SELECT * FROM districts WHERE city_id=? ORDER BY name').all(city.id) : [],
  });
}

router.get('/ara', (req, res) => {
  const cat = req.query.kategori ? db.prepare('SELECT * FROM categories WHERE id=? AND is_active=1').get(Number(req.query.kategori)) : null;
  let city = req.query.sehir ? db.prepare('SELECT * FROM cities WHERE id=?').get(Number(req.query.sehir)) : null;
  const district = city && req.query.ilce ? db.prepare('SELECT * FROM districts WHERE id=? AND city_id=?').get(Number(req.query.ilce), city.id) : null;
  let q = String(req.query.q || '').trim().slice(0, 80);
  let c = cat;
  if (q) {
    // "girne klima montajı" -> şehir: Girne, kategori: Klima Montaj ve Servis
    const parsed = parse(q);
    if (parsed.city && !city) city = parsed.city;
    if (!c) {
      c = db.prepare('SELECT * FROM categories WHERE is_active=1 AND (slug=? OR name=?)').get(slugify(q), q) || matchCategory(parsed.terms);
      if (c) q = '';
    }
    if (parsed.city && !parsed.terms.length) q = '';
  }
  if (c && !q) {
    const qs = req.query.sirala ? `?sirala=${encodeURIComponent(req.query.sirala)}` : '';
    return res.redirect('/' + [city && city.slug, district && district.slug, c.slug].filter(Boolean).join('/') + qs);
  }
  req.query.q = q;
  renderSearch(req, res, { cat: c, city, district });
});

// Arama kutusu önerileri
router.get('/api/oneri', (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 60);
  res.set('Cache-Control', 'public, max-age=60');
  res.json(q.length < 2 ? { cats: [], pros: [] } : suggest(q));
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
    require('../stats').track(l.provider_id, 'listing_view');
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

// ============ Yasal ve kurumsal içerik sayfaları ============
const clean = (v) => { const s = String(v == null ? '' : v).trim(); return /^[-–—.]*$/.test(s) ? '' : s; };
const MONTHS = ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'];
function trDate(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v || '').trim());
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) return clean(v) || '21 Kasım 2026';
  return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}`;
}
function companyInfo() {
  const city = clean(getSetting('company_city', '')) || 'Lefkoşa';
  const address = clean(getSetting('company_address', ''));
  const full = address ? (/kktc|kuzey kıbrıs/i.test(address) ? address : `${address}, ${city}, KKTC`) : `${city}, KKTC`;
  return {
    name: clean(getSetting('company_name', '')) || clean(getSetting('site_name', '')) || 'yapacayik',
    address, city, fullAddress: full,
    tax: clean(getSetting('company_tax', '')), mersis: clean(getSetting('company_mersis', '')),
    phone: clean(getSetting('site_phone', '')), email: clean(getSetting('site_email', '')),
  };
}
function legalCtx() {
  const fees = db.prepare('SELECT MIN(quote_fee) mn, MAX(quote_fee) mx FROM categories WHERE is_active=1').get() || {};
  return {
    company: companyInfo(), legalUpdated: trDate(getSetting('legal_updated', '2026-11-21')),
    guaranteeLimit: Math.max(0, Number(getSetting('guarantee_limit', 0)) || 0), cardPay: require('../payments').activeGatewayName() !== 'havale', refundHours: Number(getSetting('refund_unviewed_hours', 72)),
    maxQuotes: Number(getSetting('max_quotes', 5)), freeQuotes: Number(getSetting('free_quotes', 2)),
    free: Number(getSetting('free_listings', 1)), freeDays: Number(getSetting('free_listing_days', 30)),
    bonus: Number(getSetting('signup_bonus', 0)), vat: Number(getSetting('vat_rate', 20)), fees: { mn: fees.mn || 0, mx: fees.mx || 0 },
  };
}
function packageGroups() {
  const rows = db.prepare('SELECT * FROM packages WHERE is_active=1 ORDER BY sort, price, id').all();
  const META = {
    listing: ['İlan yayını', 'Kendi hizmet ilanını aç; müşteriler seni arama sonuçlarında bulsun ve doğrudan ulaşsın.', 'file'],
    featured: ['Öne çıkarma', 'İlanın kategori ve şehir sonuçlarında üst sıralarda, vurgulu etiketle gösterilir.', 'star'],
    showcase: ['Vitrin', 'İlanın ana sayfadaki vitrin alanında, en çok ziyaret edilen yerde yer alır.', 'trend'],
    bump: ['Yukarı taşı', 'İlanını tek dokunuşla listenin başına taşı, yeniden görünür ol.', 'bolt'],
    bundle: ['Paket fırsatları', 'Birden fazla hizmeti tek pakette, ayrı ayrı almaktan daha avantajlı fiyatla al.', 'gift'],
  };
  const ORDER = ['listing', 'featured', 'showcase', 'bump', 'bundle'];
  const by = {};
  rows.forEach((r) => { const k = META[r.type] ? r.type : 'other'; (by[k] = by[k] || []).push(r); });
  return [...ORDER, 'other'].filter((k) => by[k] && by[k].length).map((k) => {
    const m = META[k] || ['Diğer paketler', 'Diğer ilan ve reklam seçenekleri.', 'package'];
    const items = by[k].map((p, i, a) => ({ ...p, popular: a.length >= 3 && i === 1, perDay: p.days > 1 ? Math.round(p.price / p.days) : 0 }));
    return { key: k, title: m[0], sub: m[1], icon: m[2], items };
  });
}

const D = (o) => o;
const DOCS = {
  'kullanim-kosullari': D({ title: 'Kullanım koşulları', kicker: 'Kullanıcı sözleşmesi', cy: 'lefkosa', version: '1.0', sub: 'Platformu kullanırken hem sizin hem bizim hak ve yükümlülüklerimiz: üyelik, talep ve teklif süreci, mesajlaşma, yorumlar ve hesap kuralları.', desc: 'Kullanım koşulları: üyelik, talep ve teklif süreci, ilan kuralları, mesajlaşma ve yorum kuralları, sorumluluk sınırı ve uyuşmazlık.' }),
  'hizmet-veren-sozlesmesi': D({ title: 'Hizmet veren sözleşmesi', kicker: 'Ustalar için', cy: 'marina', version: '1.0', sub: 'Usta ve firmaların platformda teklif vermesi, ilan açması ve reklam paketi kullanmasına ilişkin şartlar.', desc: 'Hizmet veren (usta) sözleşmesi: başvuru ve onay, teklif ücreti, ücretsiz teklif ve iade, ilan paketleri, yönlendirme yasağı ve fesih.' }),
  'mesafeli-satis-sozlesmesi': D({ title: 'Mesafeli satış sözleşmesi', kicker: 'İlan ve reklam paketleri', cy: 'girne', version: '1.0', sub: 'Teklif bakiyesi, ilan yayını ve reklam paketlerinin elektronik ortamda satışına ilişkin ön bilgilendirme ve sözleşme.', desc: 'Mesafeli satış sözleşmesi ve ön bilgilendirme: satıcı bilgileri, hizmetin ifası, cayma hakkı ve dijital hizmet istisnası, uyuşmazlık.' }),
  'iptal-iade': D({ title: 'İptal ve iade koşulları', kicker: 'Ödemeler', cy: 'sahil', version: '1.0', sub: 'Teklif ücretleri, bakiye ve reklam paketleri için iptal, iade ve süre uzatma kuralları.', desc: 'İptal ve iade koşulları: teklif ücreti iadesi, görülmeyen tekliflerin otomatik iadesi, paket iadesi, bakiye iadesi ve başvuru yolu.' }),
  kvkk: D({ title: 'Gizlilik ve Kişisel Verilerin Korunması', kicker: 'Aydınlatma metni', cy: 'bellapais', version: '1.0', sub: 'Hangi kişisel verilerinizi, neden, ne kadar süre işlediğimiz ve haklarınızı nasıl kullanabileceğiniz.', desc: 'Gizlilik politikası ve KKTC Kişisel Verilerin Korunması Yasası kapsamında aydınlatma metni: işlenen veriler, amaçlar, aktarım, saklama süreleri ve haklarınız.' }),
  'cerez-politikasi': D({ title: 'Çerez politikası', kicker: 'Çerezler', cy: 'iskele', version: '1.0', sub: 'Sitede yalnızca oturumun çalışması için gerekli çerez kullanılır. Analitik veya reklam çerezi yoktur.', desc: 'Çerez politikası: yalnızca zorunlu oturum çerezi (up.sid) kullanılır; analitik, reklam veya takip çerezi yoktur.' }),
  'topluluk-kurallari': D({ title: 'Topluluk kuralları', kicker: 'Saygılı ve güvenilir bir topluluk', cy: 'guzelyurt', version: '1.0', sub: 'Mesajlaşma ve yorumlarda uyulması gereken kurallar, yasaklı davranışlar ve ihlalleri nasıl bildirebileceğiniz.', desc: 'Topluluk kuralları: yorum ve mesaj etiği, yasaklı davranışlar, sahte yorum yasağı ve ihlal bildirimi.' }),
  garanti: D({ title: 'Garanti', kicker: 'Güvenle çalış', cy: 'gazimagusa', version: '', sub: 'Platform üzerinden anlaştığın işlerde maddi zararlara karşı garanti kapsamı ve başvuru süreci.', desc: 'Garanti kapsamı, limiti, adım adım başvuru süreci ve kapsam dışı durumlar.' }),
};
const DOC_LIST = ['kullanim-kosullari', 'hizmet-veren-sozlesmesi', 'mesafeli-satis-sozlesmesi', 'iptal-iade', 'kvkk', 'cerez-politikasi', 'topluluk-kurallari', 'garanti']
  .map((slug) => ({ slug, title: DOCS[slug].title }));

Object.keys(DOCS).forEach((slug) => {
  router.get('/' + slug, (req, res, next) => {
    const doc = DOCS[slug];
    const ctx = legalCtx();
    if (slug === 'garanti' && !ctx.guaranteeLimit) return res.status(404).render('error', { title: 'Sayfa bulunamadı', message: 'Şu an bir garanti programımız yok.' });
    res.render('public/legal/' + slug, ctx, (err, body) => {
      if (err) return next(err);
      const toc = [];
      body.replace(/<h2 id="([^"]+)">([\s\S]*?)<\/h2>/g, (m, id, t) => { toc.push({ id, text: t.replace(/<[^>]+>/g, '').trim() }); return m; });
      res.render('public/page', { ...ctx, title: doc.title, metaDesc: doc.desc, slug, doc, body, toc, related: DOC_LIST.filter((d) => d.slug !== 'garanti' || ctx.guaranteeLimit > 0) });
    });
  });
});
router.get('/gizlilik', (req, res) => res.redirect(301, '/kvkk'));

router.get('/nasil-calisir', (req, res) => res.render('public/how', {
  ...legalCtx(), title: 'Nasıl çalışır?', metaDesc: 'yapacayik nasıl çalışır: talep aç, ustalardan teklif al, karşılaştır ve seç. Ustalar için teklif verme ve ilan açma adımları.',
}));
router.get('/hakkimizda', (req, res) => res.render('public/about', {
  ...legalCtx(), title: 'Hakkımızda', metaDesc: "yapacayik, Kıbrıs'ta hizmet arayanları güvenilir usta ve firmalarla buluşturan yerel bir pazaryeridir. Misyonumuz, değerlerimiz ve nasıl çalıştığımız.",
}));
router.get('/reklam-paketleri', (req, res) => res.render('public/packages', {
  ...legalCtx(), title: 'Ustalar için fiyatlar ve paketler', metaDesc: 'Teklif ücretleri, ilan yayını, öne çıkarma ve vitrin paketlerinin güncel fiyatları. İş başına komisyon yok; yeni ustalara ücretsiz teklif hakkı.',
  groups: packageGroups(),
  bookingPlans: require('../booking').plans().filter((b) => b.code !== 'free' && b.price_month > 0), trialMonths: require('../booking').trialMonths(),
}));

// SSS
router.get('/sss', (req, res) => res.render('public/faq', {
  ...legalCtx(), title: 'Sık sorulan sorular', metaDesc: 'yapacayik hakkında sık sorulan sorular: talep ve teklif süreci, ücretler, mesajlaşma, yorumlar ve hesap işlemleri.',
}));

// İletişim
const CONTACT_SUBJECTS = ['Genel soru', 'Usta olarak katılmak istiyorum', 'Ödeme veya iade', 'Garanti', 'Kişisel veri başvurusu', 'Hata veya öneri bildirimi', 'İş birliği', 'Diğer'];
const contactHits = new Map();
function contactLimited(ip) {
  const now = Date.now();
  if (contactHits.size > 5000) for (const [k, v] of contactHits) if (!v.some((t) => now - t < 3600e3)) contactHits.delete(k);
  const arr = (contactHits.get(ip) || []).filter((t) => now - t < 3600e3);
  if (arr.length >= 5) { contactHits.set(ip, arr); return true; }
  arr.push(now); contactHits.set(ip, arr);
  return false;
}
function renderContact(res, req, values, error, status) {
  res.status(status || 200).render('public/contact', {
    ...legalCtx(), title: 'İletişim', metaDesc: 'yapacayik ile iletişime geç: e-posta, telefon, adres ve iletişim formu. Giriş yapan kullanıcılar için destek başvurusu.',
    subjects: CONTACT_SUBJECTS.filter((x) => x !== 'Garanti' || Number(getSetting('guarantee_limit', 0)) > 0), error: error || '',
    v: Object.assign({ name: req.user ? req.user.name : '', email: req.user ? req.user.email : '', subject: '', message: '' }, values || {}),
  });
}
router.get('/iletisim', (req, res) => renderContact(res, req));
router.post('/iletisim', (req, res) => {
  const b = req.body || {};
  const v = {
    name: String(b.name || '').trim().slice(0, 100), email: String(b.email || '').trim().slice(0, 150),
    subject: String(b.subject || '').trim().slice(0, 150), message: String(b.message || '').trim().slice(0, 4000),
  };
  // Gizli alan (honeypot): botlar doldurur; kaydetmeden başarılı gibi yanıtla
  if (String(b.website || b.url || '').trim()) { req.flash('success', 'Mesajın alındı. Teşekkürler.'); return res.redirect('/iletisim'); }
  if (v.name.length < 2) return renderContact(res, req, v, 'Lütfen adını yaz.', 400);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v.email)) return renderContact(res, req, v, 'Lütfen geçerli bir e-posta adresi yaz.', 400);
  if (v.message.length < 10) return renderContact(res, req, v, 'Mesajın en az 10 karakter olmalı.', 400);
  if (!v.subject) v.subject = 'Genel soru';
  if (contactLimited(req.ip || 'x')) return renderContact(res, req, v, 'Çok fazla mesaj gönderdin. Lütfen bir saat sonra tekrar dene ya da e-posta gönder.', 429);
  db.prepare('INSERT INTO contact_messages(name,email,subject,message,ip,user_id) VALUES(?,?,?,?,?,?)')
    .run(v.name, v.email, v.subject, v.message, String(req.ip || '').slice(0, 64), req.user ? req.user.id : null);
  req.flash('success', 'Mesajın bize ulaştı. En geç 2 iş günü içinde e-posta ile dönüş yapacağız.');
  res.redirect('/iletisim');
});

router.get('/robots.txt', (req, res) => {
  res.type('text/plain').send(`User-agent: *\nDisallow: /admin\nDisallow: /pro\nDisallow: /talep\nDisallow: /mesajlar\nDisallow: /odeme\nSitemap: ${req.protocol}://${req.get('host')}/sitemap.xml\n`);
});

router.get('/sitemap.xml', (req, res) => {
  const base = process.env.BASE_URL || `${req.protocol}://${req.get('host')}`;
  const urls = ['/', '/hizmetler', '/randevu', '/ustalar', '/nasil-calisir', ...(Number(getSetting('guarantee_limit', 0)) > 0 ? ['/garanti'] : []), '/reklam-paketleri', '/hakkimizda', '/sss', '/iletisim', '/kullanim-kosullari', '/hizmet-veren-sozlesmesi', '/mesafeli-satis-sozlesmesi', '/iptal-iade', '/kvkk', '/cerez-politikasi', '/topluluk-kurallari'];
  const cats = allCats();
  try { urls.push(...require('../seo').extraSitemapPaths(db)); } catch (e) { /* ek yollar isteğe bağlı */ }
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
