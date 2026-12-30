import assert from 'node:assert/strict'
import test from 'node:test'
import {
  blockModel, clearHangFailure, getBlockedModelSnapshot, isModelBlocked, noteHangFailure,
  getTransientProviderGeneration, isTransientProviderGenerationCurrent, resetTransientProviderState,
} from '../server/src/router/transientState.js'

test('credential reset clears only that user provider hang penalty and model blocks', () => {
  const a = { userId: 101, keyed: true }
  const b = { userId: 202, keyed: true }
  const shared = { keyed: false }

  assert.equal(noteHangFailure('provider-x', a, 1000), 1000)
  assert.equal(noteHangFailure('provider-x', a, 1000), 2000)
  assert.equal(noteHangFailure('provider-x', b, 1000), 1000)
  assert.equal(noteHangFailure('provider-x', shared, 1000), 1000)

  blockModel('provider-x', 'model-a', 60_000, a)
  blockModel('provider-x', 'model-b', 60_000, a)
  blockModel('provider-x', 'model-a', 60_000, b)
  blockModel('provider-x', 'model-a', 60_000, shared)

  resetTransientProviderState('provider-x', a)

  // A's model blocks are gone; B and shared remain isolated.
  assert.equal(isModelBlocked('provider-x', 'model-a', a), false)
  assert.equal(isModelBlocked('provider-x', 'model-b', a), false)
  assert.equal(isModelBlocked('provider-x', 'model-a', b), true)
  assert.equal(isModelBlocked('provider-x', 'model-a', shared), true)

  // A's hang counter restarted; the next failure is the first strike again.
  assert.equal(noteHangFailure('provider-x', a, 1000), 1000)
  assert.equal(noteHangFailure('provider-x', b, 1000), 2000)
  assert.equal(noteHangFailure('provider-x', shared, 1000), 2000)

  clearHangFailure('provider-x', a)
  resetTransientProviderState('provider-x', b)
  assert.equal(isModelBlocked('provider-x', 'model-a', b), false)
  assert.equal(isModelBlocked('provider-x', 'model-a', shared), true)
})

test('resetting one provider does not clear another provider for the same user', () => {
  const user = { userId: 303, keyed: true }
  blockModel('provider-x', 'model-a', 60_000, user)
  blockModel('provider-y', 'model-b', 60_000, user)

  resetTransientProviderState('provider-x', user)

  assert.equal(isModelBlocked('provider-x', 'model-a', user), false)
  assert.equal(isModelBlocked('provider-y', 'model-b', user), true)
})

test('health snapshot mirrors the credential scope used by routing', () => {
  const user = { userId: 404, keyed: true }
  const shared = { keyed: false }

  blockModel('provider-keyed', 'shared-model', 60_000, shared)
  blockModel('provider-keyed', 'own-model', 60_000, user)
  blockModel('provider-keyless', 'shared-model', 60_000, shared)

  const snapshot = getBlockedModelSnapshot(404, Date.now(), ['provider-keyed'])

  assert.equal(snapshot['provider-keyed::shared-model'], undefined)
  assert.ok(snapshot['provider-keyed::own-model'])
  assert.ok(snapshot['provider-keyless::shared-model'])
})


test('credential-scoped transient state fails closed without a user id', () => {
  assert.throws(
    () => noteHangFailure('provider-x', { keyed: true }),
    /userId is required/,
  )
  assert.throws(
    () => resetTransientProviderState('provider-x', { keyed: true }),
    /userId is required/,
  )
})


test('credential rotation invalidates transient results from in-flight requests', () => {
  const user = { userId: 505, keyed: true }
  const other = { userId: 606, keyed: true }
  const generation = getTransientProviderGeneration('provider-x', user)

  assert.equal(isTransientProviderGenerationCurrent('provider-x', generation, user), true)
  resetTransientProviderState('provider-x', user)
  assert.equal(isTransientProviderGenerationCurrent('provider-x', generation, user), false)
  assert.equal(isTransientProviderGenerationCurrent('provider-x', generation, other), true)
})
