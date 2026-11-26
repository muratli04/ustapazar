// Yayın hazırlığı: garanti kapalıyken vaat görünmez, boş site mesajları, rehber yönetimi, iade, canlıda demo hesap engeli
const assert = require('assert');
const path = require('path'); const { spawnSync } = require('child_process');
const { setupEnv, Client } = require('./booking-client');
setupEnv('yayin');
const app = require('../src/app'); const { db, setSetting } = require('../src/db'); const pay = require('../src/payments');
const text = (h) => h.replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<style[\s\S]*?<\/style>/g, ' ').replace(/<[^>]+>/g, ' ');
const PAGES = ['/', '/ustalar', '/ara', '/hizmetler', '/nasil-calisir', '/hakkimizda', '/sss', '/iletisim', '/reklam-paketleri', '/kullanim-kosullari', '/hizmet-veren-sozlesmesi', '/mesafeli-satis-sozlesmesi', '/iptal-iade', '/kvkk', '/topluluk-kurallari', '/cerez-politikasi', '/rehber', '/randevu', '/randevu-sistemi', '/talep/yeni', '/boya-badana'];

(async () => {
  const srv = app.listen(0); const base = 'http://127.0.0.1:' + srv.address().port;
  try {
    const anon = new Client(base);
    // --- garanti kapalı (varsayılan): hiçbir sayfada vaat yok ---
    for (const u of PAGES) {
      const r = await anon.get(u); assert.equal(r.status, 200, u);
      const body = r.text.replace(/<script[\s\S]*?<\/script>/g, '');
      const hit = (text(r.text) + ' ' + body).match(/[\s\S]{0,70}(garanti (kapsam|limit|programı|çerçeve|başvuru|sayfası)|Garantili (iş|hizmet)<|href="\/garanti")[\s\S]{0,50}/i);
      assert.ok(!hit, 'garanti vaadi görünüyor: ' + u + ' ' + JSON.stringify(hit && hit[0]));
      const bad = r.text.match(/[\s\S]{0,80}(ustapazar\.com|Teknoloji Ltd|0850 000 00 00|Çoğu talebe|Kimlik ve iletişim kontrol|en iyi ustaları|En çok tercih)[\s\S]{0,40}/i);
      assert.ok(!bad, 'uydurma bilgi/iddia: ' + u + ' ' + JSON.stringify(bad && bad[0]));
    }
    assert.equal((await anon.get('/garanti')).status, 404);
    assert.ok(!(await anon.get('/sitemap.xml')).text.includes('/garanti<'));
    // --- garanti açılınca geri gelir ---
    setSetting('guarantee_limit', '5000');
    assert.equal((await anon.get('/garanti')).status, 200);
    for (const u of PAGES) assert.equal((await anon.get(u)).status, 200, 'garanti açık ' + u);
    assert.ok((await anon.get('/')).text.includes('Garantili iş'));
    assert.ok((await anon.get('/hizmet-veren-sozlesmesi')).text.includes('id="garanti"'));
    setSetting('guarantee_limit', '0');
    // --- boş site ---
    db.exec('UPDATE providers SET approved=0');
    const pros = await anon.get('/ustalar'); assert.ok(pros.text.includes('İlk ustalar yolda') && !pros.text.includes('0 onaylı'));
    assert.ok((await anon.get('/ustalar?q=yokboylebirsey')).text.includes('eşleşen usta bulunamadı'));
    assert.ok(!(await anon.get('/')).text.includes('<small>0 usta</small>'));
    db.exec('UPDATE providers SET approved=1');

    // --- yönetici: yayın listesi + rehber ---
    const adm = await new Client(base).login('admin', 'admin123');
    const y = await adm.get('/admin/yayin'); assert.equal(y.status, 200); assert.ok(y.text.includes('Demo hesap yok'));
    assert.equal((await adm.get('/admin')).status, 200);
    assert.equal((await adm.get('/admin/rehber')).status, 200);
    await adm.post('/admin/rehber/yeni', { title: 'Deneme rehber yazısı', body: 'Bu yeterince uzun bir deneme yazısıdır. '.repeat(3), is_published: '1' }, '/admin/rehber/yeni');
    const row = db.prepare("SELECT * FROM blog_posts WHERE slug='deneme-rehber-yazisi'").get(); assert.ok(row, 'yazı eklenmedi');
    assert.equal((await anon.get('/rehber/deneme-rehber-yazisi')).status, 200);
    await adm.post('/admin/rehber/' + row.id, { title: row.title, slug: row.slug, body: row.body }, '/admin/rehber/' + row.id);
    assert.equal((await anon.get('/rehber/deneme-rehber-yazisi')).status, 404, 'taslak gizli olmalı');
    await adm.post('/admin/rehber/' + row.id + '/sil', {}, '/admin/rehber');
    assert.ok(!db.prepare('SELECT 1 FROM blog_posts WHERE id=?').get(row.id));
    const usta = await new Client(base).login('usta');
    for (const u of ['/admin/yayin', '/admin/rehber']) { assert.notEqual((await usta.get(u)).status, 200, u); assert.notEqual((await anon.get(u)).status, 200, u); }

    // --- iade bakiyeyi geri alır, ikinci kez işlemez ---
    const P = db.prepare("SELECT id FROM users WHERE email='usta@ustapazar.local'").get().id;
    const bal = () => db.prepare('SELECT balance FROM providers WHERE user_id=?').get(P).balance;
    const before = bal(); const o = pay.createTopupOrder(P, 500, 50);
    pay.fulfillOrder(o.id, 'T'); assert.equal(bal(), before + 550);
    await adm.post('/admin/siparisler/' + o.id + '/iade', {}, '/admin/siparisler'); assert.equal(bal(), before);
    assert.equal(pay.refundOrder(o.id), null); assert.equal(bal(), before);

    // --- canlıda demo hesaplı veritabanıyla açılmaz ---
    const run = (extra) => spawnSync(process.execPath, ['-e', "const r=require('./src/bootstrap').checkConfig(); process.stdout.write(JSON.stringify(r))"], { cwd: path.join(__dirname, '..'), env: { ...process.env, NODE_ENV: 'production', SESSION_SECRET: 'x'.repeat(40), BASE_URL: 'https://a.test', ...extra }, encoding: 'utf8' });
    const r1 = JSON.parse(run({ SEED_DEMO: '' }).stdout); assert.ok(r1.problems.some((p) => p.includes('demo hesap')), 'demo engeli yok');
    const r2 = JSON.parse(run({ SEED_DEMO: '1' }).stdout); assert.ok(!r2.problems.some((p) => p.includes('demo hesap')));
    console.log('launch ok');
  } finally { srv.close(); }
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
