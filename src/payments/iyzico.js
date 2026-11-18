// iyzico Checkout Form entegrasyonu
// .env: IYZICO_API_KEY, IYZICO_SECRET_KEY, IYZICO_BASE_URL (sandbox: https://sandbox-api.iyzipay.com, canlı: https://api.iyzipay.com)
const Iyzipay = require('iyzipay');
const { db } = require('../db');

function client() {
  return new Iyzipay({
    apiKey: process.env.IYZICO_API_KEY,
    secretKey: process.env.IYZICO_SECRET_KEY,
    uri: process.env.IYZICO_BASE_URL || 'https://sandbox-api.iyzipay.com',
  });
}

const call = (fn, req) => new Promise((resolve, reject) => fn(req, (err, res) => (err ? reject(err) : resolve(res))));
const money = (n) => Number(n).toFixed(2);

module.exports = {
  label: 'iyzico',
  isConfigured: () => !!(process.env.IYZICO_API_KEY && process.env.IYZICO_SECRET_KEY),

  async start(order, { user, provider, cityName, ip, baseUrl }) {
    const [name, ...rest] = user.name.split(' ');
    const surname = rest.join(' ') || name;
    const phone = '+90' + String(user.phone || '').replace(/\D/g, '').replace(/^0/, '');
    const address = `${provider.business_name}, ${cityName || 'Türkiye'}`;
    const c = client();
    const res = await call(c.checkoutFormInitialize.create.bind(c.checkoutFormInitialize), {
      locale: Iyzipay.LOCALE.TR,
      conversationId: order.code,
      price: money(order.amount),
      paidPrice: money(order.amount),
      currency: Iyzipay.CURRENCY.TRY,
      basketId: order.code,
      paymentGroup: Iyzipay.PAYMENT_GROUP.PRODUCT,
      callbackUrl: `${baseUrl}/odeme/iyzico/callback`,
      enabledInstallments: [1, 2, 3, 6],
      buyer: {
        id: String(user.id), name, surname, gsmNumber: phone, email: user.email,
        // TC kimlik no toplamıyoruz; iyzico bu alanı zorunlu tutar, dijital ürünlerde 11111111111 kabul edilir
        identityNumber: '11111111111',
        registrationAddress: address, ip: ip || '85.34.78.112', city: cityName || 'Istanbul', country: 'Turkey',
      },
      billingAddress: { contactName: user.name, city: cityName || 'Istanbul', country: 'Turkey', address },
      basketItems: [{
        id: String(order.package_id || 'topup'), name: order.package_name, category1: order.package_type === 'topup' ? 'Bakiye' : 'Reklam', itemType: Iyzipay.BASKET_ITEM_TYPE.VIRTUAL, price: money(order.amount),
      }],
    });
    if (res.status !== 'success') throw new Error(res.errorMessage || 'iyzico hata döndürdü');
    db.prepare('UPDATE orders SET gateway_token=? WHERE id=?').run(res.token, order.id);
    return { redirect: res.paymentPageUrl };
  },

  // Callback'ten gelen token ile sonucu iyzico'dan doğrula
  async verify(token) {
    const c = client();
    const res = await call(c.checkoutForm.retrieve.bind(c.checkoutForm), { locale: Iyzipay.LOCALE.TR, token });
    return {
      ok: res.status === 'success' && res.paymentStatus === 'SUCCESS',
      orderCode: res.basketId || res.conversationId,
      paidPrice: Number(res.paidPrice),
      ref: res.paymentId,
      error: res.errorMessage,
    };
  },
};
