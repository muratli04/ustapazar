// Para birimi: fiyatlar TL'dir; ziyaretçi £ € $ olarak yaklaşık karşılığı görebilir.
// Kur kaynağı: Frankfurter, yedek open.er-api.com. Günde bir kez çekilir (24 saat önbellek), hata olursa son iyi kur kullanılır.
// Gerçek tahsilat her zaman TL'dir; bu modül yalnızca bilgi amaçlı gösterim içindir.
const { db } = require('./db');

const CODES = ['TRY', 'GBP', 'EUR', 'USD'];
const FOREIGN = ['GBP', 'EUR', 'USD'];
const SYMBOL = { TRY: '₺', GBP: '£', EUR: '€', USD: '$' };
const TTL_MS = 24 * 3600 * 1000;
const RETRY_MS = 15 * 60 * 1000;      // başarısızlıktan sonra bu süre yeniden denenmez
const MAX_STALE_MS = 7 * 24 * 3600 * 1000; // bundan eski kur gösterilmez (seçici gizlenir)
let TIMEOUT_MS = 5000;

// ---- saf fonksiyonlar -------------------------------------------------------
const valid = (r) => Number.isFinite(r) && r > 0.0001 && r < 100000;

// rates: { GBP: 55.2, EUR: 47.1, USD: 41.0 } = 1 birimin TL karşılığı
function convert(amountTry, to, rates) {
  const a = Number(amountTry);
  if (!Number.isFinite(a)) return null;
  if (to === 'TRY') return a;
  const r = rates && rates[to];
  return valid(r) ? a / r : null;
}

// Yaklaşık gösterim: büyük tutarlar tam sayı, küçükler 2 ondalık
function format(amount, code) {
  if (amount === null || !Number.isFinite(amount)) return '';
  const digits = amount >= 100 || code === 'TRY' ? 0 : 2;
  const n = new Intl.NumberFormat('tr-TR', { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(amount);
  return code === 'TRY' ? `${n} ₺` : `${SYMBOL[code]}${n}`;
}

// Frankfurter: /latest?from=TRY&to=GBP,EUR,USD -> { rates: { GBP: 0.018 } } (1 TL = x birim). Ters çevirip TL/birim yaparız.
function parseFrankfurter(j) {
  const out = {};
  for (const c of FOREIGN) { const v = Number(j && j.rates && j.rates[c]); if (valid(v) || v > 0) out[c] = 1 / v; }
  return FOREIGN.every((c) => valid(out[c])) ? out : null;
}
// open.er-api.com/v6/latest/TRY -> { result:'success', rates: { GBP: 0.018 } }
function parseErApi(j) {
  if (!j || (j.result && j.result !== 'success')) return null;
  return parseFrankfurter(j);
}

const SOURCES = [
  { name: 'frankfurter', url: 'https://api.frankfurter.app/latest?from=TRY&to=GBP,EUR,USD', parse: parseFrankfurter },
  { name: 'open.er-api', url: 'https://open.er-api.com/v6/latest/TRY', parse: parseErApi },
];

// ---- ağ ---------------------------------------------------------------------
let fetchImpl = (...a) => fetch(...a);
function setTimeoutMs(ms) { TIMEOUT_MS = ms > 0 ? ms : 5000; }
function setFetch(fn) { fetchImpl = fn || ((...a) => fetch(...a)); }

async function fetchFrom(src) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetchImpl(src.url, { signal: ctl.signal, headers: { accept: 'application/json' } });
    if (!res || !res.ok) return null;
    return src.parse(await res.json());
  } catch (e) { return null; } finally { clearTimeout(t); }
}

// Sırayla kaynakları dener; ilk geçerli sonucu döner
async function fetchRates() {
  for (const src of SOURCES) {
    const rates = await fetchFrom(src);
    if (rates) return { rates, source: src.name };
  }
  return null;
}

// ---- depolama + önbellek ----------------------------------------------------
function loadStored() {
  const row = db.prepare('SELECT MAX(fetched_at) at FROM exchange_rates').get();
  if (!row || !row.at) return null;
  const rows = db.prepare('SELECT code, try_per_unit r, source FROM exchange_rates WHERE fetched_at=?').all(row.at);
  const rates = {};
  rows.forEach((x) => { if (valid(x.r)) rates[x.code] = x.r; });
  if (!FOREIGN.every((c) => rates[c])) return null;
  return { rates, source: rows[0].source, fetchedAt: new Date(row.at).getTime() };
}
function store({ rates, source }, now) {
  const iso = new Date(now).toISOString();
  const day = iso.slice(0, 10);
  const up = db.prepare('INSERT INTO exchange_rates(day,code,try_per_unit,source,fetched_at) VALUES(?,?,?,?,?) ON CONFLICT(day,code) DO UPDATE SET try_per_unit=excluded.try_per_unit, source=excluded.source, fetched_at=excluded.fetched_at');
  db.exec('BEGIN');
  try { FOREIGN.forEach((c) => up.run(day, c, rates[c], source, iso)); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
}

let cache = null;      // { rates, source, fetchedAt }
let lastFail = 0;
let inflight = null;
function reset() { cache = null; lastFail = 0; inflight = null; }

// Önbellekteki (gerekirse yenilenen) kur. Dönen: { rates, source, fetchedAt, stale } ya da null (kur yok)
async function getRates(now = Date.now()) {
  if (!cache) { try { cache = loadStored(); } catch (e) { cache = null; } }
  const fresh = cache && now - cache.fetchedAt < TTL_MS;
  if (!fresh && !(lastFail && now - lastFail < RETRY_MS)) {
    if (!inflight) {
      inflight = fetchRates().then((r) => {
        if (r) { cache = { rates: r.rates, source: r.source, fetchedAt: now }; lastFail = 0; try { store(r, now); } catch (e) { console.error('[kur]', e.message); } }
        else lastFail = now;
      }).catch(() => { lastFail = now; }).finally(() => { inflight = null; });
    }
    // Kur hiç yoksa ilk istek beklesin (en çok ~5 sn x 2 kaynak); varsa eski kurla anında cevap ver
    if (!cache) await inflight;
  }
  if (!cache || now - cache.fetchedAt > MAX_STALE_MS) return null;
  return { ...cache, stale: now - cache.fetchedAt >= TTL_MS };
}

// /api/kurlar gövdesi
async function ratesPayload(now = Date.now()) {
  const r = await getRates(now);
  if (!r) return { ok: false, base: 'TRY', rates: null };
  return { ok: true, base: 'TRY', rates: { TRY: 1, ...r.rates }, symbols: SYMBOL, updatedAt: new Date(r.fetchedAt).toISOString(), source: r.source, stale: r.stale };
}

module.exports = { CODES, FOREIGN, SYMBOL, TTL_MS, convert, format, parseFrankfurter, parseErApi, fetchRates, getRates, ratesPayload, setFetch, setTimeoutMs, reset, loadStored };
