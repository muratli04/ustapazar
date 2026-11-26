// Usta istatistikleri: günlük sayaçlar. Hata hiçbir sayfayı bozmaz.
const { db } = require('./db');
const KINDS = ['profile_view', 'listing_view', 'call', 'whatsapp', 'booking_view', 'booking_qr'];
const day = (off = 0) => db.prepare("SELECT date('now','localtime',?) d").get(`${off} days`).d;

function track(providerId, kind) {
  try {
    if (!providerId || !KINDS.includes(kind)) return;
    db.prepare("INSERT INTO pro_stats(provider_id,day,kind,n) VALUES(?,date('now','localtime'),?,1) ON CONFLICT(provider_id,day,kind) DO UPDATE SET n=n+1").run(providerId, kind);
  } catch (e) { /* sayaç hatası yoksayılır */ }
}

// Son N gün + bir önceki N gün toplamı ve günlük seri
function summary(providerId, n) {
  const tot = (from, to) => {
    const o = Object.fromEntries(KINDS.map((k) => [k, 0]));
    db.prepare('SELECT kind, SUM(n) n FROM pro_stats WHERE provider_id=? AND day>=? AND day<=? GROUP BY kind').all(providerId, from, to).forEach((r) => { o[r.kind] = r.n; });
    return o;
  };
  const cur = tot(day(-(n - 1)), day(0)), prev = tot(day(-(2 * n - 1)), day(-n));
  const rows = db.prepare('SELECT day, SUM(n) n FROM pro_stats WHERE provider_id=? AND day>=? AND kind IN (\'profile_view\',\'listing_view\',\'booking_view\',\'booking_qr\') GROUP BY day').all(providerId, day(-(n - 1)));
  const map = Object.fromEntries(rows.map((r) => [r.day, r.n]));
  const series = Array.from({ length: n }, (_, i) => { const d = day(-(n - 1 - i)); return { day: d, n: map[d] || 0 }; });
  return { cur, prev, series };
}
module.exports = { track, summary, KINDS };
