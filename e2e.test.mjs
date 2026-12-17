// End-to-end check against the local test SSH server (test-sshd.mjs on 2222):
// open a session, hold a command at the gate, approve it like a user would,
// and prove the command really ran in the shared shell and its output came back.
// Skipped when no server answers on the port, so CI without one stays green.
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import { SshSessions } from './ssh.js'
import { ConfirmGate } from './gate.js'

const host = '127.0.0.1'
const port = Number(process.env.TEST_SSH_PORT || 2222)
const username = process.env.USERNAME || process.env.USER
const home = process.env.USERPROFILE || os.homedir()
const keyPath = process.env.DSH_SSH_TEST_KEY || home + '/.ssh/id_ed25519'

const reachable = await new Promise((resolve) => {
  const socket = net.connect(port, host)
  socket.setTimeout(1500)
  socket.once('connect', () => { socket.destroy(); resolve(true) })
  socket.once('timeout', () => { socket.destroy(); resolve(false) })
  socket.once('error', () => resolve(false))
})
if (!reachable || !existsSync(keyPath)) {
  console.log('skip e2e: ' + (!reachable ? 'no SSH server on ' + host + ':' + port : 'no key at ' + keyPath))
  process.exit(0)
}
const privateKey = readFileSync(keyPath, 'utf8')

const sessions = new SshSessions()
const gate = new ConfirmGate()
gate.subscribe((event) => { if (event.action === 'created') setTimeout(() => gate.decide(event.id, true), 50) })

const { session } = await sessions.open({ id: 'c-test', host, port, username, auth: 'key', privateKey, password: '', passphrase: '' }, {})
assert.equal(session.ready, true)
console.log('ok   session opened over ssh2 to the test server')

const decision = await gate.ask({ sessionId: session.id, connectionId: 'c-test', connectionName: 'test', command: 'echo DSH_SSH_OK' })
assert.equal(decision.approved, true)
console.log('ok   gate approved the command')

const result = await sessions.run(session.id, 'echo DSH_SSH_OK')
assert.ok(result.output.includes('DSH_SSH_OK'), 'output should contain the echo; got: ' + JSON.stringify(result.output))
console.log('ok   command ran in the shared PTY and output came back: ' + JSON.stringify(result.output.trim().slice(0, 60)))

const again = await sessions.run(session.id, 'pwd')
assert.ok(again.output.length > 0)
console.log('ok   second command in the same shell returned output')

sessions.close(session.id)
assert.equal(sessions.list().length, 0)
console.log('ok   session closed')
console.log('\nall end-to-end checks passed')
process.exit(0)
