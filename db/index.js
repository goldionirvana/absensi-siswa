const path = require('path');
const { Pool } = require('pg');
const mysql = require('mysql2/promise');

const isVercel = !!process.env.VERCEL;
const isProduction = process.env.NODE_ENV === 'production' || isVercel;

let rawDbType = process.env.DB_TYPE || '';
if (!rawDbType) {
  const dsn = process.env.DATABASE_URL || process.env.MYSQL_URL || '';
  if (dsn.startsWith('mysql://')) rawDbType = 'mysql';
  else if (isProduction) rawDbType = 'postgres';
  else rawDbType = 'sqlite';
}
const dbType = rawDbType;

let pgPool = null;
let mysqlPool = null;
let sqliteDb = null;

function getPgPool() {
  if (!pgPool) {
    const connectionString = process.env.DATABASE_URL || process.env.POSTGRES_URL;
    if (!connectionString) throw new Error('DATABASE_URL tidak ditemukan');
    pgPool = new Pool({ connectionString, max: 5, idleTimeoutMillis: 30000, ssl: { rejectUnauthorized: false } });
  }
  return pgPool;
}

function getMysqlPool() {
  if (!mysqlPool) {
    const connectionString = process.env.DATABASE_URL || process.env.MYSQL_URL;
    if (!connectionString) throw new Error('DATABASE_URL tidak ditemukan');
    mysqlPool = mysql.createPool(connectionString + '?multipleStatements=true');
  }
  return mysqlPool;
}

function getSqlite() {
  if (sqliteDb) return sqliteDb;
  const Database = require('better-sqlite3');
  sqliteDb = new Database(path.join(__dirname, '..', 'data.db'));
  sqliteDb.pragma('journal_mode = WAL');
  sqliteDb.pragma('foreign_keys = ON');
  sqliteDb.pragma('cache_size = -8000');
  sqliteDb.pragma('synchronous = NORMAL');
  return sqliteDb;
}

