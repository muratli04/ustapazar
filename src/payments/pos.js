// Banka sanal POS (3D Secure, bankanın barındırdığı ödeme sayfası) - Nestpay / Asseco "3D_PAY_HOSTING" ailesi.
// KKTC ve Türkiye bankalarının çoğu bu altyapıyı kullanır. Kart bilgisi ASLA bu sunucuya uğramaz: müşteri bankanın sayfasına
// yönlendirilir, bankanın imzalı (SHA-512) sonucu bu sunucuya döner ve imza doğrulanmadan hiçbir sipariş onaylanmaz.
//
// .env:
//   POS_URL         Bankanın 3D hosting adresi (test/canlı; bankanın size verdiği "gate" adresi)
//   POS_CLIENT_ID   Üye işyeri numarası (clientid)
//   POS_STORE_KEY   3D store key (gizli; asla paylaşmayın)
//   POS_CURRENCY    ISO 4217 sayısal kod: TL 949 (varsayılan), EUR 978, USD 840, GBP 826
//   POS_STORE_TYPE  3d_pay_hosting (varsayılan) | 3d_pay | 3d
// Bankanıza verilecek adresler:  Başarılı: https://SİTENİZ/odeme/pos/sonuc   Hatalı: https://SİTENİZ/odeme/pos/sonuc
// NOT: Alan adları bankadan bankaya küçük farklar gösterebilir; canlıya almadan önce bankanın test kartlarıyla deneyin.
const crypto = require('crypto');
const { db } = require('../db');

const env = () => ({
  url: process.env.POS_URL,
  clientId: process.env.POS_CLIENT_ID,
  storeKey: process.env.POS_STORE_KEY,
  currency: process.env.POS_CURRENCY || '949',
  storeType: process.env.POS_STORE_TYPE || '3d_pay_hosting',
});

// Nestpay hash v3: parametreler (hash/encoding hariç) büyük-küçük harfsiz alfabetik sıralanır,
// değerler "|" ile birleştirilir ("\" ve "|" kaçışlanır), sonuna store key eklenir, SHA-512 -> base64.
function computeHash(params, storeKey) {
  const keys = Object.keys(params).filter((k) => !['hash', 'encoding'].includes(k.toLowerCase()))
    .sort((a, b) => { const x = a.toLowerCase(), y = b.toLowerCase(); return x < y ? -1 : x > y ? 1 : 0; }); // ordinal: dil/ICU ayarından bağımsız
  const esc = (v) => String(v == null ? '' : v).replace(/\\/g, '\\\\').replace(/\|/g, '\\|');
  const plain = keys.map((k) => esc(params[k])).join('|') + '|' + esc(storeKey);
  return crypto.createHash('sha512').update(plain, 'utf8').digest('base64');
}

const safeEq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

module.exports = {
  label: 'Kredi / banka kartı (sanal POS)',
  isConfigured: () => { const e = env(); return !!(e.url && e.clientId && e.storeKey && /^https:\/\//i.test(e.url)); },
  computeHash,

  // Bankaya gönderilecek imzalı form alanlarını hazırlar; sayfa otomatik POST eder.
  async start(order, { user, baseUrl }) {
    const e = env();
    const rnd = crypto.randomBytes(8).toString('hex');
    const back = `${baseUrl}/odeme/pos/sonuc`;
    const params = {
      clientid: e.clientId, storetype: e.storeType, trantype: 'Auth', amount: Number(order.amount).toFixed(2), currency: e.currency,
      oid: order.code, okUrl: back, failUrl: back, callbackUrl: back, lang: 'tr', rnd, hashAlgorithm: 'ver3',
      email: user.email, BillToName: user.name,
    };
    params.hash = computeHash(params, e.storeKey);
    db.prepare('UPDATE orders SET gateway_token=? WHERE id=?').run(rnd, order.id);
    return { redirect: `/odeme/pos/${order.code}`, form: { action: e.url, fields: params } };
  },

  // Bankadan dönen sonucu doğrular. { ok, orderCode, amount, ref, error }
  verifyResult(b) {
    const e = env();
    if (!module.exports.isConfigured()) return { ok: false, signed: false, error: 'POS yapılandırılmamış' };
    const got = String(b.HASH || b.hash || '');
    const params = {};
    for (const k of Object.keys(b)) if (!['hash', 'encoding'].includes(k.toLowerCase())) params[k] = b[k];
    // Bankanın bildirdiği HASHPARAMS varsa yalnızca onlarla hesapla, yoksa tüm alanlarla
    let expected;
    if (b.HASHPARAMS && b.HASHPARAMSVAL !== undefined) {
      const names = String(b.HASHPARAMS).split(':').filter(Boolean);
      const vals = names.map((n) => String(b[n] == null ? '' : b[n])).join('');
      expected = crypto.createHash('sha512').update(vals + e.storeKey, 'utf8').digest('base64');
      if (!safeEq(expected, got)) expected = computeHash(params, e.storeKey);
    } else expected = computeHash(params, e.storeKey);
    if (!got || !safeEq(expected, got)) return { ok: false, signed: false, error: 'İmza doğrulanamadı' };
    const approved = String(b.Response || '').toLowerCase() === 'approved' && String(b.ProcReturnCode || '00') === '00';
    const mdOk = !b.mdStatus || ['1', '2', '3', '4'].includes(String(b.mdStatus));
    return {
      ok: approved && mdOk, signed: true, orderCode: String(b.oid || b.OrderId || ''), amount: Number(String(b.amount || b.Amount || '0').replace(',', '.')),
      ref: String(b.TransId || b.AuthCode || b.HostRefNum || ''), error: approved && mdOk ? null : String(b.ErrMsg || b.mdErrorMsg || 'Ödeme onaylanmadı').slice(0, 200),
    };
  },
};
