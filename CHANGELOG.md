# Changelog

All notable changes to this project are documented in this file. The format is
based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this
project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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
