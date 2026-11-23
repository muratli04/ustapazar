// Banka havalesi / EFT: kart ödemesi yapılandırılana kadar (ya da yanında) gerçek ödeme yöntemi.
// Sipariş "beklemede" açılır; müşteri havaleyi yapıp bildirir; yönetici bankada görünce Admin > Siparişler'den onaylar.
const { getSetting } = require('../db');

module.exports = {
  label: 'Banka havalesi / EFT',
  isConfigured: () => !!String(getSetting('bank_iban', '')).trim(),
  async start(order) {
    return { redirect: `/odeme/havale/${order.code}` };
  },
  info: () => ({
    bank: getSetting('bank_name', ''), holder: getSetting('bank_holder', ''), iban: getSetting('bank_iban', ''), note: getSetting('bank_note', ''),
  }),
};
