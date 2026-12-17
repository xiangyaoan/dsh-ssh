// Confirmation-gate checks, runnable with `node gate.test.js`.
// Deliberately not on node:test: its runner waits on every pending timer and
// the gate's ttl timer kept the process alive here. Plain asserts + exit code
// are enough and match how CI invokes this file.
import assert from 'node:assert/strict'
import { ConfirmGate } from './gate.js'

let passed = 0
async function check(name, fn) {
  try { await fn(); passed += 1; console.log('ok   ' + name) }
  catch (error) { console.error('FAIL ' + name + ': ' + (error && error.message)); process.exitCode = 1 }
}

/** A gate that approves whatever arrives, like a user clicking Allow. */
function autoApproving(delayMs = 0) {
  const gate = new ConfirmGate()
  const seen = []
  gate.subscribe((event) => {
    if (event.action !== 'created') return
    seen.push(event)
    setTimeout(() => gate.decide(event.id, true), delayMs).unref?.()
  })
  return { gate, seen }
}

await check('ask blocks until decided, then reports approval', async () => {
  const { gate, seen } = autoApproving(30)
  const started = Date.now()
  const decision = await gate.ask({ sessionId: 's1', connectionId: 'c1', connectionName: 'prod', command: 'ls' })
  assert.equal(decision.approved, true)
  assert.equal(seen.length, 1)
  assert.equal(seen[0].command, 'ls')
  assert.equal(seen[0].connectionName, 'prod')
  assert.ok(Date.now() - started >= 20, 'must have waited for the decision')
})

await check('reject leaves the command unrun', async () => {
  const gate = new ConfirmGate()
  gate.subscribe((event) => { if (event.action === 'created') gate.decide(event.id, false) })
  const decision = await gate.ask({ sessionId: 's1', connectionId: 'c1', connectionName: 'prod', command: 'rm -rf /' })
  assert.equal(decision.approved, false)
})

await check('no decision within the ttl refuses the command', async () => {
  const gate = new ConfirmGate()
  const started = Date.now()
  const decision = await gate.ask({ sessionId: 's1', connectionId: 'c1', connectionName: 'prod', command: 'ls', ttlMs: 1000 })
  assert.equal(decision.approved, false)
  assert.ok(Date.now() - started >= 900, 'must have waited the ttl')
})

await check('the first decision wins and a repeat is a no-op', async () => {
  const gate = new ConfirmGate()
  let first = null
  gate.subscribe((event) => { if (event.action === 'created') { first = gate.decide(event.id, true); gate.decide(event.id, false) } })
  const decision = await gate.ask({ sessionId: 's1', connectionId: 'c1', connectionName: 'prod', command: 'ls' })
  assert.equal(decision.approved, true)
  assert.equal(first.ok, true)
})

await check('an unknown or expired id is reported as already decided', () => {
  const gate = new ConfirmGate()
  assert.equal(gate.decide('g-nope', true).ok, false)
})

await check('rejectAll refuses every pending command for one session only', async () => {
  const gate = new ConfirmGate()
  const a = gate.ask({ sessionId: 's1', connectionId: 'c1', connectionName: 'p', command: 'a' })
  const b = gate.ask({ sessionId: 's1', connectionId: 'c1', connectionName: 'p', command: 'b' })
  const other = gate.ask({ sessionId: 's2', connectionId: 'c1', connectionName: 'p', command: 'c' })
  assert.equal(gate.listPending().length, 3)
  gate.rejectAll('s1')
  assert.equal((await a).approved, false)
  assert.equal((await b).approved, false)
  const remaining = gate.listPending()
  assert.equal(remaining.length, 1, 'other session untouched')
  gate.decide(remaining[0].id, true)
  assert.equal((await other).approved, true)
})

await check('a decided command leaves the pending list', async () => {
  const gate = new ConfirmGate()
  gate.subscribe((event) => { if (event.action === 'created') gate.decide(event.id, true) })
  await gate.ask({ sessionId: 's1', connectionId: 'c1', connectionName: 'p', command: 'ls' })
  assert.equal(gate.listPending().length, 0)
})

console.log(`\n${passed} gate checks passed`)
process.exit(process.exitCode ?? 0)
