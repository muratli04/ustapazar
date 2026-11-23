// Demo görselleri: hizmet türüne göre Akdeniz temalı SVG sahneleri + profil silüetleri.
// Gerçek fotoğraf kullanmak için: ustapazar/demo-photos/<tema>/ klasörüne jpg/png/webp koyun
// (temalar: boya, temizlik, klima, solar, havuz, nakliyat, tesisat, foto, ders, marangoz). Seed bunları önce kullanır.
const fs = require('fs');
const path = require('path');
const { uploadDir } = require('./db');
const { slugify } = require('./util');
const { photoUrl } = require('./demo-photos');

const PHOTO_DIR = path.join(__dirname, '..', 'demo-photos');
const used = {};

function realPhoto(theme, n) {
  const dir = path.join(PHOTO_DIR, theme);
  if (!fs.existsSync(dir)) return null;
  const files = fs.readdirSync(dir).filter((f) => /\.(jpe?g|png|webp)$/i.test(f)).sort();
  if (!files.length) return null;
  const f = files[n % files.length];
  const name = `demo-${theme}-${n}-${slugify(path.parse(f).name).slice(0, 20)}${path.extname(f).toLowerCase()}`;
  fs.copyFileSync(path.join(dir, f), path.join(uploadDir, name));
  return name;
}

// Ortak arka plan: gökyüzü, güneş, uzak tepeler ve deniz şeridi
const sky = (c1, c2, n) => `
<defs><linearGradient id="sk" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient></defs>
<rect width="800" height="600" fill="url(#sk)"/>
<circle cx="${620 - (n % 3) * 90}" cy="${110 + (n % 2) * 30}" r="56" fill="#fff6c8" opacity=".95"/>
<circle cx="${620 - (n % 3) * 90}" cy="${110 + (n % 2) * 30}" r="90" fill="#fff6c8" opacity=".25"/>
<path d="M0 360 Q150 290 300 340 T600 330 T800 350 V600 H0Z" fill="#9ec5a4" opacity=".55"/>
<path d="M0 400 Q200 350 400 390 T800 380 V600 H0Z" fill="#6aa889" opacity=".6"/>`;

