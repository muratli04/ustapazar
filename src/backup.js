// SQLite yedekleme: tutarlı kopya (VACUUM INTO), son N yedek saklanır. Canlıda her gün otomatik alınır.
const fs = require('fs');
const path = require('path');
const { db } = require('./db');

const dir = () => process.env.BACKUP_DIR || path.join(__dirname, '..', 'data', 'backups');
const KEEP = Number(process.env.BACKUP_KEEP) || 14;

function backupNow() {
  fs.mkdirSync(dir(), { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 13);
  const file = path.join(dir(), `ustada-${stamp}.db`);
  if (fs.existsSync(file)) fs.rmSync(file);
  db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  const all = fs.readdirSync(dir()).filter((f) => /^ustada-\d{8}-\d{4}\.db$/.test(f)).sort();
  all.slice(0, Math.max(0, all.length - KEEP)).forEach((f) => fs.rmSync(path.join(dir(), f), { force: true }));
  return { file, size: fs.statSync(file).size, kept: Math.min(all.length, KEEP) };
}

// Canlıda: açılışta ve ardından her 24 saatte bir yedek
function schedule() {
  if (process.env.NODE_ENV !== 'production' || process.env.BACKUP === '0') return;
  const run = () => { try { const r = backupNow(); console.log('[yedek]', r.file); } catch (e) { console.error('[yedek] hata:', e.message); } };
  setTimeout(run, 60 * 1000).unref();
  setInterval(run, 24 * 3600 * 1000).unref();
}

module.exports = { backupNow, schedule };
