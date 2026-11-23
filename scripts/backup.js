// Veritabanı yedeği: npm run backup   (sunucu çalışırken de güvenlidir; VACUUM INTO tutarlı bir kopya üretir)
// Yüklenen fotoğraflar (UPLOAD_DIR) ayrıca kopyalanmalıdır: örn. rsync -a data/uploads/ /yedek/uploads/
require('../src/env');
const path = require('path');
const fs = require('fs');
const { backupNow } = require('../src/backup');
const r = backupNow();
console.log('Yedek alındı:', r.file, `(${(r.size / 1024).toFixed(0)} KB)`, '· saklanan yedek sayısı:', r.kept);
