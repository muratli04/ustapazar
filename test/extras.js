// Ek özellikler: kur dönüşümü, kur hatası/önbellek, JSON-LD kaçışı, rehber sayfaları, /api/kurlar, çerez/para birimi/paylaş şablonları.
// Dış ağa istek yapılmaz: fetch sahte ile değiştirilir.
const path = require('path'); const os = require('os'); const fs = require('fs'); const assert = require('assert');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ustada-extras-'));
process.env.DB_PATH = path.join(tmp, 'test.db'); process.env.UPLOAD_DIR = path.join(tmp, 'uploads');
process.env.NODE_ENV = 'test';
const app = require('../src/app'); const { db } = require('../src/db');
const currency = require('../src/currency'); const seo = require('../src/seo'); const guide = require('../src/guide');
const client = require('../public/currency.js');
const extrasRouter = require('../src/routes/extras');

// Gerçek ağa çıkılmasın
currency.setFetch(async () => { throw new Error('gerçek ağ kullanılamaz'); });

const ok = (m) => console.log('  ✓', m);
const H = 3600 * 1000;
const good = { rates: { GBP: 0.02, EUR: 0.0215, USD: 0.0235 } }; // 1 TL = x birim -> GBP 50 TL
const jsonRes = (j, status = 200) => ({ ok: status === 200, status, json: async () => j });

