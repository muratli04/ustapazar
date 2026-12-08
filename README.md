# yapacayik: Kıbrıs (KKTC) hizmet pazaryeri

Müşteri iş talebi açar, bölgedeki **onaylı ustalar teklif verir**; ya da müşteri **usta sayfalarına ve ilanlarına** bakıp doğrudan ulaşır. Her ustanın kendi sayfası, iş fotoğrafları (portföy), yıldız/puan sistemi ve yorumları vardır. Gelir: teklif ücreti, ilan/reklam paketleri, kombo paketler.

**Teknoloji:** Node.js 22.13+ (24 önerilir) · Express 5 · EJS · SQLite · multer · nodemailer

## Geliştirme ortamı

```bash
npm install --ignore-scripts   # better-sqlite3 derlenemezse Node'un yerleşik node:sqlite'ı kullanılır
npm run dev                    # http://localhost:3001  (demo veri, kodlar ekranda görünür)
npm test                       # tüm uçtan uca testler
npm run reset                  # demo veritabanını sıfırla (sunucu kapalıyken)
npm run backup                 # veritabanı yedeği
```

Demo hesaplar yalnızca geliştirmede yüklenir: `admin@ustapazar.local / admin123`, `musteri@ustapazar.local / demo123`, `usta@ustapazar.local / demo123`.
**Canlıda demo hesap/veri oluşmaz** (`NODE_ENV=production`).

## Canlıya alma kontrol listesi

Adım adım rehber: [YAYIN.md](YAYIN.md). Eksikleri görmek için `npm run yayin-kontrol` ya da Yönetim > Yayın hazırlığı. Canlıda demo hesaplı veritabanıyla uygulama açılmaz; garanti programı varsayılan olarak kapalıdır (Ayarlar > garanti limiti).

