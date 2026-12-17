// Build step: produce client.js from client.src.js by splicing the vendored
// xterm UMD sources and stylesheet into it as string literals.
//
// Why: DSH serves /plugins/<pkg>/assets/* for media types only (svg, png,
// fonts), and the client loader's require() resolves only the module table.
// A third-party UMD library therefore has to live inside the client bundle
// itself. db-browser inlines its CSS the same way.
//
// Usage: node build-client.cjs   (run after editing client.src.js or vendor/)
const fs = require('node:fs')
const path = require('node:path')

const here = __dirname
const read = (name) => fs.readFileSync(path.join(here, name), 'utf8')
const stripMap = (text) => text.replace(/\n\/\/# sourceMappingURL=.*$/m, '')

const template = read('client.src.js')
const replacements = {
  "'@@XTERM_JS@@'": JSON.stringify(stripMap(read('vendor/xterm.js'))),
  "'@@XTERM_ADDON_FIT_JS@@'": JSON.stringify(stripMap(read('vendor/xterm-addon-fit.js'))),
  "'@@XTERM_CSS@@'": JSON.stringify(read('vendor/xterm.css')),
}

let out = template
for (const [marker, literal] of Object.entries(replacements)) {
  if (!out.includes(marker)) throw new Error(`marker ${marker} missing from client.src.js`)
  out = out.replace(marker, () => literal)
}
if (/@@[A-Z_]+@@/.test(out)) throw new Error('an unreplaced marker remains in the output')

const header = '// GENERATED FILE — edit client.src.js and run `node build-client.cjs`.\n'
fs.writeFileSync(path.join(here, 'client.js'), header + out, 'utf8')
console.log(`client.js written (${out.length} bytes)`)
