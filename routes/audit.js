const express = require('express');
const { get, all, run } = require('../db');
const { authenticate, authorize } = require('../middleware/auth');

const router = express.Router();

router.use(authenticate);
router.use(authorize('super_admin', 'school_admin'));

router.get('/', async (req, res) => {
  const { page = 1, limit = 50, user_id, action, start_date, end_date } = req.query;
  const pageNum = Math.max(1, parseInt(page) || 1);
  const limitNum = Math.max(1, parseInt(limit) || 50);
  const offset = (pageNum - 1) * limitNum;

  let query = `
    SELECT al.*, u.name as user_name, u.role as user_role
    FROM audit_logs al
    LEFT JOIN users u ON al.user_id = u.id
    WHERE 1=1
  `;
  const params = [];

  if (req.user.role !== 'super_admin' && req.user.school_id) {
    query += ' AND u.school_id = ?';
    params.push(req.user.school_id);
  }
  if (user_id) { query += ' AND al.user_id = ?'; params.push(user_id); }
  if (action) { query += ' AND al.action LIKE ?'; params.push(`%${action}%`); }
  if (start_date) { query += ' AND date(al.created_at) >= ?'; params.push(start_date); }
  if (end_date) { query += ' AND date(al.created_at) <= ?'; params.push(end_date); }

  query += ' ORDER BY al.created_at DESC LIMIT ? OFFSET ?';
  params.push(limitNum, offset);

  const logs = await all(query, params);

  let countQuery = `
    SELECT COUNT(*) as count FROM audit_logs al
    LEFT JOIN users u ON al.user_id = u.id
    WHERE 1=1
  `;
  const countParams = [];
  if (req.user.role !== 'super_admin') {
    countQuery += ' AND u.school_id = ?';
    countParams.push(req.user.school_id);
  }
  if (user_id) { countQuery += ' AND al.user_id = ?'; countParams.push(user_id); }
  if (action) { countQuery += ' AND al.action LIKE ?'; countParams.push(`%${action}%`); }
  if (start_date) { countQuery += ' AND date(al.created_at) >= ?'; countParams.push(start_date); }
  if (end_date) { countQuery += ' AND date(al.created_at) <= ?'; countParams.push(end_date); }
  const total = await get(countQuery, countParams);

  res.json({ success: true, data: logs, total: total.count });
});

router.get('/summary', async (req, res) => {
  const data = await all(`
    SELECT action, COUNT(*) as count,
      MIN(created_at) as first_seen, MAX(created_at) as last_seen
    FROM audit_logs
    GROUP BY action
    ORDER BY count DESC
    LIMIT 20
  `);
  res.json({ success: true, data });
});

router.get('/export', async (req, res) => {
  const { start_date, end_date } = req.query;

  let query = `
    SELECT al.created_at, u.name as user_name, u.role, al.action, al.entity, al.entity_id, al.details
    FROM audit_logs al
    JOIN users u ON al.user_id = u.id
    WHERE 1=1
  `;
  const params = [];

  if (req.user.role !== 'super_admin' && req.user.school_id) {
    query += ' AND u.school_id = ?';
    params.push(req.user.school_id);
  }
  if (start_date) { query += ' AND date(al.created_at) >= ?'; params.push(start_date); }
  if (end_date) { query += ' AND date(al.created_at) <= ?'; params.push(end_date); }
  query += ' ORDER BY al.created_at ASC';

  const logs = await all(query, params);

  let csv = 'Waktu,User,Role,Aksi,Entitas,ID Entitas,Detail\n';
  logs.forEach(log => {
    csv += `"${log.created_at}","${log.user_name}","${log.role}","${log.action}","${log.entity}",${log.entity_id || ''},"${(log.details || '').replace(/"/g, '""')}"\n`;
  });

  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', 'attachment; filename=audit_log.csv');
  res.send(csv);
});

module.exports = router;
