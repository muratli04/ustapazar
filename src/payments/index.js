// Ödeme altyapısı: pos (banka sanal POS) | havale | iyzico | paytr | demo
// Aktif sağlayıcı admin panelinden (Ayarlar > Ödeme sağlayıcı) seçilir. API anahtarları .env dosyasından okunur.
const crypto = require('crypto');
const { db, getSetting, NOW } = require('../db');

const gateways = {
  demo: require('./demo'),
  iyzico: require('./iyzico'),
  paytr: require('./paytr'),
  havale: require('./havale'),
  pos: require('./pos'),
};

function activeGatewayName() {
  const def = process.env.NODE_ENV === 'production' ? (gateways.pos.isConfigured() ? 'pos' : 'havale') : 'demo';
  const g = getSetting('payment_gateway', def);
  return gateways[g] ? g : def;
}

function gatewayStatus() {
  return Object.fromEntries(Object.entries(gateways).map(([k, g]) => [k, { label: g.label, configured: g.isConfigured() }]));
}

function newOrderCode() {
  // PayTR merchant_oid yalnızca harf ve rakam kabul eder
  return 'UP' + Date.now().toString(36).toUpperCase() + crypto.randomBytes(3).toString('hex').toUpperCase();
}

function createOrder(providerId, listingId, pkg) {
  const code = newOrderCode();
  const gateway = activeGatewayName();
  const id = db.prepare(`INSERT INTO orders(code,provider_id,listing_id,package_id,package_name,package_type,days,amount,gateway,includes)
    VALUES(?,?,?,?,?,?,?,?,?,?)`).run(code, providerId, listingId, pkg.id, pkg.name, pkg.type, pkg.days, pkg.price, gateway, pkg.includes || null).lastInsertRowid;
  return db.prepare('SELECT * FROM orders WHERE id=?').get(id);
}

// Ödemeyi başlat: { redirect } ya da { error } döner
async function startPayment(order, ctx) {
  const g = gateways[order.gateway];
  if (!g.isConfigured()) return { error: `${g.label} ayarları yapılmamış. Yönetici .env dosyasına API anahtarlarını girmeli.` };
  try {
    return await g.start(order, ctx);
  } catch (e) {
    console.error('[odeme]', order.gateway, e);
    markFailed(order.id, e.message);
    return { error: 'Ödeme başlatılamadı: ' + e.message };
  }
}

// Paketi ilana uygula (idempotent: aynı sipariş iki kez işlenmez)
function fulfillOrder(orderId, gatewayRef) {
  return db.transaction(() => {
    const o = db.prepare('SELECT * FROM orders WHERE id=?').get(orderId);
    if (!o) return false;
    if (o.status === 'paid') return true;
    db.prepare(`UPDATE orders SET status='paid', gateway_ref=?, paid_at=${NOW}, error=NULL WHERE id=?`).run(gatewayRef || null, o.id);
    if (o.package_type === 'topup') {
      // Teklif bakiyesi yükleme
      // days alanı topup siparişlerinde bonus TL'yi taşır
      const credit = o.amount + (o.days || 0);
      db.prepare('UPDATE providers SET balance=balance+? WHERE user_id=?').run(credit, o.provider_id);
      db.prepare("INSERT INTO transactions(provider_id,amount,type,note) VALUES(?,?,'topup',?)").run(o.provider_id, credit,
        `Kartla ödeme ${o.code}${o.days ? ` (+${o.days} TL bonus)` : ''}`);
    } else if (o.package_type === 'bundle') {
      let inc = {};
      try { inc = JSON.parse(o.includes || '{}'); } catch (e) { inc = {}; }
      // Önce yayın, sonra diğerleri (öne çıkarma/vitrin yayında olan ilana uygulanır)
      for (const t of ['listing', 'featured', 'showcase', 'bump']) if (inc[t]) applyPackage(o.listing_id, t, inc[t]);
    } else {
      applyPackage(o.listing_id, o.package_type, o.days);
    }
    return true;
  })();
}

function applyPackage(listingId, type, days) {
  const l = db.prepare('SELECT * FROM listings WHERE id=?').get(listingId);
  if (!l) return;
  const ext = (col) => db.prepare(`UPDATE listings SET ${col} = datetime(
      CASE WHEN ${col} IS NOT NULL AND ${col} > ${NOW} THEN ${col} ELSE ${NOW} END, '+' || ? || ' days') WHERE id=?`).run(days, l.id);
  if (type === 'listing') {
    ext('expires_at');
    if (l.status !== 'active') {
      const moderation = getSetting('listing_moderation', '1') === '1';
      db.prepare('UPDATE listings SET status=?, reject_reason=NULL WHERE id=?').run(moderation ? 'pending' : 'active', l.id);
    }
    db.prepare(`UPDATE listings SET bumped_at=${NOW} WHERE id=?`).run(l.id);
  } else if (type === 'featured') ext('featured_until');
  else if (type === 'showcase') ext('showcase_until');
  else if (type === 'bump') db.prepare(`UPDATE listings SET bumped_at=${NOW} WHERE id=?`).run(l.id);
}

// Bakiye yükleme siparişi (ilan yok)
function createTopupOrder(providerId, amount, bonus = 0) {
  return createOrder(providerId, null, { id: null, name: `Teklif bakiyesi ${amount} TL${bonus ? ` (+${bonus} TL bonus)` : ''}`, type: 'topup', days: bonus, price: amount });
}

function markFailed(orderId, error) {
  db.prepare("UPDATE orders SET status='failed', error=? WHERE id=? AND status='pending'").run(String(error || '').slice(0, 500), orderId);
}

module.exports = { gateways, activeGatewayName, gatewayStatus, createOrder, createTopupOrder, startPayment, fulfillOrder, applyPackage, markFailed };
