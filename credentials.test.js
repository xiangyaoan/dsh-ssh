// Credential-sync checks for the SSH terminal, runnable with `node credentials.test.js`.
import assert from 'node:assert/strict'
import { syncSecrets, readSecrets, recordKey } from './credentials.js'

let passed = 0
async function check(name, fn) {
  try { await fn(); passed += 1; console.log('ok   ' + name) }
  catch (error) { console.error('FAIL ' + name + ': ' + (error && error.message)); process.exitCode = 1 }
}

/** An in-memory credential store mirroring the seam's record half. */
function fakeStore(initial = {}) {
  const records = new Map(Object.entries(initial))
  return {
    records,
    async readRecord(key) { return records.has(key) ? records.get(key) : undefined },
    async listRecords() { return [...records.keys()].map((key) => ({ key, kind: records.get(key).kind })) },
    async modifyRecord(key, mutate) { const next = await mutate(records.get(key)); if (next !== undefined) records.set(key, next); return next },
    async deleteRecord(key) { records.delete(key) },
  }
}

const KEY = recordKey('c-abc')
const STORED = { kind: 'grant', payload: { password: 's3cret', passphrase: '' } }

await check('a reload that sends no secrets keeps the stored ones', async () => {
  // Regression: the page re-mounts after a restart with no secrets in memory.
  // Treating that as "cleared" deleted every saved password.
  const store = fakeStore({ [KEY]: STORED })
  await syncSecrets(store, [{ id: 'c-abc', host: 'h', port: 22, username: 'u', auth: 'password' }])
  assert.deepEqual(await readSecrets(store, 'c-abc'), { password: 's3cret', passphrase: '' })
})

await check('a password the page sends replaces the stored one', async () => {
  const store = fakeStore({ [KEY]: STORED })
  await syncSecrets(store, [{ id: 'c-abc', password: 'newpass' }])
  assert.equal((await readSecrets(store, 'c-abc')).password, 'newpass')
})

await check('sending only the passphrase keeps the stored password', async () => {
  const store = fakeStore({ [KEY]: STORED })
  await syncSecrets(store, [{ id: 'c-abc', passphrase: 'k3y' }])
  assert.deepEqual(await readSecrets(store, 'c-abc'), { password: 's3cret', passphrase: 'k3y' })
})

await check('a null secret clears the record', async () => {
  const store = fakeStore({ [KEY]: STORED })
  await syncSecrets(store, [{ id: 'c-abc', password: null }])
  assert.deepEqual(await readSecrets(store, 'c-abc'), { password: '', passphrase: '' })
})

await check('a connection removed from the catalog loses its record', async () => {
  const store = fakeStore({ [KEY]: STORED, [recordKey('c-gone')]: STORED })
  await syncSecrets(store, [{ id: 'c-abc' }])
  assert.equal((await readSecrets(store, 'c-abc')).password, 's3cret')
  assert.deepEqual(await readSecrets(store, 'c-gone'), { password: '', passphrase: '' })
})

await check('records outside this scope are never touched', async () => {
  const other = 'some-other-plugin/thing'
  const store = fakeStore({ [other]: STORED })
  await syncSecrets(store, [])
  assert.ok(store.records.has(other), 'foreign record must survive')
})

await check('an id the key grammar rejects is never addressed', async () => {
  const store = fakeStore()
  await syncSecrets(store, [{ id: 'Bad_Id', password: 'x' }])
  assert.equal(store.records.size, 0)
})

console.log(`\n${passed} credential checks passed`)
process.exit(process.exitCode ?? 0)
