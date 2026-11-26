// Usta paneli: portföy (yapılan işlerin fotoğrafları) ve profil resmi
const express = require('express');
const { db } = require('../db');
const { requireRole } = require('../middleware');
const { makeUpload, isRealImage, removeFile } = require('../uploads');
const router = express.Router();
router.use(requireRole('provider'));

const MAX_PORTFOLIO = 40;
const upload = makeUpload(10);
const uploadOne = makeUpload(1);

router.get('/portfoy', (req, res) => {
  const photos = db.prepare('SELECT * FROM portfolio WHERE provider_id=? ORDER BY id DESC').all(req.user.id);
  res.render('provider/portfolio', { title: 'Portföyüm', photos, max: MAX_PORTFOLIO });
});

router.post('/portfoy', upload.array('photos', 10), (req, res) => {
  const caption = String(req.body.caption || '').trim().slice(0, 120) || null;
  let count = db.prepare('SELECT COUNT(*) c FROM portfolio WHERE provider_id=?').get(req.user.id).c;
  let added = 0;
  for (const f of req.files || []) {
    if (count >= MAX_PORTFOLIO || !isRealImage(f.path)) { removeFile(f.filename); continue; }
    db.prepare('INSERT INTO portfolio(provider_id,filename,caption) VALUES(?,?,?)').run(req.user.id, f.filename, caption);
    count++; added++;
  }
  if (added) req.flash('success', `${added} fotoğraf portföyüne eklendi.`);
  else req.flash('error', 'Fotoğraf eklenemedi. JPG, PNG veya WEBP (en fazla 6 MB) seçin.');
  res.redirect('/pro/portfoy');
});

router.post('/portfoy/:id/baslik', (req, res) => {
  db.prepare('UPDATE portfolio SET caption=? WHERE id=? AND provider_id=?')
    .run(String(req.body.caption || '').trim().slice(0, 120) || null, Number(req.params.id), req.user.id);
  req.flash('success', 'Açıklama kaydedildi.');
  res.redirect('/pro/portfoy');
});

router.post('/portfoy/:id/sil', (req, res) => {
  const ph = db.prepare('SELECT * FROM portfolio WHERE id=? AND provider_id=?').get(Number(req.params.id), req.user.id);
  if (ph) { db.prepare('DELETE FROM portfolio WHERE id=?').run(ph.id); removeFile(ph.filename); }
  req.flash('success', 'Fotoğraf silindi.');
  res.redirect('/pro/portfoy');
});

router.post('/profil-resmi', uploadOne.single('avatar'), (req, res) => {
  const f = req.file;
  if (!f || !isRealImage(f.path)) { if (f) removeFile(f.filename); req.flash('error', 'Geçerli bir fotoğraf seçin (JPG, PNG, WEBP).'); return res.redirect(req.query.donus === 'profil' ? '/pro/profil' : '/pro/portfoy'); }
  const old = db.prepare('SELECT avatar FROM providers WHERE user_id=?').get(req.user.id).avatar;
  db.prepare('UPDATE providers SET avatar=? WHERE user_id=?').run(f.filename, req.user.id);
  removeFile(old);
  req.flash('success', 'Profil resmin güncellendi.');
  res.redirect(req.query.donus === 'profil' ? '/pro/profil' : '/pro/portfoy');
});

module.exports = router;
