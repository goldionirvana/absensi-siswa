const express = require('express');
const bcrypt = require('bcryptjs');
const { get, all, run } = require('../db');
const { authenticate, authorize, schoolScope } = require('../middleware/auth');

const router = express.Router();

router.use(authenticate);

router.get('/', authorize('super_admin', 'school_admin'), async (req, res) => {
  const { role, class_id, search, page = 1, limit = 50 } = req.query;
  let query = `SELECT u.id, u.nis, u.email, u.phone, u.name, u.role, u.class_id, u.face_enrolled,
                      u.status, u.last_login, u.created_at, c.name as class_name
               FROM users u LEFT JOIN classes c ON u.class_id = c.id WHERE 1=1`;
  const params = [];

  if (req.user.role !== 'super_admin') {
    query += ' AND u.school_id = ?';
    params.push(req.user.school_id);
  }

  if (role) { query += ' AND u.role = ?'; params.push(role); }
  if (class_id) { query += ' AND u.class_id = ?'; params.push(class_id); }
  if (search) { query += ' AND (u.name LIKE ? OR u.nis LIKE ? OR u.email LIKE ?)'; params.push(`%${search}%`, `%${search}%`, `%${search}%`); }

  query += ' ORDER BY u.name ASC LIMIT ? OFFSET ?';
  const pageNum = Math.max(1, parseInt(page) || 1);
  const limitNum = Math.max(1, parseInt(limit) || 50);
  params.push(limitNum, (pageNum - 1) * limitNum);

  const users = await all(query, params);

  let countQuery = `SELECT COUNT(*) as count FROM users WHERE 1=1`;
  const countParams = [];
  if (req.user.role !== 'super_admin') {
    countQuery += ' AND school_id = ?';
    countParams.push(req.user.school_id);
  }
  if (role) { countQuery += ' AND role = ?'; countParams.push(role); }
  if (class_id) { countQuery += ' AND class_id = ?'; countParams.push(class_id); }
  if (search) { countQuery += ' AND (name LIKE ? OR nis LIKE ? OR email LIKE ?)'; countParams.push(`%${search}%`, `%${search}%`, `%${search}%`); }
  const total = await get(countQuery, countParams);

  res.json({ success: true, data: users, total: total.count });
});

router.get('/students', authenticate, async (req, res) => {
  const schoolId = req.user.school_id || 1;
  const condition = req.user.role === 'super_admin' ? '' : ' AND u.school_id = ?';
  const users = await all(
    `SELECT u.id, u.nis, u.name, u.class_id, u.face_enrolled, c.name as class_name
     FROM users u LEFT JOIN classes c ON u.class_id = c.id WHERE u.role = 'student'${condition} ORDER BY u.name`,
    req.user.role === 'super_admin' ? [] : [schoolId]
  );
  res.json({ success: true, data: users });
});

router.get('/:id', authorize('super_admin', 'school_admin', 'teacher'), async (req, res) => {
  const user = await get(`
    SELECT u.id, u.nis, u.email, u.phone, u.name, u.role, u.school_id, u.class_id,
           u.photo_url, u.face_enrolled, u.status, u.last_login, u.created_at,
           s.name as school_name, c.name as class_name
    FROM users u
    LEFT JOIN schools s ON u.school_id = s.id
    LEFT JOIN classes c ON u.class_id = c.id
    WHERE u.id = ?
  `, [req.params.id]);

  if (!user) return res.status(404).json({ success: false, message: 'Pengguna tidak ditemukan' });
  res.json({ success: true, data: user });
});

