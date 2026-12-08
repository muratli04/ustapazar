// İş kuralları: teklif ücreti, iade, eşleşme
const { db, getSetting } = require('./db');

function settingsNum(key, def) { return Number(getSetting(key, def)); }

// Yeni ustalar ilk N teklifi ücretsiz verir (Admin › Ayarlar › free_quotes)
function freeQuotesLeft(p) {
  if (!p) return 0;
  return Math.max(0, settingsNum('free_quotes', 2) - (p.free_quotes_used || 0));
}

// Müşterinin görmediği teklifler belirli süre sonra otomatik iade edilir.
// (Armut'ta en çok şikayet edilen nokta: müşteriye ulaşamayan teklifin ücretinin yanması.)
function refundQuote(quoteId, note) {
  return db.transaction(() => {
    const q = db.prepare('SELECT * FROM quotes WHERE id=?').get(quoteId);
    if (!q || q.status === 'refunded' || q.status === 'accepted') return false;
    if (q.is_free) {
      // Ücretsiz teklif boşa gittiyse hak geri verilir
      db.prepare("UPDATE quotes SET status='refunded' WHERE id=?").run(q.id);
      db.prepare('UPDATE providers SET free_quotes_used=MAX(0, free_quotes_used-1) WHERE user_id=?').run(q.provider_id);
      db.prepare("INSERT INTO transactions(provider_id,amount,type,quote_id,note) VALUES(?,0,'refund',?,?)")
        .run(q.provider_id, q.id, 'Ücretsiz teklif hakkı geri verildi - ' + note);
      return true;
    }
    if (q.fee_paid <= 0) return false;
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
    WHERE q.status='sent' AND q.viewed_at IS NULL AND (q.fee_paid>0 OR q.is_free=1)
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
    WHERE r.status='open' AND u.email_verified=1
      AND EXISTS (SELECT 1 FROM providers pp WHERE pp.user_id=? AND pp.approved=1)
      AND r.category_id IN (SELECT category_id FROM provider_categories WHERE provider_id=?)
      AND r.city_id IN (SELECT city_id FROM provider_cities WHERE provider_id=?)
      AND NOT EXISTS (SELECT 1 FROM quotes q WHERE q.request_id=r.id AND q.provider_id=?)
      AND r.created_at > datetime('now','localtime','-30 days')
      AND (SELECT COUNT(*) FROM quotes q WHERE q.request_id=r.id AND q.status!='refunded') < r.max_quotes
    ORDER BY r.created_at DESC LIMIT ?`).all(providerId, providerId, providerId, providerId, limit);
}

function canSeeRequest(providerId, requestId) {
  return db.prepare(`SELECT 1 FROM requests r JOIN users u ON u.id=r.customer_id WHERE r.id=? AND u.email_verified=1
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
    const promo = !require('./payments').paymentsEnabled(); // ödemeler kapalı: tanıtım dönemi, teklif ücretsiz
    const isFree = !promo && freeQuotesLeft(p) > 0;
    const fee = (isFree || promo) ? 0 : r.quote_fee;
    if (!isFree && !promo && p.balance < fee) throw new Error(`Yetersiz bakiye. Teklif ücreti ${fee} TL, bakiyeniz ${p.balance} TL.`);

    const qid = db.prepare('INSERT INTO quotes(request_id,provider_id,price,message,fee_paid,is_free) VALUES(?,?,?,?,?,?)')
      .run(requestId, providerId, price, message, fee, isFree ? 1 : 0).lastInsertRowid;
    if (promo) {
      db.prepare("INSERT INTO transactions(provider_id,amount,type,quote_id,note) VALUES(?,0,'quote_fee',?,?)")
        .run(providerId, qid, `Talep #${requestId} - tanıtım döneminde ücretsiz teklif`);
    } else if (isFree) {
      db.prepare('UPDATE providers SET free_quotes_used=free_quotes_used+1 WHERE user_id=?').run(providerId);
      db.prepare("INSERT INTO transactions(provider_id,amount,type,quote_id,note) VALUES(?,0,'quote_fee',?,?)")
        .run(providerId, qid, `Talep #${requestId} - ücretsiz teklif hakkı kullanıldı`);
    } else {
      db.prepare('UPDATE providers SET balance=balance-? WHERE user_id=?').run(fee, providerId);
      db.prepare("INSERT INTO transactions(provider_id,amount,type,quote_id,note) VALUES(?,?,'quote_fee',?,?)")
        .run(providerId, -fee, qid, `Talep #${requestId} teklif ücreti`);
    }
    return qid;
  })();
}

// Yorum hakkı: yalnızca hizmet alan (müşteri) hesap, ustayla gerçek bir iş ilişkisi kurmuşsa:
// ustanın teklifini kabul etmiş, teklif almış (iletişim açılmış) ya da ustadan mesaj cevabı almış.
function canReviewProvider(customerId, providerId) {
  return !!db.prepare(`SELECT 1 WHERE
    EXISTS (SELECT 1 FROM quotes q JOIN requests r ON r.id=q.request_id WHERE r.customer_id=? AND q.provider_id=? AND q.status IN ('sent','accepted'))
    OR EXISTS (SELECT 1 FROM threads t JOIN thread_messages m ON m.thread_id=t.id WHERE t.customer_id=? AND t.provider_id=? AND m.sender_id=t.provider_id)`)
    .get(customerId, providerId, customerId, providerId);
}

// Müşterinin telefonu ustaya yalnızca ödeme sonrası açılır: teklif verilmişse (teklif ücreti) ya da kilit açıldıysa
function customerContactUnlocked(providerId, customerId) {
  return !!db.prepare(`SELECT 1 WHERE
    EXISTS (SELECT 1 FROM quotes q JOIN requests r ON r.id=q.request_id WHERE r.customer_id=? AND q.provider_id=? AND q.status!='refunded')
    OR EXISTS (SELECT 1 FROM contact_unlocks WHERE provider_id=? AND customer_id=?)`)
    .get(customerId, providerId, providerId, customerId);
}

// Negatif / sayı olmayan / kesirli ayar bakiyeyi şişirmesin ya da bozmasın
function contactUnlockFee() { const n = settingsNum('contact_unlock_fee', 30); return Number.isFinite(n) ? Math.max(0, Math.round(n)) : 30; }

function unlockCustomerContact(providerId, customerId) {
  return db.transaction(() => {
    if (customerContactUnlocked(providerId, customerId)) return 0;
    const p = db.prepare('SELECT balance, approved FROM providers WHERE user_id=?').get(providerId);
    if (!p || !p.approved) throw new Error('Profiliniz henüz onaylanmadı.');
    const fee = require('./payments').paymentsEnabled() ? contactUnlockFee() : 0;
    if (p.balance < fee) throw new Error(`Yetersiz bakiye. İletişim açma ücreti ${fee} TL, bakiyeniz ${p.balance} TL.`);
    db.prepare('UPDATE providers SET balance=balance-? WHERE user_id=?').run(fee, providerId);
    db.prepare('INSERT INTO contact_unlocks(provider_id,customer_id,fee) VALUES(?,?,?)').run(providerId, customerId, fee);
    db.prepare("INSERT INTO transactions(provider_id,amount,type,note) VALUES(?,?,'quote_fee',?)").run(providerId, -fee, 'Müşteri iletişimi açıldı (doğrudan mesaj)');
    return fee;
  })();
}

module.exports = { canReviewProvider, customerContactUnlocked, contactUnlockFee, unlockCustomerContact, freeQuotesLeft, refundQuote, sweepRefunds, matchingRequests, canSeeRequest, sendQuote, settingsNum };
