const express = require('express');
const bcrypt = require('bcryptjs');
const { get, all, run } = require('../db');
const { generateTokens, verifyToken, authenticate } = require('../middleware/auth');
const { auditLog } = require('../middleware/audit');

const router = express.Router();

router.post('/login', async (req, res) => {
  const { username, password, deviceId, deviceName, os, browser } = req.body;
  if (!username || !password) {
    return res.status(400).json({ success: false, message: 'Username dan password wajib diisi' });
  }

  const user = await get(
    'SELECT id, nis, email, name, password, role, school_id, class_id, status, login_attempts FROM users WHERE email = ? OR nis = ?',
    [username, username]
  );

  if (!user) {
    return res.status(400).json({ success: false, message: 'Username atau password salah', code: 'AUTH-001' });
  }

  if (user.status === 'suspended') {
    return res.status(403).json({ success: false, message: 'Akun Anda dinonaktifkan', code: 'AUTH-002' });
  }

  if (user.status === 'locked') {
    return res.status(403).json({ success: false, message: 'Akun terkunci. Hubungi administrator.', code: 'AUTH-003' });
  }

  const maxAttempts = parseInt(
    (await get("SELECT config_value FROM system_configs WHERE school_id = ? AND config_key = 'max_login_attempts'", [user.school_id]))?.config_value || '5'
  );

  if (!bcrypt.compareSync(password, user.password)) {
    const attempts = user.login_attempts + 1;
    if (attempts >= maxAttempts) {
      await run('UPDATE users SET status = ?, login_attempts = ? WHERE id = ?', ['locked', attempts, user.id]);
      auditLog(user.id, 'LOGIN_LOCKED', 'user', user.id, { reason: 'Max login attempts exceeded' }, req.ip, req.headers['user-agent']);
      return res.status(403).json({ success: false, message: 'Akun terkunci karena terlalu banyak percobaan gagal', code: 'AUTH-004' });
    }
    await run('UPDATE users SET login_attempts = ? WHERE id = ?', [attempts, user.id]);
    return res.status(400).json({ success: false, message: 'Username atau password salah', code: 'AUTH-001' });
  }

  const tokens = generateTokens(user);
  const ip = req.headers['x-forwarded-for'] || req.ip;

  await run("UPDATE users SET login_attempts = 0, last_login = NOW(), device_id = ? WHERE id = ?",
    [deviceId || null, user.id]);

  await run(
    "INSERT INTO sessions (user_id, token, refresh_token, device_id, ip, expires_at) VALUES (?, ?, ?, ?, ?, NOW() + INTERVAL '7 days')",
    [user.id, tokens.accessToken, tokens.refreshToken, deviceId || null, ip]
  );

  if (deviceId) {
    const existingDevice = await get('SELECT id FROM device_registry WHERE user_id = ? AND device_id = ?', [user.id, deviceId]);
    if (!existingDevice) {
      await run('INSERT INTO device_registry (user_id, device_id, device_name, os, browser, last_login) VALUES (?, ?, ?, ?, ?, NOW())',
        [user.id, deviceId, deviceName || null, os || null, browser || null]);
    } else {
      await run('UPDATE device_registry SET last_login = NOW(), device_name = ?, os = ?, browser = ? WHERE user_id = ? AND device_id = ?',
        [deviceName || null, os || null, browser || null, user.id, deviceId]);
    }
  }

  auditLog(user.id, 'LOGIN_SUCCESS', 'session', null, { method: 'password' }, ip, req.headers['user-agent']);

  res.json({
    success: true,
    message: 'Login berhasil',
    data: {
      ...tokens,
      user: { id: user.id, nis: user.nis, email: user.email, name: user.name, role: user.role, school_id: user.school_id, class_id: user.class_id }
    }
  });
});

