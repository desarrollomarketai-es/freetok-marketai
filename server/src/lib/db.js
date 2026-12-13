import { DatabaseSync } from 'node:sqlite'
import { config } from '../config.js'

export const db = new DatabaseSync(config.dbFile)

db.exec('PRAGMA journal_mode = WAL')
db.exec('PRAGMA foreign_keys = ON')
// WAL permite leer mientras se escribe, pero un solo escritor a la vez: el
// servidor registra cada pedido y cualquier script que toque la misma base
// chocaba contra el candado y moría con "database is locked".
db.exec('PRAGMA busy_timeout = 5000')

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id         TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS providers (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  base_url    TEXT NOT NULL,
  signup_url  TEXT,
  docs_url    TEXT,
  style       TEXT NOT NULL DEFAULT 'openai',
  needs_key   INTEGER NOT NULL DEFAULT 1,
  auth_header TEXT NOT NULL DEFAULT 'bearer',
  notes       TEXT,
  enabled     INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS models (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  provider_id     TEXT NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
  model_id        TEXT NOT NULL,
  label           TEXT,
  context_length  INTEGER,
  rpm             INTEGER,
  requests_per_day INTEGER,
  tokens_per_day  INTEGER,
  requires_signup INTEGER NOT NULL DEFAULT 1,
  free_tier       INTEGER,
  verified_at     INTEGER,
  UNIQUE (provider_id, model_id)
);

CREATE TABLE IF NOT EXISTS provider_keys (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider_id TEXT NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
  secret_enc TEXT NOT NULL,
  secret_iv  TEXT NOT NULL,
  secret_tag TEXT NOT NULL,
  label      TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (user_id, provider_id)
);

CREATE TABLE IF NOT EXISTS api_tokens (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  prefix     TEXT NOT NULL,
  name       TEXT,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);

CREATE TABLE IF NOT EXISTS request_log (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id           INTEGER REFERENCES users(id) ON DELETE SET NULL,
  provider_id       TEXT,
  model             TEXT,
  status            TEXT NOT NULL,
  http_status       INTEGER,
  latency_ms        INTEGER,
  prompt_tokens     INTEGER,
  completion_tokens INTEGER,
  error             TEXT,
  created_at        INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS conversations (
  id         TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title      TEXT,
  model      TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role            TEXT NOT NULL,
  content         TEXT NOT NULL,
  created_at      INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_log_user_time ON request_log (user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_log_provider  ON request_log (provider_id, created_at);
CREATE INDEX IF NOT EXISTS idx_msg_conv      ON messages (conversation_id);
`)

// Columnas agregadas después del esquema original: sqlite no tiene
// "ADD COLUMN IF NOT EXISTS", así que se prueba y se ignora el error.
for (const [table, column, decl] of [
  ['models', 'free_tier', 'INTEGER'],
  ['models', 'supports_chat', 'INTEGER'],
  ['models', 'supports_tools', 'INTEGER'],
  ['providers', 'keyless_chat', 'INTEGER NOT NULL DEFAULT 0'],
]) {
  try { db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${decl}`) }
  catch (err) { if (!/duplicate column/i.test(err.message)) throw err }
}