const SCENES = {
  boya: (n) => `${sky('#bfe6f2', '#fdf2d8', n)}
<rect x="90" y="190" width="620" height="330" fill="#fff" rx="6"/>
<rect x="90" y="190" width="${260 + (n % 3) * 90}" height="330" fill="${['#f4c58a', '#9ad1d4', '#f3a9a0'][n % 3]}"/>
<rect x="90" y="500" width="620" height="22" fill="#d9d2c4"/>
<rect x="470" y="250" width="150" height="190" fill="#7fb6d9" stroke="#fff" stroke-width="10"/><path d="M545 250V440M470 345H620" stroke="#fff" stroke-width="8"/>
<g transform="translate(${190 + (n % 3) * 40} 300) rotate(-18)"><rect width="120" height="34" rx="8" fill="#e8590c"/><rect x="58" y="34" width="8" height="90" fill="#555"/><rect x="48" y="120" width="28" height="70" rx="6" fill="#2b2b2b"/></g>
<ellipse cx="600" cy="530" rx="46" ry="12" fill="#00000022"/><path d="M570 470h60l-8 60h-44z" fill="#f4c58a" stroke="#c98d46" stroke-width="3"/>`,
  temizlik: (n) => `${sky('#d0f0fa', '#ffffff', n)}
<rect x="130" y="210" width="540" height="300" rx="10" fill="#e9f6fb" stroke="#fff" stroke-width="14"/>
<path d="M400 210V510M130 360H670" stroke="#fff" stroke-width="10"/>
<path d="M180 470 L330 250" stroke="#ffffff" stroke-width="22" opacity=".7"/><path d="M420 480 L560 280" stroke="#fff" stroke-width="16" opacity=".6"/>
${[0, 1, 2, 3, 4, 5].map((i) => `<path d="M${200 + i * 85} ${240 + (i * 37 + n * 20) % 120}l9 -18l9 18l-18 0z" fill="#fff" stroke="#86d3ea" stroke-width="3"/>`).join('')}
<g transform="translate(560 400)"><path d="M0 40h90l-12 100h-66z" fill="#0a7f94"/><ellipse cx="45" cy="40" rx="45" ry="12" fill="#36b5c9"/><path d="M45 28Q60-10 100-30" stroke="#555" stroke-width="8" fill="none"/></g>
${[0, 1, 2, 3, 4].map((i) => `<circle cx="${220 + i * 90}" cy="${430 + (i % 2) * 40}" r="${12 + (i % 3) * 7}" fill="#fff" stroke="#9fdcec" stroke-width="3" opacity=".9"/>`).join('')}`,
  klima: (n) => `${sky('#cde8f6', '#f6fbff', n)}
<rect x="60" y="150" width="680" height="380" fill="#f5efe6"/><rect x="60" y="500" width="680" height="30" fill="#e0d6c6"/>
<rect x="170" y="210" width="460" height="120" rx="24" fill="#fff" stroke="#d6dee3" stroke-width="5"/>
<rect x="195" y="285" width="410" height="22" rx="10" fill="#cfd9df"/><circle cx="560" cy="245" r="9" fill="#7fe0a1"/><rect x="200" y="238" width="120" height="10" rx="5" fill="#e6ecef"/>
${[0, 1, 2, 3].map((i) => `<path d="M${230 + i * 100} 340 q-25 40 0 80 t0 80" stroke="#8fd3ee" stroke-width="7" fill="none" stroke-linecap="round" opacity="${0.9 - i * 0.12}"/>`).join('')}
${[0, 1, 2, 3, 4].map((i) => `<text x="${150 + i * 120}" y="${420 + (i * 31 + n * 13) % 60}" font-size="34" fill="#8fd3ee" opacity=".8">❄</text>`).join('')}`,
  solar: (n) => `${sky('#8fd0ee', '#ffe9b8', n)}
<polygon points="40,560 140,300 660,300 760,560" fill="#c9694a"/><polygon points="40,560 140,300 660,300 760,560" fill="url(#sk)" opacity=".08"/>
${[0, 1, 2, 3].map((r) => [0, 1, 2, 3, 4].map((c) => `<polygon points="${210 + c * 80 - r * 12},${320 + r * 56} ${280 + c * 80 - r * 12},${320 + r * 56} ${272 + c * 80 - r * 14},${368 + r * 56} ${202 + c * 80 - r * 14},${368 + r * 56}" fill="#1c3f77" stroke="#cfe0f5" stroke-width="3"/>`).join('')).join('')}
<path d="M0 290Q200 250 400 280T800 270V300H0Z" fill="#9ec5a4" opacity=".6"/>
${[0, 1, 2, 3, 4, 5, 6].map((i) => `<line x1="${620 - (n % 3) * 90}" y1="${110 + (n % 2) * 30}" x2="${620 - (n % 3) * 90 + Math.cos(i * 0.9) * 130}" y2="${110 + (n % 2) * 30 + Math.sin(i * 0.9) * 130}" stroke="#ffd36b" stroke-width="5" opacity=".5"/>`).join('')}`,
  havuz: (n) => `${sky('#a8e0f5', '#fff6df', n)}
<rect x="0" y="330" width="800" height="270" fill="#e7d9c1"/>
<path d="M90 380h620l50 150H40z" fill="#1fb3cf"/><path d="M90 380h620l50 150H40z" fill="#fff" opacity=".1"/>
${[0, 1, 2, 3, 4, 5].map((i) => `<path d="M${130 + i * 110} ${420 + (i % 2) * 40}q25 -18 50 0t50 0" stroke="#d6f5fb" stroke-width="5" fill="none"/>`).join('')}
<rect x="60" y="360" width="680" height="24" fill="#f3ead8"/>
<g transform="translate(${90 + (n % 3) * 20} 160)"><rect x="52" y="60" width="12" height="190" fill="#8a5a33"/><path d="M58 70Q10 40 -30 90M58 70Q40 10 0 20M58 70Q110 20 150 50M58 70Q120 80 140 130M58 70Q90 -5 20 -5" stroke="#2f8f4e" stroke-width="16" fill="none" stroke-linecap="round"/></g>
<g transform="translate(560 300)"><rect width="110" height="14" rx="7" fill="#e8590c"/><path d="M15 14l-10 50M95 14l10 50" stroke="#bbb" stroke-width="6"/></g>`,
  nakliyat: (n) => `${sky('#ffe0b8', '#fff4e0', n)}
<rect x="0" y="470" width="800" height="130" fill="#6b7078"/><path d="M0 535H800" stroke="#fff" stroke-width="6" stroke-dasharray="40 30"/>
<rect x="110" y="250" width="400" height="220" rx="12" fill="#fff" stroke="#dfe3e6" stroke-width="4"/><rect x="110" y="250" width="400" height="40" rx="12" fill="#0a7f94"/>
<path d="M510 320h110l60 70v80H510z" fill="#e8590c"/><path d="M530 335h80l40 50H530z" fill="#cfeaf5"/>
<circle cx="200" cy="475" r="38" fill="#2b2b2b"/><circle cx="200" cy="475" r="15" fill="#ccc"/><circle cx="600" cy="475" r="38" fill="#2b2b2b"/><circle cx="600" cy="475" r="15" fill="#ccc"/>
<rect x="150" y="190" width="90" height="70" fill="#c89a62" stroke="#8e6a38" stroke-width="4"/><rect x="250" y="210" width="70" height="50" fill="#d9ad74" stroke="#8e6a38" stroke-width="4"/>
<text x="165" y="278" font-size="22" fill="#fff" font-weight="800" font-family="Arial">KARAMAN</text>`,
  tesisat: (n) => `${sky('#d9f4f1', '#ffffff', n)}
<rect x="0" y="130" width="800" height="470" fill="#e4eef0"/>${Array.from({ length: 9 }, (_, i) => `<path d="M${i * 100} 130V600" stroke="#fff" stroke-width="3"/>`).join('')}
<path d="M80 250H420Q470 250 470 300V420" stroke="#b9c4c9" stroke-width="30" fill="none" stroke-linecap="round"/><path d="M80 250H420Q470 250 470 300V420" stroke="#e7eef1" stroke-width="10" fill="none" stroke-linecap="round"/>
<g transform="translate(470 420)"><rect x="-26" y="-14" width="52" height="28" fill="#0a7f94" rx="6"/></g>
<g transform="translate(540 215)"><path d="M0 40h80q30 0 30 30v20h-30V80H0z" fill="#aab6bc"/><rect x="-10" y="26" width="30" height="40" rx="6" fill="#8e9ba2"/><path d="M95 105q-12 28 0 36q12-8 0-36z" fill="#36b5c9"/></g>
${[0, 1, 2].map((i) => `<path d="M${635} ${160 + i * 70}q-9 20 0 28q9 -8 0-28z" fill="#6ec6e0" opacity="${0.9 - i * 0.2}"/>`).join('')}
<rect x="0" y="520" width="800" height="80" fill="#cdd9dc"/>`,
  foto: (n) => `${sky('#ffd7c2', '#ffeedd', n)}
<path d="M0 430Q200 400 400 430T800 420V600H0Z" fill="#f3d9a8"/><path d="M0 420Q200 390 400 420T800 410V440H0Z" fill="#7ec8e3" opacity=".7"/>
<g transform="translate(250 190)"><rect width="300" height="200" rx="26" fill="#2c3238"/><rect x="95" y="-28" width="110" height="40" rx="12" fill="#2c3238"/><circle cx="150" cy="105" r="76" fill="#4a525a"/><circle cx="150" cy="105" r="56" fill="#1b2025"/><circle cx="150" cy="105" r="34" fill="#264d73"/><circle cx="136" cy="92" r="10" fill="#fff" opacity=".7"/><rect x="245" y="20" width="36" height="22" rx="6" fill="#e8590c"/></g>
<g fill="#fff" opacity=".85"><circle cx="90" cy="150" r="5"/><circle cx="700" cy="250" r="7"/><circle cx="130" cy="300" r="4"/><circle cx="660" cy="170" r="4"/></g>
<path d="M120 560q40-60 80 0M210 560q40-60 80 0" stroke="#fff" stroke-width="6" fill="none" opacity=".7"/>`,
  ders: (n) => `${sky('#e4dcff', '#fff7ec', n)}
<rect x="90" y="120" width="620" height="300" rx="14" fill="#2d5a4a" stroke="#c89a62" stroke-width="14"/>
<text x="140" y="210" font-size="58" fill="#fff" font-family="Arial" font-weight="700">Hello! ✔</text><text x="140" y="290" font-size="40" fill="#e9f5ef" font-family="Arial">Past · Present · Future</text><path d="M140 330h300" stroke="#ffd36b" stroke-width="6"/>
<rect x="150" y="440" width="230" height="40" fill="#c0392b"/><rect x="160" y="480" width="210" height="36" fill="#2e86c1"/><rect x="170" y="516" width="190" height="34" fill="#f1c40f"/>
<g transform="translate(470 430) rotate(-6)"><rect width="150" height="100" rx="6" fill="#fff" stroke="#c8ccd0" stroke-width="3"/><path d="M75 0v100" stroke="#c8ccd0" stroke-width="3"/><path d="M15 25h45M15 45h45M90 25h45M90 45h45" stroke="#9aa3ab" stroke-width="4"/></g>`,
  marangoz: (n) => `${sky('#f5e7d3', '#fff8ee', n)}
<rect x="60" y="120" width="680" height="400" fill="#efe3cf"/>
<rect x="90" y="150" width="620" height="150" rx="8" fill="${['#f7f4ee', '#d9e6e3', '#e9d8c4'][n % 3]}" stroke="#c9bda8" stroke-width="4"/>${[0, 1, 2, 3].map((i) => `<rect x="${108 + i * 152}" y="168" width="140" height="114" rx="6" fill="none" stroke="#c9bda8" stroke-width="3"/><rect x="${240 + i * 152}" y="215" width="6" height="30" rx="3" fill="#8a6d46"/>`).join('')}
<rect x="90" y="360" width="620" height="160" rx="8" fill="${['#8a5a33', '#4d6b66', '#6a4a30'][n % 3]}"/>${[0, 1, 2].map((i) => `<rect x="${108 + i * 200}" y="378" width="184" height="124" rx="6" fill="none" stroke="#00000033" stroke-width="3"/><rect x="${190 + i * 200}" y="395" width="20" height="6" rx="3" fill="#e7d7b6"/>`).join('')}
<rect x="80" y="330" width="640" height="30" rx="6" fill="#d8cfbf"/>
<g transform="translate(560 270) rotate(-12)"><rect width="110" height="16" rx="4" fill="#9aa3ab"/><rect x="-30" y="-6" width="50" height="28" rx="8" fill="#e8590c"/></g>`,
  bahce: (n) => `${sky('#bfe6f2', '#f7f4dc', n)}
<rect x="0" y="380" width="800" height="220" fill="#5aa469"/><path d="M0 440Q200 410 400 440T800 430V600H0Z" fill="#478f57"/>
${[0, 1, 2, 3, 4].map((i) => `<g transform="translate(${90 + i * 150} ${300 + (i % 2) * 30})"><rect x="-6" y="40" width="12" height="90" fill="#7a5632"/><circle cx="0" cy="20" r="${52 + (i % 3) * 8}" fill="${['#2f8f4e', '#3ea35f', '#277a42'][i % 3]}"/></g>`).join('')}
${[0, 1, 2, 3, 4, 5].map((i) => `<g transform="translate(${70 + i * 125} ${500 + (i % 2) * 28})"><path d="M0 0v-30" stroke="#2f7d46" stroke-width="5"/><circle cx="0" cy="-36" r="11" fill="${['#e8590c', '#f5a623', '#d6336c'][i % 3]}"/></g>`).join('')}`,
  elektrik: (n) => `${sky('#2a3a52', '#58759c', n)}
<g transform="translate(400 300)"><circle r="130" fill="#ffd36b" opacity=".25"/><circle r="90" fill="#ffd36b" opacity=".35"/><path d="M0-80a62 62 0 0 1 36 112v30h-72v-30a62 62 0 0 1 36-112z" fill="#ffe08a"/><rect x="-34" y="70" width="68" height="14" rx="6" fill="#9aa3ab"/><rect x="-26" y="88" width="52" height="12" rx="6" fill="#7c858c"/></g>
<path d="M120 520L250 430L330 470L420 400" stroke="#ffd36b" stroke-width="8" fill="none" stroke-linecap="round" stroke-linejoin="round" opacity=".8"/>`,
};

