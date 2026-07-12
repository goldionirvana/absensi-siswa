const express = require('express');
const { get, all, run } = require('../db');
const { authenticate, authorize, schoolScope } = require('../middleware/auth');

const router = express.Router();

router.use(authenticate);

router.get('/', authorize('super_admin', 'school_admin'), async (req, res) => {
  if (req.user.role === 'super_admin') {
    const schools = await all('SELECT * FROM schools ORDER BY name');
    return res.json({ success: true, data: schools });
  }
  const school = await get('SELECT * FROM schools WHERE id = ?', [req.user.school_id]);
  res.json({ success: true, data: school ? [school] : [] });
});

router.get('/:id', authorize('super_admin', 'school_admin'), async (req, res) => {
  const school = await get('SELECT * FROM schools WHERE id = ?', [req.params.id]);
  if (!school) return res.status(404).json({ success: false, message: 'Sekolah tidak ditemukan' });
  res.json({ success: true, data: school });
});

router.post('/', authorize('super_admin'), async (req, res) => {
  const { name, address, lat, lon, radius } = req.body;
  if (!name) return res.status(400).json({ success: false, message: 'Nama sekolah wajib diisi' });

  const result = await run(
    'INSERT INTO schools (name, address, lat, lon, radius) VALUES (?, ?, ?, ?, ?)',
    [name, address ?? null, lat ?? -6.989541, lon ?? 112.3777215, radius ?? 100]
  );

  res.status(201).json({ success: true, message: 'Sekolah berhasil ditambahkan', data: { id: result.lastInsertRowid } });
});

router.put('/:id', authorize('super_admin', 'school_admin'), async (req, res) => {
  const { name, address, lat, lon, radius } = req.body;

  const school = await get('SELECT id FROM schools WHERE id = ?', [req.params.id]);
  if (!school) return res.status(404).json({ success: false, message: 'Sekolah tidak ditemukan' });

  if (req.user.role !== 'super_admin' && parseInt(req.params.id) !== req.user.school_id) {
    return res.status(403).json({ success: false, message: 'Akses ditolak' });
  }

  await run(
    "UPDATE schools SET name = COALESCE(?, name), address = COALESCE(?, address), lat = COALESCE(?, lat), lon = COALESCE(?, lon), radius = COALESCE(?, radius), updated_at = NOW() WHERE id = ?",
    [name ?? null, address ?? null, lat ?? null, lon ?? null, radius ?? null, req.params.id]
  );

  res.json({ success: true, message: 'Data sekolah berhasil diperbarui' });
});

router.get('/:schoolId/academic-years', authorize('super_admin', 'school_admin'), async (req, res) => {
  const years = await all('SELECT * FROM academic_years WHERE school_id = ? ORDER BY name DESC', [req.params.schoolId]);
  res.json({ success: true, data: years });
});

router.post('/:schoolId/academic-years', authorize('super_admin', 'school_admin'), async (req, res) => {
  const { name, semester, start_date, end_date } = req.body;
  if (!name || !semester) return res.status(400).json({ success: false, message: 'Nama dan semester wajib diisi' });

  const result = await run(
    'INSERT INTO academic_years (school_id, name, semester, start_date, end_date) VALUES (?, ?, ?, ?, ?)',
    [req.params.schoolId, name, semester, start_date || null, end_date || null]
  );

  res.status(201).json({ success: true, message: 'Tahun ajaran berhasil ditambahkan', data: { id: result.lastInsertRowid } });
});

router.put('/:schoolId/academic-years/:id/activate', authorize('super_admin', 'school_admin'), async (req, res) => {
  await run('UPDATE academic_years SET is_active = 0 WHERE school_id = ?', [req.params.schoolId]);
  await run('UPDATE academic_years SET is_active = 1 WHERE id = ? AND school_id = ?', [req.params.id, req.params.schoolId]);
  res.json({ success: true, message: 'Tahun ajaran aktif berubah' });
});

module.exports = router;
