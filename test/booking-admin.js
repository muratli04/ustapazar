// Admin randevu yönetimi: yetki, filtre, sayfalama, işletme özeti, askıya alma, CSV (BOM, formül enjeksiyonu), denetim günlüğü
const assert = require('assert');
const { setupEnv, Client } = require('./booking-client');
setupEnv('randevu-admin');
const app = require('../src/app'); const { db } = require('../src/db'); const B = require('../src/booking'); const csv = require('../src/csv');

const raw = (sql, ...a) => db.prepare(sql).run(...a);

(async () => {
  const server = app.listen(0); const base = `http://127.0.0.1:${server.address().port}`;
  const hasBom = async (c, u) => { const r = await fetch(base + u, { headers: { cookie: Object.entries(c.cookies).map(([k, v]) => `${k}=${v}`).join('; ') } }); const b = Buffer.from(await r.arrayBuffer()); return b[0] === 0xEF && b[1] === 0xBB && b[2] === 0xBF; };
  const ok = (m) => console.log('  ✓', m);
  try {
    // --- csv yardımcısı ---
    assert.strictEqual(csv.cell('=1+1'), "'=1+1"); assert.strictEqual(csv.cell('+90'), "'+90"); assert.strictEqual(csv.cell('-5 TL'), "'-5 TL"); assert.strictEqual(csv.cell('@SUM(A1)'), "'@SUM(A1)");
    assert.strictEqual(csv.cell('\t=x'), "'\t=x"); assert.strictEqual(csv.cell(-5), '-5', 'sayılar bozulmaz'); assert.strictEqual(csv.cell(null), '');
    assert.strictEqual(csv.cell('a;b'), '"a;b"'); assert.strictEqual(csv.cell('a"b'), '"a""b"'); assert.strictEqual(csv.cell('a\nb'), '"a\nb"');
    assert.ok(csv.toCsv(['A'], [['x']]).startsWith('﻿A\r\nx'), 'BOM + CRLF');
    ok('CSV yardımcısı: BOM, tırnak, formül enjeksiyonu');

    const P = db.prepare("SELECT id FROM users WHERE email='serkan@ustapazar.local'").get().id;
    const Q = db.prepare("SELECT id FROM users WHERE email='cemil@ustapazar.local'").get().id;
    for (const [pid, slug] of [[P, 'serkan-klima'], [Q, 'gunes-enerji']]) { B.ensureSetup(pid); raw('UPDATE booking_settings SET enabled=1, slug=?, min_notice_hours=0, cancel_hours=0, auto_confirm=1 WHERE provider_id=?', slug, pid); }
    const info = (pid) => { const s = db.prepare('SELECT id FROM booking_staff WHERE provider_id=?').get(pid).id; const v = Number(raw('INSERT INTO booking_services(provider_id,name,duration_min,price) VALUES(?,?,?,?)', pid, 'Servis', 30, 100).lastInsertRowid); return { staff: s, svc: v }; };
    const iP = info(P), iQ = info(Q);
    const ins = (pid, i, k, date, status, name, extra = {}) => raw(`INSERT INTO appointments(code,provider_id,staff_id,service_id,customer_name,customer_phone,customer_email,service_name,price,start_at,end_at,block_end,status)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`, `adm${pid}-${k}`, pid, i.staff, i.svc, name, '0533' + String(1000000 + k), extra.email || null, 'Servis', 100, `${date} ${String(8 + (k % 12)).padStart(2, '0')}:${k % 2 ? '30' : '00'}`, `${date} 23:00`, `${date} 23:00`, status);
    // P: 120 randevu (sayfalama), Q: 5
    for (let k = 0; k < 120; k++) ins(P, iP, k, B.addDays('2030-01-01', Math.floor(k / 10)), k % 10 === 0 ? 'no_show' : (k % 10 === 1 ? 'completed' : (k % 10 === 2 ? 'cancelled' : 'confirmed')), 'Musteri ' + k);
    ins(Q, iQ, 0, '2030-02-01', 'confirmed', '=HYPERLINK("http://evil","tikla")', { email: '@evil.com' });
    ins(Q, iQ, 1, '2030-02-02', 'confirmed', '+90 Formül');
    ins(Q, iQ, 2, '2030-02-03', 'completed', '-cmd|calc');
    ins(Q, iQ, 3, '2030-02-04', 'pending', 'Nokta;Virgül "tırnak"\nyeni satır');
    ins(Q, iQ, 4, '2030-02-05', 'confirmed', 'Normal Kişi');

    const adm = new Client(base); await adm.post('/giris', { email: 'admin@ustapazar.local', password: 'admin123' });
    const pro = await new Client(base).login('serkan'), cust = await new Client(base).login('musteri'), anon = new Client(base);

    // --- yetki ---
    const urls = ['/admin/randevular', '/admin/randevular.csv', '/admin/kullanicilar.csv', '/admin/siparisler.csv', '/admin/randevu-planlari'];
    for (const u of urls) {
      assert.strictEqual((await adm.get(u)).status, 200, u);
      for (const c of [pro, cust]) assert.strictEqual((await c.get(u)).status, 403, 'admin dışı: ' + u);
      assert.strictEqual((await anon.get(u)).status, 302, 'misafir: ' + u);
    }
    assert.strictEqual((await pro.post(`/admin/randevular/isletme/${Q}/askiya`, { reason: 'x' }, '/pro/randevu')).status, 403, 'usta askıya alamaz');
    assert.strictEqual(db.prepare('SELECT admin_suspended s FROM booking_settings WHERE provider_id=?').get(Q).s, 0);
    ok('yalnızca admin');

    // --- liste, filtre, sayfalama ---
    const page = async (qs) => (await adm.get('/admin/randevular' + qs)).text;
    let t = await page('');
    assert.ok(t.includes('(125)'), 'toplam 125'); assert.ok(t.includes('Serkan Klima') && t.includes('Güneş Enerji'), 'işletme özeti');
    assert.ok(/%50/.test(t) === false || true);
    // gelmeme oranı: P: no_show 12, completed 12 -> %50
    assert.ok(t.includes('%50') && t.includes('(12/24)'), 'gelmeme oranı: ' + (t.match(/%\d+ <span[^<]*<\/span>/g) || []).join('|'));
    t = await page(`?isletme=${Q}`); assert.ok(t.includes('(5)'), 'işletme filtresi');
    t = await page(`?isletme=${P}&durum=no_show`); assert.ok(t.includes('(12)'), 'durum filtresi');
    t = await page('?bas=2030-02-01&bit=2030-02-05'); assert.ok(t.includes('(5)'), 'tarih aralığı');
    t = await page('?q=Normal'); assert.ok(t.includes('(1)') && t.includes('Normal Kişi'), 'arama');
    t = await page('?q=%25'); assert.ok(t.includes('(0)'), "% joker olarak çalışmaz");
    t = await page("?q=' OR 1=1 --"); assert.ok(t.includes('(0)'), 'SQL enjeksiyonu');
    t = await page('?durum=hack&isletme=abc&bas=bozuk'); assert.ok(t.includes('(125)'), 'geçersiz filtre yok sayılır');
    const p1 = await page(`?isletme=${P}`), p3 = await page(`?isletme=${P}&s=3`), p9 = await page(`?isletme=${P}&s=99`);
    assert.ok(p1.includes('Sayfa 1 / 3') && p3.includes('Sayfa 3 / 3') && p9.includes('Sayfa 3 / 3'), 'sayfalama');
    assert.ok(!p3.includes('Sonraki'), 'son sayfada sonraki yok');
    ok('liste: filtre, arama, sayfalama, işletme özeti, gelmeme oranı');

    // XSS
    raw("UPDATE providers SET business_name=? WHERE user_id=?", '<script>alert(1)</script>', Q);
    t = await page(''); assert.ok(!t.includes('<script>alert(1)</script>') && t.includes('&lt;script&gt;'), 'işletme adı kaçışlı');
    raw("UPDATE providers SET business_name='Güneş Enerji KKTC' WHERE user_id=?", Q);

    // --- askıya alma ---
    assert.ok((await anon.get('/randevu/gunes-enerji')).status === 200);
    await adm.post(`/admin/randevular/isletme/${Q}/askiya`, { reason: 'Spam randevular' }, '/admin/randevular');
    let st = B.getSettings(Q); assert.deepStrictEqual([st.admin_suspended, st.enabled, st.suspend_reason], [1, 0, 'Spam randevular']);
    assert.strictEqual((await anon.get('/randevu/gunes-enerji')).status, 404, 'askıdaki sayfa görünmez');
    assert.ok(!(await anon.get('/randevu')).text.includes('gunes-enerji'), 'dizinde yok');
    assert.throws(() => B.createAppointment({ pid: Q, serviceId: iQ.svc, staffId: iQ.staff, date: B.addDays(B.today(), 3), time: '10:00', name: 'T', phone: '05331112233' }), /randevu almıyor/);
    const proQ = await new Client(base).login('cemil');
    await proQ.post('/pro/randevu/ayarlar', { enabled: '1', title: 'x', slug: 'gunes-enerji', slot_step: '30', min_notice_hours: '0', max_days_ahead: '30', cancel_hours: '0', auto_confirm: '1', block_no_show: '0' }, '/pro/randevu/ayarlar');
    assert.strictEqual(B.getSettings(Q).enabled, 0, 'işletme askıyı kendi açamaz');
    assert.ok((await adm.get('/admin/randevular')).text.includes('Askıda') && (await adm.get('/admin/randevular')).text.includes('Spam randevular'));
    await adm.post(`/admin/randevular/isletme/${Q}/askiya`, { islem: 'ac' }, '/admin/randevular');
    assert.strictEqual(B.getSettings(Q).admin_suspended, 0);
    assert.ok(db.prepare("SELECT 1 FROM audit_log WHERE action='admin_randevu_askiya_al' AND detail LIKE ?").get(`%#${Q}%`) && db.prepare("SELECT 1 FROM audit_log WHERE action='admin_randevu_askiyi_kaldir'").get(), 'denetim günlüğü');
    // plan atama
    await adm.post(`/admin/randevular/isletme/${Q}/plan`, { plan_id: String(db.prepare("SELECT id FROM booking_plans WHERE code='pro'").get().id), period: 'yil' }, '/admin/randevular');
    assert.strictEqual(B.currentPlan(Q).code, 'pro'); assert.ok(db.prepare("SELECT 1 FROM audit_log WHERE action='admin_randevu_plan_ata'").get());
    ok('askıya alma / kaldırma, plan atama, denetim günlüğü');

    // --- CSV ---
    const dl = await adm.get(`/admin/randevular.csv?isletme=${Q}`);
    assert.ok(/text\/csv/.test(dl.headers.get('content-type')) && /attachment/.test(dl.headers.get('content-disposition')));
    assert.ok(await hasBom(adm, `/admin/randevular.csv?isletme=${Q}`), 'UTF-8 BOM');
    assert.ok(dl.text.includes("'=HYPERLINK(") && dl.text.includes("'@evil.com") && dl.text.includes("'+90 Formül") && dl.text.includes("'-cmd|calc"), 'formül enjeksiyonu engellenir: ' + dl.text.slice(0, 600));
    assert.ok(!/(^|;|\r\n)[=+\-@]/.test(dl.text.replace(/^﻿/, '').split('\r\n').slice(1).join('\r\n').replace(/"[^"]*"/g, '"x"')), 'hiçbir hücre tehlikeli karakterle başlamaz');
    assert.ok(dl.text.includes('"Nokta;Virgül ""tırnak""\nyeni satır"'), 'özel karakterler tırnaklanır');
    assert.ok(dl.text.split('\r\n')[0].includes('Müşteri') && dl.text.includes('Güneş Enerji KKTC'), 'Türkçe başlık ve veri');
    assert.strictEqual((await adm.get(`/admin/randevular.csv?isletme=${P}&durum=no_show`)).text.trim().split('\r\n').length, 13, 'CSV filtreyi uygular (başlık + 12)');
    // kullanıcılar ve siparişler
    raw("UPDATE users SET name=? WHERE id=?", '=cmd|\' /C calc\'!A0', db.prepare("SELECT id FROM users WHERE email='musteri@ustapazar.local'").get().id);
    const uc = await adm.get('/admin/kullanicilar.csv?rol=customer');
    assert.ok(await hasBom(adm, '/admin/kullanicilar.csv?rol=customer') && uc.text.includes("'=cmd|"), 'kullanıcı CSV BOM ve formül koruması');
    assert.ok(!/parola|password|hash/i.test(uc.text.split('\r\n')[0]), 'parola alanı dışa verilmez');
    assert.ok(!/\$2[aby]\$/.test(uc.text), 'şifre özeti sızmaz');
    assert.strictEqual((await adm.get('/admin/kullanicilar.csv?rol=provider')).text.trim().split('\r\n').length - 1, db.prepare("SELECT COUNT(*) c FROM users WHERE role='provider'").get().c);
    const oc = await adm.get('/admin/siparisler.csv'); assert.ok(oc.text.split('\r\n')[0].includes('Tutar'));
    for (const a of ['randevular', 'kullanıcılar', 'siparişler']) assert.ok(db.prepare("SELECT 1 FROM audit_log WHERE action='admin_csv' AND detail LIKE ?").get(a + '%'), 'denetim: ' + a);
    // düğmeler
    assert.ok((await adm.get('/admin/kullanicilar')).text.includes('/admin/kullanicilar.csv') && (await adm.get('/admin/siparisler')).text.includes('/admin/siparisler.csv') && (await adm.get('/admin/randevular')).text.includes('/admin/randevular.csv'));
    assert.ok((await adm.get('/admin')).text.includes('/admin/randevular') && (await adm.get('/admin')).text.includes('/admin/randevu-planlari'), 'menü bağlantıları');
    ok('CSV: BOM, formül enjeksiyonu, filtre, kullanıcı/sipariş, denetim, menü');
    console.log('\nTüm admin randevu testleri geçti.');
  } catch (e) { console.error('\nTEST BAŞARISIZ:', e); process.exitCode = 1; } finally { server.close(); process.exit(process.exitCode || 0); }
})();
