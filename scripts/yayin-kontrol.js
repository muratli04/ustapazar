// Kullanım: npm run yayin-kontrol  — canlıya çıkmadan önce eksikleri listeler (.env ve veritabanı okunur)
require('../src/env');
const { check } = require('../src/readiness');

const rows = check();
const head = { zorunlu: 'ZORUNLU', onerilen: 'ÖNERİLEN', bilgi: 'BİLGİ' };
for (const level of Object.keys(head)) {
  console.log(`\n== ${head[level]} ==`);
  for (const c of rows.filter((r) => r.level === level)) {
    console.log(`${level === 'bilgi' ? '•' : c.ok ? '✓' : '✗'} ${c.title}`);
    if (!c.ok || level === 'bilgi') console.log('    ' + c.hint);
  }
}
const n = rows.filter((r) => r.level === 'zorunlu' && !r.ok).length;
console.log(n ? `\nYayından önce tamamlanması gereken ${n} zorunlu madde var.\n` : '\nZorunlu maddelerin hepsi tamam.\n');
process.exit(n ? 1 : 0);
