// better-sqlite3 yüklüyse onu kullanır; yoksa Node'un yerleşik node:sqlite modülüne düşer.
try {
  module.exports = require('better-sqlite3');
  new module.exports(':memory:').close();
} catch (e) {
  const { DatabaseSync } = require('node:sqlite');
  module.exports = class Database {
    constructor(file) { this._db = new DatabaseSync(file); this._tx = 0; }
    exec(sql) { return this._db.exec(sql); }
    pragma(s) { this._db.exec('PRAGMA ' + s); }
    close() { this._db.close(); }
    function(name, opts, fn) { if (typeof opts === 'function') { fn = opts; opts = {}; } this._db.function(name, opts, fn); }
    prepare(sql) {
      const st = this._db.prepare(sql);
      return {
        run: (...a) => { const r = st.run(...a); return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) }; },
        get: (...a) => st.get(...a),
        all: (...a) => st.all(...a),
      };
    }
    transaction(fn) {
      return (...args) => {
        if (this._tx++ > 0) { try { return fn(...args); } finally { this._tx--; } }
        this._db.exec('BEGIN');
        try { const r = fn(...args); this._db.exec('COMMIT'); return r; }
        catch (err) { this._db.exec('ROLLBACK'); throw err; }
        finally { this._tx--; }
      };
    }
  };
}
