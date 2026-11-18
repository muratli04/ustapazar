# UstaPazar: Teklif + İlan Hizmet Pazaryeri

Tek uygulamada iki model bir arada:

1. **Teklif al** (Armut modeli): Müşteri talep açar. Bölgedeki ustalar teklif başına ücret ödeyerek fiyat teklifi gönderir. Müşteri teklifleri karşılaştırır, birini seçer; iş garanti kapsamına girer.
2. **İlanlardan seç** (ilan modeli): Ustalar fotoğraflı hizmet ilanı açar. Müşteri arar, telefon, WhatsApp ya da mesajla doğrudan ulaşır. Ustalar ilanlarını yayınlamak ve öne çıkarmak için reklam paketi satın alır.

Tek üyelik, tek usta profili, tek admin paneli ve ortak ödeme altyapısı kullanılır (iyzico, PayTR, demo).

**Teknoloji:** Node.js 18+ · Express 5 · EJS · SQLite (better-sqlite3) · multer

## Hızlı başlangıç

```bash
npm install
cp .env.example .env     # SESSION_SECRET, BASE_URL ve ödeme anahtarları
npm start                # http://localhost:3000
npm test                 # iki model için uçtan uca testler
```

| Rol | E-posta | Şifre |
|---|---|---|
| Yönetici | admin@ustapazar.local | admin123 |
| Müşteri | musteri@ustapazar.local | demo123 |
| Usta (boya) | usta@ustapazar.local | demo123 |
| Usta (temizlik) | temizlik@ustapazar.local | demo123 |
| Usta (nakliyat) | nakliyat@ustapazar.local | demo123 |

> Yayına almadan önce admin şifresini değiştirin, demo hesapları askıya alın ve `SESSION_SECRET` olarak uzun, rastgele bir değer girin.

## Gelir kalemleri

| Kalem | Nasıl | Ayar |
|---|---|---|
| **Teklif ücreti** | Usta bir talebe teklif verince teklif bakiyesinden düşer (kategoriye göre) | Admin › Kategoriler |
| **Teklif bakiyesi yükleme** | Usta bakiyesini kartla yükler (250, 500, 1.000 ya da 2.500 TL) | `src/routes/payment.js` |
| **İlan yayını** | Standart ilan, 30 veya 90 gün (ilk ilan ücretsiz) | Admin › Reklam paketleri |
| **Öne çıkan / Vitrin / Yukarı taşı** | Aramalarda en üstte, ana sayfa vitrini, listede başa çıkma | Admin › Reklam paketleri |

Ustayı korumak için: müşteri teklifi belirlenen sürede (varsayılan 72 saat) görmezse ya da talebi iptal ederse teklif ücreti **otomatik iade** edilir.

## Ödeme sistemi (`src/payments/`)

| Sağlayıcı | Akış | Doğrulama |
|---|---|---|
| Demo | Sahte kart sayfası (`4242 4242 4242 4242` başarılı) | Test amaçlı, tahsilat yapmaz |
| iyzico | Checkout Form, dönüş adresi `/odeme/iyzico/callback` | Token ile sonuç iyzico'dan sorgulanır, sipariş kodu ve tutar kontrol edilir |
| PayTR | iFrame, bildirim adresi `/odeme/paytr/bildirim` | HMAC imza kontrolü, cevap olarak "OK" döner |

- Aktif sağlayıcı **Admin › Ayarlar & ödeme** sayfasından seçilir. API anahtarları `.env` dosyasında tutulur.
- Kart bilgisi bu sunucuya hiç gelmez.
- Sipariş işleme idempotenttir: aynı bildirim iki kez gelse de bakiye ya da paket bir kez yüklenir.
- Ödenen her sipariş için KDV ayrıştırmalı makbuz sayfası vardır.

