// Demo ödeme: gerçek para çekilmez. Geliştirme ve test için sahte kart sayfası.
module.exports = {
  label: 'Demo (test)',
  // Canlıda sahte kartla paket alınmasın: yalnızca geliştirme/test (ya da bilinçli ALLOW_DEMO_PAYMENTS=1)
  isConfigured: () => process.env.NODE_ENV !== 'production' || process.env.ALLOW_DEMO_PAYMENTS === '1',
  async start(order) {
    return { redirect: `/odeme/demo/${order.code}` };
  },
};
