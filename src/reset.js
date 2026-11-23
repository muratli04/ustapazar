// Demo veritabanını sıfırlar ve yeniden yükler: npm run reset  (sunucu kapalıyken çalıştırın)
const fs = require('fs');
const path = require('path');
const dataDir = path.join(__dirname, '..', 'data');
for (const f of ['kibris.db', 'kibris.db-wal', 'kibris.db-shm']) fs.rmSync(path.join(dataDir, f), { force: true });
fs.rmSync(path.join(dataDir, 'uploads'), { recursive: true, force: true });
require('./seed');
console.log('Sıfırlandı. Şimdi: node src/seed.js');
