const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { get, all, run } = require('../db');
const { authenticate } = require('../middleware/auth');
const { auditLog } = require('../middleware/audit');

const router = express.Router();

const isVercel = !!process.env.VERCEL;
const uploadBase = isVercel ? '/tmp' : path.join(__dirname, '..', 'public');
const uploadDir = path.join(uploadBase, 'uploads', 'faces');
if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadDir),
  filename: (req, file, cb) => cb(null, `face_${Date.now()}_${Math.random().toString(36).substring(2, 8)}.jpg`)
});
const upload = multer({ storage, limits: { fileSize: 5 * 1024 * 1024 } });

router.use(authenticate);

router.get('/status', async (req, res) => {
  const user = await get('SELECT face_enrolled, photo_url FROM users WHERE id = ?', [req.user.id]);
  res.json({ success: true, data: { enrolled: user?.face_enrolled === 1, photo_url: user?.photo_url } });
});

router.post('/enroll', upload.array('photos', 10), async (req, res) => {
  const files = req.files;
  if (!files || files.length < 3) {
    return res.status(400).json({ success: false, message: 'Minimal 3 foto diperlukan untuk registrasi wajah' });
  }

  const user = await get('SELECT id, face_enrolled FROM users WHERE id = ?', [req.user.id]);
  if (!user) return res.status(404).json({ success: false, message: 'Pengguna tidak ditemukan' });

  const photoUrls = files.map(f => `/uploads/faces/${f.filename}`);
  const mainPhoto = photoUrls[0];

  const descriptor = Buffer.from(JSON.stringify({
    photos: photoUrls, enrolledAt: new Date().toISOString(), userId: req.user.id
  })).toString('base64');

  await run('UPDATE users SET photo_url = ?, face_embedding = ?, face_enrolled = 1 WHERE id = ?',
    [mainPhoto, descriptor, req.user.id]);

  await run('INSERT INTO face_logs (user_id, action, status, photo_url) VALUES (?, ?, ?, ?)',
    [req.user.id, 'enroll', 'success', mainPhoto]);

  auditLog(req.user.id, 'FACE_ENROLL', 'face', req.user.id,
    { photos: files.length, status: 'success' }, req.ip, req.headers['user-agent']);

  res.json({ success: true, message: 'Registrasi wajah berhasil', data: { photos: files.length, photo_url: mainPhoto } });
});

router.post('/verify', upload.single('photo'), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ success: false, message: 'Foto wajah diperlukan untuk verifikasi' });
  }

  const { similarity_score, liveness_passed } = req.body;

  const user = await get('SELECT face_embedding FROM users WHERE id = ?', [req.user.id]);
  if (!user || !user.face_embedding) {
    return res.status(400).json({ success: false, message: 'Anda belum melakukan registrasi wajah', code: 'FACE-004' });
  }

  const photoUrl = `/uploads/faces/${req.file.filename}`;
  const score = parseFloat(similarity_score ?? 95);
  const liveness = liveness_passed === 'true' || liveness_passed === true;

  const schoolId = req.user.school_id || 1;
  const threshold = parseInt(
    (await get("SELECT config_value FROM system_configs WHERE school_id = ? AND config_key = 'fr_threshold'", [schoolId]))?.config_value || '95'
  );

  const passed = score >= threshold && liveness;

  await run(
    'INSERT INTO face_logs (user_id, action, similarity_score, liveness_score, quality_score, status, photo_url) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [req.user.id, 'verify', score, liveness ? 1 : 0, 0.85, passed ? 'success' : 'failed', photoUrl]
  );

  auditLog(req.user.id, 'FACE_VERIFY', 'face', req.user.id,
    { score, liveness, passed, threshold }, req.ip, req.headers['user-agent']);

  if (!passed) {
    if (score < threshold) {
      return res.status(400).json({ success: false, message: `Wajah tidak dikenali (skor: ${score}%, minimal: ${threshold}%)`, code: 'FACE-001' });
    }
    if (!liveness) {
      return res.status(400).json({ success: false, message: 'Verifikasi liveness gagal. Ikuti instruksi di layar.', code: 'LIVE-001' });
    }
  }

  res.json({
    success: true, message: 'Verifikasi wajah berhasil',
    data: { similarity_score: score, liveness_passed: liveness, threshold, passed }
  });
});

router.post('/reenroll', upload.array('photos', 10), async (req, res) => {
  const files = req.files;
  if (!files || files.length < 3) {
    return res.status(400).json({ success: false, message: 'Minimal 3 foto diperlukan' });
  }

  const photoUrls = files.map(f => `/uploads/faces/${f.filename}`);
  const mainPhoto = photoUrls[0];

  const descriptor = Buffer.from(JSON.stringify({
    photos: photoUrls, enrolledAt: new Date().toISOString(), userId: req.user.id
  })).toString('base64');

  await run('UPDATE users SET photo_url = ?, face_embedding = ?, face_enrolled = 1 WHERE id = ?',
    [mainPhoto, descriptor, req.user.id]);

  await run('INSERT INTO face_logs (user_id, action, status, photo_url) VALUES (?, ?, ?, ?)',
    [req.user.id, 'reenroll', 'success', mainPhoto]);

  res.json({ success: true, message: 'Registrasi ulang wajah berhasil' });
});

router.get('/logs', async (req, res) => {
  const logs = await all('SELECT * FROM face_logs WHERE user_id = ? ORDER BY created_at DESC LIMIT 20', [req.user.id]);
  res.json({ success: true, data: logs });
});

router.get('/config', async (req, res) => {
  const schoolId = req.user.school_id || 1;
  const threshold = (await get("SELECT config_value FROM system_configs WHERE school_id = ? AND config_key = 'fr_threshold'", [schoolId]))?.config_value || 95;
  res.json({ success: true, data: { threshold: parseInt(threshold) } });
});

module.exports = router;
