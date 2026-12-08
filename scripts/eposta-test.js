// Kullanım: npm run eposta-test -- adres@ornek.com  — .env'deki SMTP ayarlarıyla deneme e-postası gönderir
require('../src/env');
const delivery = require('../src/delivery');

(async () => {
  const to = process.argv[2];
  if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) { console.error('Kullanım: npm run eposta-test -- adres@ornek.com'); process.exit(1); }
  if (!delivery.smtpConfigured()) { console.error('SMTP ayarlı değil: .env dosyasında en az SMTP_HOST ve SMTP_FROM olmalı.'); process.exit(1); }
  try {
    await delivery.sendEmail(to, 'yapacayik: deneme e-postası', 'Bu bir deneme e-postasıdır. Bunu aldıysanız e-posta gönderimi çalışıyor.');
    console.log('Gönderildi. Gelen kutunuzu (ve spam klasörünü) kontrol edin.');
  } catch (e) { console.error('Gönderilemedi:', e.message); process.exit(1); }
})();
