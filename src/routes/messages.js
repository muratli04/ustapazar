const express = require('express');
const { db } = require('../db');
const { requireLogin } = require('../middleware');
const filter = require('../filter');
const router = express.Router();

// Teklif bazlı mesajlaşma: sadece talep sahibi müşteri ve teklifi veren usta yazabilir
router.post('/teklif/:id/mesaj', requireLogin, (req, res) => {
  const q = db.prepare('SELECT q.*, r.customer_id FROM quotes q JOIN requests r ON r.id=q.request_id WHERE q.id=?').get(Number(req.params.id));
  if (!q || (q.customer_id !== req.user.id && q.provider_id !== req.user.id)) {
    return res.status(403).render('error', { title: 'Yetkisiz', message: 'Bu konuşmaya erişiminiz yok.' });
  }
  const body = String(req.body.body || '').trim().slice(0, 2000);
  const back = req.user.id === q.customer_id ? `/talep/${q.request_id}#teklif-${q.id}` : `/pro/teklif/${q.id}#mesajlar`;
  // Teklif kabul edilene kadar iletişim bilgisi paylaşımı engellenir
  if (body && filter.guard(req, res, body, q.status === 'accepted' ? 'quote_accepted' : 'quote', back)) return;
  if (body) db.prepare('INSERT INTO messages(quote_id,sender_id,body) VALUES(?,?,?)').run(q.id, req.user.id, body);
  if (req.user.id === q.customer_id) return res.redirect(`/talep/${q.request_id}#teklif-${q.id}`);
  res.redirect(`/pro/teklif/${q.id}#mesajlar`);
});

module.exports = router;