router.post('/', authorize('super_admin', 'school_admin'), async (req, res) => {
  const { nis, email, phone, name, password, role, class_id } = req.body;
  if (!name || !password) {
    return res.status(400).json({ success: false, message: 'Nama dan password wajib diisi' });
  }

  const schoolId = req.user.role === 'super_admin' ? (req.body.school_id || req.user.school_id || 1) : (req.user.school_id || 1);

  const existing = await get('SELECT id FROM users WHERE nis = ?', [nis]);
  if (existing) return res.status(400).json({ success: false, message: 'NIS sudah terdaftar' });

  if (email) {
    const existingEmail = await get('SELECT id FROM users WHERE email = ?', [email]);
    if (existingEmail) return res.status(400).json({ success: false, message: 'Email sudah terdaftar' });
  }

  const hashedPassword = bcrypt.hashSync(password, 10);
  const result = await run(
    'INSERT INTO users (school_id, nis, email, phone, name, password, role, class_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [schoolId, nis || null, email || null, phone || null, name, hashedPassword, role || 'student', class_id || null]
  );

  const newUser = await get('SELECT id, nis, name, email, role, class_id FROM users WHERE id = ?', [result.lastInsertRowid]);
  res.status(201).json({ success: true, message: 'Pengguna berhasil ditambahkan', data: newUser });
});

router.put('/:id', authorize('super_admin', 'school_admin'), async (req, res) => {
  const { email, phone, name, class_id, status } = req.body;

  const user = await get('SELECT id, school_id FROM users WHERE id = ?', [req.params.id]);
  if (!user) return res.status(404).json({ success: false, message: 'Pengguna tidak ditemukan' });

  if (req.user.role !== 'super_admin' && user.school_id !== req.user.school_id) {
    return res.status(403).json({ success: false, message: 'Akses ditolak' });
  }

  await run(
    "UPDATE users SET email = COALESCE(?, email), phone = COALESCE(?, phone), name = COALESCE(?, name), class_id = COALESCE(?, class_id), status = COALESCE(?, status), updated_at = NOW() WHERE id = ?",
    [email || null, phone || null, name || null, class_id || null, status || null, req.params.id]
  );

  res.json({ success: true, message: 'Data pengguna berhasil diperbarui' });
});

router.delete('/:id', authorize('super_admin', 'school_admin'), async (req, res) => {
  const user = await get('SELECT id, school_id FROM users WHERE id = ?', [req.params.id]);
  if (!user) return res.status(404).json({ success: false, message: 'Pengguna tidak ditemukan' });

  if (req.user.role !== 'super_admin' && user.school_id !== req.user.school_id) {
    return res.status(403).json({ success: false, message: 'Akses ditolak' });
  }

  await run("UPDATE users SET status = 'suspended' WHERE id = ?", [req.params.id]);
  res.json({ success: true, message: 'Akun pengguna dinonaktifkan' });
});

router.post('/bulk-import', authorize('super_admin', 'school_admin'), async (req, res) => {
  const { users } = req.body;
  if (!users || !Array.isArray(users)) {
    return res.status(400).json({ success: false, message: 'Data users harus berupa array' });
  }

  const schoolId = req.user.role === 'super_admin' ? (req.body.school_id || req.user.school_id || 1) : (req.user.school_id || 1);
  const defaultPwd = bcrypt.hashSync('Siswa@123', 10);

  let imported = 0;
  for (const u of users) {
    if (u.nis && u.name) {
      await run(
        'INSERT OR IGNORE INTO users (school_id, nis, name, email, password, role, class_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [schoolId, u.nis, u.name, u.email || null, defaultPwd, u.role || 'student', u.class_id || null]
      );
      imported++;
    }
  }

  res.json({ success: true, message: `${imported} pengguna berhasil diimpor` });
});

router.get('/teachers/list', authenticate, async (req, res) => {
  const schoolId = req.user.school_id || 1;
  const condition = req.user.role === 'super_admin' ? '' : ' AND school_id = ?';
  const teachers = await all(
    `SELECT id, nis, name FROM users WHERE role = 'teacher'${condition} ORDER BY name`,
    req.user.role === 'super_admin' ? [] : [schoolId]
  );
  res.json({ success: true, data: teachers });
});

module.exports = router;
