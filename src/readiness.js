// Yayın hazırlığı: canlıya çıkmadan önce eksik kalanları tek listede toplar.
// Admin > Yayın hazırlığı sayfası ve `npm run yayin-kontrol` komutu bunu kullanır.
const { db, getSetting } = require('./db');
const delivery = require('./delivery');

const val = (k) => String(getSetting(k, '') || '').trim();
const count = (sql) => db.prepare(sql).get().c;
const demoUserCount = () => count("SELECT COUNT(*) c FROM users WHERE email LIKE '%@ustapazar.local'");

// Dönüş: [{ level: 'zorunlu' | 'onerilen' | 'bilgi', ok, title, hint, link }]
function check() {
  const env = process.env;
  const out = [];
  const add = (level, ok, title, hint, link) => out.push({ level, ok: !!ok, title, hint, link: link || null });
  const prod = env.NODE_ENV === 'production';
  const gw = require('./payments').gatewayStatus();
  const card = ['pos', 'iyzico', 'paytr'].filter((k) => gw[k] && gw[k].configured);
  const bank = !!(val('bank_iban') && val('bank_holder'));
  const active = require('./payments').activeGatewayName();
  const demo = demoUserCount();

  add('zorunlu', prod, 'Canlı mod açık', '.env dosyasına NODE_ENV=production yazın.');
  const secret = env.SESSION_SECRET || '';
  add('zorunlu', secret.length >= 32 && !/gelistirme|degistir|change|secret|buraya/i.test(secret), 'Oturum anahtarı güçlü', 'SESSION_SECRET: en az 32 karakterlik rastgele değer.');
  add('zorunlu', /^https:\/\/(?!.*ornek)/.test(env.BASE_URL || ''), 'Site adresi (HTTPS)', 'BASE_URL=https://alanadiniz.com — e-postalardaki bağlantılar, ödeme dönüşü ve QR kod bunu kullanır.');
  add('zorunlu', delivery.smtpConfigured(), 'E-posta gönderimi (SMTP)', '.env: SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_FROM. Sonra "Test e-postası gönder" ile deneyin.');
  add('zorunlu', !demo, 'Demo hesap yok', demo ? `${demo} demo hesap var (şifreleri herkesçe biliniyor). Canlıda boş bir veritabanıyla başlayın.` : 'Demo hesap bulunmuyor.');
  add('zorunlu', val('company_name'), 'Firma ünvanı', 'Sözleşmelerde ve makbuzlarda görünür.', '/admin/ayarlar');
  add('zorunlu', val('company_address'), 'Firma adresi', 'Yasal metinlerde görünür.', '/admin/ayarlar');
  add('zorunlu', val('site_email'), 'Destek e-postası', 'İletişim sayfası ve yasal metinlerde görünür.', '/admin/ayarlar');
  const payOn = require('./payments').paymentsEnabled();
  if (!payOn) add('bilgi', true, 'Ödemeler KAPALI (tanıtım dönemi)', 'Teklif ve iletişim ücretsiz, paket satışı yok. Ödeme altyapısı hazır olunca Ayarlar’da payments_enabled = 1 yapın.', '/admin/ayarlar');
  else add('zorunlu', (card.length && card.includes(active)) || bank, 'Ödeme alınabiliyor', card.length ? 'Ayarlar’dan kart sağlayıcısını seçin.' : 'Ayarlar’a banka adı, hesap sahibi ve IBAN girin (havale) ya da .env’e kart POS / iyzico / PayTR anahtarlarını ekleyin.', '/admin/ayarlar');

  add('onerilen', val('site_phone'), 'Destek telefonu', 'Güven için iletişim sayfasında telefon gösterin.', '/admin/ayarlar');
  add('onerilen', val('company_tax') || val('company_mersis'), 'Vergi / sicil bilgisi', 'Makbuz ve satış sözleşmesi için.', '/admin/ayarlar');
  add('onerilen', card.length, 'Kartla ödeme', 'Havale elle onaylanır; kart ödemesi satışı belirgin kolaylaştırır. Canlıya almadan bankayla gerçek bir deneme yapın.');
  add('onerilen', delivery.smsProvider(), 'SMS gönderimi', 'İsteğe bağlı: ustalara SMS bildirimi ve SMS ile doğrulama.');
  const pros = count('SELECT COUNT(*) c FROM providers p JOIN users u ON u.id=p.user_id WHERE p.approved=1 AND u.is_active=1');
  add('onerilen', pros >= 10, 'En az 10 onaylı usta', `Şu an ${pros}. Boş pazaryeri güven vermez; açılıştan önce ustaları elle kazanın.`, '/admin/kullanicilar?rol=provider');
  const posts = count('SELECT COUNT(*) c FROM blog_posts WHERE is_published=1');
  add('onerilen', posts >= 3, 'Rehber yazıları', `Yayında ${posts} yazı.`, '/admin/rehber');
  if (prod) add('onerilen', env.TRUST_PROXY, 'Ters vekil ayarı', 'Nginx / Cloudflare arkasındaysanız TRUST_PROXY=1.');

  const g = Number(getSetting('guarantee_limit', 0)) || 0;
  add('bilgi', true, g > 0 ? `Garanti programı AÇIK (${g} TL)` : 'Garanti programı kapalı', g > 0 ? 'Bu tutar sitede vaat olarak yayınlanıyor; karşılayacak bütçeniz olmalı.' : 'Sitede garanti vaadi gösterilmiyor. Açmak için Ayarlar’a limit yazın.', '/admin/ayarlar');
  add('bilgi', true, 'Fiyatları onaylayın', 'Teklif ücretleri, ilan paketleri, randevu planları ve KDV oranı gerçek fiyatlarınız olmalı.', '/admin/randevu-planlari');
  add('bilgi', true, 'Hukuk kontrolü', 'Sözleşme, iade ve KVKK metinleri şablondur; yayından önce bir avukata okutun.', '/kullanim-kosullari');
  return out;
}

const missing = (level = 'zorunlu') => check().filter((c) => c.level === level && !c.ok);

module.exports = { check, missing, demoUserCount };
