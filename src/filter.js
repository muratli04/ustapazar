// Mesaj / içerik filtresi: iletişim bilgisi paylaşımı, bağlantılar, küfür ve tehdit.
// Kullanım: const r = filter.check(text, { context, userId, ip });  -> { ok, reasons, message }
// Bağlamlar:
//   quote          teklif aşamasındaki mesajlar, talep metni: telefon/e-posta/link/sosyal medya + küfür engellenir
//   quote_accepted teklif kabul edildikten sonra: iletişim bilgisi serbest, link/küfür engelli
//   direct         ilan/usta sayfasından doğrudan mesaj: link/küfür/tehdit engelli, iletişim bilgisi ayara bağlı
//   public         yorum, ilan/profil metni: hepsi engelli
const { db, getSetting } = require('./db');

const TR = { 'ç': 'c', 'ğ': 'g', 'ı': 'i', 'ö': 'o', 'ş': 's', 'ü': 'u', 'â': 'a', 'î': 'i', 'û': 'u' };
// Kiril/Yunan benzer harfler (homoglif) -> Latin karşılığı
const HOMO = { 'а': 'a', 'е': 'e', 'о': 'o', 'р': 'p', 'с': 'c', 'х': 'x', 'у': 'y', 'і': 'i', 'ј': 'j', 'һ': 'h', 'ο': 'o', 'ν': 'v', 'ι': 'i', 'α': 'a', 'ε': 'e', 'ρ': 'p', 'κ': 'k', 'з': '3', 'м': 'm', 'н': 'h', 'к': 'k', 'т': 't', 'в': 'b' };
const safeStr = (v) => { try { return typeof v === 'string' ? v : (v == null ? '' : String(v)); } catch (e) { return ''; } };
// NFKC: tam genişlik rakam/harf ve "0️⃣" gibi bileşikleri sadeleştirir; sıfır genişlikli/yön karakterleri ve emoji varyant seçicileri atılır
const lowerTr = (s) => safeStr(s).normalize('NFKC')
  .replace(/[­​-‏‪-‮⁠-⁤︀-️⃣﻿]/g, '')
  .replace(/\s+/g, ' ') // uzun boşluk dizilerinde ikinci dereceden tarama olmasın
  .toLocaleLowerCase('tr-TR')
  .replace(/[Ͱ-ϿЀ-ӿ]/g, (c) => HOMO[c] || c)
  // Farsça (۰-۹) ve Arapça (٠-٩) rakamlar -> 0-9
  .replace(/[۰-۹٠-٩]/g, (c) => String(c.charCodeAt(0) >= 0x06f0 ? c.charCodeAt(0) - 0x06f0 : c.charCodeAt(0) - 0x0660));
const ascii = (s) => s.replace(/[çğıöşüâîû]/g, (c) => TR[c]);
// Okunuşu bozan harf/rakam/simge ikameleri (s1k, @mk, $ik ...)
const LEET = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '@': 'a', '$': 's', '!': 'i', '€': 'e', '|': 'i' };
const collapse = (w) => w.replace(/(.)\1+/g, '$1');

// Kelimelere böl; tek harfli ardışık jetonları ("s i k t i r", "s.i.k") birleştir
function tokens(text) {
  const raw = lowerTr(text).replace(/[0-9@$!€|]/g, (c) => c) // leet için rakam/simge korunur
    .split(/[^a-zçğıöşüâîû0-9@$!€|]+/).filter(Boolean);
  const out = [];
  let run = [];
  const flush = () => { if (run.length >= 3) out.push(run.join('')); else out.push(...run); run = []; };
  for (const t of raw) {
    if (t.length === 1 && /[a-zçğıöşü]/.test(t)) run.push(t);
    else { flush(); out.push(t); }
  }
  flush();
  return out;
}