router.post('/refresh', async (req, res) => {
  const { refreshToken } = req.body;
  if (!refreshToken) return res.status(400).json({ success: false, message: 'Refresh token diperlukan' });

  const decoded = verifyToken(refreshToken);
  if (!decoded || decoded.type !== 'refresh') {
    return res.status(401).json({ success: false, message: 'Refresh token tidak valid' });
  }

  const session = await get('SELECT user_id, is_active FROM sessions WHERE refresh_token = ? AND is_active = 1', [refreshToken]);
  if (!session) {
    return res.status(401).json({ success: false, message: 'Sesi tidak ditemukan' });
  }

  const user = await get('SELECT id, nis, email, name, role, school_id, class_id FROM users WHERE id = ?', [session.user_id]);
  if (!user) return res.status(401).json({ success: false, message: 'Pengguna tidak ditemukan' });

  const tokens = generateTokens(user);
  await run('UPDATE sessions SET token = ? WHERE refresh_token = ?', [tokens.accessToken, refreshToken]);

  res.json({ success: true, data: tokens });
});

router.post('/logout', authenticate, async (req, res) => {
  const authHeader = req.headers.authorization;
  const token = authHeader.split(' ')[1];

  await run('UPDATE sessions SET is_active = 0 WHERE token = ?', [token]);
  auditLog(req.user.id, 'LOGOUT', 'session', null, {}, req.ip, req.headers['user-agent']);
  res.json({ success: true, message: 'Logout berhasil' });
});

router.post('/change-password', authenticate, async (req, res) => {
  const { oldPassword, newPassword } = req.body;
  if (!oldPassword || !newPassword) {
    return res.status(400).json({ success: false, message: 'Password lama dan baru wajib diisi' });
  }

  if (newPassword.length < 8) {
    return res.status(400).json({ success: false, message: 'Password minimal 8 karakter' });
  }

  if (!/(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[!@#$%^&*])/.test(newPassword)) {
    return res.status(400).json({ success: false, message: 'Password harus mengandung huruf besar, huruf kecil, angka, dan simbol' });
  }

  const user = await get('SELECT password FROM users WHERE id = ?', [req.user.id]);
  if (!bcrypt.compareSync(oldPassword, user.password)) {
    return res.status(400).json({ success: false, message: 'Password lama salah' });
  }

  const hashed = bcrypt.hashSync(newPassword, 10);
  await run('UPDATE users SET password = ? WHERE id = ?', [hashed, req.user.id]);
  await run('UPDATE sessions SET is_active = 0 WHERE user_id = ?', [req.user.id]);

  auditLog(req.user.id, 'CHANGE_PASSWORD', 'user', req.user.id, {}, req.ip, req.headers['user-agent']);
  res.json({ success: true, message: 'Password berhasil diubah. Silakan login kembali.' });
});

router.post('/forgot-password', async (req, res) => {
  const { email } = req.body;
  if (!email) return res.status(400).json({ success: false, message: 'Email wajib diisi' });

  const user = await get('SELECT id FROM users WHERE email = ?', [email]);
  if (!user) return res.json({ success: true, message: 'Jika email terdaftar, instruksi reset akan dikirim' });

  auditLog(user.id, 'FORGOT_PASSWORD', 'user', user.id, { email }, req.ip, req.headers['user-agent']);
  res.json({ success: true, message: 'Jika email terdaftar, instruksi reset akan dikirim' });
});

router.get('/me', authenticate, async (req, res) => {
  const user = await get(`
    SELECT u.id, u.nis, u.email, u.phone, u.name, u.role, u.school_id, u.class_id, u.photo_url,
           u.face_enrolled, u.status, u.last_login, u.created_at,
           s.name as school_name, c.name as class_name
    FROM users u
    LEFT JOIN schools s ON u.school_id = s.id
    LEFT JOIN classes c ON u.class_id = c.id
    WHERE u.id = ?
  `, [req.user.id]);

  res.json({ success: true, data: user });
});

module.exports = router;
