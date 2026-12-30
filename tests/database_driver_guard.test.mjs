import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveDatabaseDriver } from '../server/src/persistence/driver.js'

test('database backend defaults safely to the current SQLite runtime', () => {
  assert.equal(resolveDatabaseDriver(), 'sqlite')
  assert.equal(resolveDatabaseDriver(''), 'sqlite')
  assert.equal(resolveDatabaseDriver(' SQLITE '), 'sqlite')
})

test('MariaDB cannot be selected while the production runtime is still synchronous SQLite', () => {
  assert.throws(
    () => resolveDatabaseDriver('mariadb'),
    /NEXORA_DB_DRIVER=mariadb is not available yet.*synchronous node:sqlite/s,
  )
})

test('unknown database backends fail with an explicit configuration error', () => {
  assert.throws(
    () => resolveDatabaseDriver('postgres'),
    /Unsupported NEXORA_DB_DRIVER "postgres"/,
  )
})
