/**
 * Database backend selection guard.
 *
 * The current Express runtime is still synchronous and uses node:sqlite.
 * MariaDB support is not enabled merely because mysql2 and a MariaDbAdapter
 * exist: every route/repository and the migration runner must be ported first.
 */
export function resolveDatabaseDriver(value = 'sqlite') {
  const driver = String(value ?? '').trim().toLowerCase() || 'sqlite'

  if (driver === 'sqlite') return 'sqlite'

  if (driver === 'mariadb') {
    throw new Error(
      'NEXORA_DB_DRIVER=mariadb is not available yet: the active server runtime still uses synchronous node:sqlite. ' +
      'Do not point production at MariaDB until repositories, routes, startup seeds, and migrations are fully ported and integration-tested.',
    )
  }

  throw new Error(`Unsupported NEXORA_DB_DRIVER "${driver}". Supported runtime: sqlite.`)
}
