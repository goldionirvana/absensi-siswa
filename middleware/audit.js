const { run } = require('../db');

async function auditLog(userId, action, entity, entityId, details, ip, userAgent) {
  await run(
    'INSERT INTO audit_logs (user_id, action, entity, entity_id, details, ip, user_agent) VALUES ($1, $2, $3, $4, $5, $6, $7)',
    [userId, action, entity, entityId || null, details ? JSON.stringify(details) : null, ip || null, userAgent || null]
  );
}

function auditMiddleware(req, res, next) {
  if (req.method === 'GET') return next();
  const originalSend = res.json.bind(res);
  res.json = function (body) {
    if (req.user && body && body.success !== undefined) {
      const action = `${req.method} ${req.baseUrl || req.route?.path || req.path}`;
      const entity = req.baseUrl?.replace('/api/', '') || 'unknown';
      setImmediate(() => {
        auditLog(
          req.user.id, action, entity,
          req.params.id || req.body?.id || null,
          { method: req.method, status: res.statusCode, success: body.success },
          req.ip, req.headers['user-agent']
        );
      });
    }
    return originalSend(body);
  };
  next();
}

module.exports = { auditLog, auditMiddleware };