function demoImage(theme, caption, n, { svg = false } = {}) {
  const real = realPhoto(theme, n);
  if (real) return real;
  if (!svg) return photoUrl(theme, n);
  const name = `demo-${theme}-${n}-${slugify(caption).slice(0, 20)}.svg`;
  const esc = (s) => s.replace(/[<>&"]/g, '');
  const body = (SCENES[theme] || SCENES.boya)(n);
  fs.writeFileSync(path.join(uploadDir, name), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 600">${body}
<rect y="510" width="800" height="90" fill="#06222c" opacity=".55"/>
<text x="36" y="565" font-size="32" fill="#fff" font-family="Segoe UI,Arial,sans-serif" font-weight="600">${esc(caption)}</text></svg>`);
  return name;
}

// Profil resmi: gerçek fotoğraf yoksa sayfada baş harfli logo gösterilir
function demoAvatar() { return null; }
function demoAvatarSvg(i) {
  const bgs = [['#0a7f94', '#36b5c9'], ['#e8590c', '#ffa94d'], ['#5f3dc4', '#9775fa'], ['#2b8a3e', '#69db7c'], ['#1c7ed6', '#74c0fc'], ['#c2255c', '#f783ac']];
  const skin = ['#f1c9a5', '#d9a47c', '#e8b98f', '#c68b62'][i % 4];
  const hair = ['#2b1d14', '#5a3a22', '#1c1c1c', '#8a5a33'][(i + 1) % 4];
  const [c1, c2] = bgs[i % bgs.length];
  const name = `demo-avatar-${i}.svg`;
  fs.writeFileSync(path.join(uploadDir, name), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient></defs>
<rect width="200" height="200" fill="url(#g)"/><circle cx="100" cy="85" r="38" fill="${skin}"/><path d="M62 82q4-42 38-42t38 42q-14-24-38-24t-38 24z" fill="${hair}"/>
<path d="M30 200q8-62 70-62t70 62z" fill="#fff" opacity=".92"/><path d="M82 140l18 22l18-22" fill="${skin}"/></svg>`);
  return name;
}

// Eski çizim (SVG) demo görsellerini gerçek fotoğraflarla değiştirir. Kullanıcı yüklemelerine dokunmaz.
function upgradeDemoPhotos(db) {
  const re = /^demo-([a-z]+)-(\d+)-.*\.svg$/;
  let n = 0;
  db.transaction(() => {
    for (const t of ['listing_photos', 'portfolio', 'review_photos']) {
      const up = db.prepare(`UPDATE ${t} SET filename=? WHERE id=?`);
      db.prepare(`SELECT id, filename FROM ${t} WHERE filename LIKE 'demo-%.svg'`).all().forEach((r) => {
        const m = re.exec(r.filename);
        if (m) { up.run(photoUrl(m[1], Number(m[2]) + r.id), r.id); n++; }
      });
    }
    n += db.prepare("UPDATE providers SET avatar=NULL WHERE avatar LIKE 'demo-avatar-%'").run().changes;
  })();
  return n;
}

module.exports = { demoImage, demoAvatar, demoAvatarSvg, upgradeDemoPhotos };
