// Rehber (blog): güvenli mini-markdown dönüştürücü, okuma süresi, sorgular ve hazır yazılar.
const { db, getSetting, setSetting } = require('./db');

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

// Satır içi: **kalın**, *italik*, [metin](http(s):// ya da / ile başlayan adres). Girdi önce kaçışlanır; HTML geçmez.
function inline(raw) {
  let s = esc(raw);
  s = s.replace(/\[([^\]\n]{1,200})\]\(((?:https?:\/\/|\/(?!\/))[^\s)]{1,500})\)/g, (m, t, u) => {
    const ext = /^https?:/.test(u);
    return `<a href="${u.replace(/&amp;/g, '&amp;')}"${ext ? ' rel="noopener noreferrer nofollow" target="_blank"' : ''}>${t}</a>`;
  });
  s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>').replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s.,;:!?)]|$)/g, '$1<em>$2</em>');
  return s;
}

// Blok düzeyi: ## başlık, ### alt başlık, - madde, 1. sıralı madde, > alıntı, boş satırla ayrılmış paragraflar
function render(text) {
  const lines = String(text == null ? '' : text).replace(/\r\n?/g, '\n').split('\n');
  const out = []; let para = []; let list = null; // list: { tag, items }
  const flushPara = () => { if (para.length) { out.push(`<p>${inline(para.join(' '))}</p>`); para = []; } };
  const flushList = () => { if (list) { out.push(`<${list.tag}>${list.items.map((i) => `<li>${inline(i)}</li>`).join('')}</${list.tag}>`); list = null; } };
  for (const line of lines) {
    let m;
    if (!line.trim()) { flushPara(); flushList(); continue; }
    if ((m = line.match(/^(#{2,3})\s+(.+)$/))) { flushPara(); flushList(); out.push(`<h${m[1].length}>${inline(m[2])}</h${m[1].length}>`); continue; }
    if ((m = line.match(/^\s*[-*]\s+(.+)$/))) { flushPara(); if (!list || list.tag !== 'ul') { flushList(); list = { tag: 'ul', items: [] }; } list.items.push(m[1]); continue; }
    if ((m = line.match(/^\s*\d{1,2}[.)]\s+(.+)$/))) { flushPara(); if (!list || list.tag !== 'ol') { flushList(); list = { tag: 'ol', items: [] }; } list.items.push(m[1]); continue; }
    if ((m = line.match(/^>\s?(.+)$/))) { flushPara(); flushList(); out.push(`<blockquote>${inline(m[1])}</blockquote>`); continue; }
    flushList(); para.push(line.trim());
  }
  flushPara(); flushList();
  return out.join('\n');
}

const readMinutes = (text) => Math.max(1, Math.round(String(text || '').split(/\s+/).filter(Boolean).length / 200));
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const fmtDate = (s) => { const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${m[3]}.${m[2]}.${m[1]}` : ''; };

const LIST_SQL = "SELECT id, slug, title, excerpt, cover, read_min, published_at FROM blog_posts WHERE is_published=1 AND published_at<=datetime('now','localtime','+1 day') ORDER BY published_at DESC, id DESC";
const listPosts = (limit = 60) => db.prepare(LIST_SQL + ' LIMIT ?').all(limit);
const getPost = (slug) => (SLUG_RE.test(slug || '') ? db.prepare('SELECT * FROM blog_posts WHERE slug=? AND is_published=1').get(slug) : null);
const relatedPosts = (slug, n = 3) => db.prepare(LIST_SQL.replace('WHERE ', 'WHERE slug!=? AND ') + ' LIMIT ?').all(slug, n);

// Yazılar Yönetim > Rehber yazıları ekranından da eklenir. upsertPost({ slug, title, excerpt, body, cover, published_at })
function upsertPost(p) {
  if (!SLUG_RE.test(p.slug)) throw new Error('Geçersiz slug');
  db.prepare(`INSERT INTO blog_posts(slug,title,excerpt,body,cover,read_min,is_published,published_at) VALUES(?,?,?,?,?,?,?,COALESCE(?, datetime('now','localtime')))
    ON CONFLICT(slug) DO UPDATE SET title=excluded.title, excerpt=excluded.excerpt, body=excluded.body, cover=excluded.cover, read_min=excluded.read_min, is_published=excluded.is_published`)
    .run(p.slug, p.title, p.excerpt || null, p.body, p.cover || null, readMinutes(p.body), p.is_published === 0 ? 0 : 1, p.published_at || null);
}

const SEEDS = [
  { slug: 'usta-secerken-dikkat-edilecekler', title: 'Usta seçerken dikkat edilecekler', published_at: '2025-03-03 10:00:00',
    excerpt: 'Doğru ustayı bulmak işin yarısıdır. Karar vermeden önce sorman gereken sorular ve bakman gereken işaretler.',
    body: `Ev ya da iş yerinde yapılacak bir işte en önemli karar, işi kimin yapacağıdır. Aşağıdaki adımlar seni acele kararlardan korur.

## 1. İş fotoğraflarına ve yorumlara bak
Ustanın geçmiş işlerini gösteren fotoğraflar, yaptığı işin kalitesi hakkında en somut ipucudur. Yorumları okurken yalnızca puana değil, **neyin övüldüğüne** bak: zamanında bitirme, temizlik, söz verilen fiyatta kalma gibi.

## 2. Aynı işi tarif edip birden fazla teklif al
Aynı işi herkese aynı şekilde anlat. Böylece teklifler gerçekten karşılaştırılabilir olur. Farklı tarifle gelen teklifleri kıyaslamak yanıltıcıdır.

## 3. Net sorular sor
- İşi kendi ekibiyle mi yapacak, yoksa taşeron mu kullanacak?
- Malzemeyi kim alacak, hangi marka ve model?
- Tahmini başlangıç ve bitiş tarihi nedir?
- İş sonrası garanti veriyor mu, yazılı olarak?
- Beklenmedik bir durum çıkarsa ek maliyet nasıl belirlenecek?

## 4. Her şeyi yazılı hale getir
Kapsam, malzeme, fiyat ve takvim mesajla ya da kısa bir yazılı notla kayıt altına alınsın. Konuşulanlar sonradan unutulabilir; yazılanlar kalır.

## 5. Dikkat edilecek uyarı işaretleri
- Yalnızca bugün geçerli, aşırı düşük fiyat baskısı
- Malzeme bahanesiyle yüksek peşin ödeme isteği
- Sorulara kaçamak cevap vermek, fotoğraf ya da referans göstermemek
- Yazılı hiçbir şeyi kabul etmemek

## 6. Ödemeyi iş aşamalarına bağla
Mümkünse ödemeyi tek seferde değil, iş ilerledikçe ve teslimden sonra bölerek yap. Teslimde işi birlikte kontrol et, eksikleri o gün not et.` },

  { slug: 'teklifler-nasil-karsilastirilir', title: 'Teklifler nasıl karşılaştırılır?', published_at: '2025-03-10 10:00:00',
    excerpt: 'En ucuz teklif her zaman en ucuz iş demek değildir. Teklifleri adil biçimde kıyaslamanın yolu.',
    body: `Birkaç teklif aldın; şimdi hangisini seçeceksin? Yalnızca toplam rakama bakmak yanıltıcı olabilir. Şu başlıklara göre yan yana koy.

## Kapsamı eşitle
Bir teklif nakliyeyi ya da işçiliği içerirken diğeri içermeyebilir. Her teklifte şunların dahil olup olmadığını kontrol et:
- İşçilik ve malzeme
- Söküm, taşıma, moloz ve temizlik
- Keşif ve kurulum gibi ek kalemler
- KDV ve diğer vergiler

## Malzemeyi karşılaştır
Aynı işte farklı marka ve kalite malzeme kullanılıyorsa fiyat farkı doğaldır. Marka, model ve miktarı yazılı olarak iste.

## Süreyi ve takvimi sor
Hızlı bitirme sözü iyidir ama gerçekçi olmalıdır. Başlama tarihi, tahmini süre ve gecikme halinde ne olacağı netleşsin.

## Garantiyi ve satış sonrasını sor
İşçilik için garanti süresi var mı? Sorun çıktığında kime ulaşacaksın? Bunun yazılı olması önemlidir.

## Teklifi veren kişiyi değerlendir
Yorumlara, iş fotoğraflarına ve iletişim tarzına bak. Sorularına açık ve sabırlı cevap veren usta, iş sırasında da böyle davranma eğilimindedir.

## Karar vermeden önce
Rakamlar birbirine yakınsa kaliteyi, iletişimi ve güveni öne al. Rakamlar çok farklıysa, düşük teklifin neyi dahil etmediğini sor. Gerekirse ustaya teklifinin kalemlerini açıklatmasını iste; bu makul bir taleptir.` },

  { slug: 'kktc-tadilat-izinleri-genel-bilgi', title: "KKTC'de tadilat izinleri hakkında genel bilgi", published_at: '2025-03-17 10:00:00',
    excerpt: 'Her tadilat için izin gerekmeyebilir, ama bazıları için gerekir. Neyi kime sormalısın? (Hukuki tavsiye değildir.)',
    body: `> Bu yazı yalnızca genel bilgilendirme amaçlıdır, hukuki ya da teknik tavsiye değildir. Kurallar zamanla ve bölgeye göre değişebilir; kesin bilgi için ilgili kurumlara ve yetkili bir mimar ya da mühendise danış.

Tadilata başlamadan önce işin izin gerektirip gerektirmediğini öğrenmek, sonradan yaşanabilecek sorunları önler.

## İzin gereksinimi işin kapsamına bağlıdır
Boya, badana, tesisat armatürü değişimi gibi küçük bakım işleri genellikle farklı değerlendirilir. Duvar yıkma ya da yeni duvar yapma, bina cephesini değiştirme, ek kat ya da ek bölüm yapma, taşıyıcı elemanlara müdahale gibi işler ise yapıyı etkileyebileceği için izin ve proje gerektirebilir.

## Kime danışmalısın?
- **Bağlı olduğun belediye**: Yapı ve imar işlerinde ilk muhatap genellikle belediyedir. Belediye sınırları dışında ilgili kamu kurumu devreye girer.
- **Mimar ya da mühendis**: Taşıyıcı sistemi etkileyen işlerde teknik değerlendirme ve proje için yetkili bir profesyonelle çalış.
- **Site ya da apartman yönetimi**: Ortak alanları ya da cephe görünümünü etkileyen işlerde yönetimin bilgisi ve onayı gerekebilir.
- **Kiracıysan ev sahibi**: Kalıcı değişiklikler için yazılı onay almak sana güvence sağlar.

## Ustaya sormak
İşi yapacak ustaya izin gerektiren bir iş olup olmadığını, daha önce benzer iş yapıp yapmadığını sor. Sorumluluğun kimde olduğu baştan açık olsun. İzin gerektirdiği halde izinsiz yapılan işlerin sonradan sorun çıkarabileceğini unutma.

## Pratik öneriler
1. İşin kapsamını yazılı olarak tanımla.
2. İzin gerekip gerekmediğini işe başlamadan öğren.
3. İzin ve proje belgelerini, faturaları ve garanti belgelerini sakla; ileride ev satarken ya da kiralarken gerekebilir.` },

  { slug: 'klima-alirken-ve-monte-ettirirken', title: 'Klima alırken ve monte ettirirken sorulacaklar', published_at: '2025-03-24 10:00:00',
    excerpt: 'Yazın klima vazgeçilmez olur. Doğru kapasite, doğru montaj ve bakım için basit bir kontrol listesi.',
    body: `KKTC'de sıcak aylarda klima neredeyse bir ihtiyaçtır. Satın almadan önce ve montaj sırasında şunlara dikkat et.

## Doğru kapasite
Odanın büyüklüğü, güneş alma durumu, tavan yüksekliği ve camların yapısı gerekli kapasiteyi etkiler. Çok küçük kapasite sürekli zorlanır, çok büyük kapasite ise verimsiz çalışabilir. Usta ya da satıcıdan odaya göre öneri iste ve gerekçesini sor.

## Montaj öncesi
- İç ve dış ünitenin nereye gireceğini birlikte belirle.
- Boru uzunluğu, elektrik hattı ve gerekiyorsa ek kablo ya da sigorta durumunu sor.
- Dış ünite için güvenli bir yer ve sağlam bir taşıyıcı olduğundan emin ol.

## Montaj sonrası kontrol
1. Cihaz soğutma ve ısıtma modlarında test edilsin.
2. Tahliye hortumu su akıtıyor mu, bak.
3. Garanti belgesi, seri numarası ve montaj tarihi yazılı olarak teslim edilsin.

## Bakım
Filtreleri düzenli temizlemek hem verimi artırır hem hava kalitesini iyileştirir. Sezon başında profesyonel bakım yaptırmayı düşünebilirsin. Cihaz tipine göre önerilen bakım aralığı için üretici talimatına bak.` },

  { slug: 'yaz-oncesi-ev-bakim-listesi', title: 'Yaz öncesi ev bakım listesi', published_at: '2025-03-31 10:00:00',
    excerpt: 'Sıcaklar bastırmadan önce klima, çatı, solar ve havuz için kısa bir kontrol listesi.',
    body: `Sıcaklar başlamadan yapılan küçük kontroller, tam yaz ortasında yaşanacak sorunları azaltır.

## Klima
- Filtreleri temizle, dış ünitenin önünü kapatan şeyleri kaldır.
- Cihaz soğutuyor mu, test et. Sorun varsa sezon yoğunluğundan önce usta çağır.

## Çatı ve teras
- Su yalıtımını ve çatlakları gözle kontrol et.
- Su gideri ve oluklar tıkalıysa temizle.

## Solar su ısıtıcı ve güneş enerjisi
Panellerin üzerindeki toz ve kir verimi düşürebilir. Sisteminin bakımını ve bağlantılarını kontrol ettir; kendin çatıda riskli işlere girişme.

## Havuz
Havuz sezonu öncesinde filtre, pompa ve kimyasal dengeyi kontrol ettir. Su kalitesi ve güvenlik donanımı (kapı, koruma) ihmal edilmemeli.

## Bahçe ve sulama
Sulama hatlarında kaçak var mı bak. Sıcak saatlerde sulama yapmamak su tasarrufu sağlar.

## Planlama ipucu
Yaz başında usta takvimleri yoğunlaşabilir. Bakımları erken planlamak, hem randevu bulmanı hem de acele kararlardan kaçınmanı kolaylaştırır.` },

  { slug: 'is-bitince-teslim-garanti-ve-yorum', title: 'İş bitince: teslim, garanti ve yorum', published_at: '2025-04-07 10:00:00',
    excerpt: 'İş bittiğinde yapılacaklar: birlikte kontrol, belgeleri saklama ve dürüst bir yorum yazma.',
    body: `Ustanın işi bitirmesi sürecin sonu değil; teslim anı ve sonrası da önemlidir.

## Birlikte teslim al
İşi ustayla birlikte kontrol et. Eksik ya da hatalı gördüğün yerleri o gün söyle ve not al. Mümkünse fotoğraf çek. Küçük eksikler için bir bitiş tarihi belirleyin.

## Ödemeyi teslim kontrolüne bağla
Ödemenin son kısmını, işi kontrol edip memnun kaldıktan sonra yapmak sağlıklı bir yöntemdir. Ödeme yaptığında makbuz ya da dekont iste.

## Belgeleri sakla
- Fatura ya da makbuz
- Garanti belgesi ve cihaz seri numaraları
- İşin kapsamını anlatan mesajlar ya da yazılı teklif

Bunlar ileride sorun çıkarsa, cihazı satarsan ya da evi kiralarsan işine yarar.

## Sorun çıkarsa
Önce ustaya sakin ve yazılı biçimde bildir. Çoğu sorun konuşarak çözülür. Çözülmezse hesabındaki destek sayfasından bize yaz.

## Dürüst bir yorum yaz
Yorumun diğer ziyaretçilere yol gösterir. Neyin iyi gittiğini, neyin gelişebileceğini somut yaz: zamanlama, iletişim, temizlik, sonuç. Kişisel bilgi, telefon numarası ve hakaret içermesin. Ustaya haksızlık etmemek ve gerçeği yazmak, topluluğun güvenini korur.` },
];

// Hazır yazılar ilk açılışta (canlıda da) bir kez yüklenir; yönetici sonradan silerse yeniden eklenmez.
function seedPosts() {
  if (getSetting('guide_seeded', '') === '1') return 0;
  const empty = db.prepare('SELECT COUNT(*) c FROM blog_posts').get().c === 0;
  if (empty) SEEDS.forEach(upsertPost);
  setSetting('guide_seeded', '1');
  return empty ? SEEDS.length : 0;
}

module.exports = { render, inline, readMinutes, listPosts, getPost, relatedPosts, upsertPost, seedPosts, fmtDate, SEEDS, SLUG_RE };
