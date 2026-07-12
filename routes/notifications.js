const express = require('express');
const { get, all, run } = require('../db');
const { authenticate, authorize } = require('../middleware/auth');
const { createNotification, sendBroadcast } = require('../services/notificationService');

const router = express.Router();

router.use(authenticate);

router.get('/', async (req, res) => {
  const { page = 1, limit = 20 } = req.query;
  const pageNum = Math.max(1, parseInt(page) || 1);
  const limitNum = Math.max(1, parseInt(limit) || 20);
  const offset = (pageNum - 1) * limitNum;

  const notifications = await all(
    'SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT ? OFFSET ?',
    [req.user.id, limitNum, offset]
  );

  const unread = await get(
    'SELECT COUNT(*) as count FROM notifications WHERE user_id = ? AND is_read = 0',
    [req.user.id]
  );

  res.json({ success: true, data: notifications, unread: unread.count });
});

router.put('/:id/read', async (req, res) => {
  await run('UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
  res.json({ success: true });
});

router.put('/read-all', async (req, res) => {
  await run('UPDATE notifications SET is_read = 1 WHERE user_id = ?', [req.user.id]);
  res.json({ success: true });
});

router.post('/broadcast', authorize('super_admin', 'school_admin'), async (req, res) => {
  const { title, body } = req.body;
  if (!title || !body) {
    return res.status(400).json({ success: false, message: 'Judul dan isi pengumuman wajib diisi' });
  }

  await sendBroadcast(req.user.school_id || 1, title, body);
  res.json({ success: true, message: 'Pengumuman berhasil dikirim' });
});

module.exports = router;
