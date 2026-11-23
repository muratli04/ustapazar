// Gerçekçi demo fotoğrafları (Unsplash lisansı: ticari kullanım serbest, atıf gerekmez).
// Görseller Unsplash CDN'inden boyutlandırılarak yüklenir; kendi fotoğraflarınızı yükledikçe bunlar kaybolur.
const U = 'https://images.unsplash.com/photo-';
const PHOTOS = {
  boya: ['1554995207-c18c203602cb', '1574359411659-15573a27fd0c', '1560184897-ae75f418493e', '1622250544703-997d69d856e3', '1613844044163-1ad2f2d0b152'],
  temizlik: ['1740657254989-42fe9c3b8cce', '1758273238415-01ec03d9ef27', '1686178827149-6d55c72d81df', '1563453392212-326f5e854473', '1585421514284-efb74c2b69ba', '1758273705438-2bb9e0eb21b7', '1713110824336-f78c320dcf8e', '1758272422155-d898efd14f81'],
  klima: ['1718203862467-c33159fdc504', '1700124113583-81aa99ea2aa2', '1761330440311-16e160cad236', '1691351582808-329cde17ffa2', '1667983453881-4992fe86ab1b', '1759772238012-9d5ad59ae637', '1762341123870-d706f257a12e', '1698479603408-1a66a6d9e80f'],
  solar: ['1624397640148-949b1732bb0a', '1763114613273-ec505136d03a', '1655300256335-beef51a914fe', '1583345237708-add35a664d77', '1694327671725-e2a81cda3436', '1637417494521-78b4d1d33029', '1780445392792-556e5609c5ab', '1780445392694-c95056ed12e2'],
  havuz: ['1613977257365-aaae5a9817ff', '1613490493576-7fde63acd811', '1596178067639-5c6e68aea6dc', '1692736933760-8a8a9b8c1b6f', '1720161263981-84281892ee4b', '1651108066220-f61c22fc281f', '1582610116397-edb318620f90', '1721989518229-3e84837fc398'],
  nakliyat: ['1730154838368-c37b1fdebcf6', '1766040923580-16ad32fae8b4', '1714647211902-bb711d643a17', '1757837593538-b4a8654132f1', '1624137527136-66e631bdaa0e', '1773625706534-4cfa0e74f229', '1663625318264-695d2d04f11a'],
  tesisat: ['1676210134188-4c05dd172f89', '1768321913920-d3ac011e0683', '1749532125405-70950966b0e5', '1768321918210-a775e4c88f08', '1558618666-fcd25c85cd64', '1542013936693-884638332954', '1761758674188-2b8e4c89c5e2', '1620653713380-7a34b773fef8'],
  foto: ['1519741497674-611481863552', '1758810409996-583f3bad7d51', '1623783356340-95375aac85ce', '1622277430358-f4d134452e2e', '1519741196428-6a2175fa2557', '1630526720753-aa4e71acf67d', '1769635177236-116c95222fab', '1757647630063-dd5cd82271f3'],
  ders: ['1454165804606-c3d57bc86b40', '1758270704262-ecc82b23dc37', '1580894732444-8ecded7900cd', '1509062522246-3755977927d7', '1517245386807-bb43f82c33c4', '1758687126375-e2c1683219e9', '1653276071161-379c70560951', '1583468982228-19f19164aee2'],
  marangoz: ['1600489000022-c2086d79f9d4', '1484154218962-a197022b5858', '1622372738946-62e02505feb3', '1602028915047-37269d1a73f7', '1507089947368-19c1da9775ae', '1601760561441-16420502c7e0', '1771888703722-ee7ad9143a67', '1774578341941-cd784a0d41eb'],
};
PHOTOS.bahce = PHOTOS.havuz;
PHOTOS.elektrik = PHOTOS.tesisat;

function photoUrl(theme, n) {
  const list = PHOTOS[theme] || PHOTOS.boya;
  return U + list[n % list.length];
}

module.exports = { PHOTOS, photoUrl, U };

// Kategori -> fotoğraf teması (ana sayfa ve hizmet kartları için)
const CAT_THEME = {
  'ev-temizligi': 'temizlik', 'villa-temizligi': 'temizlik', 'ofis-temizligi': 'temizlik', 'koltuk-yikama': 'temizlik', 'hasere-ilaclama': 'temizlik',
  'boya-badana': 'boya', 'fayans-doseme': 'boya', alcipan: 'boya', 'cati-ve-yalitim': 'solar',
  'mutfak-dolabi': 'marangoz', marangoz: 'marangoz', 'aluminyum-dograma': 'marangoz',
  'tesisat-su': 'tesisat', 'su-tanki-ve-hidrofor': 'tesisat', elektrikci: 'tesisat',
  'klima-montaj-ve-servis': 'klima', 'jenerator-ve-ups': 'klima', 'gunes-enerjisi-solar': 'solar',
  'havuz-bakimi': 'havuz', 'bahce-ve-peyzaj': 'havuz', 'agac-budama': 'havuz',
  'evden-eve-nakliyat': 'nakliyat', 'pikap-nakliye': 'nakliyat',
  'ingilizce-ozel-ders': 'ders', 'matematik-ozel-ders': 'ders', 'gitar-dersi': 'ders', 'bilgisayar-tamiri': 'ders',
  'dugun-fotografcisi': 'foto', dj: 'foto',
};
// Sabit seçim: aynı kategori hep aynı fotoğrafı alır
const FIXED = { 'klima-montaj-ve-servis': 0, 'gunes-enerjisi-solar': 2, 'havuz-bakimi': 1, 'boya-badana': 0, 'villa-temizligi': 1, 'evden-eve-nakliyat': 1, 'tesisat-su': 0, 'mutfak-dolabi': 0, 'dugun-fotografcisi': 0, 'ingilizce-ozel-ders': 1, 'ev-temizligi': 4, 'bahce-ve-peyzaj': 6 };
function catPhoto(slug) {
  const theme = CAT_THEME[slug];
  if (!theme) return null;
  const n = slug in FIXED ? FIXED[slug] : [...slug].reduce((a, c) => a + c.charCodeAt(0), 0);
  return photoUrl(theme, n);
}
module.exports.catPhoto = catPhoto;
module.exports.catThemeOf = (slug) => CAT_THEME[slug];

// Kıbrıs manzaraları (arka planlar ve şehir kartları için)
const CY = {
  girne: U + '1677023484291-005b9840132f', marina: U + '1710106830419-19efc1fa541c', sahil: U + '1710106793368-82f483165c7f',
  lefkosa: U + '1710106830389-884b12142161', bellapais: U + '1747551260851-71422636d928', bellapaisKemer: U + '1745236469243-80578f9be157',
  gazimagusa: U + '1689477602442-8c8a3e785143', magusaSahil: U + '1680184698969-804ba925691c', lefke: U + '1680184225009-af5faf076974',
  iskele: U + '1659513350307-08855980fd3f', guzelyurt: U + '1710106870929-c54d963f7ebb',
};
module.exports.CY = CY;