(async () => {
  // ---------------- istemci saf fonksiyonları
  {
    const amts = (t) => client.scan(t).map((h) => h.amount);
    assert.deepStrictEqual(amts('Başlangıç 1.250 TL / saat'), [1250]);
    assert.deepStrictEqual(amts('₺1.250 ve 250 ₺'), [1250, 250]);
    assert.deepStrictEqual(amts('1.250,50 TL'), [1250.5]);
    assert.deepStrictEqual(amts("149 TL'den başlayan"), [149]);
    assert.deepStrictEqual(amts('1.5 TL'), [], 'ondalık nokta TL olarak okunmaz');
    assert.deepStrictEqual(amts('TLsiz 12 TLx'), []);
    assert.deepStrictEqual(amts('2025 yılı, 12345 numara'), []);
    const rates = { GBP: 50, EUR: 46, USD: 42.5 };
    assert.strictEqual(client.convertString('1.000 TL', 'GBP', rates), '≈ £20,00');
    assert.strictEqual(client.convertString('Fiyat 10.000 TL!', 'EUR', rates), 'Fiyat ≈ €217!');
    assert.strictEqual(client.convertString('1.000 TL', 'TRY', rates), '1.000 TL', 'TL seçiliyken dokunulmaz');
    assert.strictEqual(client.convertString('1.000 TL', 'GBP', null), '1.000 TL', 'kur yoksa dokunulmaz');
    assert.strictEqual(client.convertString('1.000 TL', 'JPY', rates), '1.000 TL', 'bilinmeyen kod');
    assert.strictEqual(client.convert(100, 'USD', { USD: 0 }), null);
    for (const p of ['/odeme/pos/abc', '/pro/siparis/X1', '/pro/siparisler', '/pro/bakiye/yukle', '/admin', '/admin/kullanicilar', '/makbuz/1']) assert.ok(client.blockedPath(p), p);
    for (const p of ['/', '/usta/3', '/rehber', '/reklam-paketleri']) assert.ok(!client.blockedPath(p), p);
    // sunucu ve istemci biçimi uyumlu
    assert.strictEqual(currency.format(20, 'GBP'), '£20,00'); assert.strictEqual(currency.convert(1000, 'GBP', rates), 20);
    assert.strictEqual(currency.convert(1000, 'GBP', {}), null);
    ok('istemci: desen tarama, çeviri, engelli yollar');
  }

  // ---------------- sunucu: kur çekme, önbellek, hata
  {
    assert.deepStrictEqual(currency.parseFrankfurter(good), { GBP: 50, EUR: 1 / 0.0215, USD: 1 / 0.0235 });
    assert.strictEqual(currency.parseFrankfurter({ rates: { GBP: 0.02 } }), null, 'eksik kur reddedilir');
    assert.strictEqual(currency.parseFrankfurter({ rates: { GBP: 'x', EUR: 0, USD: -1 } }), null);
    assert.strictEqual(currency.parseErApi({ result: 'error' }), null);

    let calls = 0; let mode = 'good';
    currency.setFetch(async (url) => {
      calls++;
      if (mode === 'throw') throw new Error('ağ yok');
      if (mode === 'http500') return jsonRes({}, 500);
      if (mode === 'fallback') return url.includes('frankfurter') ? jsonRes({}, 500) : jsonRes({ result: 'success', rates: good.rates });
      return jsonRes(good);
    });
    currency.reset(); db.prepare('DELETE FROM exchange_rates').run();
    const t0 = Date.parse('2026-03-01T10:00:00Z');
    let r = await currency.getRates(t0);
    assert.ok(r && Math.abs(r.rates.GBP - 50) < 1e-9 && !r.stale && r.source === 'frankfurter');
    assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM exchange_rates').get().c, 3, 'günlük kayıt yazıldı');
    await currency.getRates(t0 + 5 * H); assert.strictEqual(calls, 1, '24 saat içinde yeniden çekilmez');
    // 25 saat sonra yenilenir
    mode = 'fallback'; r = await currency.getRates(t0 + 25 * H);
    assert.ok(r.stale, 'yenileme arka planda; o an eski kur anında döner');
    await new Promise((res) => setTimeout(res, 30));
    assert.strictEqual(calls, 3, 'ilk kaynak başarısız, yedek denendi'); r = await currency.getRates(t0 + 25 * H + 1000); assert.strictEqual(r.source, 'open.er-api'); assert.ok(!r.stale);
    // hata: son iyi kur kullanılır (bayat), arka planda yenileme beklenmez
    mode = 'throw'; r = await currency.getRates(t0 + 50 * H);
    assert.ok(r && r.stale && Math.abs(r.rates.GBP - 50) < 1e-9, 'hata olunca son iyi kur');
    await new Promise((res) => setTimeout(res, 20));
    const before = calls; await currency.getRates(t0 + 50.1 * H); assert.strictEqual(calls, before, 'başarısızlıktan sonra geri çekilme');
    // 7 günden eski kur gösterilmez
    assert.strictEqual(await currency.getRates(t0 + 25 * 24 * H), null, 'çok eski kur gizlenir');
    // hiç kur yok + hata -> null, /api/kurlar ok:false
    currency.reset(); db.prepare('DELETE FROM exchange_rates').run(); mode = 'throw';
    assert.strictEqual(await currency.getRates(t0), null);
    const pl = await currency.ratesPayload(t0 + 99 * H); assert.strictEqual(pl.ok, false);
    // süre aşımı (5 sn yerine kısa)
    currency.reset(); currency.setTimeoutMs(30);
    currency.setFetch((url, { signal }) => new Promise((_, rej) => signal.addEventListener('abort', () => rej(new Error('abort')))));
    const t1 = Date.now(); assert.strictEqual(await currency.getRates(t0), null); assert.ok(Date.now() - t1 < 2000, 'zaman aşımı çalıştı');
    currency.setTimeoutMs(5000);
    // yeniden başlatma: kur veritabanından yüklenir
    currency.reset(); currency.setFetch(async () => jsonRes(good)); await currency.getRates(t0);
    currency.reset(); currency.setFetch(async () => { throw new Error('x'); });
    r = await currency.getRates(t0 + 1 * H); assert.ok(r && !r.stale, 'önbellek DB den geri yüklenir');
    ok('kur: önbellek, yedek kaynak, son iyi kur, zaman aşımı, kur yok');
  }

  // ---------------- SEO / JSON-LD
  {
    const evil = '</script><script>alert(1)</script><!--';
    const s = seo.safeJson({ name: evil, a: '\u2028&>' });
    assert.ok(!/<\/?script|<!--|</i.test(s) && s.includes('\\u003c/script\\u003e'), 'safeJson < kaçışlar');
    assert.deepStrictEqual(JSON.parse(s).name, evil, 'kaçış veriyi bozmaz');
    const base = 'https://ustada.example';
    const pNo = seo.provider(base, { business_name: 'Ahmet Klima', tagline: 'Hızlı servis', city_name: 'Girne', avatar: 'a.jpg' }, { reviews: [], url: '/usta/1/ahmet-klima' });
    assert.strictEqual(pNo['@type'], 'LocalBusiness'); assert.ok(!pNo.aggregateRating && !pNo.review, 'yorum yoksa puan yok');
    const pRv = seo.provider(base, { business_name: 'X' }, { reviews: [{ rating: 5, comment: 'iyi', customer_name: 'Ali Veli', is_visible: 1 }, { rating: 3, customer_name: 'Ayşe', is_visible: 1 }, { rating: 1, is_visible: 0 }, { rating: 9, is_visible: 1 }] });
    assert.strictEqual(pRv.aggregateRating.reviewCount, 2); assert.strictEqual(pRv.aggregateRating.ratingValue, 4);
    assert.strictEqual(pRv.review[0].author.name, 'Ali', 'soyad paylaşılmaz');
    const bk = seo.booking(base, { title: 'Akdeniz Boya', slug: 'a' }, { url: '/randevu/a' });
    assert.strictEqual(bk.potentialAction['@type'], 'ReserveAction'); assert.strictEqual(bk.potentialAction.target.urlTemplate, base + '/randevu/a');
    const bc = seo.breadcrumb(base, [['Ana', '/'], ['Rehber', '/rehber'], ['Yazı']]);
    assert.strictEqual(bc.itemListElement.length, 3); assert.strictEqual(bc.itemListElement[2].item, undefined);
    assert.strictEqual(seo.faq([{ items: [['S?', 'C.']] }]).mainEntity[0].acceptedAnswer.text, 'C.');
    const g = seo.siteGraph(base, 'ustada'); assert.ok(g['@graph'].some((o) => o['@type'] === 'WebSite' && o.potentialAction.target.urlTemplate.includes('{search_term_string}')));
    assert.ok(seo.whatsappShareUrl('Başlık', 'https://a/b?x=1').startsWith('https://wa.me/?text=Ba%C5%9Fl'));
    assert.ok(seo.whatsappInquiryUrl('0533 123 45 67', 'Klima', 'https://a/b', 'ustada').startsWith('https://wa.me/905331234567?text='));
    const paths = seo.extraSitemapPaths(db); assert.ok(paths.includes('/rehber'));
    ok('seo: safeJson, usta (yalnız gerçek yorum), randevu, breadcrumb, faq, site, sitemap yolları');
  }

  // ---------------- rehber dönüştürücü
  {
    const h = guide.render('## Başlık\n\n- bir\n- iki\n\n1. a\n2. b\n\n> not\n\nmetin **kalın** [l](https://x.com/a?b=1&c=2) [j](javascript:alert(1)) [p](//evil.com) <img src=x onerror=alert(1)>');
    assert.ok(h.includes('<h2>Başlık</h2>') && h.includes('<ul><li>bir</li><li>iki</li></ul>') && h.includes('<ol><li>a</li>') && h.includes('<blockquote>not</blockquote>') && h.includes('<strong>kalın</strong>'));
    assert.ok(!/<img|<script|href="javascript|href="\/\/evil/i.test(h), 'HTML ve tehlikeli bağlantılar temizlenir: ' + h);
    assert.ok(h.includes('&lt;img'), 'HTML kaçışlanır');
    assert.ok(h.includes('rel="noopener noreferrer nofollow"'));
    assert.strictEqual(guide.readMinutes('kelime '.repeat(450)), 2);
    ok('rehber: güvenli mini-markdown');
  }

  // ---------------- HTTP: rotalar
  if (!app.router.stack.some((l) => l.handle === extrasRouter)) {
    // app.js'e henüz bağlanmadıysa testte public.js'ten önce bağla
    app.use('/', extrasRouter); const layer = app.router.stack.pop();
    const idx = app.router.stack.findIndex((l) => l.handle === require('../src/routes/public'));
    app.router.stack.splice(idx, 0, layer);
  }
  const server = app.listen(0); const base = `http://127.0.0.1:${server.address().port}`;
  const get = async (u) => { const r = await fetch(base + u, { redirect: 'manual' }); return { status: r.status, text: await r.text(), headers: r.headers }; };
  try {
    let r = await get('/rehber'); assert.strictEqual(r.status, 200);
    assert.strictEqual(guide.listPosts().length, 6, 'geliştirme/test modunda 6 seed yazı');
    for (const s of guide.SEEDS) assert.ok(r.text.includes('/rehber/' + s.slug), 'listede ' + s.slug);
    assert.ok(/application\/ld\+json/.test(r.text), 'rehber listesinde JSON-LD');
    for (const s of guide.SEEDS) { r = await get('/rehber/' + s.slug); assert.strictEqual(r.status, 200, s.slug); assert.ok(r.text.includes('class="gd-prose"')); assert.ok(r.text.includes('"@type":"Article"')); }
    assert.strictEqual((await get('/rehber/yok-boyle-yazi')).status, 404);
    assert.strictEqual((await get('/rehber/..%2f..%2fetc')).status, 404);
    assert.strictEqual((await get('/rehber/BÜYÜK')).status, 404);
    // yayında olmayan yazı 404
    guide.upsertPost({ slug: 'taslak-yazi', title: 'Taslak', body: 'x', is_published: 0 });
    assert.strictEqual((await get('/rehber/taslak-yazi')).status, 404);
    assert.ok(!(await get('/rehber')).text.includes('taslak-yazi'));
    // XSS: gövde, başlık
    guide.upsertPost({ slug: 'xss-denemesi', title: '</script><script>alert("T")</script>', excerpt: '"><img src=x onerror=alert(1)>', body: '<script>alert("B")</script> [x](javascript:alert(1))' });
    r = await get('/rehber/xss-denemesi'); assert.strictEqual(r.status, 200);
    { const mm = r.text.match(/.{40}(<script>alert|<img src=x|href="javascript).{40}/i); assert.ok(!mm, 'rehber XSS ' + (mm && mm[0])); }
    assert.ok(r.text.includes('\\u003c/script>'), 'JSON-LD içinde < kaçışlı');
    const m = [...r.text.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
    assert.ok(m.length >= 2); m.forEach((x) => JSON.parse(x[1]));
    r = await get('/rehber'); assert.ok(!/<script>alert|<img src=x/i.test(r.text), 'liste XSS');
    ok('rehber: 6 seed, sayfalar 200/404, taslak gizli, XSS');

    // /api/kurlar
    currency.reset(); db.prepare('DELETE FROM exchange_rates').run();
    currency.setFetch(async () => jsonRes(good));
    r = await get('/api/kurlar'); assert.strictEqual(r.status, 200);
    let j = JSON.parse(r.text); assert.strictEqual(j.ok, true); assert.strictEqual(j.base, 'TRY'); assert.strictEqual(j.rates.TRY, 1); assert.ok(Math.abs(j.rates.GBP - 50) < 1e-9);
    assert.ok(/public, max-age=\d+/.test(r.headers.get('cache-control')), 'önbellek başlığı'); assert.ok(j.updatedAt);
    currency.reset(); db.prepare('DELETE FROM exchange_rates').run();
    currency.setFetch(async () => { throw new Error('x'); });
    r = await get('/api/kurlar'); j = JSON.parse(r.text); assert.strictEqual(r.status, 200); assert.strictEqual(j.ok, false); assert.strictEqual(j.rates, null);
    ok('/api/kurlar: JSON, cache başlığı, kur yokken ok:false');

    // şablonlar
    const render = (view, locals) => new Promise((res, rej) => app.render(view, { util: require('../src/util'), siteName: 'ustada', baseUrl: base, path: '/', title: 'T', ...locals }, (e, h) => (e ? rej(e) : res(h))));
    let h = await render('partials/currency-switch', { path: '/' }); assert.ok(h.includes('id="curSelect"') && h.includes('GBP') && h.includes('yaklaşık') && h.includes('hidden'));
    for (const p of ['/odeme/pos/x', '/pro/siparis/ABC', '/pro/bakiye', '/admin/siparisler']) assert.ok(!(await render('partials/currency-switch', { path: p })).includes('curSelect'), 'seçici basılmaz: ' + p);
    h = await render('partials/cookie-banner', {}); assert.ok(h.includes('Anladım') && h.includes('googtrans') && h.includes('/cerez-politikasi') && /Analitik veya reklam çerezi kullanmıyoruz/.test(h));
    h = await render('partials/jsonld', { ld: [{ name: '</script><script>alert(1)</script>' }, null] });
    assert.strictEqual((h.match(/<script/g) || []).length, 1, 'tek betik etiketi'); assert.ok(!h.includes('</script><script>'));
    h = await render('partials/share', { shareTitle: 'Usta "A" & B', sharePath: '/usta/1/a' });
    assert.ok(h.includes('data-share="copy"') && h.includes('https://wa.me/?text=') && h.includes('data-share="print"') && !h.includes('Usta "A"'));
    ok('şablonlar: para birimi seçici (engelli yollar), çerez bandı, jsonld, paylaş');

    // sitemap yardımcısı: yayınlı yazılar ve etkin randevu sayfaları
    const sp = seo.extraSitemapPaths(db); assert.ok(sp.includes('/rehber/' + guide.SEEDS[0].slug) && !sp.includes('/rehber/taslak-yazi'));
    const slug = (db.prepare('SELECT slug FROM booking_settings WHERE enabled=1 LIMIT 1').get() || {}).slug;
    if (slug) assert.ok(sp.includes('/randevu/' + slug));
    ok('sitemap yolları');
  } finally { server.close(); }
  console.log('extras: tüm kontroller geçti');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
