// PayTR iFrame API entegrasyonu
// .env: PAYTR_MERCHANT_ID, PAYTR_MERCHANT_KEY, PAYTR_MERCHANT_SALT, PAYTR_TEST_MODE (1 = test)
// PayTR panelinde "Bildirim URL" olarak  https://alanadiniz.com/odeme/paytr/bildirim  girilmelidir.
const crypto = require('crypto');
const { db } = require('../db');

const env = () => ({
  id: process.env.PAYTR_MERCHANT_ID,
  key: process.env.PAYTR_MERCHANT_KEY,
  salt: process.env.PAYTR_MERCHANT_SALT,
  test: process.env.PAYTR_TEST_MODE === '0' ? '0' : '1',
});
const hmac = (str, key) => crypto.createHmac('sha256', key).update(str).digest('base64');

module.exports = {
  label: 'PayTR',
  isConfigured: () => { const e = env(); return !!(e.id && e.key && e.salt); },

  async start(order, { user, provider, cityName, ip, baseUrl }) {
    const e = env();
    const amount = String(order.amount * 100); // kuruş
    const basket = Buffer.from(JSON.stringify([[order.package_name, (order.amount).toFixed(2), 1]])).toString('base64');
    const noInst = '0', maxInst = '0', currency = 'TL';
    const userIp = (ip || '').replace('::ffff:', '') || '127.0.0.1';
    const hashStr = e.id + userIp + order.code + user.email + amount + basket + noInst + maxInst + currency + e.test;
    const body = new URLSearchParams({
      merchant_id: e.id, user_ip: userIp, merchant_oid: order.code, email: user.email, payment_amount: amount,
      paytr_token: hmac(hashStr + e.salt, e.key), user_basket: basket, debug_on: e.test, no_installment: noInst,
      max_installment: maxInst, user_name: user.name, user_address: `${provider.business_name}, ${cityName || ''}`,
      user_phone: user.phone || '05000000000', merchant_ok_url: `${baseUrl}/odeme/sonuc/${order.code}`,
      merchant_fail_url: `${baseUrl}/odeme/sonuc/${order.code}?hata=1`, timeout_limit: '30', currency, test_mode: e.test, lang: 'tr',
    });
    const r = await fetch('https://www.paytr.com/odeme/api/get-token', { method: 'POST', body });
    const j = await r.json();
    if (j.status !== 'success') throw new Error(j.reason || 'PayTR token alınamadı');
    db.prepare('UPDATE orders SET gateway_token=? WHERE id=?').run(j.token, order.id);
    return { redirect: `/odeme/paytr/${order.code}` };
  },

  iframeUrl: (token) => `https://www.paytr.com/odeme/guvenli/${token}`,

  // Bildirim (callback) imzasını doğrula
  verifyNotification(b) {
    const e = env();
    const expected = hmac(String(b.merchant_oid) + e.salt + String(b.status) + String(b.total_amount), e.key);
    const a = Buffer.from(expected), c = Buffer.from(String(b.hash || ''));
    return a.length === c.length && crypto.timingSafeEqual(a, c);
  },
};
