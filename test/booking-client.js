// Randevu testleri için ortak yardımcılar (yalnızca test/booking-*.js ve test/plans.js kullanır; kendi başına çalıştırılmaz)
const path = require('path'); const os = require('os'); const fs = require('fs');

function setupEnv(tag) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `ustada-${tag}-`));
  process.env.DB_PATH = path.join(tmp, 'test.db'); process.env.UPLOAD_DIR = path.join(tmp, 'uploads');
  process.env.NODE_ENV = 'test'; process.env.OTP_DEV = '0';
}

class Client {
  constructor(base) { this.base = base; this.cookies = {}; }
  async req(method, url, body, headers = {}) {
    headers.cookie = Object.entries(this.cookies).map(([k, v]) => `${k}=${v}`).join('; ');
    if (body && !(body instanceof FormData)) { headers['content-type'] = 'application/x-www-form-urlencoded'; const p = new URLSearchParams(); for (const [k, v] of Object.entries(body)) (Array.isArray(v) ? v : [v]).forEach((x) => p.append(k, x)); body = p.toString(); }
    const res = await fetch(this.base + url, { method, headers, body, redirect: 'manual' });
    (res.headers.getSetCookie ? res.headers.getSetCookie() : []).forEach((c) => { const [kv] = c.split(';'); const i = kv.indexOf('='); this.cookies[kv.slice(0, i)] = kv.slice(i + 1); });
    return { status: res.status, location: res.headers.get('location'), text: await res.text(), headers: res.headers };
  }
  get(u) { return this.req('GET', u); }
  async token(from = '/giris') { const r = await this.get(from); const m = r.text.match(/name="_csrf" value="([a-f0-9]+)"/); return m && m[1]; }
  async post(u, form, from) { return this.req('POST', u, { _csrf: await this.token(from), ...form }); }
  async login(email, password = 'demo123') { await this.post('/giris', { email: email + '@ustapazar.local', password }); return this; }
}

module.exports = { setupEnv, Client };
