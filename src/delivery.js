// Doğrulama kodu gönderim kanalları: e-posta (SMTP), SMS (Twilio / NetGSM / genel HTTP) ve geliştirme kanalı.
// Yapılandırma ortam değişkenleriyle yapılır (.env.example'a bakın). Hiçbiri yoksa:
//   - geliştirmede 'dev' kanalı: kod sunucu günlüğüne yazılır ve ekranda gösterilir
//   - canlıda 'none': kod gerektiren özellikler (doğrulama, kodla giriş, şifre sıfırlama) devre dışı kalır
const env = process.env;

const smtpConfigured = () => !!(env.SMTP_HOST && env.SMTP_FROM);
const smsProvider = () => {
  const p = (env.SMS_PROVIDER || '').toLowerCase();
  if (p === 'twilio' && env.TWILIO_SID && env.TWILIO_TOKEN && env.TWILIO_FROM) return 'twilio';
  if (p === 'netgsm' && env.NETGSM_USER && env.NETGSM_PASS && env.NETGSM_HEADER) return 'netgsm';
  if (p === 'http' && env.SMS_HTTP_URL) return 'http';
  return null;
};
const devAllowed = () => env.OTP_DEV === '1' || (env.NODE_ENV !== 'production' && env.OTP_DEV !== '0');

// Kodun gideceği kanal: 'email' | 'sms' | 'dev' | 'none'
function mode() {
  const want = (env.OTP_CHANNEL || 'auto').toLowerCase();
  if ((want === 'email' || want === 'auto') && smtpConfigured()) return 'email';
  if ((want === 'sms' || want === 'auto') && smsProvider()) return 'sms';
  if (smtpConfigured()) return 'email';
  if (smsProvider()) return 'sms';
  return devAllowed() ? 'dev' : 'none';
}
const enabled = () => mode() !== 'none';

let transporter = null;
function mailer() {
  if (!transporter) {
    const nodemailer = require('nodemailer');
    transporter = nodemailer.createTransport({
      host: env.SMTP_HOST, port: Number(env.SMTP_PORT) || 587, secure: env.SMTP_SECURE === '1' || Number(env.SMTP_PORT) === 465,
      auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
    });
  }
  return transporter;
}

async function sendEmail(to, subject, text, html) {
  await mailer().sendMail({ from: env.SMTP_FROM, to, subject, text, html });
}

// KKTC / TR numarasını uluslararası biçime çevirir: 05331234567 -> 905331234567
function intlPhone(p) {
  const d = String(p || '').replace(/\D/g, '');
  if (d.startsWith('90')) return d;
  if (d.startsWith('0')) return '9' + d;
  return '90' + d;
}

async function sendSms(phone, text) {
  const to = intlPhone(phone);
  const prov = smsProvider();
  if (prov === 'twilio') {
    const body = new URLSearchParams({ To: '+' + to, From: env.TWILIO_FROM, Body: text });
    const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${env.TWILIO_SID}/Messages.json`, {
      method: 'POST', body, headers: { Authorization: 'Basic ' + Buffer.from(`${env.TWILIO_SID}:${env.TWILIO_TOKEN}`).toString('base64') },
    });
    if (!r.ok) throw new Error('Twilio ' + r.status);
  } else if (prov === 'netgsm') {
    const q = new URLSearchParams({ usercode: env.NETGSM_USER, password: env.NETGSM_PASS, gsmno: to.replace(/^90/, ''), message: text, msgheader: env.NETGSM_HEADER, dil: 'TR' });
    const r = await fetch('https://api.netgsm.com.tr/sms/send/get/?' + q.toString());
    const t = await r.text();
    if (!r.ok || !/^0[0-2]/.test(t.trim())) throw new Error('NetGSM yanıtı: ' + t.slice(0, 40));
  } else if (prov === 'http') {
    const r = await fetch(env.SMS_HTTP_URL, {
      method: 'POST', headers: { 'content-type': 'application/json', ...(env.SMS_HTTP_TOKEN ? { Authorization: 'Bearer ' + env.SMS_HTTP_TOKEN } : {}) },
      body: JSON.stringify({ to: '+' + to, text }),
    });
    if (!r.ok) throw new Error('SMS HTTP ' + r.status);
  } else throw new Error('SMS sağlayıcısı yapılandırılmamış');
}

const SITE = () => env.SITE_NAME || 'yapacayik';
const PURPOSE_TEXT = {
  verify: 'hesabını doğrulamak',
  login: 'giriş yapmak',
  twofa: 'giriş doğrulaması',
  reset: 'şifreni sıfırlamak',
};

// Kodu gönder. Dönüş: { channel, devCode? }  (hata fırlatabilir)
async function sendCode({ user, purpose, code, minutes }) {
  const m = mode();
  const why = PURPOSE_TEXT[purpose] || 'işlemini onaylamak';
  const text = `${SITE()} doğrulama kodun: ${code}\n${why} için kullan. ${minutes} dakika geçerli. Kodu kimseyle paylaşma; ${SITE()} çalışanları bile istemez.`;
  if (m === 'email') {
    const html = `<div style="font-family:Arial,sans-serif;max-width:480px;margin:auto;padding:24px;border:1px solid #e2e9ee;border-radius:14px">
      <h2 style="margin:0 0 8px;color:#07596b">${SITE()}</h2>
      <p style="color:#444">Merhaba ${escapeHtml(String(user.name || '').split(' ')[0])}, ${why} için doğrulama kodun:</p>
      <p style="font-size:34px;letter-spacing:8px;font-weight:700;margin:18px 0;color:#0e1d26">${code}</p>
      <p style="color:#666;font-size:13px">Kod ${minutes} dakika geçerli. Bu işlemi sen yapmadıysan bu e-postayı yok say ve şifreni değiştir. Kodu kimseyle paylaşma.</p></div>`;
    await sendEmail(user.email, `${SITE()} doğrulama kodun: ${code}`, text, html);
    return { channel: 'email', target: maskEmail(user.email) };
  }
  if (m === 'sms') {
    await sendSms(user.phone, text);
    return { channel: 'sms', target: maskPhone(user.phone) };
  }
  if (m === 'dev') {
    console.log(`[OTP-DEV] ${user.email} (${purpose}): ${code}`);
    return { channel: 'dev', target: maskEmail(user.email), devCode: code };
  }
  throw new Error('Doğrulama kodu gönderilemiyor (kanal yapılandırılmamış)');
}

function escapeHtml(s) { return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function maskEmail(e) { const [a, d] = String(e).split('@'); return (a.length <= 2 ? a[0] + '*' : a.slice(0, 2) + '***') + '@' + d; }
function maskPhone(p) { const d = String(p || '').replace(/\D/g, ''); return d.length > 5 ? d.slice(0, 4) + ' *** ** ' + d.slice(-2) : '***'; }

module.exports = { mode, enabled, sendCode, sendEmail, sendSms, maskEmail, maskPhone, smtpConfigured, smsProvider, intlPhone };