**Canlıya geçiş:**
1. iyzico ya da PayTR'ye üye işyeri başvurusu yapın. Mesafeli satış sözleşmesi ve iptal-iade sayfaları sitede hazır.
2. Anahtarları `.env` dosyasına yazın ve önce test ortamında deneyin.
3. PayTR kullanıyorsanız panelde Bildirim URL olarak `https://alanadiniz.com/odeme/paytr/bildirim` girin.
4. `BASE_URL` değerini sitenin HTTPS adresi yapın, uygulamayı yeniden başlatın ve sağlayıcıyı Admin › Ayarlar'dan seçin.

## Özellikler

**Müşteri**
- Talep oluşturma (formu doldururken üye olunabilir), gelen teklifleri karşılaştırma, teklif kabulü, işi tamamlama, puan verme
- İlan arama: kategori, şehir, ilçe, kelime ve sıralama ile
- İlan sayfasında fotoğraf galerisi, "Telefonu göster", WhatsApp, mesaj
- Favoriler, ilan şikayeti, destek ve garanti başvurusu
- Kategori sayfalarında hem ilanlar hem "ücretsiz teklif al" seçeneği, gerçek tekliflerden fiyat aralığı ve yorumlar

**Usta (`/pro`)**
- **Talepler:** bölgesine uyan talepler, ücretli teklif, teklif mesajları, teklif bakiyesi
- **İlanlar (`/pro/ilanlar`):**
  - İlan oluşturma, 8 fotoğrafa kadar yükleme (dosyanın gerçekten resim olduğu kontrol edilir)
  - Hizmet verilen ilçeler, paket satın alma
  - Görüntülenme, telefon tıklaması ve mesaj istatistikleri
- Ortak profil (kategoriler, şehirler, WhatsApp), yorumlara cevap, sipariş ve makbuzlar

**Admin (`/admin`)**
- Gelir paneli: teklif ücretleri ve reklam satışları ayrı ayrı
- Talepler ve teklifler, ilan moderasyonu (onay, gerekçeli red, hediye süre ya da reklam tanımlama)
- Siparişler (iade ve elle onay), teklif bakiyesi hareketleri, reklam paketleri, kategori bazında teklif ücretleri
- Kullanıcılar (onay, askıya alma, manuel bakiye), şehirler, yorum moderasyonu, ilan şikayetleri, destek talepleri, ayarlar

**Güvenlik ve SEO**
- bcrypt, CSRF (fotoğraf yüklenen formlar dahil), oturum yenileme, giriş denemesi limiti, rol bazlı yetki
- `/istanbul/kadikoy/boya-badana` gibi sayfalar, `/ilan/12/slug` adresleri, sitemap ve robots.txt

## Klasör yapısı

```
src/
  app.js, db.js, seed.js, middleware.js, util.js
  services.js           teklif kuralları (ücret, iade, eşleşme)
  listings.js           ilan arama ve sıralama
  payments/             index.js, demo.js, iyzico.js, paytr.js
  routes/
    public.js           ana sayfa, arama, kategori, ilan ve usta sayfaları
    auth.js             giriş, kayıt, hesap
    customer.js         talepler (müşteri)
    provider.js         talepler, teklifler, bakiye, profil (usta)
    provider-listings.js  ilanlar ve paketler (usta)
    listings.js         ilan etkileşimleri: telefon, mesaj, favori, şikayet
    payment.js          ödeme akışları ve callback'ler
    messages.js         teklif mesajları
    admin.js
views/  public/  test/
data/                   veritabanı ve fotoğraflar (git'e girmez)
```

## Yayına alma

```bash
npm ci --omit=dev
cp .env.example .env && nano .env
npm i -g pm2 && pm2 start src/app.js --name ustapazar && pm2 save
```

Nginx reverse proxy ve Let's Encrypt SSL kullanın; ödeme sağlayıcıları HTTPS ister. `data/` klasörünü düzenli olarak yedekleyin.

## Yol haritası

- E-arşiv fatura entegrasyonu, SMS doğrulama, e-posta ve SMS bildirimleri
- Kategoriye özel talep soruları, talebe fotoğraf ekleme
- Abonelik paketleri, indirim kuponları, fotoğrafların küçültülmesi

> Sözleşme, KVKK ve garanti metinleri örnek şablondur; yayından önce bir avukata kontrol ettirin.
