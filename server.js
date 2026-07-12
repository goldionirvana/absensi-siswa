const express = require('express');
const http = require('http');
const path = require('path');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { initializeDatabase, get, all, run } = require('./db');
const { authenticate } = require('./middleware/auth');
const { auditMiddleware } = require('./middleware/audit');
const fs = require('fs');
const crypto = require('crypto');
const { calculateDistance } = require('./services/gpsService');

const isVercel = !!process.env.VERCEL;

const app = express();
let server = null;
let io = null;

if (!isVercel) {
  server = http.createServer(app);
  const { Server } = require('socket.io');
  io = new Server(server, { cors: { origin: '*' } });
  global.io = io;
}

const PORT = process.env.PORT || 3000;

app.use(helmet({ contentSecurityPolicy: false }));
app.use(cors({ origin: '*' }));
app.use((req, res, next) => {
  if (req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH') {
    let raw = '';
    req.on('data', chunk => raw += chunk);
    req.on('end', () => {
      try {
        if (raw) req.body = JSON.parse(raw);
        next();
      } catch(e) {
        console.error('Body parse error. Raw:', raw);
        res.status(400).json({ success: false, message: 'Format data tidak valid' });
      }
    });
  } else {
    next();
  }
});
app.use(express.urlencoded({ extended: true }));

const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 200,
  message: { success: false, message: 'Terlalu banyak permintaan. Silakan coba lagi nanti.' }
});
app.use('/api/', apiLimiter);
app.use('/api/', auditMiddleware);

app.use(express.static(path.join(__dirname, 'public')));
const uploadBase = isVercel ? '/tmp' : path.join(__dirname, 'public');
app.use('/uploads', express.static(path.join(uploadBase, 'uploads')));

const uploadDirs = ['uploads/faces', 'uploads/attendance', 'uploads/proofs'];
uploadDirs.forEach(dir => {
  const p = path.join(uploadBase, dir);
  if (!fs.existsSync(p)) fs.mkdirSync(p, { recursive: true });
});

function getWindowStart(ts) {
  return Math.floor(ts / 15000) * 15000;
}

function generateToken(timestamp) {
  return crypto.createHash('sha256').update(`sats-qr-${getWindowStart(timestamp)}`).digest('hex').substring(0, 8).toUpperCase();
}

app.get('/api/token', (req, res) => {
  const now = Date.now();
  res.json({ currentToken: generateToken(now), previousToken: generateToken(now - 15000) });
});

app.get('/api/health', (req, res) => {
  res.json({ success: true, timestamp: new Date().toISOString(), uptime: process.uptime() });
});

app.get('/api/settings', async (req, res) => {
  const school = await get('SELECT id, name, lat, lon, radius FROM schools WHERE id = 1');
  const students = await all("SELECT id, nis as studentId, name as studentName FROM users WHERE role = 'student'");
  const attendance = await all(`
    SELECT u.nis as studentId, u.name as studentName, al.status, al.timestamp, al.distance, al.lat, al.lon
    FROM attendance_logs al
    JOIN users u ON al.user_id = u.id
    WHERE date(al.timestamp) = CURRENT_DATE
    ORDER BY al.timestamp DESC
  `);

  res.json({
    settings: { centerPoint: { lat: school?.lat || -6.989541, lon: school?.lon || 112.3777215 }, radius: school?.radius || 100 },
    students: students.map(s => ({ id: s.studentid, name: s.studentname })),
    attendance,
    currentToken: generateToken(Date.now())
  });
});

app.post('/api/settings', async (req, res) => {
  const { lat, lon, radius } = req.body;
  await run('UPDATE schools SET lat = ?, lon = ?, radius = ? WHERE id = 1', [lat, lon, radius]);
  if (io) io.emit('settings-update', { centerPoint: { lat, lon }, radius });
  res.json({ success: true, message: 'Settings updated', settings: { centerPoint: { lat, lon }, radius } });
});

app.get('/api/attendance', async (req, res) => {
  const data = await all(`
    SELECT u.nis as studentId, u.name as studentName, al.status, al.timestamp, al.distance, al.lat, al.lon
    FROM attendance_logs al
    JOIN users u ON al.user_id = u.id
    WHERE date(al.timestamp) = CURRENT_DATE
    ORDER BY al.timestamp DESC
  `);
  res.json(data);
});

app.post('/api/attendance/reset', async (req, res) => {
  await run("DELETE FROM attendance_logs WHERE date(timestamp) = CURRENT_DATE");
  if (io) io.emit('attendance-reset');
  res.json({ success: true, message: 'Attendance reset' });
});