// Küfür kalıpları (aşırı sansürsüz kısa liste; tam kelime eşleşmesi, yanlış alarmı azaltmak için "sikke", "siklet" gibi kelimeler hariç)
const PROFANITY_ASCII = [
  /^(amk|amq|aq|amg|amck|aminakoy\w*|aminisik\w*|aminiz\w*|amcik\w*|amcuk\w*|anasini\w*|ananisikeyim|ananizi\w*|siktir\w*|sikeyim|sikerim|siktim)$/,
  /^(orospu\w*|orspu\w*|oruspu\w*|orosp\w*|kahpe\w*|fahise\w*)$/,
  /^(yarrak\w*|yarak\w*|yarra\w*|tasak(lar)?\w*)$/,
  /^(pezevenk\w*|gavat\w*|ibne\w*|ipne\w*|top(l)?ik|dalyarak\w*|dangalak|gerizekali\w*|serefsiz\w*|haysiyetsiz\w*|pust\w*|manyak\w*|oc|ocuk)$/,
  /^(fuck\w*|fck|fuk|shit\w*|bitch\w*|asshole|cunt|bastard|motherfucker|whore|slut|nigg\w*|dickhead)$/,
];
// "göt", "piç" gibi aksan ayrımı gerektirenler (ascii karşılıkları yaygın ve zararsız: got, pic)
const PROFANITY_TR = [
  /^(göt|götü\w*|götver\w*|götlek|piç\w*|puşt\w*)$/,
  // "sık..." (sıkıştırma, sıkıntı) meşru; yalnızca noktalı i ile yazılan küfür kökleri
  /^(sik|sikim|sikik|sikiş\w*|sikis\w*|sikt\w*|sike(rim|yim|sin|r|n|cem|cek|rsin)\w*|sikerler|siktirgit)$/,
];
const MILD_EXCLUDE = /^(sikke|siklet|siklon|sikkeci|sikleti)$/;

// Tehdit kalıpları kişiye yöneliktir; "böcek öldürücü", "mutfak bıçakları" gibi meşru kullanımlar engellenmez
const THREAT = /(\b(seni|sizi|onu|hepinizi|ailenizi|ailenii)\s+(oldur|gebert|vur|bicakla)|oldurece(gim|giz|ksin|ksiniz)\b|oldurur(um|uz)\b|oldursem|gebert(irim|ecegim|iriz)|kafani kir|bacagini kir|evini yak|aracini yak|arabani yak|vururum|icini bosal|hesap soracagim|cani yakar(im|iz)|canini yak|kemigini kir)/;

const DIGIT_WORDS = { sifir: '0', bir: '1', iki: '2', uc: '3', dort: '4', bes: '5', alti: '6', yedi: '7', sekiz: '8', dokuz: '9' };
const DIGIT_RE = /(sifir|bir|iki|uc|dort|bes|alti|yedi|sekiz|dokuz|\d)/g;

// Telefon: ayraçlarla bölünmüş ya da yazıyla yazılmış rakam dizilerini yakalar
function hasPhone(text) {
  let s = ascii(lowerTr(text));
  // Tarih/saat ve para biçimlerini ele ("21.11.2026 14.30", "1.500.000")
  s = s.replace(/\b\d{1,2}[./-]\d{1,2}[./-]\d{2,4}\b/g, ' ').replace(/\b\d{1,2}[:.]\d{2}\b/g, ' ');
  // " - " ile ayrılmış sayılar bir aralıktır ("25.000 - 30.000 TL"), telefon parçası değil
  s = s.replace(/\b\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?(?=\s*(?:tl|lira|usd|eur|euro|gbp|stg|₺|\$|€|£))/g, ' ');
  s = s.replace(/\s+[-–—]\s+/g, ' | ').replace(/\b(tl|lira|usd|eur|euro|gbp|stg)\b/g, ' | ');
  // Sayıların aralarındaki ayraçları kaldırarak ardışık rakam dizilerini bul
  const re = /(?:(?:sifir|bir|iki|uc|dort|bes|alti|yedi|sekiz|dokuz|\d)[\s.\-_/()+,*]*){7,}/g;
  let m;
  while ((m = re.exec(s))) {
    const digits = (m[0].match(DIGIT_RE) || []).map((d) => DIGIT_WORDS[d] || d).join('');
    if (digits.length >= 9) return true;
    if (digits.length >= 7 && /^(05|5[3-5]|0392|392|9?05|9?0392|357)/.test(digits)) return true;
  }
  return false;
}

function hasEmail(text) {
  const s = ascii(lowerTr(text));
  if (/[a-z0-9._%+-]{1,64}\s{0,3}(@|\(at\)|\[at\]|\{at\})\s{0,3}[a-z0-9-]{1,63}\s{0,3}(\.|\(dot\)|\[dot\]|\bnokta\b|\bdot\b)\s{0,3}[a-z]{2,}/.test(s)) return true;
  if (/\b(gmail|hotmail|outlook|yahoo|icloud|yandex|protonmail|mynet)\b/.test(s)) return true;
  if (/[a-z0-9]\s+(at|ad)\s+(gmail|hotmail|outlook|yahoo|icloud)/.test(s)) return true;
  return false;
}

