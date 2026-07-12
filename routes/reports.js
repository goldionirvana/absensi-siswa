const express = require('express');
const { get, all, run } = require('../db');
const { authenticate, authorize } = require('../middleware/auth');

const router = express.Router();

router.use(authenticate);

router.get('/daily', authorize('super_admin', 'school_admin', 'teacher'), async (req, res) => {
  const { date, school_id, class_id } = req.query;
  const targetDate = date || new Date().toISOString().split('T')[0];
  const schoolId = school_id || req.user.school_id || 1;

  let query = `
    SELECT
      COUNT(DISTINCT u.id) as total_students,
      COUNT(DISTINCT CASE WHEN al.type = 'check_in' AND date(al.timestamp) = ? THEN al.user_id END) as hadir,
      COUNT(DISTINCT CASE WHEN al.type = 'check_in' AND date(al.timestamp) = ? AND al.status = 'terlambat' THEN al.user_id END) as terlambat,
      ROUND(AVG(CASE WHEN al.type = 'check_in' AND date(al.timestamp) = ? THEN al.distance END), 1) as avg_distance,
      ROUND(AVG(CASE WHEN al.type = 'check_in' AND date(al.timestamp) = ? THEN al.similarity_score END), 1) as avg_similarity
    FROM users u
    LEFT JOIN attendance_logs al ON u.id = al.user_id
    WHERE u.role = 'student' AND u.school_id = ?
  `;
  const params = [targetDate, targetDate, targetDate, targetDate, schoolId];

  if (class_id) {
    query += ' AND u.class_id = ?';
    params.push(class_id);
  }

  if (req.user.role === 'teacher') {
    query += ' AND (u.class_id IN (SELECT id FROM classes WHERE homeroom_teacher_id = ?))';
    params.push(req.user.id);
  }

  const stats = await get(query, params);
  res.json({ success: true, data: stats, date: targetDate });
});

router.get('/monthly', authorize('super_admin', 'school_admin', 'teacher'), async (req, res) => {
  const { month, year, school_id } = req.query;
  const targetYear = year || new Date().getFullYear();
  const targetMonth = month || (new Date().getMonth() + 1);

  const data = await all(`
    SELECT
      date(al.timestamp) as date,
      COUNT(DISTINCT CASE WHEN al.type = 'check_in' THEN al.user_id END) as checkins,
      SUM(CASE WHEN al.type = 'check_in' AND al.status = 'terlambat' THEN 1 ELSE 0 END) as terlambat,
      ROUND(AVG(CASE WHEN al.type = 'check_in' THEN al.distance END), 1) as avg_distance
    FROM attendance_logs al
    JOIN users u ON al.user_id = u.id
    WHERE u.role = 'student' AND u.school_id = ?
      AND EXTRACT(MONTH FROM al.timestamp) = ? AND EXTRACT(YEAR FROM al.timestamp) = ?
    GROUP BY date(al.timestamp)
    ORDER BY date ASC
  `, [school_id || req.user.school_id || 1, parseInt(targetMonth), parseInt(targetYear)]);

  res.json({ success: true, data });
});

router.get('/student/:studentId', authorize('super_admin', 'school_admin', 'teacher'), async (req, res) => {
  const { month, year } = req.query;
  const targetYear = year || new Date().getFullYear();
  const targetMonth = month || (new Date().getMonth() + 1);

  const logs = await all(`
    SELECT date(al.timestamp) as date,
      MAX(CASE WHEN al.type = 'check_in' THEN CAST(al.timestamp AS TIME) END) as checkin_time,
      MAX(CASE WHEN al.type = 'check_out' THEN CAST(al.timestamp AS TIME) END) as checkout_time,
      MAX(CASE WHEN al.type = 'check_in' THEN al.status END) as status,
      MAX(CASE WHEN al.type = 'check_in' THEN al.distance END) as distance
    FROM attendance_logs al
    WHERE al.user_id = ? AND EXTRACT(MONTH FROM al.timestamp) = ? AND EXTRACT(YEAR FROM al.timestamp) = ?
    GROUP BY date(al.timestamp)
    ORDER BY date ASC
  `, [req.params.studentId, parseInt(targetMonth), parseInt(targetYear)]);

  const student = await get('SELECT name, nis, class_id FROM users WHERE id = ?', [req.params.studentId]);

  res.json({ success: true, data: { student, attendance: logs } });
});

