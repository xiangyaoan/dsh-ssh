# Changelog

All notable changes to this project are documented in this file. The format is
based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this
project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.1.1] - 2026-12-28

### Changed
- `engines.dsh` widened from `^0.3.0-rc.3` to `^0.4.0-rc.1`. DSH 0.4.0-rc.1
  refused the previous range with `incompatible-version` and skipped the bundle
  after the upgrade. No API the plugin uses changed between the two releases.
## [1.1.0] - 2026-12-18

### Changed
- **The SSH terminal is now a right-sidebar tab, like DSH's own terminal,**
  not a left-sidebar panel. "More" in the right sidebar lists SSH terminal;
  each tab is one SSH session and the type is `multiple`, so several can be
  open at once; a tab opened without a host first shows the connection picker.
  The client bundle now injects `@deepseek-ai/dsh-client-ui-sidebar-right`.
- A tab is titled after its host and keeps its terminal mounted while hidden.
  Closing the tab closes its session through `registerCloseHandler`, so a
  hidden tab cannot leak a session.
- Connection profiles are managed from the picker (add, edit, delete, test);
  the picker and every tab stay in sync through localStorage.

### Removed
- The left-sidebar entry and its `main` panel registration.
## [1.0.6] - 2026-12-17

### Fixed
- Sessions were held only in page state, so leaving the panel and coming back
  lost them: the page asked for a new connection and every reconnection made
  another tab. The Host is now the source of truth. The page polls open
  sessions from mount, lands in the terminal when it finds one, and follows
  the active session when it closes.
- Tab titles read `undefined #1` because the name never came back from the
  Host. The Host now names each session after its saved connection; the `#n`
  suffix appears only when several sessions share one connection.
- Going back to the connection list on purpose now stays there while sessions
  are open, and filling in the form is never interrupted by the auto-jump.
## [1.0.5] - 2026-12-17

### Changed
- Primary button matches the other plugins again: the same `brand-primary`
  fill with `bg-base` foreground that db-browser and redis-browser use, a
  solid high-contrast fill that follows the theme instead of an accent blue.
  Plain buttons are transparent with a layer-1 hover, as there.

## [1.0.4] - 2026-12-17

### Fixed
- The primary button (新增连接 / 保存) was white-on-white on the dark theme.
  `--dsw-alias-brand-primary` is a TEXT colour in DSH (near-black in light,
  near-white in dark), not a fill, and the `#fff` foreground was literal.
  All colours are now DSH design tokens with no literal fallback: the accent
  fill is `state-business-primary` with `label-on-color` on top, the AI tag
  uses `state-business-tertiary`, and hover/border tokens are the theme-aware ones.

## [1.0.3] - 2026-12-17

### Fixed
- `FitAddon is not a constructor`: the embedded UMD bundles return an
  exports object with the constructor behind a named property; the loader now
  takes `.Terminal` and `.FitAddon` off it and checks both are functions.

## [1.0.2] - 2026-12-17

### Fixed
- The terminal still rendered blank after a restart. The real cause: DSH's
  `/plugins/<pkg>/assets/*` route serves media types only (svg, png, fonts),
  never `.js` or `.css`, so the xterm UMD files could not be fetched that way
  at all. xterm.js and its stylesheet are now embedded in the client bundle
  itself and evaluated in a private CommonJS scope, so no asset request is
  made. `client.js` is generated from `client.src.js` by `build-client.cjs`;
  CI rebuilds and fails if the two drift.

## [1.0.1] - 2026-12-17

### Fixed
- The terminal was blank on a Desktop that started before the package exported
  `./assets/*`: the client-modules table reads a manifest once at startup, so
  the xterm assets 404'd until DSH restarted. Restart DSH after installing.
- Session tabs showed only a `×` when several shared one long connection name;
  they now read `<name> #<n>` with a tooltip, and a **关闭全部** button closes
  every session at once.

## [1.0.0] - 2026-12-17

### Added
- Left-sidebar SSH terminal: save named hosts with password or private-key
  authentication, open several terminals per host, and type into them through
  xterm.js.
- One PTY per session shared by the user and the agent, so the working
  directory, environment and any unlocked `sudo` carry over between them.
- Agent tools `ssh_connections`, `ssh_sessions`, `ssh_run` and `ssh_input`.
  Every command and every raw input waits at a confirmation card in the panel
  until the user allows it; a rejection or 120 s of silence runs nothing.
- Per-connection **允许 AI 工具使用此连接** switch; the tools refuse an
  unticked connection.
- Passwords and key passphrases are stored as DSH credential records
  (`dsh-ssh/<connection-id>`), never in `connections.json` or localStorage.
- `engines.dsh` requirement, MIT `LICENSE`, CI workflow, `TODO.md`.
