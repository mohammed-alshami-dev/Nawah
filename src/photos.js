// Profile photos: stored in PostgreSQL (no persistent disk on the host), served only to people who share a team.
// The version of each photo is kept in memory so every page can show it without another query.
const { db } = require('./db');

const MAX_PHOTO_BYTES = 1024 * 1024;
const versions = new Map(); // user id -> version (the time it was saved)

// the type comes from the first bytes, never from the browser
function photoType(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf.slice(0, 4).toString('latin1') === 'RIFF' && buf.slice(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}
async function loadPhotoVersions() {
  versions.clear();
  for (const r of await db.prepare('SELECT user_id,updated_at FROM user_photos').all()) versions.set(r.user_id, Number(r.updated_at));
}
async function savePhoto(userId, mime, data) {
  const now = Date.now();
  await db.prepare(`INSERT INTO user_photos(user_id,mime,data,updated_at) VALUES(?,?,?,?)
    ON CONFLICT(user_id) DO UPDATE SET mime=excluded.mime, data=excluded.data, updated_at=excluded.updated_at`).run(userId, mime, data, now);
  versions.set(userId, now);
}
async function deletePhoto(userId) {
  await db.prepare('DELETE FROM user_photos WHERE user_id=?').run(userId);
  versions.delete(userId);
}
const photoUrl = (userId) => versions.has(userId) ? `/users/${userId}/photo?v=${versions.get(userId)}` : null;

module.exports = { MAX_PHOTO_BYTES, photoType, loadPhotoVersions, savePhoto, deletePhoto, photoUrl };
