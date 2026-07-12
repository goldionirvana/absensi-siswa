const express = require('express');
const { get, all, run } = require('../db');
const { authenticate, authorize } = require('../middleware/auth');

const router = express.Router();

router.use(authenticate);

router.get('/', authorize('super_admin', 'school_admin'), async (req, res) => {
  const schoolId = req.user.role === 'super_admin' ? (req.query.school_id || req.user.school_id || 1) : (req.user.school_id || 1);
  const classes = await all(`
    SELECT c.id, c.name, c.major, c.level, c.homeroom_teacher_id, c.is_active,
           u.name as homeroom_teacher_name, s.name as school_name,
           (SELECT COUNT(*) FROM users WHERE class_id = c.id AND role = 'student') as student_count
    FROM classes c
    LEFT JOIN users u ON c.homeroom_teacher_id = u.id
    LEFT JOIN schools s ON c.school_id = s.id
    WHERE c.school_id = ?
    ORDER BY c.name
  `, [schoolId]);
  res.json({ success: true, data: classes });
});

router.post('/', authorize('super_admin', 'school_admin'), async (req, res) => {
  const { name, major, level, homeroom_teacher_id } = req.body;
  if (!name) return res.status(400).json({ success: false, message: 'Nama kelas wajib diisi' });

  const schoolId = req.user.role === 'super_admin' ? (req.body.school_id || req.user.school_id || 1) : (req.user.school_id || 1);
  const activeYear = await get('SELECT id FROM academic_years WHERE school_id = ? AND is_active = 1', [schoolId]);

  const result = await run(
    'INSERT INTO classes (school_id, academic_year_id, name, major, level, homeroom_teacher_id) VALUES (?, ?, ?, ?, ?, ?)',
    [schoolId, activeYear?.id, name, major || null, level || null, homeroom_teacher_id || null]
  );

  res.status(201).json({ success: true, message: 'Kelas berhasil ditambahkan', data: { id: result.lastInsertRowid } });
});

router.put('/:id', authorize('super_admin', 'school_admin'), async (req, res) => {
  const { name, major, level, homeroom_teacher_id, is_active } = req.body;

  const cls = await get('SELECT c.id, c.school_id FROM classes c WHERE c.id = ?', [req.params.id]);
  if (!cls) return res.status(404).json({ success: false, message: 'Kelas tidak ditemukan' });
  if (req.user.role !== 'super_admin' && cls.school_id !== req.user.school_id) {
    return res.status(403).json({ success: false, message: 'Akses ditolak' });
  }

  await run(
    'UPDATE classes SET name = COALESCE(?, name), major = COALESCE(?, major), level = COALESCE(?, level), homeroom_teacher_id = COALESCE(?, homeroom_teacher_id), is_active = COALESCE(?, is_active) WHERE id = ?',
    [name || null, major || null, level || null, homeroom_teacher_id || null, is_active ?? null, req.params.id]
  );

  res.json({ success: true, message: 'Kelas berhasil diperbarui' });
});

router.get('/my', authenticate, async (req, res) => {
  let classes = [];

  if (req.user.role === 'teacher') {
    classes = await all(`
      SELECT c.id, c.name, c.major,
        (SELECT COUNT(*) FROM users WHERE class_id = c.id AND role = 'student') as student_count
      FROM classes c WHERE c.homeroom_teacher_id = ? ORDER BY c.name
    `, [req.user.id]);
  } else if (req.user.role === 'student' && req.user.class_id) {
    classes = await all('SELECT id, name, major FROM classes WHERE id = ?', [req.user.class_id]);
  }

  res.json({ success: true, data: classes });
});

router.get('/:id/students', authorize('super_admin', 'school_admin', 'teacher'), async (req, res) => {
  const students = await all(`
    SELECT u.id, u.nis, u.name, u.face_enrolled, u.status,
      (SELECT COUNT(*) FROM attendance_logs WHERE user_id = u.id AND date(timestamp) = CURRENT_DATE AND type = 'check_in') as has_checkin,
      (SELECT COUNT(*) FROM attendance_logs WHERE user_id = u.id AND date(timestamp) = CURRENT_DATE AND type = 'check_out') as has_checkout
    FROM users u WHERE u.class_id = ? AND u.role = 'student' ORDER BY u.name
  `, [req.params.id]);

  res.json({ success: true, data: students });
});

module.exports = router;