const TLD = '(com|ee|net|org|info|biz|co|io|me|tr|cy|uk|gr|app|xyz|link|ly|gl|site|online|shop|store|tk|cc|us|eu|de|ru|page|dev)';
// Uzunluklar sınırlı: çok uzun girdilerde ikinci dereceden geri izleme (ReDoS) olmasın
const LINK_DOT = new RegExp(`\\b[a-z0-9][a-z0-9-]{1,62}\\.${TLD}\\b(?!\\w)`);
const LINK_WORD = new RegExp(`\\b[a-z0-9-]{2,63}\\s{0,3}(\\(nokta\\)|\\bnokta\\b|\\bdot\\b)\\s{0,3}${TLD}\\b`);
function hasLink(text) {
  const s = ascii(lowerTr(text));
  if (/(https?:\/\/|\bwww\.|\bt\.me\/|\bwa\.me\/|\bbit\.ly\/|\bgoo\.gl\/)/.test(s)) return true;
  if (LINK_DOT.test(s)) return true;
  if (LINK_WORD.test(s)) return true;
  if (/\b(bit|goo|t|wa)\s{0,2}\.\s{0,2}(ly|gl|me)\s{0,2}\//.test(s)) return true;
  return false;
}

function hasSocial(text) {
  const s = ascii(lowerTr(text));
  const SOC = /\b(whats?\s?app|watsap|vatsap|vhatsapp|whtsp|wapp|instagram|telegram|snapchat|facebook|messenger|viber|skype|tiktok|twitter|discord)[a-z]{0,8}\b|\binsta['’]?(dan|den|da|de|ya|ye|m|mdan)?(?![a-z])|\bsnap(?![a-z])/;
  if (SOC.test(s)) return true;
  // İngilizce / Almanca / Farsça iletişim yönlendirmesi
  if (/\b(call me|text me|ring me|reach me|contact me (on|at|via)|my (phone |mobile |cell )?(number|no)|ruf mich|rufen sie mich|meine (handy|telefon)?\s?nummer|schreib mir|schreiben sie mir|handynummer)\b/.test(s)) return true;
  if (/(واتس\s?اپ|واتساپ|تلگرام|اینستا|ایمیل من|شماره (من|تماس|موبایل)|زنگ بزن|تماس بگیر|پیام بده)/.test(safeStr(text))) return true;
  // "w h a t s a p p", "w.h.a.t.s.a.p.p", "what s app": harfler arası boşluk/nokta ile bölünmüş yazım
  const joined = tokens(text).join(' ');
  if (joined !== s && SOC.test(joined)) return true;
  if (/(whatsapp|watsap|instagram|telegram|snapchat)/.test(s.replace(/[^a-z]+/g, ''))) return true;
  // "ig: ali", "insta=ali"
  if (/\b(wp|ig|fb|tg|insta|snap)\s{0,2}[:=]\s{0,2}[@a-z0-9._]/.test(s)) return true;
  if (/\b(wp|ig|fb|tg|dm)(['’]?(den|dan|tan|ten|ye|ya|a|e|dan))?\b/.test(s) && /\b(yaz|at|gel|ulas|ekle|dm|mesaj|numara|hesab|kullanici)/.test(s)) return true;
  if (/(^|\s)@[a-z0-9._]{3,}/.test(s)) return true;
  return false;
}

function hasProfanity(text) {
  const toks = tokens(text);
  for (const t0 of toks) {
    if (/^\d+$/.test(t0)) continue;
    // "amk!" gibi sondaki ünlem/simge leet sayılmasın: hem ham hem sondan kırpılmış hali denenir
    const cands = [t0];
    const trimmed = t0.replace(/[!|€$@]+$/, '');
    if (trimmed && trimmed !== t0) cands.push(trimmed);
    for (const t of cands) {
      const tr = collapse(t.replace(/[0-9@$!€|]/g, (c) => LEET[c] || c));
      if (PROFANITY_TR.some((r) => r.test(tr) || r.test(t))) return true;
      const a = collapse(ascii(tr));
      if (MILD_EXCLUDE.test(a)) continue;
      if (PROFANITY_ASCII.some((r) => r.test(a))) return true;
      // Gerçek yazımda iki harf (ör. "orospu", "yarrak") korunmuş olabilir: tekrar daraltmasız da dene
      const a2 = ascii(tr);
      if (a2 !== a && PROFANITY_ASCII.some((r) => r.test(a2))) return true;
    }
  }
  // "amina koyim" gibi iki kelimeli yazımlar ("Amina" tek başına bir isimdir)
  if (/\bamin[ai]\s*(koy|sok|siki)/.test(ascii(lowerTr(text)))) return true;
  return false;
}

function hasThreat(text) {
  return THREAT.test(ascii(lowerTr(text)).replace(/\s+/g, ' '));
}

const MSG = {
  phone: 'telefon numarası paylaşımı',
  email: 'e-posta adresi paylaşımı',
  link: 'bağlantı (link) paylaşımı',
  social: 'WhatsApp / Instagram gibi harici platforma yönlendirme',
  profanity: 'hakaret veya küfür içeren ifadeler',
  threat: 'tehdit içeren ifadeler',
};
const HINT = {
  quote: ' İletişim bilgileri, teklif kabul edildiğinde otomatik paylaşılır; bu aşamada yazışmayı sitede sürdür.',
  public: '',
  direct: '',
  quote_accepted: '',
};

function policy(context) {
  const directContact = getSetting('filter_direct_contact', '0') === '1';
  switch (context) {
    case 'quote_accepted': return { contact: false, links: true, bad: true };
    case 'direct': return { contact: directContact, links: true, bad: true };
    case 'public': case 'quote': default: return { contact: true, links: true, bad: true };
  }
}

// Metni denetle. Engellenirse günlüğe yazar ve sürekli ihlalde kullanıcıyı geçici susturur.
function check(text, { context = 'public', userId = null, ip = null, log = true } = {}) {
  const t = safeStr(text);
  const pol = policy(context);
  const reasons = [];
  if (pol.bad && hasProfanity(t)) reasons.push('profanity');
  if (pol.bad && hasThreat(t)) reasons.push('threat');
  if (pol.contact && hasPhone(t)) reasons.push('phone');
  if (pol.contact && hasEmail(t)) reasons.push('email');
  if (pol.contact && hasSocial(t)) reasons.push('social');
  if (pol.links && hasLink(t) && !reasons.includes('email')) reasons.push('link');
  if (!reasons.length) return { ok: true, reasons: [], text: t };

  const message = 'Mesajın gönderilmedi: ' + reasons.map((r) => MSG[r]).join(', ') + ' tespit edildi.' + (HINT[context] || '');
  if (log) {
    try {
      db.prepare('INSERT INTO filter_log(user_id,context,reasons,excerpt,ip) VALUES(?,?,?,?,?)').run(userId, context, reasons.join(','), t.slice(0, 240), ip);
      maybeMute(userId);
    } catch (e) { /* günlük hatası kullanıcıyı etkilemesin */ }
  }
  return { ok: false, reasons, message };
}

// 24 saatte 5 engellenen mesaj -> 1 saat mesaj kısıtı
const MUTE_THRESHOLD = 5;
function maybeMute(userId) {
  if (!userId) return;
  const n = db.prepare("SELECT COUNT(*) c FROM filter_log WHERE user_id=? AND created_at > datetime('now','localtime','-1 day')").get(userId).c;
  if (n >= MUTE_THRESHOLD && n % MUTE_THRESHOLD === 0) {
    db.prepare("UPDATE users SET muted_until=datetime('now','localtime','+1 hour') WHERE id=?").run(userId);
    try { db.prepare("INSERT INTO audit_log(user_id,actor,action,detail) VALUES(?,?,?,?)").run(userId, 'system', 'mesaj_kisiti', `${n} engellenen mesaj: 1 saat kısıt`); } catch (e) { /* yoksay */ }
  }
}

// Kullanıcı şu an kısıtlı mı? (kısıtlıysa kalan dakika)
function mutedMinutes(userId) {
  if (!userId) return 0;
  const r = db.prepare("SELECT CAST((julianday(muted_until) - julianday('now','localtime')) * 1440 AS INTEGER) m FROM users WHERE id=? AND muted_until > datetime('now','localtime')").get(userId);
  return r ? Math.max(1, r.m) : 0;
}

// Route yardımcısı: engellenirse flash + yönlendirme yapar ve true döner
function guard(req, res, text, context, back, { field = 'metin' } = {}) {
  const mm = mutedMinutes(req.user && req.user.id);
  if (mm) {
    req.flash('error', `Çok sayıda uygunsuz içerik nedeniyle mesaj gönderimin ${mm} dakika kısıtlandı.`);
    res.redirect(back); return true;
  }
  const r = check(text, { context, userId: req.user && req.user.id, ip: req.ip });
  if (r.ok) return false;
  req.flash('error', r.message);
  req.session.draft = String(text || '').slice(0, 2000); // form geri açıldığında metin kaybolmasın
  res.redirect(back);
  return true;
}

module.exports = { check, guard, mutedMinutes, hasPhone, hasEmail, hasLink, hasSocial, hasProfanity, hasThreat };
