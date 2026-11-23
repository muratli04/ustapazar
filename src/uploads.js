// Fotoğraf yükleme ortak yardımcıları (ilan fotoğrafları, portföy, profil resmi)
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const { uploadDir } = require('./db');

const EXT = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' };

function makeUpload(maxFiles) {
  return multer({
    storage: multer.diskStorage({
      destination: uploadDir,
      filename: (req, file, cb) => cb(null, crypto.randomBytes(16).toString('hex') + EXT[file.mimetype]),
    }),
    limits: { fileSize: 6 * 1024 * 1024, files: maxFiles },
    fileFilter: (req, file, cb) => cb(null, Object.hasOwn(EXT, file.mimetype)),
  });
}

// Dosyanın gerçekten resim olduğunu ilk baytlardan kontrol et
function isRealImage(file) {
  const b = Buffer.alloc(12);
  const fd = fs.openSync(file, 'r'); fs.readSync(fd, b, 0, 12, 0); fs.closeSync(fd);
  return (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) || b.toString('hex', 0, 8) === '89504e470d0a1a0a' || (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP');
}

const removeFile = (name) => { if (name && !name.startsWith('demo-') && !/^https?:/.test(name)) fs.unlink(path.join(uploadDir, name), () => {}); };

module.exports = { makeUpload, isRealImage, removeFile };
