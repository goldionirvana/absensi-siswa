const jwt = require('jsonwebtoken');
const { get, all } = require('../db');

const JWT_SECRET = process.env.JWT_SECRET || 'sats-jwt-secret-2026';
const JWT_EXPIRES = process.env.JWT_EXPIRES || '15m';
const REFRESH_EXPIRES = '7d';

function generateTokens(user) {
  const accessToken = jwt.sign(
    { id: user.id, nis: user.nis, email: user.email, role: user.role, school_id: user.school_id },
    JWT_SECRET,
    { expiresIn: JWT_EXPIRES }
  );
  const refreshToken = jwt.sign(
    { id: user.id, type: 'refresh' },
    JWT_SECRET,
    { expiresIn: REFRESH_EXPIRES }
  );
  return { accessToken, refreshToken };
}

function verifyToken(token) {
  try {
    return jwt.verify(token, JWT_SECRET);
  } catch (err) {
    return null;
  }
}

async function authenticate(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ success: false, message: 'Token tidak tersedia', code: 'AUTH-001' });
  }
  const token = authHeader.split(' ')[1];
  const decoded = verifyToken(token);
  if (!decoded) {
    return res.status(401).json({ success: false, message: 'Token tidak valid atau kedaluwarsa', code: 'AUTH-002' });
  }

  const user = await get('SELECT id, nis, email, name, role, school_id, class_id, status FROM users WHERE id = $1', [decoded.id]);
  if (!user) {
    return res.status(401).json({ success: false, message: 'Pengguna tidak ditemukan', code: 'AUTH-003' });
  }
  if (user.status !== 'active') {
    return res.status(403).json({ success: false, message: 'Akun Anda tidak aktif', code: 'AUTH-004' });
  }

  req.user = user;
  next();
}

function authorize(...roles) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ success: false, message: 'Belum login' });
    }
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ success: false, message: 'Anda tidak memiliki akses ke fitur ini' });
    }
    next();
  };
}

async function schoolScope(req, res, next) {
  if (req.user.role === 'super_admin') return next();
  if (req.body.school_id && req.body.school_id !== req.user.school_id) {
    return res.status(403).json({ success: false, message: 'Akses ditolak: tidak dapat mengakses data sekolah lain' });
  }
  req.schoolId = req.user.school_id;
  next();
}

async function classScope(req, res, next) {
  if (req.user.role === 'super_admin' || req.user.role === 'school_admin') return next();
  if (req.user.role === 'teacher') {
    const classes = await all('SELECT id FROM classes WHERE homeroom_teacher_id = $1', [req.user.id]);
    const classIds = classes.map(c => c.id);
    if (req.params.classId && !classIds.includes(parseInt(req.params.classId))) {
      return res.status(403).json({ success: false, message: 'Anda tidak mengajar kelas ini' });
    }
  }
  if (req.user.role === 'student' && req.params.userId && parseInt(req.params.userId) !== req.user.id) {
    return res.status(403).json({ success: false, message: 'Anda hanya dapat melihat data sendiri' });
  }
  next();
}

module.exports = { generateTokens, verifyToken, authenticate, authorize, schoolScope, classScope, JWT_SECRET };
