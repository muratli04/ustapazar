// CSV dışa aktarma (Excel TR için ';' ayracı, UTF-8 BOM). Formül enjeksiyonuna karşı = + - @ (ve sekme/CR) ile başlayan metinlerin başına ' eklenir.
const SEP = ';';
function cell(v) {
  if (v == null) return '';
  if (typeof v === 'number' || typeof v === 'boolean') return String(Number(v));
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[";\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
const toCsv = (header, rows) => '﻿' + [header, ...rows].map((r) => r.map(cell).join(SEP)).join('\r\n') + '\r\n';
function send(res, name, header, rows) {
  res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }).send(toCsv(header, rows));
}
module.exports = { cell, toCsv, send };