app.post('/api/absen', async (req, res) => {
  const { studentId, studentName, qrToken, lat, lon } = req.body;
  if (!studentId || !qrToken || lat === undefined || lon === undefined) {
    return res.status(400).json({ success: false, message: 'Data tidak lengkap' });
  }

  const now = Date.now();
  const expectedToken = generateToken(now);
  const expectedPrev = generateToken(now - 15000);
  if (qrToken !== expectedToken && qrToken !== expectedPrev) {
    return res.status(400).json({ success: false, message: 'QR Code kedaluwarsa! Scan ulang QR yang tampil di layar.' });
  }

  let user = await get("SELECT id, name FROM users WHERE (nis = ? OR name LIKE ?) AND role = 'student'", [studentId, studentName ? `%${studentName}%` : '']);
  if (!user && studentName) {
    user = await get("SELECT id, name FROM users WHERE name LIKE ? AND role = 'student'", [`%${studentName}%`]);
  }
  if (!user) {
    return res.status(400).json({ success: false, message: 'Siswa tidak terdaftar' });
  }

  const school = await get('SELECT lat, lon, radius FROM schools WHERE id = 1');
  const distance = calculateDistance(lat, lon, school.lat, school.lon);

  if (distance > school.radius) {
    return res.status(400).json({ success: false, message: 'Di luar area geofence', distance: Math.round(distance), limit: school.radius });
  }

  const exists = await get("SELECT id FROM attendance_logs WHERE user_id = ? AND date(timestamp) = CURRENT_DATE AND type = 'check_in'", [user.id]);
  if (exists) {
    return res.status(400).json({ success: false, message: 'Sudah absen hari ini' });
  }

  await run('INSERT INTO attendance_logs (user_id, type, status, lat, lon, distance) VALUES (?, ?, ?, ?, ?, ?)',
    [user.id, 'check_in', 'hadir', lat, lon, parseFloat(distance.toFixed(1))]);

  const log = { studentId: studentId, studentName: user.name, timestamp: new Date().toISOString(), status: 'Hadir', distance: parseFloat(distance.toFixed(1)) };
  if (io) io.emit('new-attendance', log);
  res.json({ success: true, message: 'Absensi berhasil!', distance: parseFloat(distance.toFixed(1)), studentName: user.name });
});

app.use('/api/v1/auth', require('./routes/auth'));
app.use('/api/v1/users', require('./routes/users'));
app.use('/api/v1/schools', require('./routes/schools'));
app.use('/api/v1/classes', require('./routes/classes'));
app.use('/api/v1/face', require('./routes/face'));
app.use('/api/v1/attendance', require('./routes/attendance'));
app.use('/api/v1/reports', require('./routes/reports'));
app.use('/api/v1/config', require('./routes/config'));
app.use('/api/v1/notifications', require('./routes/notifications'));
app.use('/api/v1/audit', require('./routes/audit'));

if (!isVercel && io) {
  io.on('connection', (socket) => {
    const now = Date.now();
    socket.emit('token-update', { currentToken: generateToken(now), previousToken: generateToken(now - 15000) });
    socket.on('disconnect', () => {});
  });
}

app.use((req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  const filePath = path.join(__dirname, 'public', req.path === '/' ? 'index.html' : req.path);
  if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
    return res.sendFile(filePath);
  }
  next();
});

app.use((req, res) => {
  if (!req.path.startsWith('/api/')) {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
  } else {
    res.status(404).json({ success: false, message: 'API endpoint not found' });
  }
});

initializeDatabase().then(() => {
  if (!isVercel) {
    const os = require('os');
    function getLocalIP() {
      const interfaces = os.networkInterfaces();
      for (const name of Object.keys(interfaces)) {
        for (const iface of interfaces[name]) {
          if (iface.family === 'IPv4' && !iface.internal) return iface.address;
        }
      }
      return '127.0.0.1';
    }

    const LOCAL_IP = getLocalIP();
    server.listen(PORT, '0.0.0.0', () => {
      console.log(`╔══════════════════════════════════════════════════════════╗`);
      console.log(`║     SATS - Student Attendance & Tracking System          ║`);
      console.log(`╠══════════════════════════════════════════════════════════╣`);
      console.log(`║  Lokal:     http://localhost:${PORT}                       ║`);
      console.log(`║  Jaringan:  http://${LOCAL_IP}:${PORT}                        ║`);
      console.log(`║  Login:     http://localhost:${PORT}/login.html            ║`);
      console.log(`║  API v1:    http://localhost:${PORT}/api/v1/               ║`);
      console.log(`╚══════════════════════════════════════════════════════════╝`);
    });
  }
}).catch(err => console.error('Failed to initialize database:', err));

module.exports = app;
