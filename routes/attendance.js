const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { get, all, run } = require('../db');
const { authenticate, authorize } = require('../middleware/auth');
const { auditLog } = require('../middleware/audit');
const { validateLocation } = require('../services/gpsService');
const { sendAttendanceNotification, sendCorrectionNotification } = require('../services/notificationService');

const router = express.Router();

const isVercel = !!process.env.VERCEL;
const uploadBase = isVercel ? '/tmp' : path.join(__dirname, '..', 'public');
const uploadDir = path.join(uploadBase, 'uploads', 'attendance');
if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadDir),
  filename: (req, file, cb) => cb(null, `att_${Date.now()}_${Math.random().toString(36).substring(2, 8)}.jpg`)
});
const upload = multer({ storage, limits: { fileSize: 5 * 1024 * 1024 } });

router.use(authenticate);

async function getTimeStatus(schoolId, type) {
  const now = new Date();
  const timeStr = now.toTimeString().substring(0, 5);

  if (type === 'check_in') {
    const start = (await get("SELECT config_value FROM system_configs WHERE school_id = ? AND config_key = 'check_in_start'", [schoolId]))?.config_value || '06:30';
    const end = (await get("SELECT config_value FROM system_configs WHERE school_id = ? AND config_key = 'check_in_end'", [schoolId]))?.config_value || '08:00';
    const lateThreshold = parseInt((await get("SELECT config_value FROM system_configs WHERE school_id = ? AND config_key = 'late_threshold_minutes'", [schoolId]))?.config_value || '30');

    if (timeStr < start) return { allowed: false, status: 'rejected', message: 'Belum waktunya absen masuk', code: 'TIME-003' };
    if (timeStr >= start && timeStr <= end) return { allowed: true, status: 'hadir', message: 'Tepat waktu' };

    const endTime = new Date(`2000-01-01T${end}:00`);
    const nowTime = new Date(`2000-01-01T${timeStr}:00`);
    const diffMin = (nowTime - endTime) / 60000;

    if (diffMin <= lateThreshold) return { allowed: true, status: 'terlambat', message: `Terlambat ${Math.round(diffMin)} menit` };
    return { allowed: false, status: 'rejected', message: 'Waktu absensi masuk telah berakhir', code: 'TIME-001' };
  }

  if (type === 'check_out') {
    const start = (await get("SELECT config_value FROM system_configs WHERE school_id = ? AND config_key = 'check_out_start'", [schoolId]))?.config_value || '15:00';
    const end = (await get("SELECT config_value FROM system_configs WHERE school_id = ? AND config_key = 'check_out_end'", [schoolId]))?.config_value || '18:00';

    if (timeStr < start) return { allowed: false, status: 'rejected', message: 'Belum waktunya absensi pulang', code: 'TIME-002' };
    if (timeStr > end) return { allowed: false, status: 'rejected', message: 'Waktu absensi pulang telah berakhir', code: 'TIME-001' };
    return { allowed: true, status: 'hadir', message: 'Absensi pulang' };
  }
}

