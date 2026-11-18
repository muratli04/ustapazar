// İş kuralları: teklif ücreti, iade, eşleşme
const { db, getSetting } = require('./db');

function settingsNum(key, def) { return Number(getSetting(key, def)); }

// Müşterinin görmediği teklifler belirli süre sonra otomatik iade edilir.
// (Armut'ta en çok şikayet edilen nokta: müşteriye ulaşamayan teklifin ücretinin yanması.)
function refundQuote(quoteId, note) {
  return db.transaction(() => {
    const q = db.prepare('SELECT * FROM quotes WHERE id=?').get(quoteId);
    if (!q || q.status === 'refunded' || q.status === 'accepted' || q.fee_paid <= 0) return false;
    db.prepare("UPDATE quotes SET status='refunded' WHERE id=?").run(q.id);
    db.prepare('UPDATE providers SET balance=balance+? WHERE user_id=?').run(q.fee_paid, q.provider_id);
    db.prepare("INSERT INTO transactions(provider_id,amount,type,quote_id,note) VALUES(?,?,'refund',?,?)")
      .run(q.provider_id, q.fee_paid, q.id, note);
    return true;
  })();
}

function sweepRefunds() {
  const hours = settingsNum('refund_unviewed_hours', 72);
  if (hours <= 0) return 0;
  const rows = db.prepare(`SELECT q.id FROM quotes q JOIN requests r ON r.id=q.request_id
    WHERE q.status='sent' AND q.viewed_at IS NULL AND q.fee_paid>0
      AND (r.status='cancelled' OR datetime(q.created_at, '+' || ? || ' hours') < datetime('now','localtime'))`).all(hours);
  let n = 0;
  for (const r of rows) if (refundQuote(r.id, `Müşteri ${hours} saat içinde teklifi görüntülemedi - otomatik iade`)) n++;
  return n;
}

// Hizmet verenin görebileceği açık talepler
function matchingRequests(providerId, limit = 50) {
  return db.prepare(`
    SELECT r.*, c.name cat_name, c.quote_fee, ci.name city_name, d.name district_name, u.name customer_name,
      (SELECT COUNT(*) FROM quotes q WHERE q.request_id=r.id AND q.status!='refunded') quote_count
    FROM requests r
    JOIN categories c ON c.id=r.category_id
    JOIN cities ci ON ci.id=r.city_id
    LEFT JOIN districts d ON d.id=r.district_id
    JOIN users u ON u.id=r.customer_id
    WHERE r.status='open'
      AND r.category_id IN (SELECT category_id FROM provider_categories WHERE provider_id=?)
      AND r.city_id IN (SELECT city_id FROM provider_cities WHERE provider_id=?)
      AND NOT EXISTS (SELECT 1 FROM quotes q WHERE q.request_id=r.id AND q.provider_id=?)
      AND r.created_at > datetime('now','localtime','-30 days')
      AND (SELECT COUNT(*) FROM quotes q WHERE q.request_id=r.id AND q.status!='refunded') < r.max_quotes
    ORDER BY r.created_at DESC LIMIT ?`).all(providerId, providerId, providerId, limit);
}

function canSeeRequest(providerId, requestId) {
  return db.prepare(`SELECT 1 FROM requests r WHERE r.id=?
    AND r.category_id IN (SELECT category_id FROM provider_categories WHERE provider_id=?)
    AND r.city_id IN (SELECT city_id FROM provider_cities WHERE provider_id=?)`).get(requestId, providerId, providerId);
}

// Teklif gönder: bakiye kontrolü + ücret düşümü tek transaction içinde
function sendQuote(providerId, requestId, price, message) {
  return db.transaction(() => {
    const p = db.prepare('SELECT * FROM providers WHERE user_id=?').get(providerId);
    if (!p.approved) throw new Error('Profiliniz henüz onaylanmadı.');
    const r = db.prepare(`SELECT r.*, c.quote_fee FROM requests r JOIN categories c ON c.id=r.category_id WHERE r.id=?`).get(requestId);
    if (!r || r.status !== 'open') throw new Error('Bu talep artık teklif almıyor.');
    if (!canSeeRequest(providerId, requestId)) throw new Error('Bu talep hizmet alanınızda değil.');
    const cnt = db.prepare("SELECT COUNT(*) c FROM quotes WHERE request_id=? AND status!='refunded'").get(requestId).c;
    if (cnt >= r.max_quotes) throw new Error('Bu talep için teklif kontenjanı doldu.');
    if (db.prepare('SELECT 1 FROM quotes WHERE request_id=? AND provider_id=?').get(requestId, providerId)) throw new Error('Bu talebe zaten teklif verdiniz.');
    if (p.balance < r.quote_fee) throw new Error(`Yetersiz bakiye. Teklif ücreti ${r.quote_fee} TL, bakiyeniz ${p.balance} TL.`);

    const qid = db.prepare('INSERT INTO quotes(request_id,provider_id,price,message,fee_paid) VALUES(?,?,?,?,?)')
      .run(requestId, providerId, price, message, r.quote_fee).lastInsertRowid;
    db.prepare('UPDATE providers SET balance=balance-? WHERE user_id=?').run(r.quote_fee, providerId);
    db.prepare("INSERT INTO transactions(provider_id,amount,type,quote_id,note) VALUES(?,?,'quote_fee',?,?)")
      .run(providerId, -r.quote_fee, qid, `Talep #${requestId} teklif ücreti`);
    return qid;
  })();
}

module.exports = { refundQuote, sweepRefunds, matchingRequests, canSeeRequest, sendQuote, settingsNum };
