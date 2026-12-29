import { DatabaseSync } from 'node:sqlite'

/**
 * Translates positional `?` placeholders to `$1, $2, ...` when targeting PostgreSQL,
 * ignoring `?` inside single-quoted SQL string literals.
 */
export function translatePlaceholders(sql, dialect = 'sqlite') {
  if (dialect !== 'postgres') return sql
  let index = 0
  let inSingleQuote = false
  let out = ''
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i]
    if (ch === "'") {
      if (inSingleQuote && sql[i + 1] === "'") {
        out += "''"
        i += 1
        continue
      }
      inSingleQuote = !inSingleQuote
      out += ch
      continue
    }
    if (!inSingleQuote && ch === '?') {
      index += 1
      out += `$${index}`
      continue
    }
    out += ch
  }
  return out
}

export class SqliteAdapter {
  constructor(dbInstance, { ownsConnection = false } = {}) {
    if (!dbInstance) throw new Error('SqliteAdapter requires a DatabaseSync instance')
    this.db = dbInstance
    this.dialect = 'sqlite'
    this.ownsConnection = ownsConnection
    this._txDepth = 0
    this._savepointSeq = 0
    this._fts5Supported = null
  }

  query(sql, params = []) {
    return this.db.prepare(sql).all(...params)
  }

  get(sql, params = []) {
    return this.db.prepare(sql).get(...params) ?? null
  }

  run(sql, params = []) {
    const info = this.db.prepare(sql).run(...params)
    return {
      changes: Number(info?.changes ?? 0),
      lastInsertRowid: info?.lastInsertRowid !== undefined ? Number(info.lastInsertRowid) : null,
    }
  }

  exec(sql) {
    this.db.exec(sql)
  }

  /**
   * Composable transaction helper:
   * - Top-level calls use BEGIN IMMEDIATE ... COMMIT / ROLLBACK.
   * - Nested calls use SAVEPOINT / RELEASE / ROLLBACK TO so service methods compose safely.
   */
  transaction(fn) {
    if (typeof fn !== 'function') {
      throw new TypeError('transaction(fn) requires a callback function')
    }
    const isTopLevel = this._txDepth === 0
    const spName = isTopLevel ? null : `nexora_sp_${++this._savepointSeq}`
    if (isTopLevel) {
      this.db.exec('BEGIN IMMEDIATE')
    } else {
      this.db.exec(`SAVEPOINT ${spName}`)
    }
    this._txDepth += 1
    try {
      const result = fn(this)
      if (result && typeof result.then === 'function') {
        throw new Error('SqliteAdapter.transaction() callbacks must be synchronous for SQLite connection integrity')
      }
      if (isTopLevel) {
        this.db.exec('COMMIT')
      } else {
        this.db.exec(`RELEASE SAVEPOINT ${spName}`)
      }
      return result
    } catch (err) {
      try {
        if (isTopLevel) {
          this.db.exec('ROLLBACK')
        } else {
          this.db.exec(`ROLLBACK TO SAVEPOINT ${spName}`)
          this.db.exec(`RELEASE SAVEPOINT ${spName}`)
        }
      } catch {
        /* preserve original error if rollback also fails */
      }
      throw err
    } finally {
      this._txDepth = Math.max(0, this._txDepth - 1)
    }
  }

  supportsFts5() {
    if (this._fts5Supported !== null) return this._fts5Supported
    try {
      const opts = this.db.prepare('PRAGMA compile_options').all()
      if (opts.some((r) => String(r.compile_options || '').toUpperCase().includes('ENABLE_FTS5'))) {
        this._fts5Supported = true
        return true
      }
    } catch {
      /* check directly below */
    }
    try {
      this.db.exec('CREATE VIRTUAL TABLE IF NOT EXISTS _fts5_probe USING fts5(x); DROP TABLE IF EXISTS _fts5_probe;')
      this._fts5Supported = true
    } catch {
      this._fts5Supported = false
    }
    return this._fts5Supported
  }

  pragma(name) {
    return this.db.prepare(`PRAGMA ${name}`).all()
  }

  close() {
    if (this.ownsConnection && typeof this.db.close === 'function') {
      this.db.close()
    }
  }
}

export function createSqliteAdapterFromDb(dbInstance) {
  return new SqliteAdapter(dbInstance, { ownsConnection: false })
}

export function openSqliteAdapter(dbFile, { wal = true, foreignKeys = true, busyTimeoutMs = 5000 } = {}) {
  const conn = new DatabaseSync(dbFile)
  if (wal && dbFile !== ':memory:') {
    conn.exec('PRAGMA journal_mode = WAL')
  }
  if (foreignKeys) {
    conn.exec('PRAGMA foreign_keys = ON')
  }
  if (Number.isFinite(busyTimeoutMs) && busyTimeoutMs > 0) {
    conn.exec(`PRAGMA busy_timeout = ${Math.floor(busyTimeoutMs)}`)
  }
  return new SqliteAdapter(conn, { ownsConnection: true })
}
