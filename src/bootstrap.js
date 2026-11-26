// Açılış kontrolleri: canlı ortamda güvenli yapılandırma ve ilk yönetici hesabı
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { db } = require('./db');
const sec = require('./security');
const delivery = require('./delivery');

const isProd = process.env.NODE_ENV === 'production';

function checkConfig() {
  const problems = [];
  const warns = [];
  const secret = process.env.SESSION_SECRET || '';
  if (isProd) {
    const demo = db.prepare("SELECT COUNT(*) c FROM users WHERE email LIKE '%@ustapazar.local'").get().c;
    if (demo) (process.env.SEED_DEMO === '1' ? warns : problems).push(`Veritabanında ${demo} demo hesap var (şifreleri herkesçe biliniyor). Canlıda boş bir veritabanıyla başlayın (data klasörünü geliştirme bilgisayarından kopyalamayın). Yalnızca kapalı bir deneme sunucusu için: SEED_DEMO=1`);
    if (secret.length < 32 || /gelistirme|degistir|change|secret|buraya/i.test(secret)) problems.push('SESSION_SECRET en az 32 karakterlik rastgele bir değer olmalı (örn: node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))").');
    if (!/^https:\/\//.test(process.env.BASE_URL || '')) warns.push('BASE_URL https:// ile başlamalı (ödeme geri dönüşleri ve e-postalar için).');
    if (!process.env.TRUST_PROXY && process.env.NODE_ENV === 'production') warns.push('Ters vekil (nginx/Cloudflare) arkasındaysanız TRUST_PROXY=1 verin; yoksa IP adresleri ve hız sınırları yanlış çalışır. (Doğrudan internete açıksanız yok sayın.)');
    if (!delivery.enabled()) warns.push('Doğrulama kodu gönderimi (SMTP ya da SMS) yapılandırılmamış: e-posta doğrulama, kodla giriş, şifre sıfırlama ve yönetici iki adımlı doğrulaması KAPALI. SMTP_* değişkenlerini girin.');
  }
  return { problems, warns };
}

// Canlıda yönetici yoksa oluştur: ADMIN_EMAIL + ADMIN_PASSWORD verilmişse onları, yoksa rastgele şifre üretip bir kez yazdır.
function ensureAdmin() {
  if (!isProd) return;
  if (db.prepare("SELECT 1 FROM users WHERE role='admin'").get()) return;
  const email = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  let pw = process.env.ADMIN_PASSWORD || '';
  let generated = false;
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    console.error('\n[KURULUM] Yönetici hesabı yok. ADMIN_EMAIL (ve istenirse ADMIN_PASSWORD) ortam değişkenini verip yeniden başlatın.\n');
    return;
  }
  if (!pw) { pw = crypto.randomBytes(9).toString('base64url') + 'a1'; generated = true; }
  const prob = sec.passwordProblem(pw, { email, min: 12 });
  if (prob) { console.error('[KURULUM] ADMIN_PASSWORD geçersiz: ' + prob); return; }
  db.prepare("INSERT INTO users(role,name,email,phone,password_hash,email_verified,password_changed_at) VALUES('admin','Yönetici',?,?,?,1,datetime('now','localtime'))")
    .run(email, process.env.ADMIN_PHONE || '05330000000', bcrypt.hashSync(pw, 12));
  console.log(`\n[KURULUM] Yönetici hesabı oluşturuldu: ${email}` + (generated ? `\n[KURULUM] Geçici şifre (bir kez gösterilir, girişten sonra değiştirin): ${pw}\n` : '\n'));
}

module.exports = { checkConfig, ensureAdmin };
