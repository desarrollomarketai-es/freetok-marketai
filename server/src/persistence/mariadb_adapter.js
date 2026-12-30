import mysql from 'mysql2/promise'

/**
 * MariaDbAdapter for NEXORA Phase M0 (MariaDB 10.11+ / InnoDB / utf8mb4)
 * Provides query, get, run, exec, and transaction capabilities compatible with mysql2/promise.
 */
export class MariaDbAdapter {
  constructor(connectionOrPool, { ownsConnection = false } = {}) {
    if (!connectionOrPool) throw new Error('MariaDbAdapter requires a mysql2 connection or pool instance')
    this.conn = connectionOrPool
    this.dialect = 'mariadb'
    this.ownsConnection = ownsConnection
    this._txDepth = 0
    this._savepointSeq = 0
  }

  // MariaDB does not provide SQLite FTS5. MemoryRepository uses this capability
  // flag to select its non-FTS search path; this does not make its sync callers
  // compatible with this async adapter.
  supportsFts5() {
    return false
  }

  async query(sql, params = []) {
    const [rows] = await this.conn.query(sql, params)
    return rows
  }

  async get(sql, params = []) {
    const [rows] = await this.conn.query(sql, params)
    if (!rows || rows.length === 0) return null
    return rows[0]
  }

  async run(sql, params = []) {
    const [result] = await this.conn.execute(sql, params)
    return {
      changes: Number(result?.affectedRows ?? 0),
      lastInsertRowid: result?.insertId !== undefined && result.insertId !== 0 ? Number(result.insertId) : null,
    }
  }

  async exec(sql) {
    // For DDL or multi-statement scripts, connection.query is used
    await this.conn.query(sql)
  }

  /**
   * Transaction helper supporting nesting via SAVEPOINT in MariaDB/InnoDB.
   */
  async transaction(fn) {
    if (typeof fn !== 'function') {
      throw new TypeError('transaction(fn) requires a callback function')
    }

    // mysql2 pools do not expose beginTransaction/commit/rollback. A transaction
    // must pin one physical connection for its full lifetime.
    if (typeof this.conn.getConnection === 'function' && typeof this.conn.beginTransaction !== 'function') {
      const connection = await this.conn.getConnection()
      const transactionAdapter = new MariaDbAdapter(connection)
      try {
        return await transactionAdapter.transaction(fn)
      } finally {
        connection.release()
      }
    }

    const isTopLevel = this._txDepth === 0
    const spName = isTopLevel ? null : `nexora_sp_${++this._savepointSeq}`

    if (isTopLevel) {
      await this.conn.beginTransaction()
    } else {
      await this.conn.execute(`SAVEPOINT ${spName}`)
    }
    this._txDepth += 1

    try {
      const result = await fn(this)
      if (isTopLevel) {
        await this.conn.commit()
      } else {
        await this.conn.execute(`RELEASE SAVEPOINT ${spName}`)
      }
      return result
    } catch (err) {
      try {
        if (isTopLevel) {
          await this.conn.rollback()
        } else {
          await this.conn.execute(`ROLLBACK TO SAVEPOINT ${spName}`)
          await this.conn.execute(`RELEASE SAVEPOINT ${spName}`)
        }
      } catch {
        /* preserve original error */
      }
      throw err
    } finally {
      this._txDepth = Math.max(0, this._txDepth - 1)
    }
  }

  async close() {
    if (this.ownsConnection && typeof this.conn.end === 'function') {
      await this.conn.end()
    }
  }
}

export function createMariaDbAdapter(connectionOrPool, options = {}) {
  return new MariaDbAdapter(connectionOrPool, options)
}

export async function openMariaDbPool(config) {
  const pool = mysql.createPool({
    host: config.host || 'localhost',
    port: config.port || 3306,
    user: config.user,
    password: config.password,
    database: config.database || 'nexora',
    waitForConnections: true,
    connectionLimit: config.connectionLimit || 10,
    queueLimit: 0,
    charset: 'utf8mb4_unicode_ci',
    timezone: 'Z',
    multipleStatements: true,
  })
  return new MariaDbAdapter(pool, { ownsConnection: true })
}