router.get('/summary', authorize('super_admin', 'school_admin'), async (req, res) => {
  const { school_id } = req.query;
  const schoolId = school_id || req.user.school_id || 1;

  const summary = await all(`
    SELECT
      u.nis, u.name, c.name as class_name,
      (SELECT status FROM attendance_logs WHERE user_id = u.id AND date(timestamp) = CURRENT_DATE AND type = 'check_in') as status,
      (SELECT CAST(timestamp AS TIME) FROM attendance_logs WHERE user_id = u.id AND date(timestamp) = CURRENT_DATE AND type = 'check_in') as checkin_time,
      (SELECT CAST(timestamp AS TIME) FROM attendance_logs WHERE user_id = u.id AND date(timestamp) = CURRENT_DATE AND type = 'check_out') as checkout_time,
      (SELECT distance FROM attendance_logs WHERE user_id = u.id AND date(timestamp) = CURRENT_DATE AND type = 'check_in') as distance
    FROM users u
    LEFT JOIN classes c ON u.class_id = c.id
    WHERE u.role = 'student' AND u.school_id = ?
    ORDER BY c.name, u.name
  `, [schoolId]);

  res.json({ success: true, data: summary });
});

router.get('/export', authorize('super_admin', 'school_admin'), async (req, res) => {
  const { month, year, format = 'json', school_id } = req.query;
  const targetYear = year || new Date().getFullYear();
  const targetMonth = month || (new Date().getMonth() + 1);

  const data = await all(`
    SELECT u.nis, u.name, c.name as class_name,
      date(al.timestamp) as date,
      CAST(al.timestamp AS TIME) as time,
      al.type, al.status, al.distance, al.similarity_score
    FROM attendance_logs al
    JOIN users u ON al.user_id = u.id
    LEFT JOIN classes c ON u.class_id = c.id
    WHERE u.school_id = ? AND EXTRACT(MONTH FROM al.timestamp) = ? AND EXTRACT(YEAR FROM al.timestamp) = ?
    ORDER BY u.name, al.timestamp
  `, [school_id || req.user.school_id || 1, parseInt(targetMonth), parseInt(targetYear)]);

  if (format === 'json') {
    return res.json({ success: true, data });
  }

  let csv = 'NIS,Nama,Kelas,Tanggal,Jam,Tipe,Status,Jarak(m),Similarity\n';
  data.forEach(row => {
    csv += `${row.nis},"${row.name}","${row.class_name}",${row.date},${row.time},${row.type},${row.status},${row.distance || ''},${row.similarity_score || ''}\n`;
  });

  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', `attachment; filename=attendance_${targetYear}_${String(targetMonth).padStart(2, '0')}.csv`);
  res.send(csv);
});

router.get('/trend', authorize('super_admin', 'school_admin'), async (req, res) => {
  const { days = 30, school_id } = req.query;
  const schoolId = school_id || req.user.school_id;

  const data = await all(`
    SELECT date(al.timestamp) as date,
      COUNT(DISTINCT CASE WHEN al.type = 'check_in' THEN al.user_id END) as total_checkins,
      SUM(CASE WHEN al.type = 'check_in' AND al.status = 'terlambat' THEN 1 ELSE 0 END) as total_late
    FROM attendance_logs al
    JOIN users u ON al.user_id = u.id
    WHERE u.school_id = ? AND date(al.timestamp) >= CURRENT_DATE - INTERVAL '1 day' * ?
    GROUP BY date(al.timestamp)
    ORDER BY date ASC
  `, [schoolId, parseInt(days)]);

  res.json({ success: true, data });
});

module.exports = router;