router.post('/checkin', upload.single('photo'), async (req, res) => {
  const { lat, lon, accuracy, similarity_score, liveness_passed } = req.body;

  if (lat === undefined || lat === null || lon === undefined || lon === null) {
    return res.status(400).json({ success: false, message: 'Koordinat GPS diperlukan', code: 'GPS-001' });
  }

  const schoolId = req.user.school_id || 1;
  const school = await get('SELECT id, lat, lon, radius FROM schools WHERE id = ?', [schoolId]);
  if (!school) return res.status(500).json({ success: false, message: 'Konfigurasi sekolah tidak ditemukan' });

  const minAccuracy = parseInt(
    (await get("SELECT config_value FROM system_configs WHERE school_id = ? AND config_key = 'gps_accuracy_min'", [schoolId]))?.config_value || '20'
  );

  const gpsResult = validateLocation(
    parseFloat(lat), parseFloat(lon), parseFloat(accuracy || 0),
    school.lat, school.lon, school.radius, minAccuracy
  );

  if (!gpsResult.valid) {
    return res.status(400).json({
      success: false,
      message: gpsResult.errors.map(e => e.message).join('. '),
      errors: gpsResult.errors,
      distance: gpsResult.distance
    });
  }

  const existingCheckin = await get(
    "SELECT id FROM attendance_logs WHERE user_id = ? AND date(timestamp) = CURRENT_DATE AND type = 'check_in'",
    [req.user.id]
  );

  if (existingCheckin) {
    return res.status(400).json({ success: false, message: 'Anda sudah melakukan absensi masuk hari ini', code: 'ATT-001' });
  }

  const timeStatus = await getTimeStatus(schoolId, 'check_in');
  if (!timeStatus.allowed) {
    return res.status(400).json({ success: false, message: timeStatus.message, code: timeStatus.code });
  }

  const photoUrl = req.file ? `/uploads/attendance/${req.file.filename}` : null;
  const score = parseFloat(similarity_score || 0);
  const liveness = liveness_passed === 'true' || liveness_passed === true;

  const result = await run(
    `INSERT INTO attendance_logs (user_id, class_id, type, status, lat, lon, accuracy, distance, similarity_score, liveness_passed, photo_url, device_id)
     VALUES (?, ?, 'check_in', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [req.user.id, req.user.class_id, timeStatus.status,
     parseFloat(lat), parseFloat(lon), parseFloat(accuracy || 0),
     gpsResult.distance, score, liveness ? 1 : 0, photoUrl, req.body.device_id || null]
  );

  const timestamp = new Date().toISOString();

  sendAttendanceNotification(req.user.id, req.user.name, 'check_in', timeStatus.status, timestamp);

  auditLog(req.user.id, 'CHECK_IN', 'attendance', result.lastInsertRowid,
    { status: timeStatus.status, distance: gpsResult.distance, lat, lon }, req.ip, req.headers['user-agent']);

  if (global.io) {
    global.io.emit('new-attendance', {
      studentId: req.user.nis, studentName: req.user.name, classId: req.user.class_id,
      status: timeStatus.status, timestamp, distance: gpsResult.distance,
      similarityScore: score, lat: parseFloat(lat), lon: parseFloat(lon)
    });
  }

  res.json({
    success: true,
    message: `Absensi masuk berhasil! Status: ${timeStatus.status}`,
    data: { id: result.lastInsertRowid, type: 'check_in', status: timeStatus.status, distance: gpsResult.distance, timestamp }
  });
});

router.post('/checkout', upload.single('photo'), async (req, res) => {
  const { lat, lon, accuracy } = req.body;
  if (lat === undefined || lat === null || lon === undefined || lon === null) {
    return res.status(400).json({ success: false, message: 'Koordinat GPS diperlukan', code: 'GPS-001' });
  }

  const existingCheckin = await get(
    "SELECT id FROM attendance_logs WHERE user_id = ? AND date(timestamp) = CURRENT_DATE AND type = 'check_in'",
    [req.user.id]
  );

  if (!existingCheckin) {
    return res.status(400).json({ success: false, message: 'Anda belum melakukan absensi masuk hari ini', code: 'ATT-003' });
  }

  const existingCheckout = await get(
    "SELECT id FROM attendance_logs WHERE user_id = ? AND date(timestamp) = CURRENT_DATE AND type = 'check_out'",
    [req.user.id]
  );

  if (existingCheckout) {
    return res.status(400).json({ success: false, message: 'Anda sudah melakukan absensi pulang hari ini', code: 'ATT-002' });
  }

  const schoolId = req.user.school_id || 1;
  const school = await get('SELECT id, lat, lon, radius FROM schools WHERE id = ?', [schoolId]);

  const minAccuracy = parseInt(
    (await get("SELECT config_value FROM system_configs WHERE school_id = ? AND config_key = 'gps_accuracy_min'", [schoolId]))?.config_value || '20'
  );

  const gpsResult = validateLocation(parseFloat(lat), parseFloat(lon), parseFloat(accuracy || 0), school.lat, school.lon, school.radius, minAccuracy);

  if (!gpsResult.valid) {
    return res.status(400).json({ success: false, message: gpsResult.errors.map(e => e.message).join('. '), errors: gpsResult.errors, distance: gpsResult.distance });
  }

  const timeStatus = await getTimeStatus(schoolId, 'check_out');
  if (!timeStatus.allowed) {
    return res.status(400).json({ success: false, message: timeStatus.message, code: timeStatus.code });
  }

  const photoUrl = req.file ? `/uploads/attendance/${req.file.filename}` : null;
  const score = parseFloat(req.body.similarity_score || 0);
  const liveness = req.body.liveness_passed === 'true' || req.body.liveness_passed === true;

  const result = await run(
    `INSERT INTO attendance_logs (user_id, class_id, type, status, lat, lon, accuracy, distance, similarity_score, liveness_passed, photo_url, device_id)
     VALUES (?, ?, 'check_out', 'hadir', ?, ?, ?, ?, ?, ?, ?, ?)`,
    [req.user.id, req.user.class_id, parseFloat(lat), parseFloat(lon), parseFloat(accuracy || 0),
     gpsResult.distance, score, liveness ? 1 : 0, photoUrl, req.body.device_id || null]
  );

  const timestamp = new Date().toISOString();
  sendAttendanceNotification(req.user.id, req.user.name, 'check_out', 'hadir', timestamp);

  auditLog(req.user.id, 'CHECK_OUT', 'attendance', result.lastInsertRowid,
    { distance: gpsResult.distance, lat, lon }, req.ip, req.headers['user-agent']);

  if (global.io) {
    global.io.emit('new-attendance', {
      studentId: req.user.nis, studentName: req.user.name, classId: req.user.class_id,
      status: 'check_out', timestamp, distance: gpsResult.distance
    });
  }

  res.json({
    success: true, message: 'Absensi pulang berhasil!',
    data: { id: result.lastInsertRowid, type: 'check_out', status: 'hadir', distance: gpsResult.distance, timestamp }
  });
});

router.get('/today', authenticate, async (req, res) => {
  const checkin = await get(
    "SELECT * FROM attendance_logs WHERE user_id = ? AND date(timestamp) = CURRENT_DATE AND type = 'check_in'",
    [req.user.id]
  );
  const checkout = await get(
    "SELECT * FROM attendance_logs WHERE user_id = ? AND date(timestamp) = CURRENT_DATE AND type = 'check_out'",
    [req.user.id]
  );

  const school = await get('SELECT lat, lon, radius FROM schools WHERE id = ?', [req.user.school_id || 1]);

  res.json({
    success: true,
    data: {
      checkedIn: !!checkin, checkedOut: !!checkout, checkIn: checkin, checkOut: checkout,
      schoolLocation: school ? { lat: school.lat, lon: school.lon, radius: school.radius } : null
    }
  });
});

router.get('/history', authenticate, async (req, res) => {
  const { month, year, page = 1, limit = 30 } = req.query;
  const targetYear = year || new Date().getFullYear();
  const targetMonth = month || (new Date().getMonth() + 1);

  const pageNum = Math.max(1, parseInt(page) || 1);
  const limitNum = Math.max(1, parseInt(limit) || 30);
  const offset = (pageNum - 1) * limitNum;

  const logs = await all(`
    SELECT al.*,
      CASE WHEN al.lat IS NOT NULL THEN
        (SELECT ROUND(AVG(distance), 1) FROM attendance_logs WHERE user_id = ? AND date(timestamp) = date(al.timestamp) AND type = 'check_in')
      ELSE NULL END as avg_distance
    FROM attendance_logs al
    WHERE al.user_id = ?
      AND EXTRACT(MONTH FROM al.timestamp) = ?
      AND EXTRACT(YEAR FROM al.timestamp) = ?
    ORDER BY al.timestamp DESC
    LIMIT ? OFFSET ?
  `, [req.user.id, req.user.id, parseInt(targetMonth), parseInt(targetYear), limitNum, offset]);

  const total = await get(
    "SELECT COUNT(*) as count FROM attendance_logs WHERE user_id = ? AND EXTRACT(MONTH FROM timestamp) = ? AND EXTRACT(YEAR FROM timestamp) = ?",
    [req.user.id, parseInt(targetMonth), parseInt(targetYear)]
  );

  res.json({ success: true, data: logs, total: total.count });
});

router.get('/stats', authenticate, async (req, res) => {
  const { month, year } = req.query;
  const targetYear = year || new Date().getFullYear();
  const targetMonth = month || (new Date().getMonth() + 1);

  const stats = await get(`
    SELECT
      COUNT(DISTINCT date(timestamp)) as total_days,
      SUM(CASE WHEN type = 'check_in' THEN 1 ELSE 0 END) as total_checkins,
      SUM(CASE WHEN type = 'check_in' AND status = 'hadir' THEN 1 ELSE 0 END) as on_time,
      SUM(CASE WHEN type = 'check_in' AND status = 'terlambat' THEN 1 ELSE 0 END) as late,
      SUM(CASE WHEN type = 'check_in' AND status = 'izin' THEN 1 ELSE 0 END) as izin,
      SUM(CASE WHEN type = 'check_in' AND status = 'sakit' THEN 1 ELSE 0 END) as sakit,
      ROUND(AVG(CASE WHEN distance IS NOT NULL THEN distance ELSE NULL END), 1) as avg_distance
    FROM attendance_logs
    WHERE user_id = ? AND EXTRACT(MONTH FROM timestamp) = ? AND EXTRACT(YEAR FROM timestamp) = ?
  `, [req.user.id, parseInt(targetMonth), parseInt(targetYear)]);

  const daysInMonth = new Date(parseInt(targetYear), parseInt(targetMonth), 0).getDate();
  const alpha = daysInMonth - (stats.total_days || 0);

  res.json({
    success: true,
    data: {
      ...stats, alpha: Math.max(0, alpha), total_days: daysInMonth,
      attendance_rate: daysInMonth > 0 ? Math.round(((stats.total_checkins || 0) / daysInMonth) * 100) : 0
    }
  });
});

router.post('/correction', authenticate, async (req, res) => {
  const { type, reason, attendance_id } = req.body;
  if (!type || !reason) {
    return res.status(400).json({ success: false, message: 'Jenis dan alasan koreksi wajib diisi' });
  }

  const result = await run(
    'INSERT INTO attendance_corrections (user_id, attendance_id, type, reason) VALUES (?, ?, ?, ?)',
    [req.user.id, attendance_id || null, type, reason]
  );

  auditLog(req.user.id, 'CORRECTION_REQUEST', 'correction', result.lastInsertRowid,
    { type, reason }, req.ip, req.headers['user-agent']);

  res.status(201).json({ success: true, message: 'Pengajuan koreksi berhasil dikirim', data: { id: result.lastInsertRowid } });
});

router.get('/corrections', authenticate, async (req, res) => {
  const corrections = await all(`
    SELECT ac.*, u.name as reviewer_name
    FROM attendance_corrections ac
    LEFT JOIN users u ON ac.reviewed_by = u.id
    WHERE ac.user_id = ?
    ORDER BY ac.created_at DESC LIMIT 20
  `, [req.user.id]);
  res.json({ success: true, data: corrections });
});

router.get('/corrections/pending', authorize('school_admin', 'teacher'), async (req, res) => {
  const corrections = await all(`
    SELECT ac.*, u.name as student_name, u.nis, u.class_id, c.name as class_name
    FROM attendance_corrections ac
    JOIN users u ON ac.user_id = u.id
    LEFT JOIN classes c ON u.class_id = c.id
    WHERE ac.status = 'pending'
    ORDER BY ac.created_at DESC
  `);
  res.json({ success: true, data: corrections });
});

router.put('/corrections/:id', authorize('school_admin', 'teacher'), async (req, res) => {
  const { status, review_notes } = req.body;
  if (!status || !['approved', 'rejected'].includes(status)) {
    return res.status(400).json({ success: false, message: 'Status harus approved atau rejected' });
  }

  const correction = await get('SELECT * FROM attendance_corrections WHERE id = ?', [req.params.id]);
  if (!correction) return res.status(404).json({ success: false, message: 'Koreksi tidak ditemukan' });

  await run("UPDATE attendance_corrections SET status = ?, review_notes = ?, reviewed_by = ?, updated_at = NOW() WHERE id = ?",
    [status, review_notes || null, req.user.id, req.params.id]);

  sendCorrectionNotification(correction.user_id, correction.id, status, review_notes);

  auditLog(req.user.id, 'CORRECTION_REVIEW', 'correction', req.params.id,
    { status, review_notes }, req.ip, req.headers['user-agent']);

  res.json({ success: true, message: `Koreksi ${status === 'approved' ? 'disetujui' : 'ditolak'}` });
});

router.get('/class/:classId', authorize('school_admin', 'teacher'), async (req, res) => {
  const today = await all(`
    SELECT u.id, u.nis, u.name, u.photo_url,
      (SELECT status FROM attendance_logs WHERE user_id = u.id AND date(timestamp) = CURRENT_DATE AND type = 'check_in') as checkin_status,
      (SELECT timestamp FROM attendance_logs WHERE user_id = u.id AND date(timestamp) = CURRENT_DATE AND type = 'check_in') as checkin_time,
      (SELECT distance FROM attendance_logs WHERE user_id = u.id AND date(timestamp) = CURRENT_DATE AND type = 'check_in') as checkin_distance,
      (SELECT timestamp FROM attendance_logs WHERE user_id = u.id AND date(timestamp) = CURRENT_DATE AND type = 'check_out') as checkout_time,
      (SELECT similarity_score FROM attendance_logs WHERE user_id = u.id AND date(timestamp) = CURRENT_DATE AND type = 'check_in') as similarity_score,
      (SELECT COUNT(*) FROM attendance_logs WHERE user_id = u.id AND date(timestamp) = CURRENT_DATE) as has_attendance
    FROM users u
    WHERE u.class_id = ? AND u.role = 'student'
    ORDER BY u.name
  `, [req.params.classId]);

  res.json({ success: true, data: today });
});

router.get('/class/:classId/monthly', authorize('school_admin', 'teacher'), async (req, res) => {
  const { month, year } = req.query;
  const targetYear = year || new Date().getFullYear();
  const targetMonth = month || (new Date().getMonth() + 1);

  const data = await all(`
    SELECT u.id, u.nis, u.name,
      COUNT(DISTINCT date(al.timestamp)) as total_attendance,
      SUM(CASE WHEN al.status = 'hadir' THEN 1 ELSE 0 END) as hadir,
      SUM(CASE WHEN al.status = 'terlambat' THEN 1 ELSE 0 END) as terlambat,
      ROUND(AVG(al.similarity_score), 1) as avg_similarity
    FROM users u
    LEFT JOIN attendance_logs al ON u.id = al.user_id
      AND EXTRACT(MONTH FROM al.timestamp) = ? AND EXTRACT(YEAR FROM al.timestamp) = ?
    WHERE u.class_id = ? AND u.role = 'student'
    GROUP BY u.id, u.nis, u.name
    ORDER BY u.name
  `, [parseInt(targetMonth), parseInt(targetYear), req.params.classId]);

  res.json({ success: true, data });
});

module.exports = router;