1. **Sunucu:** Linux VPS (Ubuntu), Node.js 22.13+, alan adı ve HTTPS (Nginx + Let's Encrypt ya da Cloudflare). Uygulama `127.0.0.1:3001`'de çalışır, Nginx `proxy_pass` eder.
2. **`.env`:** `.env.example`'ı kopyalayın. Zorunlu: `NODE_ENV=production`, `SESSION_SECRET` (32+ karakter rastgele), `BASE_URL` (https), `TRUST_PROXY=1` (Nginx/Cloudflare arkasında), `ADMIN_EMAIL`. Güvensiz yapılandırmada uygulama **açılmayı reddeder**.
3. **İlk yönetici:** `ADMIN_EMAIL` (+ isteğe bağlı `ADMIN_PASSWORD`, en az 12 karakter) verip başlatın. Şifre verilmezse rastgele geçici şifre açılış günlüğünde **bir kez** yazılır; girişte değiştirin.
4. **Doğrulama kodu kanalı (zorunlu önerilir):** `SMTP_*` (e-posta) ve/veya `SMS_PROVIDER`. Bu olmadan e-posta doğrulama, kodla giriş, şifre sıfırlama ve **yönetici iki adımlı girişi kapalı** kalır (uygulama bunu açılışta uyarır). Admin › Güvenlik günlüğü sayfası aktif kanalı gösterir.
5. **Ödeme:** Canlıda sahte "demo" ödeme kapalıdır. Admin › Ayarlar'da banka adı/IBAN girin: **Havale/EFT** yöntemi açılır, ustalar havale yapıp bildirir, siz Admin › Siparişler'den onaylarsınız. Kart ödemesi için iyzico veya PayTR anahtarlarını girin (bu sağlayıcılar Türkiye'de kayıtlı firma ister; KKTC'de sanal POS için bankanızla görüşün. `src/payments/` içinde yeni sağlayıcı eklemek kolaydır).
6. **Yasal metinler:** Admin › Ayarlar'da firma ünvanı, adres, vergi/sicil no, e-posta ve telefonu doldurun. Sitedeki sözleşme ve politika metinleri (`views/public/legal/`) genel şablondur: **yayından önce bir avukata kontrol ettirin.** Metin değişince `legal_updated` tarihini güncelleyin.
7. **Süreç yönetimi:** `pm2 start src/app.js --name yapacayik` ya da systemd. İzleme: `GET /healthz`.
8. **Yedek:** Veritabanı canlıda **her gün otomatik** yedeklenir (`data/backups`, son 14). Ayrıca `data/uploads` klasörünü (fotoğraflar) ve yedekleri sunucu dışına kopyalayın (`rsync`, `rclone`).
10. **Randevu sistemi:** Hatırlatma e-postaları (randevudan 24 saat ve 2 saat önce, yeni randevuda işletmeye bildirim) için `SMTP_*` ve `BASE_URL` zorunludur; biri yoksa e-posta gönderilmez (BASE_URL yoksa uyarı yazılır). Zamanlayıcı yalnızca `npm start` ile çalışan sunucuda 5 dakikada bir işler (testte kapalı); işletmeler Randevu › Ayarlar'dan hatırlatmayı kapatabilir. Aynı e-posta adresine saatte en fazla 5 randevu bildirimi gider. İşletme planları (Ücretsiz / Başlangıç / Profesyonel / Sınırsız) Admin › Randevu planları'ndan düzenlenir; satın alma mevcut sipariş/ödeme akışıyla (`orders`, `package_type='booking_plan'`) yapılır. Admin › Randevular: tüm randevular, işletme özeti, askıya alma ve CSV (Excel için UTF-8 BOM, `;` ayraçlı).
9. **Ayarlar:** Admin › Ayarlar: ücretsiz teklif sayısı, ilan onayı, garanti limiti, KDV. Admin › Reklam paketleri: fiyatlar ve kombo paketler.

### Nginx örneği
```nginx
server {
  server_name www.ornek.com;
  client_max_body_size 8m;
  location / { proxy_pass http://127.0.0.1:3001; proxy_set_header Host $host; proxy_set_header X-Forwarded-For $remote_addr; proxy_set_header X-Forwarded-Proto $scheme; }
}
```

## Güvenlik özeti

- **Giriş:** bcrypt (maliyet 12), şifre politikası (8+ karakter, harf+rakam, yaygın şifre engeli; yönetici 12+), hesap kilidi (8 hatalı denemede 15 dk), IP ve hesap bazlı hız sınırı, kullanıcı sızdırmayan hata mesajları, giriş sonrası oturum yenileme.
- **OTP:** 6 haneli kriptografik kod, yalnızca HMAC saklanır, 10 dk geçerli, 5 deneme, 60 sn bekleme, saatlik/günlük gönderim sınırı. Kullanım: kayıt sonrası e-posta doğrulama, kodla (şifresiz) giriş, şifre sıfırlama, yönetici zorunlu ve kullanıcı isteğe bağlı iki adımlı doğrulama.
- **Oturum:** HttpOnly + SameSite + Secure çerez, 14 gün, şifre değişince/sıfırlanınca diğer oturumlar kapanır.
- **İstek:** CSRF jetonu, CSP ve diğer güvenlik başlıkları, HSTS (canlıda), genel ve POST hız sınırları, yükleme doğrulaması (içerik imzası kontrolü, SVG yüklenemez), `/uploads` sandbox.
- **İçerik filtresi:** mesaj, yorum, talep, ilan ve profil metinleri yayından önce taranır: telefon/e-posta/link/WhatsApp yönlendirmesi (teklif aşamasında), küfür, tehdit. Engellenenler Admin › Mesaj filtresi'nde; tekrarlayanlar geçici susturulur.
- **Kayıt:** denetim günlüğü (giriş, kod, şifre, yönetici işlemleri), sözleşme onayı kaydı (kullanıcı, sürüm, IP, tarih).
- **Doğrulanmamış hesap:** talebi ustalara gösterilmez, yazma işlemleri kapalıdır.

## Yapı

```
src/app.js          Uygulama, güvenlik başlıkları, yönlendirme
src/routes/         auth (giriş/OTP/kayıt), public, provider*, customer, admin, payment, messages
src/filter.js       İçerik filtresi        src/otp.js, delivery.js   Kod üretimi ve gönderimi
src/security.js     Denetim, şifre politikası, hız sınırı   src/migrate.js  Şema göçleri ve paket kataloğu
src/payments/       Havale, iyzico, PayTR, demo (yalnızca geliştirme)
views/, public/     EJS görünümleri, CSS/JS, logo ve simgeler (public/img)
test/               smoke, listings, provider-page, legal, filter, filter-routes, auth, packages
```
