const { get, all, run } = require('../db');

async function createNotification(userId, type, title, body) {
  const result = await run(
    'INSERT INTO notifications (user_id, type, title, body) VALUES (?, ?, ?, ?)',
    [userId, type, title, body]
  );
  return result.lastInsertRowid;
}

async function sendAttendanceNotification(studentId, studentName, type, status, timestamp) {
  await createNotification(
    studentId, 'attendance',
    `Absensi ${type === 'check_in' ? 'Masuk' : 'Pulang'} Berhasil`,
    `${studentName}, absensi ${type === 'check_in' ? 'masuk' : 'pulang'} Anda tercatat ${status} pada ${timestamp}`
  );

  const student = await get('SELECT id, class_id FROM users WHERE id = ?', [studentId]);
  if (!student) return;

  if (student.class_id) {
    const classInfo = await get('SELECT homeroom_teacher_id FROM classes WHERE id = ?', [student.class_id]);
    if (classInfo && classInfo.homeroom_teacher_id) {
      await createNotification(
        classInfo.homeroom_teacher_id, 'attendance',
        `Siswa ${type === 'check_in' ? 'Masuk' : 'Pulang'}`,
        `${studentName} telah melakukan absensi ${type === 'check_in' ? 'masuk' : 'pulang'} pukul ${timestamp}`
      );
    }
  }
}

async function sendReminder(userId, type) {
  const messages = {
    check_in: 'Anda belum melakukan absensi masuk hari ini. Segera lakukan absensi!',
    check_out: 'Anda belum melakukan absensi pulang. Jangan lupa absen sebelum pulang!'
  };
  await createNotification(userId, 'reminder', 'Pengingat Absensi', messages[type] || '');
}

async function sendBroadcast(schoolId, title, body) {
  const users = await all('SELECT id FROM users WHERE school_id = ?', [schoolId]);
  for (const u of users) {
    await run('INSERT INTO notifications (user_id, type, title, body) VALUES (?, ?, ?, ?)',
      [u.id, 'broadcast', title, body]);
  }
}

async function sendCorrectionNotification(userId, correctionId, status, notes) {
  const messages = {
    approved: 'Pengajuan koreksi absensi Anda telah disetujui.',
    rejected: `Pengajuan koreksi absensi Anda ditolak. ${notes ? 'Alasan: ' + notes : ''}`
  };
  await createNotification(userId, 'correction', 'Koreksi Absensi', messages[status] || '');
}

module.exports = {
  createNotification, sendAttendanceNotification, sendReminder, sendBroadcast, sendCorrectionNotification
};
