// Bildirim: talep -> uygun ustalar, SMTP sahte; iletişim bilgisi sızmaz, sınır ve idempotensi
const { setupEnv } = require('./booking-client');
setupEnv('bildirim');
process.env.SMTP_HOST = 'x'; process.env.SMTP_FROM = 'a@b.c'; process.env.BASE_URL = 'https://ornek.test';
const assert = require('node:assert/strict');
const delivery = require('../src/delivery');
const sent = [];
delivery.sendEmail = async (to, subject, text) => { sent.push({ to, subject, text }); };
require('../src/app'); const { db } = require('../src/db');
const N = require('../src/notify');
(async () => {
  const pro = db.prepare("SELECT u.id FROM users u JOIN providers p ON p.user_id=u.id WHERE p.approved=1 LIMIT 1").get();
  assert.ok(pro, 'demo usta yok');
  const cat = db.prepare('SELECT category_id c FROM provider_categories WHERE provider_id=?').get(pro.id).c;
  const city = db.prepare('SELECT city_id c FROM provider_cities WHERE provider_id=?').get(pro.id).c;
  const cust = db.prepare("SELECT id FROM users WHERE role='customer' LIMIT 1").get().id;
  db.prepare('UPDATE users SET notify_email=1 WHERE id=?').run(pro.id);
  const rid = db.prepare("INSERT INTO requests(customer_id,category_id,city_id,details,budget) VALUES(?,?,?,?,?)").run(cust, cat, city, 'Mutfak musluğu damlatıyor, değiştirilecek. Telefon 05331234567', '500 TL').lastInsertRowid;
  const r1 = await N.runNotify();
  assert.equal(r1.requests >= 1, true); assert.ok(sent.some((m) => m.subject.startsWith('Yeni talep')), 'e-posta gitmedi');
  const mine = sent.find((m) => m.text.includes('/pro/talep/' + rid)); assert.ok(mine && mine.text.includes('https://ornek.test/pro/talep/' + rid)); assert.ok(!/0533/.test(mine.text), 'telefon sızdı');;
  const n1 = sent.length; const r2 = await N.runNotify();
  assert.equal(r2.requests, 0); assert.equal(sent.length, n1, 'ikinci tarama tekrar göndermemeli');
  db.prepare('UPDATE users SET notify_email=0 WHERE id=?').run(pro.id);
  db.prepare("INSERT INTO requests(customer_id,category_id,city_id,details) VALUES(?,?,?,?)").run(cust, cat, city, 'Başka bir talep metni yeterince uzun');
  await N.runNotify(); assert.equal(sent.length, n1, 'kapalı bildirim gitmemeli');
  console.log('notify ok');
})().catch((e) => { console.error(e); process.exit(1); });
