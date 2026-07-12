const { initializeDatabase, get, all, run, query, exec, close } = require('./index');

module.exports = { initializeDatabase, getDb: () => ({ get, all, run, query, exec }), get, all, run, query, exec, close, prepare: () => {} };