function convertSql(sql) {
  if (dbType === 'postgres') {
    return sql
      .replace(/datetime\(['"]now['"],\s*['"]([^'"]+)['"]\)/gi, "NOW() + INTERVAL '$1'")
      .replace(/datetime\(['"]now['"]\)/gi, "NOW()")
      .replace(/\bdate\(['"]now['"]\)/gi, "CURRENT_DATE")
      .replace(/strftime\(['"]%m['"],\s*(\w+(?:\.\w+)?)\)/gi, "EXTRACT(MONTH FROM $1)")
      .replace(/strftime\(['"]%Y['"],\s*(\w+(?:\.\w+)?)\)/gi, "EXTRACT(YEAR FROM $1)")
      .replace(/\btime\((\w+(?:\.\w+)?)\)/gi, "CAST($1 AS TIME)")
      .replace(/\bINSERT\s+OR\s+IGNORE\b/gi, "INSERT ON CONFLICT DO NOTHING");
  }
  if (dbType === 'mysql') {
    return sql
      .replace(/datetime\(['"]now['"],\s*['"]([^'"]+)['"]\)/gi, "DATE_ADD(NOW(), INTERVAL $1)")
      .replace(/datetime\(['"]now['"]\)/gi, "NOW()")
      .replace(/\bdate\(['"]now['"]\)/gi, "CURDATE()")
      .replace(/strftime\(['"]%m['"],\s*(\w+(?:\.\w+)?)\)/gi, "MONTH($1)")
      .replace(/strftime\(['"]%Y['"],\s*(\w+(?:\.\w+)?)\)/gi, "YEAR($1)")
      .replace(/\btime\((\w+(?:\.\w+)?)\)/gi, "CAST($1 AS TIME)")
      .replace(/\bINSERT\s+OR\s+IGNORE\b/gi, "INSERT IGNORE")
      .replace(/NOW\(\) \+ INTERVAL\s+'(\d+) days'/gi, "DATE_ADD(NOW(), INTERVAL $1 DAY)")
      .replace(/CURRENT_DATE\s*-\s*INTERVAL\s+'(\d+) day'\s*\*\s*(\d+)/gi, "DATE_SUB(CURRENT_DATE, INTERVAL ($1 * $2) DAY)")
      .replace(/CURRENT_DATE\s*-\s*INTERVAL\s+'1 day'\s*\*\s*(\d+)/gi, "DATE_SUB(CURRENT_DATE, INTERVAL $1 DAY)");
  }
  return sql;
}

function numberPlaceholders(sql) {
  if (dbType !== 'postgres') return sql;
  let idx = 0;
  return sql.replace(/\?(?=(?:[^']*'[^']*')*[^']*$)/g, () => `$${++idx}`);
}

async function query(sql, params = []) {
  const upper = sql.trim().toUpperCase();
  const isSelect = upper.startsWith('SELECT') || upper.startsWith('WITH');
  const isInsert = upper.startsWith('INSERT');
  const isSelectOrReturning = isSelect || (isInsert && /RETURNING\s+/i.test(sql));

  if (dbType === 'postgres') {
    const pool = getPgPool();
    const client = await pool.connect();
    try {
      let pgSql = convertSql(sql);
      pgSql = numberPlaceholders(pgSql);
      const result = await client.query(pgSql, params);
      if (isSelectOrReturning) return result.rows;
      if (isInsert) return { lastInsertRowid: result.rows[0]?.id || 0, changes: result.rowCount };
      return { changes: result.rowCount };
    } finally {
      client.release();
    }
  }

  if (dbType === 'mysql') {
    const pool = getMysqlPool();
    const mySql = convertSql(sql);
    const cleanedSql = isInsert && /RETURNING\s+/i.test(sql)
      ? mySql.replace(/\s+RETURNING\s+.*/gi, '')
      : mySql;
    const [result] = await pool.query(cleanedSql, params);
    if (isSelectOrReturning) return result;
    if (isInsert) {
      return { lastInsertRowid: result.insertId, changes: result.affectedRows };
    }
    return { changes: result.affectedRows };
  }

  // SQLite (default)
  const db = getSqlite();
  const stmt = db.prepare(sql);
  if (isSelect) {
    const rows = stmt.all(...params);
    const isSingleRowQuery = rows.length <= 1 && (sql.includes('WHERE') || sql.includes('LIMIT 1')) && !sql.includes('GROUP BY') && !sql.includes('ORDER BY');
    return isSingleRowQuery ? (rows[0] || null) : rows;
  }
  const result = stmt.run(...params);
  if (isInsert) {
    if (sql.includes('RETURNING')) {
      return [{ id: result.lastInsertRowid }];
    }
    return { lastInsertRowid: result.lastInsertRowid, changes: result.changes };
  }
  return { changes: result.changes };
}

async function exec(sql) {
  if (dbType === 'postgres') {
    const pool = getPgPool();
    const client = await pool.connect();
    try {
      await client.query(sql);
    } finally {
      client.release();
    }
    return;
  }
  if (dbType === 'mysql') {
    const pool = getMysqlPool();
    await pool.query(sql);
    return;
  }
  const db = getSqlite();
  db.exec(sql);
}

async function get(sql, params = []) {
  const result = await query(sql, params);
  return Array.isArray(result) ? result[0] || null : result;
}

async function all(sql, params = []) {
  const result = await query(sql, params);
  return Array.isArray(result) ? result : result ? [result] : [];
}

async function run(sql, params = []) {
  const result = await query(sql, params);
  return result;
}

async function initializeDatabase() {
  if (dbType === 'postgres') {
    await exec(`
      CREATE TABLE IF NOT EXISTS schools (
        id SERIAL PRIMARY KEY, name TEXT NOT NULL, address TEXT,
        lat REAL DEFAULT -6.989541, lon REAL DEFAULT 112.3777215, radius REAL DEFAULT 100,
        logo TEXT, timezone TEXT DEFAULT 'Asia/Jakarta', is_active INTEGER DEFAULT 1,
        created_at TIMESTAMP DEFAULT NOW(), updated_at TIMESTAMP DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS academic_years (
        id SERIAL PRIMARY KEY, school_id INTEGER REFERENCES schools(id),
        name TEXT NOT NULL, semester TEXT CHECK(semester IN ('Ganjil','Genap')) NOT NULL,
        is_active INTEGER DEFAULT 0, start_date TEXT, end_date TEXT, created_at TIMESTAMP DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS classes (
        id SERIAL PRIMARY KEY, school_id INTEGER REFERENCES schools(id),
        academic_year_id INTEGER REFERENCES academic_years(id),
        name TEXT NOT NULL, major TEXT, level TEXT, homeroom_teacher_id INTEGER,
        is_active INTEGER DEFAULT 1, created_at TIMESTAMP DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS users (
        id SERIAL PRIMARY KEY, school_id INTEGER REFERENCES schools(id),
        nis TEXT UNIQUE, nip TEXT UNIQUE, email TEXT UNIQUE, phone TEXT,
        name TEXT NOT NULL, password TEXT NOT NULL,
        role TEXT CHECK(role IN ('super_admin','school_admin','teacher','student','parent')) NOT NULL,
        class_id INTEGER REFERENCES classes(id), photo_url TEXT, face_embedding TEXT,
        face_enrolled INTEGER DEFAULT 0,
        status TEXT DEFAULT 'active' CHECK(status IN ('active','suspended','locked')),
        login_attempts INTEGER DEFAULT 0, last_login TIMESTAMP, device_id TEXT,
        created_at TIMESTAMP DEFAULT NOW(), updated_at TIMESTAMP DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS attendance_logs (
        id SERIAL PRIMARY KEY, user_id INTEGER REFERENCES users(id),
        class_id INTEGER REFERENCES classes(id),
        type TEXT CHECK(type IN ('check_in','check_out')) NOT NULL,
        status TEXT CHECK(status IN ('hadir','terlambat','izin','sakit','alpha')) NOT NULL,
        timestamp TIMESTAMP NOT NULL DEFAULT NOW(), lat REAL, lon REAL, accuracy REAL, distance REAL,
        similarity_score REAL, liveness_passed INTEGER DEFAULT 0, photo_url TEXT,
        device_id TEXT, session_id TEXT, notes TEXT, created_at TIMESTAMP DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS face_logs (
        id SERIAL PRIMARY KEY, user_id INTEGER REFERENCES users(id),
        action TEXT CHECK(action IN ('enroll','verify','reenroll')) NOT NULL,
        similarity_score REAL, liveness_score REAL, quality_score REAL,
        status TEXT CHECK(status IN ('success','failed')) NOT NULL,
        photo_url TEXT, device_id TEXT, created_at TIMESTAMP DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS notifications (
        id SERIAL PRIMARY KEY, user_id INTEGER REFERENCES users(id),
        type TEXT CHECK(type IN ('attendance','system','reminder','correction','broadcast')) NOT NULL,
        title TEXT NOT NULL, body TEXT, is_read INTEGER DEFAULT 0,
        sent_at TIMESTAMP DEFAULT NOW(), created_at TIMESTAMP DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS attendance_corrections (
        id SERIAL PRIMARY KEY, user_id INTEGER REFERENCES users(id),
        attendance_id INTEGER REFERENCES attendance_logs(id),
        type TEXT CHECK(type IN ('missed_checkin','missed_checkout','wrong_status','others')) NOT NULL,
        reason TEXT NOT NULL, proof_url TEXT, status TEXT DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
        reviewed_by INTEGER REFERENCES users(id), review_notes TEXT,
        created_at TIMESTAMP DEFAULT NOW(), updated_at TIMESTAMP DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS audit_logs (
        id SERIAL PRIMARY KEY, user_id INTEGER REFERENCES users(id),
        action TEXT NOT NULL, entity TEXT NOT NULL, entity_id INTEGER,
        details TEXT, ip TEXT, user_agent TEXT, created_at TIMESTAMP DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS device_registry (
        id SERIAL PRIMARY KEY, user_id INTEGER REFERENCES users(id),
        device_id TEXT NOT NULL, device_name TEXT, os TEXT, browser TEXT,
        is_blocked INTEGER DEFAULT 0, last_login TIMESTAMP, created_at TIMESTAMP DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS system_configs (
        id SERIAL PRIMARY KEY, school_id INTEGER REFERENCES schools(id),
        config_key TEXT NOT NULL, config_value TEXT, updated_by INTEGER REFERENCES users(id),
        created_at TIMESTAMP DEFAULT NOW(), updated_at TIMESTAMP DEFAULT NOW(),
        UNIQUE(school_id, config_key)
      );
      CREATE TABLE IF NOT EXISTS sessions (
        id SERIAL PRIMARY KEY, user_id INTEGER REFERENCES users(id),
        token TEXT UNIQUE NOT NULL, refresh_token TEXT UNIQUE,
        device_id TEXT, ip TEXT, is_active INTEGER DEFAULT 1,
        expires_at TIMESTAMP NOT NULL, created_at TIMESTAMP DEFAULT NOW()
      );
    `);
  } else if (dbType === 'mysql') {
    await exec(`
      CREATE TABLE IF NOT EXISTS schools (
        id INT AUTO_INCREMENT PRIMARY KEY, name TEXT NOT NULL, address TEXT,
        lat DOUBLE DEFAULT -6.989541, lon DOUBLE DEFAULT 112.3777215, radius DOUBLE DEFAULT 100,
        logo TEXT, timezone TEXT DEFAULT 'Asia/Jakarta', is_active INT DEFAULT 1,
        created_at TIMESTAMP DEFAULT NOW(), updated_at TIMESTAMP DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS academic_years (
        id INT AUTO_INCREMENT PRIMARY KEY, school_id INT, FOREIGN KEY (school_id) REFERENCES schools(id),
        name TEXT NOT NULL, semester ENUM('Ganjil','Genap') NOT NULL,
        is_active INT DEFAULT 0, start_date TEXT, end_date TEXT, created_at TIMESTAMP DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS classes (
        id INT AUTO_INCREMENT PRIMARY KEY, school_id INT, FOREIGN KEY (school_id) REFERENCES schools(id),
        academic_year_id INT, FOREIGN KEY (academic_year_id) REFERENCES academic_years(id),
        name TEXT NOT NULL, major TEXT, level TEXT, homeroom_teacher_id INT,
        is_active INT DEFAULT 1, created_at TIMESTAMP DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS users (
        id INT AUTO_INCREMENT PRIMARY KEY, school_id INT, FOREIGN KEY (school_id) REFERENCES schools(id),
        nis TEXT UNIQUE, nip TEXT UNIQUE, email TEXT UNIQUE, phone TEXT,
        name TEXT NOT NULL, password TEXT NOT NULL,
        role ENUM('super_admin','school_admin','teacher','student','parent') NOT NULL,
        class_id INT, FOREIGN KEY (class_id) REFERENCES classes(id),
        photo_url TEXT, face_embedding TEXT, face_enrolled INT DEFAULT 0,
        status ENUM('active','suspended','locked') DEFAULT 'active',
        login_attempts INT DEFAULT 0, last_login TIMESTAMP NULL, device_id TEXT,
        created_at TIMESTAMP DEFAULT NOW(), updated_at TIMESTAMP DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS attendance_logs (
        id INT AUTO_INCREMENT PRIMARY KEY, user_id INT, FOREIGN KEY (user_id) REFERENCES users(id),
        class_id INT, FOREIGN KEY (class_id) REFERENCES classes(id),
        type ENUM('check_in','check_out') NOT NULL,
        status ENUM('hadir','terlambat','izin','sakit','alpha') NOT NULL,
        timestamp TIMESTAMP NOT NULL DEFAULT NOW(), lat DOUBLE, lon DOUBLE, accuracy DOUBLE, distance DOUBLE,
        similarity_score DOUBLE, liveness_passed INT DEFAULT 0, photo_url TEXT,
        device_id TEXT, session_id TEXT, notes TEXT, created_at TIMESTAMP DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS face_logs (
        id INT AUTO_INCREMENT PRIMARY KEY, user_id INT, FOREIGN KEY (user_id) REFERENCES users(id),
        action ENUM('enroll','verify','reenroll') NOT NULL,
        similarity_score DOUBLE, liveness_score DOUBLE, quality_score DOUBLE,
        status ENUM('success','failed') NOT NULL,
        photo_url TEXT, device_id TEXT, created_at TIMESTAMP DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS notifications (
        id INT AUTO_INCREMENT PRIMARY KEY, user_id INT, FOREIGN KEY (user_id) REFERENCES users(id),
        type ENUM('attendance','system','reminder','correction','broadcast') NOT NULL,
        title TEXT NOT NULL, body TEXT, is_read INT DEFAULT 0,
        sent_at TIMESTAMP DEFAULT NOW(), created_at TIMESTAMP DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS attendance_corrections (
        id INT AUTO_INCREMENT PRIMARY KEY, user_id INT, FOREIGN KEY (user_id) REFERENCES users(id),
        attendance_id INT, FOREIGN KEY (attendance_id) REFERENCES attendance_logs(id),
        type ENUM('missed_checkin','missed_checkout','wrong_status','others') NOT NULL,
        reason TEXT NOT NULL, proof_url TEXT, status ENUM('pending','approved','rejected') DEFAULT 'pending',
        reviewed_by INT, FOREIGN KEY (reviewed_by) REFERENCES users(id), review_notes TEXT,
        created_at TIMESTAMP DEFAULT NOW(), updated_at TIMESTAMP DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS audit_logs (
        id INT AUTO_INCREMENT PRIMARY KEY, user_id INT, FOREIGN KEY (user_id) REFERENCES users(id),
        action TEXT NOT NULL, entity TEXT NOT NULL, entity_id INT,
        details TEXT, ip TEXT, user_agent TEXT, created_at TIMESTAMP DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS device_registry (
        id INT AUTO_INCREMENT PRIMARY KEY, user_id INT, FOREIGN KEY (user_id) REFERENCES users(id),
        device_id TEXT NOT NULL, device_name TEXT, os TEXT, browser TEXT,
        is_blocked INT DEFAULT 0, last_login TIMESTAMP NULL, created_at TIMESTAMP DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS system_configs (
        id INT AUTO_INCREMENT PRIMARY KEY, school_id INT, FOREIGN KEY (school_id) REFERENCES schools(id),
        config_key TEXT NOT NULL, config_value TEXT, updated_by INT, FOREIGN KEY (updated_by) REFERENCES users(id),
        created_at TIMESTAMP DEFAULT NOW(), updated_at TIMESTAMP DEFAULT NOW(),
        UNIQUE KEY uk_school_config (school_id, config_key(255))
      );
      CREATE TABLE IF NOT EXISTS sessions (
        id INT AUTO_INCREMENT PRIMARY KEY, user_id INT, FOREIGN KEY (user_id) REFERENCES users(id),
        token TEXT UNIQUE NOT NULL, refresh_token TEXT UNIQUE,
        device_id TEXT, ip TEXT, is_active INT DEFAULT 1,
        expires_at TIMESTAMP NOT NULL, created_at TIMESTAMP DEFAULT NOW()
      );
    `);
  } else {
    const fs = require('fs');
    const schema = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
    getSqlite().exec(schema);
  }
  await seedData();
}

async function seedData() {
  const existing = await get("SELECT id FROM users WHERE role = 'super_admin' AND email = 'admin@sats.id'");
  if (existing) return;

  const bcrypt = require('bcryptjs');
  const hashedPwd = bcrypt.hashSync('Admin@123', 10);

  await run("INSERT INTO schools (name, address, lat, lon, radius) VALUES (?, ?, ?, ?, ?)",
    ['SMK Smart Attendance', 'Jl. Pendidikan No. 1, Jakarta', -6.989541, 112.3777215, 100]);
  await run("INSERT INTO users (nis, email, name, password, role, school_id, status) VALUES (?, ?, ?, ?, ?, ?, 'active')",
    ['ADM001', 'admin@sats.id', 'Super Administrator', hashedPwd, 'super_admin', 1]);

  const defaults = [
    ['check_in_start', '06:30'], ['check_in_end', '08:00'], ['check_out_start', '15:00'],
    ['check_out_end', '18:00'], ['fr_threshold', '95'], ['gps_accuracy_min', '20'],
    ['late_threshold_minutes', '30'], ['session_timeout_minutes', '30'], ['max_login_attempts', '5']
  ];
  for (const [key, val] of defaults) {
    await run("INSERT INTO system_configs (school_id, config_key, config_value) VALUES (1, ?, ?)", [key, val]);
  }
  await run("INSERT INTO academic_years (school_id, name, semester, is_active) VALUES (1, '2025/2026', 'Ganjil', 1)");

  const studentPwd = bcrypt.hashSync('Siswa@123', 10);
  const teacherPwd = bcrypt.hashSync('Guru@123', 10);

  await run("INSERT INTO classes (school_id, academic_year_id, name, major) VALUES (1, 1, 'XII RPL 1', 'Rekayasa Perangkat Lunak')");

  const students = [
    { nis: 'S001', name: 'Ahmad Dani' }, { nis: 'S002', name: 'Budi Santoso' },
    { nis: 'S003', name: 'Citra Lestari' }, { nis: 'S004', name: 'Dewi Sartika' },
    { nis: 'S005', name: 'Eko Prasetyo' }
  ];
  for (const s of students) {
    await run("INSERT INTO users (school_id, nis, name, password, role, class_id) VALUES (1, ?, ?, ?, 'student', 1)",
      [s.nis, s.name, studentPwd]);
  }
  await run("INSERT INTO users (school_id, nis, name, password, role) VALUES (1, 'T001', 'Guru Utama', ?, 'teacher')", [teacherPwd]);
}

async function close() {
  if (pgPool) await pgPool.end();
  if (mysqlPool) await mysqlPool.end();
  if (sqliteDb) sqliteDb.close();
}

module.exports = { get, all, run, query, exec, initializeDatabase, close };
