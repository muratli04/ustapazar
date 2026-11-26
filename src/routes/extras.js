// Ek özellikler: /api/kurlar (döviz kuru) ve /rehber (blog). app.js'te public.js'ten ÖNCE bağlayın:
//   app.use('/', require('./routes/extras'));
const express = require('express');
const currency = require('../currency');
const guide = require('../guide');
const seo = require('../seo');
const { requireRole } = require('../middleware');
const router = express.Router();

guide.seedPosts(); // ilk açılışta bir kez

// Kur: TL başına değil, 1 birim yabancı paranın TL karşılığı. Kur yoksa { ok:false } döner (istemci seçiciyi gizler).
router.get('/api/kurlar', async (req, res) => {
  let body;
  try { body = await currency.ratesPayload(); } catch (e) { body = { ok: false, base: 'TRY', rates: null }; }
  res.set('Cache-Control', body.ok ? 'public, max-age=3600' : 'public, max-age=300');
  res.json(body);
});

const notFound = (res) => res.status(404).render('error', { title: 'Yazı bulunamadı', message: 'Aradığınız rehber yazısı mevcut değil.' });

// İşletmeler için randevu sistemi tanıtımı ve fiyatlar
router.get('/randevu-sistemi', (req, res) => {
  const B = require('../booking');
  const plans = B.plans().filter((p) => p.code !== 'free' && (p.price_month > 0 || p.price_half > 0 || p.price_year > 0));
  res.render('booking/landing', { title: 'İşletmeler için online randevu sistemi', description: 'Kuaför, klinik, servis, usta: online randevu sayfanı aç, ilk ' + B.trialMonths() + ' ay ücretsiz dene. Aylık, 6 aylık ve yıllık planlar.', plans, trialMonths: B.trialMonths() });
});

// Sistemi almak giriş ister: oturumsuz kullanıcı girişe, işletme hesabı doğrudan plan ayarlarına gider
const PLAN_PAGE = '/pro/randevu/ayarlar';
router.get('/randevu-sistemi/basla', (req, res, next) => {
  if (req.user) return next();
  req.session.returnTo = PLAN_PAGE;
  req.flash('info', 'Randevu sistemini almak için önce giriş yap. İşletme hesabın yoksa aşağıdan "Usta ol" ile ücretsiz aç.');
  res.redirect('/giris');
}, requireRole('provider'), (req, res) => res.redirect(PLAN_PAGE + '#plan'));

router.get('/rehber', (req, res) => {
  const posts = guide.listPosts().map((p) => ({ ...p, date: guide.fmtDate(p.published_at) }));
  const base = res.locals.baseUrl;
  res.render('guide/index', {
    title: 'Rehber: usta seçimi, teklif ve tadilat ipuçları',
    metaDesc: 'KKTC için usta seçimi, teklif karşılaştırma, tadilat ve bakım konularında kısa, anlaşılır rehberler.',
    posts,
    ld: [seo.breadcrumb(base, [['Ana sayfa', '/'], ['Rehber']])],
  });
});

router.get('/rehber/:slug', (req, res) => {
  const post = guide.getPost(req.params.slug);
  if (!post) return notFound(res);
  const base = res.locals.baseUrl;
  res.render('guide/post', {
    title: post.title, metaDesc: (post.excerpt || '').slice(0, 155),
    post, date: guide.fmtDate(post.published_at), body: guide.render(post.body),
    related: guide.relatedPosts(post.slug).map((p) => ({ ...p, date: guide.fmtDate(p.published_at) })),
    ld: [seo.article(base, post, res.locals.siteName), seo.breadcrumb(base, [['Ana sayfa', '/'], ['Rehber', '/rehber'], [post.title]])],
  });
});

module.exports = router;
