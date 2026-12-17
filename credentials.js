/**
 * Credential storage for the SSH terminal.
 *
 * Passwords and private-key passphrases never live in `connections.json` or
 * the page's localStorage. Each shared connection that has a secret is stored
 * as one DSH credential record keyed `dsh-ssh/<connection-id>`; the catalog
 * keeps everything else, including the path to a private key (the key file
 * itself is never copied).
 */

/** Credential record scope: a lowercase hyphenated identifier. */
const SCOPE = 'dsh-ssh'

/** A credential key segment must match this pattern to be addressable. */
const SEGMENT = /^[a-z][a-z0-9-]*$/

/** Whether a connection id can address a credential record. */
export function keySegment(id) {
  return typeof id === 'string' && SEGMENT.test(id)
}

/** Build the raw `<scope>/<id>` key for one connection. */
export function recordKey(id) {
  return `${SCOPE}/${id}`
}

/**
 * Read the stored secrets for one connection.
 * @returns {Promise<{password: string, passphrase: string}>}
 */
export async function readSecrets(credentials, id) {
  const empty = { password: '', passphrase: '' }
  if (credentials === undefined || !keySegment(id)) return empty
  try {
    const record = await credentials.readRecord(recordKey(id))
    if (record === undefined || record.kind !== 'grant') return empty
    const payload = /** @type {any} */ (record.payload)
    return {
      password: typeof payload?.password === 'string' ? payload.password : '',
      passphrase: typeof payload?.passphrase === 'string' ? payload.passphrase : '',
    }
  } catch {
    return empty
  }
}

/**
 * Store, replace, or remove the secrets for one connection. An all-empty
 * object deletes the record so no stale secret survives an edit.
 */
export async function writeSecrets(credentials, id, secrets) {
  if (credentials === undefined || !keySegment(id)) return
  const key = recordKey(id)
  const password = typeof secrets?.password === 'string' ? secrets.password : ''
  const passphrase = typeof secrets?.passphrase === 'string' ? secrets.passphrase : ''
  if (password === '' && passphrase === '') {
    await credentials.deleteRecord(key).catch(() => {})
    return
  }
  await credentials.modifyRecord(key, async (current) => {
    const payload = /** @type {any} */ (current && current.kind === 'grant' ? current.payload : {}) || {}
    // A field the page did not send keeps its stored value.
    const next = { kind: 'grant', payload: { ...payload } }
    if (secrets === null) { next.payload = {}; return next }
    if ('password' in secrets) next.payload.password = password
    if ('passphrase' in secrets) next.payload.passphrase = passphrase
    if (next.payload.password === '' && next.payload.passphrase === '') return undefined
    return next
  })
}

/**
 * Merge stored secrets into catalog entries. Entries are matched by id.
 */
export async function withSecrets(credentials, entries) {
  if (credentials === undefined) return entries.map((entry) => ({ ...entry, password: '', passphrase: '' }))
  return Promise.all(entries.map(async (entry) => ({ ...entry, ...(await readSecrets(credentials, entry.id)) })))
}

/**
 * Persist the secrets the page sent and remove records for connections that
 * no longer exist.
 *
 * A missing or empty secret field means "the page did not send one", not
 * "the user cleared it": after a reload the browser holds no secret, and
 * deleting the record on that signal would wipe saved credentials on every
 * restart. A record is removed only when its connection leaves the catalog,
 * or when the page sends an explicit null to clear it.
 */
export async function syncSecrets(credentials, entries) {
  if (credentials === undefined) return
  const live = new Set(entries.map((entry) => entry.id))
  for (const entry of entries) {
    if (entry.password === null || entry.passphrase === null) {
      await writeSecrets(credentials, entry.id, null)
      continue
    }
    const hasPassword = typeof entry.password === 'string' && entry.password !== ''
    const hasPassphrase = typeof entry.passphrase === 'string' && entry.passphrase !== ''
    if (hasPassword || hasPassphrase) await writeSecrets(credentials, entry.id, entry)
  }
  try {
    const existing = await credentials.listRecords()
    for (const record of existing) {
      if (!String(record.key).startsWith(`${SCOPE}/`)) continue
      const id = String(record.key).slice(SCOPE.length + 1)
      if (!live.has(id)) await credentials.deleteRecord(record.key).catch(() => {})
    }
  } catch {
    // Enumeration is optional; a store without it keeps orphan records.
  }
}
