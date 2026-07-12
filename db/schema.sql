CREATE TABLE IF NOT EXISTS schools (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  address TEXT,
  lat REAL DEFAULT -6.989541,
  lon REAL DEFAULT 112.3777215,
  radius REAL DEFAULT 100,
  logo TEXT,
  timezone TEXT DEFAULT 'Asia/Jakarta',
  is_active INTEGER DEFAULT 1,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS academic_years (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER REFERENCES schools(id),
  name TEXT NOT NULL,
  semester TEXT CHECK(semester IN ('Ganjil','Genap')) NOT NULL,
  is_active INTEGER DEFAULT 0,
  start_date TEXT,
  end_date TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS classes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER REFERENCES schools(id),
  academic_year_id INTEGER REFERENCES academic_years(id),
  name TEXT NOT NULL,
  major TEXT,
  level TEXT,
  homeroom_teacher_id INTEGER,
  is_active INTEGER DEFAULT 1,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER REFERENCES schools(id),
  nis TEXT UNIQUE,
  nip TEXT UNIQUE,
  email TEXT UNIQUE,
  phone TEXT,
  name TEXT NOT NULL,
  password TEXT NOT NULL,
  role TEXT CHECK(role IN ('super_admin','school_admin','teacher','student','parent')) NOT NULL,
  class_id INTEGER REFERENCES classes(id),
  photo_url TEXT,
  face_embedding TEXT,
  face_enrolled INTEGER DEFAULT 0,
  status TEXT DEFAULT 'active' CHECK(status IN ('active','suspended','locked')),
  login_attempts INTEGER DEFAULT 0,
  last_login TEXT,
  device_id TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS attendance_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id),
  class_id INTEGER REFERENCES classes(id),
  type TEXT CHECK(type IN ('check_in','check_out')) NOT NULL,
  status TEXT CHECK(status IN ('hadir','terlambat','izin','sakit','alpha')) NOT NULL,
  timestamp TEXT NOT NULL DEFAULT (datetime('now')),
  lat REAL,
  lon REAL,
  accuracy REAL,
  distance REAL,
  similarity_score REAL,
  liveness_passed INTEGER DEFAULT 0,
  photo_url TEXT,
  device_id TEXT,
  session_id TEXT,
  notes TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS face_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id),
  action TEXT CHECK(action IN ('enroll','verify','reenroll')) NOT NULL,
  similarity_score REAL,
  liveness_score REAL,
  quality_score REAL,
  status TEXT CHECK(status IN ('success','failed')) NOT NULL,
  photo_url TEXT,
  device_id TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id),
  type TEXT CHECK(type IN ('attendance','system','reminder','correction','broadcast')) NOT NULL,
  title TEXT NOT NULL,
  body TEXT,
  is_read INTEGER DEFAULT 0,
  sent_at TEXT DEFAULT (datetime('now')),
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS attendance_corrections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id),
  attendance_id INTEGER REFERENCES attendance_logs(id),
  type TEXT CHECK(type IN ('missed_checkin','missed_checkout','wrong_status','others')) NOT NULL,
  reason TEXT NOT NULL,
  proof_url TEXT,
  status TEXT DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
  reviewed_by INTEGER REFERENCES users(id),
  review_notes TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id),
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id INTEGER,
  details TEXT,
  ip TEXT,
  user_agent TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS device_registry (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id),
  device_id TEXT NOT NULL,
  device_name TEXT,
  os TEXT,
  browser TEXT,
  is_blocked INTEGER DEFAULT 0,
  last_login TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS system_configs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER REFERENCES schools(id),
  config_key TEXT NOT NULL,
  config_value TEXT,
  updated_by INTEGER REFERENCES users(id),
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  UNIQUE(school_id, config_key)
);

CREATE TABLE IF NOT EXISTS sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id),
  token TEXT UNIQUE NOT NULL,
  refresh_token TEXT UNIQUE,
  device_id TEXT,
  ip TEXT,
  is_active INTEGER DEFAULT 1,
  expires_at TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now'))
);
