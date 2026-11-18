# UstaPazar: Hizmet Pazaryeri

Armut.com mantığında çalışan bir hizmet pazaryeri. Müşteri talep açar, bölgedeki hizmet verenler **teklif başına ücret** ödeyerek fiyat teklifi gönderir. Müşteri teklifleri karşılaştırır, mesajlaşır, birini seçer ve işi değerlendirir.

**Teknoloji:** Node.js 18+ · Express 5 · EJS · SQLite (better-sqlite3). Harici bir veritabanı sunucusu gerekmez.

## Hızlı başlangıç

```bash
npm install
cp .env.example .env      # SESSION_SECRET'ı değiştir
npm start                 # http://localhost:3000
npm test                  # uçtan uca test (geçici veritabanıyla)
```

İlk çalıştırmada `data/ustapazar.db` oluşturulur ve demo verisi yüklenir.

| Rol | E-posta | Şifre |
|---|---|---|
| Yönetici | admin@ustapazar.local | admin123 |
| Müşteri | musteri@ustapazar.local | demo123 |
| Hizmet veren (boya) | usta@ustapazar.local | demo123 |
| Hizmet veren (temizlik) | temizlik@ustapazar.local | demo123 |
| Hizmet veren (nakliyat) | nakliyat@ustapazar.local | demo123 |

> **Yayına almadan önce** admin şifresini değiştirin (Hesabım sayfası), demo hesapları silin ya da askıya alın, `SESSION_SECRET` olarak uzun ve rastgele bir değer girin.

## Özellikler

**Müşteri**
- Kayıt ve giriş. Talep formu doldurulurken aynı anda üye olunabilir.
- Kategori, şehir ve ilçe, iş detayı, zaman ve bütçe ile talep oluşturma
- Gelen teklifleri fiyat, puan ve yorumlarla karşılaştırma, her teklif için ayrı mesajlaşma
- Teklif kabul etme (diğer teklifler otomatik reddedilir), işi tamamlama, 1-5 puan ve yorum
- Talep iptali, destek ve garanti başvurusu

**Hizmet veren (`/pro`)**
- Kategori ve hizmet şehri seçerek kayıt. Hoş geldin bakiyesi verilir, profil yönetici onayından geçer.
- Panelde yalnızca kendi kategori ve şehirlerine uyan açık talepler listelenir
- Teklif başına kategoriye özel ücret (bakiyeden düşer). Müşteri telefonu teklif verilene kadar maskelidir.
- Talep başına teklif kontenjanı (varsayılan 5)
- **Adil iade:** Müşteri teklifi belirlenen sürede (varsayılan 72 saat) görmezse ya da talebi iptal ederse ücret otomatik iade edilir. Armut'ta en çok şikayet edilen konuya karşı eklendi.
- Bakiye yükleme (demo modda anında, havale modunda yönetici onayıyla), hesap hareketleri
- Yorumlara herkese açık cevap verme, herkese açık profil sayfası

**Yönetici (`/admin`)**
- Genel bakış: net gelir, eşleşme oranı, 24 saattir teklif almamış talepler, günlük grafik
- Kategori ekleme ve düzenleme, **teklif ücretini kategori bazında ayarlama**
- Şehir ve ilçe yönetimi
- Kullanıcılar: arama, hizmet veren onayı, askıya alma, manuel bakiye ekleme ve düşme
- Talepler, teklifler ve mesajların incelenmesi, talep iptali, teklif ücreti iadesi
- Yorum gizleme ve yayınlama (puan otomatik yeniden hesaplanır)
- Havale bildirimleri onayı, destek talepleri
- Ayarlar: site adı, teklif kontenjanı, bonus, iade süresi, otomatik onay, ödeme modu, IBAN, garanti limiti

**SEO**
- `/boya-badana`, `/istanbul/boya-badana`, `/istanbul/kadikoy/boya-badana` gibi şehir, ilçe ve kategori sayfaları (ustalar, gerçek tekliflerden fiyat aralığı, yorumlar, iç linkler)
- `sitemap.xml`, `robots.txt`, sayfa bazlı title ve description

**Güvenlik**
- bcrypt ile şifre saklama, CSRF token, oturum yenileme (session fixation koruması)
- Giriş denemesi limiti (IP başına 15 dakikada 10 deneme)
- Rol bazlı yetki: hizmet veren yalnızca kendi bölgesindeki talepleri görür
- Teklif ücreti ve bakiye işlemleri tek transaction içinde yapılır
- Oturumlar SQLite'ta tutulur, sunucu yeniden başlasa da kullanıcılar çıkış yapmaz

## Klasör yapısı

```
src/
  app.js            Uygulama girişi
  db.js             Şema ve yardımcılar
  seed.js           Demo verisi
  services.js       İş kuralları (teklif, ücret, iade, eşleşme)
  middleware.js     Oturum, CSRF, yetki
  routes/           public, auth, customer, provider, admin, messages
views/              EJS şablonları
public/             CSS ve JS
test/smoke.js       Uçtan uca test
```

## Yayına alma (Linux sunucu)

```bash
git clone https://github.com/muratli04/ustapazar.git && cd ustapazar
npm ci --omit=dev
cp .env.example .env && nano .env
npm i -g pm2 && pm2 start src/app.js --name ustapazar && pm2 save
```

Önüne Nginx reverse proxy ve Let's Encrypt SSL koyun. `NODE_ENV=production` iken çerezler yalnızca HTTPS üzerinden gönderilir. Yedekleme için `data/ustapazar.db` dosyasını düzenli olarak kopyalamak yeterli (`sqlite3 data/ustapazar.db ".backup yedek.db"`).

Windows sunucuda da çalışır: Node.js kurup `npm install` ve `npm start` komutlarını çalıştırın, IIS'te reverse proxy (ARR) kullanın.

## Yol haritası (henüz yok)

- Gerçek ödeme entegrasyonu (iyzico veya PayTR): `src/routes/provider.js` içindeki `/bakiye/yukle`
- SMS ile telefon doğrulama (Netgsm vb.) ve e-posta bildirimleri (yeni teklif, yeni mesaj)
- Fotoğraf yükleme (talep ve profil)
- Kategoriye özel talep soruları (m², oda sayısı vb.)
- Mobil uygulama veya PWA

> Kullanım koşulları, KVKK ve garanti metinleri örnek şablondur; yayından önce bir avukata kontrol ettirin.
