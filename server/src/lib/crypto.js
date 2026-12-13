import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import { config } from '../config.js'

const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }

export function hashPassword(password) {
  const salt = randomBytes(16)
  const derived = scryptSync(password, salt, 64, SCRYPT_PARAMS)
  return `scrypt$${SCRYPT_PARAMS.N}$${SCRYPT_PARAMS.r}$${SCRYPT_PARAMS.p}$${salt.toString('base64')}$${derived.toString('base64')}`
}

export function verifyPassword(password, stored) {
  const parts = String(stored).split('$')
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false
  const [, N, r, p, saltB64, hashB64] = parts
  const salt = Buffer.from(saltB64, 'base64')
  const expected = Buffer.from(hashB64, 'base64')
  let actual
  try {
    actual = scryptSync(password, salt, expected.length, {
      N: Number(N), r: Number(r), p: Number(p), maxmem: 64 * 1024 * 1024,
    })
  } catch {
    return false
  }
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

function aesKey() {
  return config.masterKey
}

// AES-256-GCM with a fresh IV per secret; the auth tag is what stops an attacker
// with write access to the DB from forging a decryptable blob.
export function encryptSecret(plaintext) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', aesKey(), iv)
  const enc = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()])
  return {
    secret_enc: enc.toString('base64'),
    secret_iv: iv.toString('base64'),
    secret_tag: cipher.getAuthTag().toString('base64'),
  }
}

export function decryptSecret(row) {
  const decipher = createDecipheriv('aes-256-gcm', aesKey(), Buffer.from(row.secret_iv, 'base64'))
  decipher.setAuthTag(Buffer.from(row.secret_tag, 'base64'))
  return Buffer.concat([
    decipher.update(Buffer.from(row.secret_enc, 'base64')),
    decipher.final(),
  ]).toString('utf8')
}

export function sha256(value) {
  return createHash('sha256').update(String(value)).digest('hex')
}

export function randomToken(bytes = 32) {
  return randomBytes(bytes).toString('base64url')
}

// Only enough of a router token to recognise it in the UI; the hash is what we store.
export function tokenPrefix(token) {
  return token.slice(0, 12)
}
