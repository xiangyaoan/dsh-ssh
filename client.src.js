/**
 * Client half of the SSH terminal.
 *
 * Registers a right-sidebar tab type, the same way DSH's own terminal does:
 * "More" in the right sidebar offers SSH terminal, each tab is one SSH
 * session (the type is `multiple`, so several can be open at once), and a
 * tab that was opened without a connection first shows a picker. Connection
 * profiles (password or private key) are managed from that picker. The
 * terminal is shared with the agent: keystrokes go straight to the Host and
 * into the same PTY the agent writes to, and a pending agent command appears
 * as a card above the terminal for the user to approve or reject.
 */
window.__ModuleLoader__.load({
  id: '@xiangyaoan/dsh-ssh',
  factory(require) {
    const React = require('react')
    const { useState, useEffect, useRef, useCallback, useLayoutEffect } = React
    const h = React.createElement

    const API_PATH = '/dsh-plugin-ssh/api'
    const TAB_ID = '@xiangyaoan/dsh-ssh'
    const TAB_KIND = 'dsh-ssh'
    const STORAGE_KEY = 'dsh-ssh.v1'
    /** Right-sidebar tab contentId -> the SSH session it owns. */
    const tabSessions = new Map()

    const ZH = typeof navigator !== 'undefined' && String(navigator.language || '').toLowerCase().startsWith('zh')
    const T = ZH ? {
      panel: 'SSH 终端',
      pickTitle: '选择要连接的主机',
      guideHint: '打开一个 SSH 会话；你和 AI 共享同一个终端。',
      switchHost: '换主机',
      connectionMissing: '这个连接已被删除',
      connections: '连接列表',
      newConnection: '新增连接',
      edit: '编辑', delete: '删除', connect: '连接', back: '连接列表',
      name: '名称', host: '主机', port: '端口', username: '用户名',
      auth: '认证方式', authPassword: '密码', authKey: '私钥',
      password: '密码', privateKeyPath: '私钥路径', passphrase: '私钥口令',
      share: '允许 AI 工具使用此连接',
      shareNote: '勾选后，本机会另存一份该连接（不含密码和口令）给 agent 的 SSH 工具。AI 执行命令前必须在面板里经你确认。',
      save: '保存', cancel: '取消', test: '测试连接', testing: '测试中…',
      reconnect: '重新连接', close: '关闭会话', closeAll: '关闭全部', addSession: '新开终端',
      connected: '已连接', connecting: '连接中…', closed: '已关闭',
      empty: '还没有连接', emptyHint: '新增一个 SSH 主机开始使用。',
      noSessions: '还没有打开的终端', noSessionsHint: '点击「连接」在该主机上打开一个交互式终端。',
      formMissing: '请填写主机、端口和用户名',
      formMissingKey: '私钥认证需要填写私钥路径',
      deleteConfirm: '删除这个连接配置？',
      testOk: '连接成功', testFail: '连接失败',
      confirmTitle: 'AI 请求执行命令',
      confirmHint: '这条命令会输入到你正在看的终端里。确认后才会执行。',
      approve: '允许', reject: '拒绝',
      inputPending: 'AI 请求发送输入',
      secretsNote: '密码和私钥口令保存在 DSH 凭据库，不写入页面本地存储。',
      agentBlocked: '该连接未允许 AI 使用',
      sessionTitle: '终端',
    } : {
      panel: 'SSH terminal',
      pickTitle: 'Choose a host to connect to',
      guideHint: 'Open an SSH session that you and the agent share.',
      switchHost: 'Switch host',
      connectionMissing: 'This connection was removed',
      connections: 'Connections',
      newConnection: 'New connection',
      edit: 'Edit', delete: 'Delete', connect: 'Connect', back: 'Connections',
      name: 'Name', host: 'Host', port: 'Port', username: 'User',
      auth: 'Authentication', authPassword: 'Password', authKey: 'Private key',
      password: 'Password', privateKeyPath: 'Key path', passphrase: 'Key passphrase',
      share: 'Let AI tools use this connection',
      shareNote: 'Saving also keeps a copy of this connection (without its password or passphrase) for the agent\'s SSH tools. Every agent command must be confirmed in this panel before it runs.',
      save: 'Save', cancel: 'Cancel', test: 'Test connection', testing: 'Testing…',
      reconnect: 'Reconnect', close: 'Close session', closeAll: 'Close all', addSession: 'New terminal',
      connected: 'Connected', connecting: 'Connecting…', closed: 'Closed',
      empty: 'No connections yet', emptyHint: 'Add an SSH host to get started.',
      noSessions: 'No terminal open', noSessionsHint: 'Click Connect to open an interactive terminal on that host.',
      formMissing: 'Host, port and user are required',
      formMissingKey: 'Key authentication needs a key path',
      deleteConfirm: 'Delete this connection profile?',
      testOk: 'Connected', testFail: 'Connection failed',
      confirmTitle: 'Agent wants to run a command',
      confirmHint: 'It will be typed into the terminal you are watching and runs only if you allow it.',
      approve: 'Allow', reject: 'Deny',
      inputPending: 'Agent wants to send input',
      secretsNote: 'Passwords and key passphrases live in the DSH credential store, never in this page\'s local storage.',
      agentBlocked: 'AI is not allowed on this connection',
      sessionTitle: 'Terminal',
    }

    // Every colour is a DSH design token, with no literal fallback: a missing
 // token must show as "unset" in devtools, not as a light-theme colour that
 // hides text on a dark theme. The terminal region is the one exception; it is
 // a fixed dark surface by design so xterm's palette reads the same in both
 // themes.
    const STYLES = `
.ssh-root{display:flex;flex:1 1 auto;flex-direction:column;min-height:0;height:100%;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-base);font-family:inherit;font-size:13px;line-height:20px}
.ssh-head{display:flex;flex:0 0 auto;align-items:center;gap:8px;height:46px;padding:0 16px;border-bottom:0.5px solid var(--dsw-alias-border-l1)}
.ssh-head h2{margin:0;font-size:15px;font-weight:600;line-height:22px}
.ssh-head .ssh-spacer{flex:1 1 auto}
.ssh-body{display:flex;flex:1 1 auto;min-height:0}
.ssh-list{display:flex;flex:1 1 auto;flex-direction:column;gap:6px;padding:14px 16px;overflow:auto}
.ssh-row{display:flex;align-items:center;gap:10px;padding:9px 11px;border:0.5px solid var(--dsw-alias-border-l1);border-radius:9px;cursor:pointer;background:var(--dsw-alias-bg-layer-1)}
.ssh-row:hover{border-color:var(--dsw-alias-border-selected)}
.ssh-row-main{flex:1 1 auto;min-width:0}
.ssh-row-name{font-weight:600;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.ssh-row-sub{color:var(--dsw-alias-label-secondary);font-size:12px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.ssh-tag{display:inline-flex;align-items:center;height:18px;padding:0 6px;border-radius:999px;font-size:11px;line-height:16px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary)}
.ssh-tag.ssh-tag-ai{background:var(--dsw-alias-state-business-tertiary);color:var(--dsw-alias-state-business-primary)}
.ssh-btn{display:inline-flex;align-items:center;justify-content:center;height:32px;padding:0 14px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:8px;background:transparent;color:inherit;font:inherit;font-size:13px;line-height:20px;cursor:pointer;white-space:nowrap}
.ssh-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-1)}
.ssh-btn:disabled{opacity:.5;cursor:default}
/* Same pairing as db-browser and redis-browser: brand-primary is the theme's
 strong colour and bg-base its inverse, so this is a solid high-contrast fill
 that follows the theme (dark-on-light in light, light-on-dark in dark). */
.ssh-btn.ssh-btn-primary{border-color:transparent;background:var(--dsw-alias-brand-primary);color:var(--dsw-alias-bg-base)}
.ssh-btn.ssh-btn-primary:hover:not(:disabled){background:var(--dsw-alias-brand-primary);filter:brightness(1.06)}
.ssh-btn.ssh-btn-danger{color:var(--dsw-alias-state-error-primary)}
.ssh-btn.ssh-btn-danger:hover:not(:disabled){background:var(--dsw-alias-bg-layer-1)}
.ssh-form{display:flex;flex:1 1 auto;flex-direction:column;gap:12px;padding:16px;overflow:auto}
.ssh-field{display:flex;flex-direction:column;gap:4px}
.ssh-field label{font-size:12px;color:var(--dsw-alias-label-secondary)}
.ssh-input{height:32px;box-sizing:border-box;padding:0 10px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;outline:none}
.ssh-input:focus{border-color:var(--dsw-alias-state-business-primary);box-shadow:0 0 0 1px var(--dsw-alias-state-business-primary)}
.ssh-grid{display:grid;grid-template-columns:1fr 110px;gap:12px}
.ssh-check{display:flex;align-items:flex-start;gap:8px;cursor:pointer}
.ssh-check input{margin-top:4px}
.ssh-note{margin:0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.ssh-ok{color:var(--dsw-alias-state-success-primary)}
.ssh-bad{color:var(--dsw-alias-state-error-primary)}
.ssh-actions{display:flex;gap:8px;justify-content:flex-end}
.ssh-term-wrap{position:relative;display:flex;flex:1 1 auto;flex-direction:column;min-height:0;background:#1e1e1e}
.ssh-term{display:flex;flex:1 1 auto;min-height:0;padding:4px 0 0 6px}
.ssh-term .xterm{height:100%}
.ssh-tabs{display:flex;flex:0 0 auto;gap:2px;padding:4px 8px 0;background:var(--dsw-alias-bg-layer-2);border-bottom:0.5px solid var(--dsw-alias-border-l1)}
.ssh-tab{display:inline-flex;align-items:center;gap:6px;height:26px;max-width:180px;padding:0 8px 0 10px;border:0;border-radius:6px 6px 0 0;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;cursor:pointer}
.ssh-tab:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover-accent)}
.ssh-tab.ssh-tab-active{background:#1e1e1e;color:#e6edf3}
.ssh-tab-name{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.ssh-tab-close{display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;border-radius:4px;opacity:.7}
.ssh-tab-close:hover{opacity:1;background:rgba(127,127,127,.25)}
.ssh-btn-sm{height:24px;margin-left:auto;padding:0 8px;font-size:11px;align-self:center}
.ssh-gate{position:absolute;left:12px;right:12px;bottom:12px;z-index:5;display:flex;flex-direction:column;gap:8px;padding:12px 14px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);box-shadow:0 8px 24px rgba(0,0,0,.18)}
.ssh-gate-title{font-size:13px;font-weight:600}
.ssh-gate-cmd{margin:0;padding:8px 10px;border-radius:6px;background:var(--dsw-alias-bg-layer-2);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;white-space:pre-wrap;word-break:break-all;max-height:160px;overflow:auto}
.ssh-gate-actions{display:flex;gap:8px;justify-content:flex-end}
.ssh-empty{display:flex;flex:1 1 auto;flex-direction:column;align-items:center;justify-content:center;gap:6px;padding:32px;color:var(--dsw-alias-label-secondary);text-align:center}
.ssh-empty h3{margin:0;color:var(--dsw-alias-label-primary);font-size:14px;font-weight:500}
`

    function newId() {
      return `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
    }

    function textField(value) {
      if (typeof value === 'string') return value
      if (typeof value === 'number' && Number.isFinite(value)) return String(value)
      return ''
    }

    function normalizeProfile(value) {
      if (typeof value !== 'object' || value === null) return null
      const auth = value.auth === 'key' ? 'key' : 'password'
      return {
        id: typeof value.id === 'string' && value.id !== '' ? value.id : newId(),
        name: textField(value.name),
        host: textField(value.host),
        port: textField(value.port) || '22',
        username: textField(value.username),
        auth,
        password: textField(value.password),
        privateKeyPath: textField(value.privateKeyPath),
        passphrase: textField(value.passphrase),
        share: value.share !== false,
      }
    }

    function readStored() {
      try {
        const raw = window.localStorage.getItem(STORAGE_KEY)
        if (raw !== null) {
          const value = JSON.parse(raw)
          const connections = []
          if (Array.isArray(value.connections)) {
            for (const item of value.connections) {
              const profile = normalizeProfile(item)
              if (profile !== null && profile.host !== '' && profile.username !== '') connections.push(profile)
            }
          }
          return { connections, lastId: typeof value.lastId === 'string' ? value.lastId : '' }
        }
      } catch {
        // A malformed record starts with an empty list.
      }
      return { connections: [], lastId: '' }
    }

    /** The shared catalog sent to the Host with each request; secrets only while held. */
    function sharedCatalog(connections) {
      const entries = []
      for (const profile of connections) {
        if (profile.share !== true) continue
        const host = String(profile.host ?? '').trim()
        const port = Number(String(profile.port ?? '').trim())
        const username = String(profile.username ?? '').trim()
        if (host === '' || username === '' || !Number.isInteger(port) || port < 1 || port > 65535) continue
        if (profile.auth === 'key' && String(profile.privateKeyPath ?? '').trim() === '') continue
        const entry = {
          id: profile.id,
          name: String(profile.name ?? ''),
          host, port, username,
          auth: profile.auth,
          privateKeyPath: String(profile.privateKeyPath ?? '').trim(),
          // The Host reads `writable` to decide whether agent commands may
          // run; it is the same fact as the page's share tick.
          writable: profile.share === true,
        }
        const password = String(profile.password ?? '')
        const passphrase = String(profile.passphrase ?? '')
        if (password !== '') entry.password = password
        if (passphrase !== '') entry.passphrase = passphrase
        entries.push(entry)
      }
      return entries
    }

    /** Send one operation to the Host half and unwrap its answer. */
    async function callHost(payload, signal) {
      const response = await fetch(API_PATH, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        credentials: 'same-origin',
        signal,
      })
      const text = await response.text()
      let data = null
      if (text) { try { data = JSON.parse(text) } catch { /* not JSON */ } }
      if (!response.ok) throw new Error((data && data.error && data.error.message) || `HTTP ${response.status}`)
      if (data && data.ok === false) throw new Error((data.error && data.error.message) || 'request failed')
      return data
    }

    /* ---------- xterm: inlined UMD sources, evaluated once in a private scope ---------- */
    // DSH's /plugins/<pkg>/assets route serves media types only, and the client
    // loader's require() only knows the module table, so a third-party UMD
    // library reaches the page by being embedded in this bundle. The build
    // step (build-client.cjs) splices the sources in place of these markers.
    const __XTERM_JS__ = '@@XTERM_JS@@'
    const __XTERM_ADDON_FIT_JS__ = '@@XTERM_ADDON_FIT_JS@@'
    const __XTERM_CSS__ = '@@XTERM_CSS@@'

    /** Evaluate one CommonJS-flavoured UMD bundle without touching globals. */
    function evalUmd(source, name) {
      const mod = { exports: {} }
      // The UMD wrapper checks `typeof exports === 'object' && typeof module === 'object'`
      // first, so with both present it takes the CommonJS branch and never
 // assigns to window.
      const fn = new Function('module', 'exports', 'define', source)
      fn(mod, mod.exports, undefined)
      if (mod.exports === undefined || Object.keys(mod.exports).length === 0) {
        throw new Error(`${name} did not export anything`)
      }
      return mod.exports
    }

    let xtermPromise = null
    function loadXterm() {
      if (xtermPromise) return xtermPromise
      xtermPromise = (async () => {
        if (!document.querySelector('style[data-dsh-ssh-xterm]')) {
          const style = document.createElement('style')
          style.setAttribute('data-dsh-ssh-xterm', '')
          style.textContent = __XTERM_CSS__
          document.head.append(style)
        }
        // Both UMD bundles take the CommonJS branch and return an exports
        // object whose constructor sits behind a named property; the object
        // itself is not constructible.
        const xtermExports = evalUmd(__XTERM_JS__, 'xterm')
        const fitExports = evalUmd(__XTERM_ADDON_FIT_JS__, 'xterm-addon-fit')
        const Terminal = xtermExports.Terminal ?? xtermExports.default?.Terminal
        const FitAddon = fitExports.FitAddon ?? fitExports.default?.FitAddon
        if (typeof Terminal !== 'function') throw new Error('xterm did not export a Terminal constructor')
        if (typeof FitAddon !== 'function') throw new Error('xterm-addon-fit did not export a FitAddon constructor')
        return { Terminal, FitAddon }
      })()
      return xtermPromise
    }

    /* ---------- one terminal bound to one session ---------- */
    function Terminal({ sessionId, connectionId, onError }) {
      const hostRef = useRef(null)
      const termRef = useRef(null)
      const sinceRef = useRef(0)
      const aliveRef = useRef(true)
      const [status, setStatus] = useState('connecting')

      useEffect(() => {
        aliveRef.current = true
        let fitAddon = null
        let observer = null
        let stopped = false
        let pollTimer = null
        ;(async () => {
          try {
            const { Terminal: XTerm, FitAddon } = await loadXterm()
            if (stopped || !hostRef.current) return
            const fit = new FitAddon()
            const term = new XTerm({ cursorBlink: true, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: 13, theme: { background: '#1e1e1e', foreground: '#e6edf3' }, scrollback: 5000, allowProposedApi: true })
            term.loadAddon(fit)
            term.open(hostRef.current)
            try { fit.fit() } catch { /* the host may have no size yet */ }
            termRef.current = term
            fitAddon = fit
            term.onData((data) => {
              // Human keystrokes go straight into the shared PTY, ungated.
              callHost({ action: 'input', sessionId, data, catalog: window.__dshSshCatalog || [] }).catch(() => {})
            })
            setStatus('connected')
            observer = new ResizeObserver(() => { try { fit.fit() } catch { /* ignore */ } })
            observer.observe(hostRef.current)
            term.focus()

            const cols = term.cols, rows = term.rows
            callHost({ action: 'resize', sessionId, cols, rows, catalog: window.__dshSshCatalog || [] }).catch(() => {})

            // Pull output in a loop; the ring on the Host dedupes by sequence.
            const pump = async () => {
              while (!stopped) {
                try {
                  const r = await callHost({ action: 'read', sessionId, since: sinceRef.current, catalog: window.__dshSshCatalog || [] })
                  if (stopped) return
                  if (r.data) term.write(r.data)
                  sinceRef.current = r.seq
                  if (r.closed) { setStatus('closed'); return }
                } catch (error) {
                  if (stopped) return
                  onError(String(error && error.message || error))
                  return
                }
                await new Promise((resolve) => { pollTimer = setTimeout(resolve, 90) })
              }
            }
            pump()
          } catch (error) {
            if (!stopped) onError(String(error && error.message || error))
          }
        })()
        return () => {
          stopped = true
          aliveRef.current = false
          if (pollTimer) clearTimeout(pollTimer)
          if (observer) observer.disconnect()
          try { termRef.current?.dispose() } catch { /* ignore */ }
          termRef.current = null
        }
      }, [sessionId])

      return h('div', { ref: hostRef, className: 'ssh-term', 'data-session': sessionId })
    }

    /* ---------- the confirmation card ---------- */
    function GateCard({ pending, onDecide }) {
      if (!pending || pending.length === 0) return null
      return h('div', null, pending.map((item) =>
        h('div', { className: 'ssh-gate', key: item.id },
          h('div', { className: 'ssh-gate-title' }, `${T.confirmTitle} · ${item.connectionName}`),
          h('div', { className: 'ssh-note' }, T.confirmHint),
          h('pre', { className: 'ssh-gate-cmd' }, item.command),
          h('div', { className: 'ssh-gate-actions' },
            h('button', { type: 'button', className: 'ssh-btn ssh-btn-danger', onClick: () => onDecide(item.id, false) }, T.reject),
            h('button', { type: 'button', className: 'ssh-btn ssh-btn-primary', onClick: () => onDecide(item.id, true) }, T.approve)))))
    }

    /* ---------- the whole left-sidebar panel ---------- */
    /**
     * Saved connection profiles and the add/edit form, shared by every tab.
     * Each hook instance keeps its own copy; localStorage is the sync point,
     * so a connection added in one tab shows up in the next picker render.
     */
    function useConnections() {
      const [saved, setSaved] = useState(readStored)
      const savedRef = useRef(saved)
      savedRef.current = saved
      window.__dshSshCatalog = sharedCatalog(saved.connections)

      useEffect(() => {
        window.__dshSshCatalog = sharedCatalog(saved.connections)
        try {
          // Secrets stay in memory and in the Host's credential store; local
          // storage keeps only the non-secret fields.
          const persisted = { ...saved, connections: saved.connections.map((p) => ({ ...p, password: '', passphrase: '' })) }
          window.localStorage.setItem(STORAGE_KEY, JSON.stringify(persisted))
        } catch { /* a full or blocked storage must not break the page */ }
        // Another tab may have saved a profile meanwhile.
        const onStorage = (event) => { if (event.key === STORAGE_KEY) setSaved(readStored()) }
        window.addEventListener('storage', onStorage)
        return () => window.removeEventListener('storage', onStorage)
      }, [saved])

      useEffect(() => {
        void callHost({ action: 'catalog', catalog: sharedCatalog(savedRef.current.connections) }).catch(() => {})
      }, [saved])

      return { saved, setSaved, savedRef }
    }

    function buildConnection(profile) {
      const host = String(profile.host ?? '').trim()
      const port = Number(String(profile.port ?? '').trim())
      const username = String(profile.username ?? '').trim()
      if (host === '' || username === '' || !Number.isInteger(port) || port < 1 || port > 65535) return { error: T.formMissing }
      if (profile.auth === 'key' && String(profile.privateKeyPath ?? '').trim() === '') return { error: T.formMissingKey }
      const connection = {
        id: typeof profile.id === 'string' ? profile.id : '',
        host, port, username,
        auth: profile.auth,
        password: String(profile.password ?? ''),
        privateKeyPath: String(profile.privateKeyPath ?? '').trim(),
        passphrase: String(profile.passphrase ?? ''),
      }
      return { connection }
    }

    /** The add/edit form. Calls back with the saved profile, or nothing on cancel. */
    function ConnectionForm({ initial, connections, onDone }) {
      const [draft, setDraft] = useState(initial ? { ...initial } : normalizeProfile({ share: true }))
      const [busy, setBusy] = useState(false)
      const [testResult, setTestResult] = useState(null)
      const [error, setError] = useState('')
      const changeDraft = (key, value) => setDraft((current) => ({ ...current, [key]: value }))
      const catalog = () => sharedCatalog(connections)

      const onTest = async () => {
        const built = buildConnection(draft)
        if (built.error) { setTestResult({ ok: false, text: built.error }); return }
        setBusy(true)
        try {
          const r = await callHost({ action: 'connect', connection: built.connection, catalog: catalog() })
          if (r.session) await callHost({ action: 'close', sessionId: r.session.id, catalog: catalog() })
          setTestResult({ ok: true, text: T.testOk })
        } catch (error) {
          setTestResult({ ok: false, text: T.testFail + ': ' + String(error && error.message || error) })
        } finally { setBusy(false) }
      }

      const onSave = () => {
        const built = buildConnection(draft)
        if (built.error) { setError(built.error); return }
        onDone(normalizeProfile({ ...draft, ...built.connection, share: draft.share !== false }))
      }

      return h('div', { className: 'ssh-root' },
        h('style', null, STYLES),
        h('div', { className: 'ssh-head' },
          h('h2', null, draft.id && connections.some((p) => p.id === draft.id) ? T.edit : T.newConnection),
          h('div', { className: 'ssh-spacer' }),
          h('button', { type: 'button', className: 'ssh-btn', onClick: () => onDone(null) }, T.cancel)),
        h('div', { className: 'ssh-form' },
          field(T.name, h('input', { className: 'ssh-input', value: draft.name, onChange: (e) => changeDraft('name', e.target.value) })),
          h('div', { className: 'ssh-grid' },
            field(T.host, h('input', { className: 'ssh-input', value: draft.host, onChange: (e) => changeDraft('host', e.target.value) })),
            field(T.port, h('input', { className: 'ssh-input', value: draft.port, inputMode: 'numeric', onChange: (e) => changeDraft('port', e.target.value) }))),
          field(T.username, h('input', { className: 'ssh-input', value: draft.username, onChange: (e) => changeDraft('username', e.target.value), autoComplete: 'off' })),
          field(T.auth, h('select', { className: 'ssh-input', value: draft.auth, onChange: (e) => changeDraft('auth', e.target.value) },
            h('option', { value: 'password' }, T.authPassword),
            h('option', { value: 'key' }, T.authKey))),
          draft.auth === 'key'
            ? h('div', null,
                field(T.privateKeyPath, h('input', { className: 'ssh-input', value: draft.privateKeyPath, onChange: (e) => changeDraft('privateKeyPath', e.target.value), placeholder: '~/.ssh/id_ed25519', autoComplete: 'off' })),
                field(T.passphrase, h('input', { className: 'ssh-input', type: 'password', value: draft.passphrase, onChange: (e) => changeDraft('passphrase', e.target.value), autoComplete: 'off' })))
            : field(T.password, h('input', { className: 'ssh-input', type: 'password', value: draft.password, onChange: (e) => changeDraft('password', e.target.value), autoComplete: 'off' })),
          h('label', { className: 'ssh-check' },
            h('input', { type: 'checkbox', checked: draft.share !== false, onChange: (e) => changeDraft('share', e.target.checked) }),
            h('span', null, T.share)),
          h('p', { className: 'ssh-note' }, T.shareNote),
          h('p', { className: 'ssh-note' }, T.secretsNote),
          testResult ? h('p', { className: 'ssh-note ' + (testResult.ok ? 'ssh-ok' : 'ssh-bad') }, testResult.text) : null,
          error ? h('p', { className: 'ssh-note ssh-bad' }, error) : null,
          h('div', { className: 'ssh-actions' },
            h('button', { type: 'button', className: 'ssh-btn', disabled: busy, onClick: onTest }, busy ? T.testing : T.test),
            h('button', { type: 'button', className: 'ssh-btn ssh-btn-primary', onClick: onSave }, T.save))))
    }

    /** Pick a saved connection to open in this tab; add, edit or delete profiles. */
    function ConnectionPicker({ onPick }) {
      const { saved, setSaved } = useConnections()
      const [form, setForm] = useState(null) // null | 'new' | profile
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')

      const upsert = (profile) => {
        if (profile !== null) {
          setSaved((current) => ({
            connections: [...current.connections.filter((p) => p.id !== profile.id), profile],
            lastId: profile.id,
          }))
        }
        setForm(null)
      }

      const onDelete = (profile) => {
        if (!window.confirm(T.deleteConfirm)) return
        setSaved((current) => ({ connections: current.connections.filter((p) => p.id !== profile.id), lastId: '' }))
      }

      if (form !== null) {
        return h(ConnectionForm, { initial: form === 'new' ? null : form, connections: saved.connections, onDone: upsert })
      }

      return h('div', { className: 'ssh-root' },
        h('style', null, STYLES),
        h('div', { className: 'ssh-head' },
          h('h2', null, T.pickTitle),
          h('div', { className: 'ssh-spacer' }),
          h('button', { type: 'button', className: 'ssh-btn ssh-btn-primary', onClick: () => setForm('new') }, T.newConnection)),
        error ? h('p', { className: 'ssh-note ssh-bad', style: { padding: '0 16px' } }, error) : null,
        saved.connections.length === 0
          ? h('div', { className: 'ssh-empty' }, h('h3', null, T.empty), h('p', { className: 'ssh-note' }, T.emptyHint))
          : h('div', { className: 'ssh-list' },
              saved.connections.map((profile) =>
                h('div', { key: profile.id, className: 'ssh-row', onClick: () => { if (!busy) onPick(profile) } },
                  h('div', { className: 'ssh-row-main' },
                    h('div', { className: 'ssh-row-name' }, profile.name || profile.username + '@' + profile.host),
                    h('div', { className: 'ssh-row-sub' }, profile.username + '@' + profile.host + ':' + profile.port + ' · ' + (profile.auth === 'key' ? T.authKey : T.authPassword))),
                  profile.share !== false ? h('span', { className: 'ssh-tag ssh-tag-ai' }, 'AI') : null,
                  h('button', { type: 'button', className: 'ssh-btn', disabled: busy, onClick: (e) => { e.stopPropagation(); onPick(profile) } }, T.connect),
                  h('button', { type: 'button', className: 'ssh-btn', onClick: (e) => { e.stopPropagation(); setForm(profile) } }, T.edit),
                  h('button', { type: 'button', className: 'ssh-btn ssh-btn-danger', onClick: (e) => { e.stopPropagation(); onDelete(profile) } }, T.delete)))))
    }

    /**
     * One right-sidebar tab. Opened with params.connectionId it is that host's
     * terminal; opened without one it shows the picker and connects in place
     * once a host is chosen. Each tab owns exactly one Host session and closes
     * it when the tab goes away.
     */
    function SshTab(props) {
      const { saved, savedRef } = useConnections()
      const params = (props && props.params) || {}
      const [connectionId, setConnectionId] = useState(typeof params.connectionId === 'string' ? params.connectionId : '')
      const [session, setSession] = useState(null)
      const [pending, setPending] = useState([])
      const [error, setError] = useState('')
      const [busy, setBusy] = useState(false)
      const sessionRef = useRef(session)
      sessionRef.current = session
      // The close handler runs for the tab as a whole (keepMounted means this
      // body may stay mounted across hides); map the tab to its SSH session so
      // closing the tab closes the session even if the body never unmounts.
      const contentId = props && props.tab && props.tab.contentId
      useEffect(() => {
        if (!contentId) return undefined
        if (session) tabSessions.set(contentId, session.id)
        return () => { tabSessions.delete(contentId) }
      }, [contentId, session])

      // One connect per tab. Reconnect (a dropped session) re-opens the same host.
      const connect = useCallback(async (id) => {
        const profile = savedRef.current.connections.find((p) => p.id === id)
        if (!profile) { setError(T.connectionMissing); return }
        const built = buildConnection(profile)
        if (built.error) { setError(built.error); return }
        setBusy(true); setError('')
        try {
          const r = await callHost({ action: 'connect', connection: built.connection, catalog: sharedCatalog(savedRef.current.connections) })
          setSession(r.session)
        } catch (error) {
          setError(String(error && error.message || error))
        } finally { setBusy(false) }
      }, [])

      useEffect(() => { if (connectionId !== '' && sessionRef.current === null) void connect(connectionId) }, [connectionId, connect])

      // Pending agent commands for this tab's session.
      useEffect(() => {
        let alive = true
        let timer = null
        const tick = async () => {
          try {
            const g = await callHost({ action: 'gateList', catalog: sharedCatalog(savedRef.current.connections) })
            if (!alive) return
            setPending((g.pending || []).filter((item) => item.sessionId === (sessionRef.current && sessionRef.current.id)))
          } catch { /* the Host may be reconfiguring */ }
          finally { if (alive) timer = setTimeout(tick, 600) }
        }
        tick()
        return () => { alive = false; if (timer) clearTimeout(timer) }
      }, [])

      const onDecide = async (id, approved) => {
        await callHost({ action: 'gateDecide', id, approved, catalog: sharedCatalog(savedRef.current.connections) }).catch(() => {})
        setPending((current) => current.filter((p) => p.id !== id))
      }

      if (session === null && connectionId === '') {
        return h(ConnectionPicker, { onPick: (profile) => { setConnectionId(profile.id); void connect(profile.id) } })
      }

      const profile = saved.connections.find((p) => p.id === connectionId)
      return h('div', { className: 'ssh-root' },
        h('style', null, STYLES),
        h('div', { className: 'ssh-head' },
          h('h2', null, profile ? profile.name || profile.username + '@' + profile.host : T.panel),
          h('div', { className: 'ssh-spacer' }),
          session && session.closed
            ? h('button', { type: 'button', className: 'ssh-btn ssh-btn-primary', disabled: busy, onClick: () => { setSession(null); void connect(connectionId) } }, T.reconnect)
            : null,
          h('button', { type: 'button', className: 'ssh-btn', onClick: () => { setSession(null); setConnectionId('') } }, T.switchHost)),
        error ? h('p', { className: 'ssh-note ssh-bad', style: { padding: '0 16px' } }, error) : null,
        h('div', { className: 'ssh-term-wrap' },
          session
            ? h(Terminal, { key: session.id, sessionId: session.id, connectionId, onError: setError })
            : h('div', { className: 'ssh-empty' }, h('p', { className: 'ssh-note' }, busy ? T.connecting : '')),
          h(GateCard, { pending, onDecide })))
    }

    function field(label, control) {
      return h('div', { className: 'ssh-field' }, h('label', null, label), control)
    }

    /** The tab chip: the host name, or the picker while no host is chosen. */
    function SshTitle(props) {
      const params = (props && props.params) || {}
      const { saved } = useConnections()
      const profile = saved.connections.find((p) => p.id === params.connectionId)
      if (profile) return profile.name || profile.username + '@' + profile.host
      return T.panel
    }

    /** Terminal window glyph for the More menu's guide row. */
    function SshIcon({ size }) {
      return h('svg', { width: size || 36, height: size || 36, viewBox: '0 0 36 36', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
        h('rect', { x: 5, y: 7.5, width: 26, height: 21, rx: 3.5 }),
        h('path', { d: 'M10.5 14.5L14.5 18L10.5 21.5' }),
        h('path', { d: 'M17 22H25' }))
    }

    return {
      inject: ['slots', 'sidebarRight', 'sidebarRightTabs'],
      apply(ctx) {
        // The tab type, registered like DSH's own terminal: multiple lets the
        // user keep several SSH sessions open at once, and the guide row puts
        // "SSH terminal" in the right sidebar's More menu.
        ctx.effect(() => ctx.sidebarRightTabs.register({
          id: TAB_ID, kind: TAB_KIND, multiple: true, title: () => T.panel, keepMounted: true,
          guide: [{ id: 'open', order: 30, title: () => T.panel, description: () => T.guideHint, icon: SshIcon }],
        }), 'dsh-ssh.type')
        ctx.effect(() => ctx.sidebarRight.registerCloseHandler(TAB_KIND, (_sessionId, tab) => {
          const sshSessionId = tab && tabSessions.get(tab.contentId)
          if (sshSessionId) void callHost({ action: 'close', sessionId: sshSessionId, catalog: window.__dshSshCatalog || [] }).catch(() => {})
        }), 'dsh-ssh.close')
        ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register(
          { name: 'sidebar.right.pane.tab', key: TAB_ID },
          SshTab,
        )), 'dsh-ssh.body')
        ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register(
          { name: 'sidebar.right.pane.tab.title', key: TAB_ID },
          SshTitle,
        )), 'dsh-ssh.title')
      },
    }
  },
})
