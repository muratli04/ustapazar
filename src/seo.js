// SEO: JSON-LD üreticileri (schema.org) ve sitemap yardımcıları.
// Çıktılar düz nesnedir; basarken views/partials/jsonld.ejs kullanın (< karakteri \u003c ile kaçışlanır).
const { slugify } = require('./util');

const clip = (s, n) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n);
const CTX = 'https://schema.org';
const absUrl = (base, p) => (!p ? undefined : /^https?:\/\//.test(p) ? p : base + (p.startsWith('/') ? p : '/' + p));
const imgUrl = (base, f) => { if (!f) return undefined; f = String(f); return /^https?:\/\//.test(f) ? f : /\.\./.test(f) ? undefined : `${base}/uploads/${f}`; };
const strip = (o) => { Object.keys(o).forEach((k) => (o[k] === undefined || o[k] === null || o[k] === '') && delete o[k]); return o; };

// Güvenli JSON metni: <script> içine konabilir (</script>, <!-- ve satır ayırıcılar kaçışlanır)
function safeJson(obj) {
  return JSON.stringify(obj).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

function organization(base, siteName) {
  return strip({ '@context': CTX, '@type': 'Organization', name: siteName, url: base + '/', logo: base + '/static/img/apple-touch-icon.png', areaServed: { '@type': 'Country', name: 'Kuzey Kıbrıs Türk Cumhuriyeti' } });
}
function website(base, siteName) {
  return { '@context': CTX, '@type': 'WebSite', name: siteName, url: base + '/', inLanguage: 'tr',
    potentialAction: { '@type': 'SearchAction', target: { '@type': 'EntryPoint', urlTemplate: base + '/ustalar?q={search_term_string}' }, 'query-input': 'required name=search_term_string' } };
}
// Ana sayfa için tek blokta Organization + WebSite
const siteGraph = (base, siteName) => ({ '@context': CTX, '@graph': [organization(base, siteName), website(base, siteName)].map((o) => { const c = { ...o }; delete c['@context']; return c; }) });

// items: [[ad, yol?], ...]; yolu olmayan son öğe geçerli sayfa
function breadcrumb(base, items) {
  return { '@context': CTX, '@type': 'BreadcrumbList', itemListElement: items.map((it, i) => strip({ '@type': 'ListItem', position: i + 1, name: clip(it[0], 120), item: it[1] ? absUrl(base, it[1]) : undefined })) };
}

// faqs: [{ items: [[soru, cevap], ...] }, ...] ya da düz [[soru, cevap]]
function faq(faqs) {
  const flat = (faqs || []).flatMap((g) => (Array.isArray(g) ? [g] : g.items || []));
  return { '@context': CTX, '@type': 'FAQPage', mainEntity: flat.map(([q, a]) => ({ '@type': 'Question', name: clip(q, 300), acceptedAnswer: { '@type': 'Answer', text: clip(a, 1500) } })) };
}

// Usta sayfası: yalnızca gerçek (görünür) yorumlar ve gerçek sayaçlar. Yorum yoksa AggregateRating/Review eklenmez.
function provider(base, p, { reviews = [], services = [], cats = [], url = '', city } = {}) {
  const real = reviews.filter((r) => r && r.is_visible !== 0 && Number.isInteger(Number(r.rating)) && r.rating >= 1 && r.rating <= 5);
  const ld = strip({
    '@context': CTX, '@type': 'LocalBusiness', name: clip(p.business_name, 120), url: absUrl(base, url),
    description: clip(p.tagline || p.bio, 300) || undefined, image: imgUrl(base, p.avatar),
    address: strip({ '@type': 'PostalAddress', addressLocality: city || p.city_name, addressCountry: 'CY' }),
    areaServed: cats.length ? cats.map((c) => c.name).slice(0, 10) : undefined,
  });
  if (!(ld.address.addressLocality)) delete ld.address;
  if (real.length) {
    const avg = real.reduce((s, r) => s + Number(r.rating), 0) / real.length;
    ld.aggregateRating = { '@type': 'AggregateRating', ratingValue: Math.round(avg * 10) / 10, reviewCount: real.length, bestRating: 5, worstRating: 1 };
    ld.review = real.slice(0, 10).map((r) => strip({
      '@type': 'Review', reviewRating: { '@type': 'Rating', ratingValue: Number(r.rating), bestRating: 5, worstRating: 1 },
      author: { '@type': 'Person', name: clip(String(r.customer_name || 'Müşteri').split(/\s+/)[0], 40) },
      reviewBody: clip(r.comment, 600) || undefined, datePublished: r.created_at ? String(r.created_at).slice(0, 10) : undefined,
    }));
  }
  const offers = services.filter((s) => s && s.name).slice(0, 15).map((s) => strip({
    '@type': 'Offer', itemOffered: { '@type': 'Service', name: clip(s.name, 120) },
    priceCurrency: Number(s.price) > 0 ? 'TRY' : undefined, price: Number(s.price) > 0 ? String(Number(s.price)) : undefined,
  }));
  if (offers.length) ld.makesOffer = offers;
  return ld;
}

// Randevu sayfası: LocalBusiness + ReserveAction
function booking(base, s, { url = '' } = {}) {
  const name = clip(s.title || s.business_name, 120);
  const link = absUrl(base, url);
  return strip({
    '@context': CTX, '@type': 'LocalBusiness', name, url: link, description: clip(s.intro || s.tagline, 300) || undefined, image: imgUrl(base, s.avatar),
    address: s.address || s.city_name ? strip({ '@type': 'PostalAddress', streetAddress: clip(s.address, 200) || undefined, addressLocality: s.city_name, addressCountry: 'CY' }) : undefined,
    potentialAction: { '@type': 'ReserveAction', target: { '@type': 'EntryPoint', urlTemplate: link, inLanguage: 'tr', actionPlatform: ['http://schema.org/DesktopWebPlatform', 'http://schema.org/MobileWebPlatform'] }, result: { '@type': 'Reservation', name: 'Randevu' } },
  });
}

function article(base, post, siteName) {
  return strip({ '@context': CTX, '@type': 'Article', headline: clip(post.title, 110), description: clip(post.excerpt, 300) || undefined,
    image: imgUrl(base, post.cover), datePublished: post.published_at ? String(post.published_at).replace(' ', 'T').slice(0, 19) : undefined,
    mainEntityOfPage: base + '/rehber/' + post.slug, author: { '@type': 'Organization', name: siteName }, publisher: { '@type': 'Organization', name: siteName } });
}

// Sitemap'e eklenecek yollar (public.js bunu çağırıp urls dizisine ekler). usta sayfaları public.js'te zaten var.
function extraSitemapPaths(db) {
  const urls = ['/rehber', '/randevu-sistemi'];
  db.prepare("SELECT slug FROM blog_posts WHERE is_published=1 ORDER BY published_at DESC").all().forEach((r) => urls.push('/rehber/' + r.slug));
  db.prepare(`SELECT s.slug FROM booking_settings s JOIN providers p ON p.user_id=s.provider_id JOIN users u ON u.id=s.provider_id
    WHERE s.enabled=1 AND p.approved=1 AND u.is_active=1 AND s.slug IS NOT NULL`).all().forEach((r) => urls.push('/randevu/' + r.slug));
  return urls;
}

// WhatsApp paylaşım / hazır mesaj yardımcıları: wa.me bağlantısı (numarasız, kişi seçtirir) ve başlık+bağlantı metni
function shareText(title, url) { return `${clip(title, 120)}\n${url}`; }
function whatsappShareUrl(title, url) { return 'https://wa.me/?text=' + encodeURIComponent(shareText(title, url)); }
// Belirli bir numaraya hazır mesaj (numara waUrl ile normalleştirilir)
function whatsappInquiryUrl(number, title, url, site) {
  const { waUrl } = require('./util');
  return waUrl(number, `Merhaba, ${site || 'yapacayik'} üzerindeki "${clip(title, 100)}" hakkında bilgi almak istiyorum.\n${url}`);
}

module.exports = { safeJson, organization, website, siteGraph, breadcrumb, faq, provider, booking, article, extraSitemapPaths, shareText, whatsappShareUrl, whatsappInquiryUrl, slugify };
