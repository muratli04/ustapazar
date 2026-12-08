// Yönetici: yayın hazırlığı listesi, deneme e-postası ve rehber (blog) yazıları. /admin altında bağlanır.
const express = require('express');
const { db } = require('../db');
const { requireRole } = require('../middleware');
const sec = require('../security');
const delivery = require('../delivery');
const readiness = require('../readiness');
const guide = require('../guide');
const { slugify } = require('../util');
const router = express.Router();

const admin = requireRole('admin');

router.get('/yayin', admin, (req, res) => {
  res.render('admin/launch', { title: 'Yayın hazırlığı', rows: readiness.check(), smtp: delivery.smtpConfigured() });
});

router.post('/yayin/eposta-test', admin, async (req, res, next) => {
  try {
    if (!delivery.smtpConfigured()) req.flash('error', 'SMTP ayarlı değil (.env dosyası). Ayarladıktan sonra uygulamayı yeniden başlatın.');
    else if (!sec.hit('smtp-test:' + req.user.id, { windowMs: 60 * 60 * 1000, max: 5 }).ok) req.flash('error', 'Saatte en fazla 5 deneme yapılabilir.');
    else {
      try {
        await delivery.sendEmail(req.user.email, 'yapacayik: deneme e-postası', 'Bu bir deneme e-postasıdır. Bunu aldıysanız e-posta gönderimi çalışıyor.');
        req.flash('success', `Deneme e-postası ${req.user.email} adresine gönderildi. Spam klasörünü de kontrol edin.`);
      } catch (e) { req.flash('error', 'Gönderilemedi: ' + String(e.message).slice(0, 200)); }
    }
    res.redirect('/admin/yayin');
  } catch (e) { next(e); }
});

// ---- Rehber yazıları ----
const getRow = (id) => db.prepare('SELECT * FROM blog_posts WHERE id=?').get(Number(id));

router.get('/rehber', admin, (req, res) => {
  res.render('admin/guides', { title: 'Rehber yazıları', rows: db.prepare('SELECT id, slug, title, is_published, published_at FROM blog_posts ORDER BY published_at DESC, id DESC').all() });
});
const form = (res, v, error, status) => res.status(status || 200).render('admin/guide-form', { title: v.id ? 'Yazıyı düzenle' : 'Yeni yazı', v, error: error || '' });

router.get('/rehber/yeni', admin, (req, res) => form(res, { id: null, title: '', slug: '', excerpt: '', body: '', cover: '', is_published: 1 }));
router.get('/rehber/:id', admin, (req, res) => {
  const row = getRow(req.params.id);
  if (!row) return res.redirect('/admin/rehber');
  form(res, row);
});

function save(req, res, existing) {
  const b = req.body || {};
  const v = {
    id: existing ? existing.id : null,
    title: String(b.title || '').trim().slice(0, 150),
    slug: String(b.slug || '').trim().slice(0, 80),
    excerpt: String(b.excerpt || '').trim().slice(0, 300),
    body: String(b.body || '').replace(/\r\n?/g, '\n').trim().slice(0, 30000),
    cover: String(b.cover || '').trim().slice(0, 500),
    is_published: b.is_published ? 1 : 0,
  };
  v.slug = slugify(v.slug || v.title).slice(0, 80).replace(/-+$/, '');
  if (v.title.length < 5) return form(res, v, 'Başlık en az 5 karakter olmalı.', 400);
  if (!guide.SLUG_RE.test(v.slug)) return form(res, v, 'Adres (kısa ad) yalnızca küçük harf, rakam ve tire içerebilir.', 400);
  if (v.body.length < 50) return form(res, v, 'Yazı en az 50 karakter olmalı.', 400);
  if (v.cover && !/^https:\/\/[^\s"'()<>]+$/.test(v.cover)) return form(res, v, 'Kapak görseli https:// ile başlayan bir adres olmalı (ya da boş bırakın).', 400);
  if (db.prepare('SELECT 1 FROM blog_posts WHERE slug=? AND id!=?').get(v.slug, v.id || 0)) return form(res, v, 'Bu adres başka bir yazıda kullanılıyor.', 400);
  const args = [v.slug, v.title, v.excerpt || null, v.body, v.cover || null, guide.readMinutes(v.body), v.is_published];
  if (existing) db.prepare('UPDATE blog_posts SET slug=?, title=?, excerpt=?, body=?, cover=?, read_min=?, is_published=? WHERE id=?').run(...args, existing.id);
  else db.prepare('INSERT INTO blog_posts(slug,title,excerpt,body,cover,read_min,is_published) VALUES(?,?,?,?,?,?,?)').run(...args);
  sec.audit(req, 'admin_rehber', v.slug);
  req.flash('success', v.is_published ? 'Yazı yayında.' : 'Yazı taslak olarak kaydedildi.');
  res.redirect('/admin/rehber');
}
router.post('/rehber/yeni', admin, (req, res) => save(req, res, null));
router.post('/rehber/:id', admin, (req, res) => {
  const row = getRow(req.params.id);
  if (!row) return res.redirect('/admin/rehber');
  save(req, res, row);
});
router.post('/rehber/:id/sil', admin, (req, res) => {
  const row = getRow(req.params.id);
  if (row) { db.prepare('DELETE FROM blog_posts WHERE id=?').run(row.id); sec.audit(req, 'admin_rehber_sil', row.slug); req.flash('success', 'Yazı silindi.'); }
  res.redirect('/admin/rehber');
});

module.exports = router;
