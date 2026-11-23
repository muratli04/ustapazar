// Akıllı arama: Türkçe karakter/ek toleransı, eş anlamlılar, şehir ve kategori algılama
const { db } = require('./db');
const { norm } = require('./util');

const STOP = new Set(['ve', 'ile', 'icin', 'bir', 'en', 'iyi', 'ucuz', 'uygun', 'usta', 'ustasi', 'ustalari', 'ustalar', 'firma', 'firmasi',
  'firmalari', 'fiyat', 'fiyati', 'fiyatlari', 'hizmet', 'hizmeti', 'hizmetleri', 'kibris', 'kktc', 'yakinimda', 'acil', 'ariyorum',
  'lazim', 'gerek', 'istiyorum', 'yaptirmak', 'yapan', 'yapacak', 'nerede', 'de', 'da', 'ne', 'kac', 'para']);

// Halkın kullandığı kelime -> sitedeki karşılığı
const SYN = {
  tasima: 'nakliyat', tasimaci: 'nakliyat', nakliye: 'nakliyat', nakliyeci: 'nakliyat', evden: 'nakliyat', tasinma: 'nakliyat',
  ac: 'klima', kilima: 'klima', klimaci: 'klima', split: 'klima', inverter: 'klima',
  gunes: 'solar', panel: 'solar', solar: 'gunes', fotovoltaik: 'solar', aku: 'solar',
  boyaci: 'boya', badana: 'boya', boyama: 'boya', alci: 'boya', alcipan: 'boya',
  temizlikci: 'temizlik', hizmetci: 'temizlik', yardimci: 'temizlik', airbnb: 'temizlik', koltuk: 'temizlik',
  tesisatci: 'tesisat', su: 'tesisat', musluk: 'tesisat', kacak: 'tesisat', hidrofor: 'tesisat', tikaniklik: 'tesisat', banyo: 'tesisat',
  elektrikci: 'elektrik', sigorta: 'elektrik', priz: 'elektrik', aydinlatma: 'elektrik',
  havuzcu: 'havuz', pool: 'havuz',
  marangoz: 'dolap', mobilya: 'dolap', mutfak: 'dolap', gardirop: 'dolap', dolapci: 'dolap',
  ogretmen: 'ders', hoca: 'ders', kurs: 'ders', ielts: 'ingilizce', english: 'ingilizce',
  fotografci: 'fotograf', foto: 'fotograf', dron: 'fotograf', drone: 'fotograf', nisan: 'dugun', dugunci: 'dugun',
  bahcivan: 'bahce', peyzaj: 'bahce', cim: 'bahce', budama: 'bahce',
};

const stem = (t) => (t.length <= 4 ? t : t.slice(0, Math.max(4, t.length - 2)));

// "girne klima montajı" -> { city, terms: [{ raw: 'klima', alts: ['klim'] }, ...] }
function parse(q) {
  const cities = db.prepare('SELECT * FROM cities').all();
  let city = null;
  const tokens = norm(q).split(' ').filter(Boolean).filter((t) => {
    const c = cities.find((x) => norm(x.name) === t || (t.length > 3 && stem(norm(x.name)) === stem(t)));
    if (c && !city) { city = c; return false; }
    return !STOP.has(t) && t.length > 1;
  });
  const terms = tokens.map((t) => {
    const alts = new Set();
    // "kaçağı" -> kacak, "öğretmeni" -> ogretmen
    const key = SYN[t] ? t : Object.keys(SYN).find((k) => k.length > 2 && (t.startsWith(k) || stem(k) === stem(t)));
    const syn = key && SYN[key];
    if (t.length > 2 || !syn) alts.add(stem(t));
    if (syn) alts.add(stem(syn));
    return { raw: t, alts: [...alts] };
  });
  return { city, terms };
}

// Her terim, verilen sütunlardan en az birinde geçmeli
function whereFor(terms, cols) {
  const parts = [];
  const args = [];
  for (const t of terms) {
    const ors = [];
    for (const a of t.alts) for (const c of cols) { ors.push(`norm(${c}) LIKE ?`); args.push(`%${a}%`); }
    parts.push(`(${ors.join(' OR ')})`);
  }
  return { sql: parts.join(' AND '), args };
}

const catHay = (c) => norm(`${c.name} ${c.group_name} ${c.slug.replace(/-/g, ' ')} ${c.description || ''}`);

// Sorgu bir kategoriyi tam karşılıyorsa o kategoriyi döndürür
function matchCategory(terms) {
  if (!terms.length) return null;
  let best = null;
  for (const c of db.prepare('SELECT * FROM categories WHERE is_active=1').all()) {
    const name = norm(`${c.name} ${c.slug.replace(/-/g, ' ')}`);
    const hits = terms.filter((t) => t.alts.some((a) => name.includes(a))).length;
    if (hits === terms.length && (!best || name.length < best.len)) best = { c, len: name.length };
  }
  return best && best.c;
}

// Arama kutusu önerileri: kategoriler + ustalar
function suggest(q) {
  const { city, terms } = parse(q);
  if (!terms.length) return { cats: [], pros: [], city: city && city.name };
  const cats = db.prepare('SELECT id, name, slug, group_name, description FROM categories WHERE is_active=1').all()
    .map((c) => {
      const hay = catHay(c);
      const name = norm(c.name);
      const hits = terms.filter((t) => t.alts.some((a) => hay.includes(a))).length;
      const nameHits = terms.filter((t) => t.alts.some((a) => name.includes(a))).length;
      return { c, hits, score: nameHits * 3 + hits };
    })
    .filter((x) => (terms.length ? x.hits >= terms.length : true))
    .sort((a, b) => b.score - a.score || a.c.name.length - b.c.name.length)
    .slice(0, 6)
    .map(({ c }) => ({ name: c.name, group: c.group_name, url: '/' + (city ? city.slug + '/' : '') + c.slug, city: city && city.name }));
  let pros = [];
  if (terms.length) {
    const w = whereFor(terms, ['p.business_name', 'p.tagline']);
    pros = db.prepare(`SELECT p.user_id, p.business_name, p.rating_avg, p.rating_count, ci.name city_name FROM providers p
      JOIN users u ON u.id=p.user_id LEFT JOIN cities ci ON ci.id=p.city_id
      WHERE p.approved=1 AND u.is_active=1 AND ${w.sql} ORDER BY p.rating_avg DESC LIMIT 4`).all(...w.args);
  }
  return { cats, pros, city: city && city.name };
}

module.exports = { parse, whereFor, matchCategory, suggest };
