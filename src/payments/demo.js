// Demo ödeme: gerçek para çekilmez. Geliştirme ve test için sahte kart sayfası.
module.exports = {
  label: 'Demo (test)',
  isConfigured: () => true,
  async start(order) {
    return { redirect: `/odeme/demo/${order.code}` };
  },
};
