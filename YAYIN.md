# yapacayik: yayına alma rehberi

Sırayla git. Her an eksikleri görmek için: `npm run yayin-kontrol` (ya da Yönetim > Yayın hazırlığı).

## 1. Önce topla

| Ne | Nereden | Nereye yazılacak |
|---|---|---|
| Alan adı | Alan adı firması | `.env` → `BASE_URL` |
| Sunucu (Ubuntu VPS, 1-2 GB RAM yeterli) | Hosting firması | — |
| E-posta gönderim bilgisi (SMTP sunucusu, kullanıcı, şifre) | Brevo, Zoho, Mailgun, Google Workspace vb. | `.env` → `SMTP_*` |
| Firma ünvanı, adresi, vergi/sicil no | Şirket belgeleri | Yönetim > Ayarlar |
| Destek e-postası ve telefonu | Kendi alan adından bir adres | Yönetim > Ayarlar |
| Banka adı, hesap sahibi, IBAN | Banka | Yönetim > Ayarlar (havale açılır) |
| Kart ödemesi anahtarları (isteğe bağlı) | Banka sanal POS, iyzico ya da PayTR | `.env` → `POS_*` / `IYZICO_*` / `PAYTR_*` |
| SMS sağlayıcısı (isteğe bağlı) | NetGSM, Twilio vb. | `.env` → `SMS_PROVIDER` ... |

Karar vermen gerekenler: garanti programı (varsayılan **kapalı**; açarsan yazdığın limit sitede vaat olur), teklif ücretleri, ilan ve randevu planı fiyatları, KDV oranı. Sözleşme ve KVKK metinlerini bir avukata okut.

## 2. Alan adı
Alan adının DNS ayarında `A` kaydını sunucunun IP adresine yönlendir (`@` ve `www`).

## 3. Sunucu kurulumu (Ubuntu)

```bash
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt-get install -y nodejs nginx certbot python3-certbot-nginx
sudo useradd -r -m -d /var/www/yapacayik yapacayik
```

Proje dosyalarını `/var/www/yapacayik` içine kopyala (git ile ya da zip ile).
**Kopyalama:** `node_modules`, `data` ve `.env`. Bilgisayarındaki `data` klasöründe şifresi herkesçe bilinen demo hesaplar var; uygulama bunlarla canlıda açılmaz.

```bash
cd /var/www/yapacayik
sudo -u yapacayik npm install --omit=dev --ignore-scripts
sudo -u yapacayik cp .env.example .env
sudo -u yapacayik nano .env
sudo chmod 600 .env
```

## 4. `.env` (en az bunlar)

```ini
NODE_ENV=production
PORT=3001
HOST=127.0.0.1
BASE_URL=https://yapacayik.com
TRUST_PROXY=1
SESSION_SECRET=   # üret: node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
ADMIN_EMAIL=sen@yapacayik.com
ADMIN_PASSWORD=   # en az 12 karakter; boş bırakırsan açılış günlüğünde bir kez yazılır
SMTP_HOST=
SMTP_PORT=587
SMTP_USER=
SMTP_PASS=
SMTP_FROM="yapacayik <no-reply@yapacayik.com>"
```

E-postayı dene: `sudo -u yapacayik npm run eposta-test -- sen@yapacayik.com`
Spam'e düşmemesi için e-posta sağlayıcının verdiği **SPF** ve **DKIM** DNS kayıtlarını ekle.

## 5. Başlat ve HTTPS

```bash
sudo cp deploy/yapacayik.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now yapacayik
sudo cp deploy/nginx.conf /etc/nginx/sites-available/yapacayik     # içindeki alan adını değiştir
sudo ln -s /etc/nginx/sites-available/yapacayik /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d yapacayik.com -d www.yapacayik.com
```

Kontrol: `https://yapacayik.com/healthz` yanıt vermeli. Sorun olursa: `sudo journalctl -u yapacayik -n 50`.

## 6. Yönetim panelinde

1. `ADMIN_EMAIL` ile giriş yap (SMTP açıkken e-postana kod gelir), şifreni değiştir.
2. Ayarlar: firma ve iletişim bilgileri, IBAN, ücretler, garanti kararı.
3. Reklam paketleri ve Randevu planları: gerçek fiyatlar.
4. Rehber yazıları: hazır 6 yazıyı oku, gerekirse düzelt.
5. Yayın hazırlığı: zorunlu maddelerin hepsi yeşil olmalı.

## 7. Açmadan önce elle dene

- Müşteri kaydı → e-posta kodu → talep aç.
- Usta kaydı → yöneticiden onayla → talep bildirimi e-postası geldi mi → teklif ver → müşteriye e-posta geldi mi.
- Randevu sayfası aç → telefondan QR okut → randevu al → onay e-postası.
- Havale siparişi oluştur → yöneticiden onayla. Kart ödemesi açtıysan **küçük tutarlı gerçek bir ödeme** yap ve iade et.
- Şifremi unuttum.

## 8. İşletim

- Yedek: veritabanı her gün `data/backups` içine alınır (son 14). `data/uploads` (fotoğraflar) ve yedekleri **sunucu dışına** da kopyala.
- Güncelleme: yeni dosyaları kopyala → `npm install --omit=dev --ignore-scripts` → `sudo systemctl restart yapacayik`. Güncellemeden önce `npm run backup`.
- Açılıştan önce 20-30 gerçek usta ekle; boş pazaryeri güven vermez.
