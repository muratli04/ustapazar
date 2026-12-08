// Ödemeler kapalı (tanıtım dönemi): teklif ve iletişim ücretsiz, satın alma kapalı; açılınca eski davranış döner.
const path = require('path');
const os = require('os');
const fs = require('fs');
const assert = require('assert');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yapacayik-payoff-test-'));
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.UPLOAD_DIR = path.join(tmp, 'uploads');
process.env.NODE_ENV = 'test';

require('../src/app');
const { db, setSetting } = require('../src/db');
const svc = require('../src/services');
const pay = require('../src/payments');

let seq = 0;
function mkUser(role) {
  const n = ++seq;
  return db.prepare('INSERT INTO users(role,name,email,phone,password_hash,email_verified) VALUES(?,?,?,?,?,1)')
    .run(role, 'Kisi ' + n, `p${n}@payoff.test`, '05552' + String(n).padStart(6, '0'), 'x').lastInsertRowid;
}
function mkPro() {
  const id = mkUser('provider');
  // bakiyesi 0, ücretsiz teklif hakları bitmiş usta
  db.prepare('INSERT INTO providers(user_id,business_name,city_id,balance,approved,free_quotes_used) VALUES(?,?,1,0,1,99)').run(id, 'Usta ' + id);
  db.prepare('INSERT INTO provider_categories(provider_id,category_id) VALUES(?,1)').run(id);
  db.prepare('INSERT INTO provider_cities(provider_id,city_id) VALUES(?,1)').run(id);
  return id;
}
const mkReq = (cust) => db.prepare("INSERT INTO requests(customer_id,category_id,city_id,details,max_quotes,status) VALUES(?,1,1,'Tadilat isi icin teklif bekliyorum',5,'open')").run(cust).lastInsertRowid;
const bal = (id) => db.prepare('SELECT balance FROM providers WHERE user_id=?').get(id).balance;

(async () => {
  try {
    const cust = mkUser('customer');
    const pro = mkPro();

    setSetting('payments_enabled', '0');
    assert.strictEqual(pay.paymentsEnabled(), false);
    const q = svc.sendQuote(pro, mkReq(cust), 500, 'Ornek teklif mesaji uzun');
    const row = db.prepare('SELECT fee_paid, is_free FROM quotes WHERE id=?').get(q);
    assert.strictEqual(row.fee_paid, 0);
    assert.strictEqual(bal(pro), 0);
    assert.strictEqual(svc.unlockCustomerContact(pro, mkUser('customer')), 0);
    const started = await pay.startPayment({ gateway: 'demo' }, {});
    assert.ok(started.error && /kapalı/.test(started.error));
    console.log('  ✓ ödemeler kapalı: bakiyesiz usta ücretsiz teklif verir, iletişim ücretsiz, ödeme başlatılamaz');

    setSetting('payments_enabled', '1');
    assert.throws(() => svc.sendQuote(pro, mkReq(cust), 500, 'Ornek teklif mesaji uzun'), /Yetersiz bakiye/);
    assert.throws(() => svc.unlockCustomerContact(pro, mkUser('customer')), /Yetersiz bakiye/);
    console.log('  ✓ ödemeler açık: ücret ve bakiye kontrolü geri gelir');

    const prev = process.env.NODE_ENV;
    db.prepare("DELETE FROM settings WHERE key='payments_enabled'").run();
    process.env.NODE_ENV = 'production';
    assert.strictEqual(pay.paymentsEnabled(), false, 'canlıda varsayılan kapalı olmalı');
    process.env.NODE_ENV = prev;
    console.log('  ✓ canlıda varsayılan: ödemeler kapalı');
    process.exit(0);
  } catch (e) {
    console.error('ÖDEME KAPALI TEST HATASI:', e);
    process.exit(1);
  }
})();
