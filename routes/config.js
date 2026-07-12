const express = require('express');
const { get, all, run } = require('../db');
const { authenticate, authorize } = require('../middleware/auth');

const router = express.Router();

router.use(authenticate);

router.get('/', authorize('super_admin', 'school_admin'), async (req, res) => {
  const schoolId = req.user.role === 'super_admin' ? (req.query.school_id || req.user.school_id || 1) : (req.user.school_id || 1);
  const configs = await all('SELECT * FROM system_configs WHERE school_id = ?', [schoolId]);
  res.json({ success: true, data: configs });
});

router.put('/', authorize('super_admin', 'school_admin'), async (req, res) => {
  const { configs } = req.body;
  if (!configs || typeof configs !== 'object') {
    return res.status(400).json({ success: false, message: 'Data konfigurasi harus berupa object' });
  }

  const schoolId = req.user.role === 'super_admin' ? (req.body.school_id || req.user.school_id || 1) : (req.user.school_id || 1);

  for (const [key, value] of Object.entries(configs)) {
    await run(`
      INSERT INTO system_configs (school_id, config_key, config_value, updated_by)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(school_id, config_key) DO UPDATE SET config_value = excluded.config_value, updated_by = excluded.updated_by, updated_at = NOW()
    `, [schoolId, key, String(value), req.user.id]);
  }

  res.json({ success: true, message: 'Konfigurasi berhasil diperbarui' });
});

router.get('/schedule', async (req, res) => {
  const schoolId = req.user.school_id || 1;
  const keys = ['check_in_start', 'check_in_end', 'check_out_start', 'check_out_end', 'late_threshold_minutes'];
  const configs = {};
  for (const key of keys) {
    const val = await get("SELECT config_value FROM system_configs WHERE school_id = ? AND config_key = ?", [schoolId, key]);
    configs[key] = val?.config_value || null;
  }
  res.json({ success: true, data: configs });
});

router.put('/schedule', authorize('super_admin', 'school_admin'), async (req, res) => {
  const { check_in_start, check_in_end, check_out_start, check_out_end, late_threshold_minutes } = req.body;
  const schoolId = req.user.school_id || 1;

  const upsert = async (key, value) => {
    await run(`
      INSERT INTO system_configs (school_id, config_key, config_value, updated_by)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(school_id, config_key) DO UPDATE SET config_value = excluded.config_value, updated_by = excluded.updated_by, updated_at = NOW()
    `, [schoolId, key, value, req.user.id]);
  };

  if (check_in_start) await upsert('check_in_start', check_in_start);
  if (check_in_end) await upsert('check_in_end', check_in_end);
  if (check_out_start) await upsert('check_out_start', check_out_start);
  if (check_out_end) await upsert('check_out_end', check_out_end);
  if (late_threshold_minutes) await upsert('late_threshold_minutes', String(late_threshold_minutes));

  res.json({ success: true, message: 'Jadwal absensi berhasil diperbarui' });
});

router.get('/fr-threshold', async (req, res) => {
  const schoolId = req.user.school_id || 1;
  const val = await get("SELECT config_value FROM system_configs WHERE school_id = ? AND config_key = 'fr_threshold'", [schoolId]);
  res.json({ success: true, data: { threshold: parseInt(val?.config_value || '95') } });
});

router.get('/geofence', async (req, res) => {
  const schoolId = req.user.school_id || 1;
  const school = await get('SELECT id, lat, lon, radius FROM schools WHERE id = ?', [schoolId]);
  const minAccuracy = await get("SELECT config_value FROM system_configs WHERE school_id = ? AND config_key = 'gps_accuracy_min'", [schoolId]);
  res.json({ success: true, data: { ...school, accuracy_min: parseInt(minAccuracy?.config_value || '20') } });
});

router.put('/geofence', authorize('super_admin', 'school_admin'), async (req, res) => {
  const { lat, lon, radius, accuracy_min } = req.body;
  const schoolId = req.user.school_id || 1;

  if (lat !== undefined && lon !== undefined) {
    await run("UPDATE schools SET lat = ?, lon = ?, updated_at = NOW() WHERE id = ?", [lat, lon, schoolId]);
  }
  if (radius !== undefined) {
    await run("UPDATE schools SET radius = ?, updated_at = NOW() WHERE id = ?", [radius, schoolId]);
  }
  if (accuracy_min !== undefined) {
    await run(`
      INSERT INTO system_configs (school_id, config_key, config_value, updated_by) VALUES (?, 'gps_accuracy_min', ?, ?)
      ON CONFLICT(school_id, config_key) DO UPDATE SET config_value = excluded.config_value, updated_at = NOW()
    `, [schoolId, String(accuracy_min), req.user.id]);
  }

  res.json({ success: true, message: 'Konfigurasi geofence berhasil diperbarui' });
});

router.get('/security', async (req, res) => {
  const schoolId = req.user.school_id || 1;
  const keys = ['max_login_attempts', 'session_timeout_minutes'];
  const configs = {};
  for (const key of keys) {
    const val = await get("SELECT config_value FROM system_configs WHERE school_id = ? AND config_key = ?", [schoolId, key]);
    configs[key] = val?.config_value || null;
  }
  res.json({ success: true, data: configs });
});

module.exports = router;
