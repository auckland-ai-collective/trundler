// electron-builder afterPack hook: re-sign the packed macOS app with a clean
// ad-hoc signature. Does nothing on Windows or Linux builds.
//
// Electron's prebuilt macOS binaries ship with an ad-hoc signature carrying the
// `linker-signed` flag. macOS Tahoe's Gatekeeper treats a linker-signed bundle as
// untrustworthy and blocks it ("…may reduce your privacy and security", with only
// a Move to Trash button). It is not a quarantine problem, so clearing xattrs does
// nothing. Re-signing ad-hoc strips the flag (0x20002 adhoc,linker-signed → 0x2
// adhoc) and the app launches. Free and local: no Apple Developer ID involved.
//
// electron-builder takes Electron from its own download cache, so every packaged
// build inherits the bad signature. That is why this lives in the build rather
// than in a command someone has to remember to run afterwards.
//
// `codesign --deep` is not used: it is deprecated and unreliable on Electron
// bundles, which nest four Helper apps plus a framework. Nested code has to be
// signed before its container, so this signs inside-out: dylibs and .node addons
// → frameworks → helper apps → the app itself.

'use strict'

const { execFileSync, spawnSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

// Ad-hoc signatures can't be timestamped; without `--timestamp=none` codesign
// reaches for Apple's timestamp server.
function sign(target) {
  execFileSync('codesign', ['--force', '--sign', '-', '--timestamp=none', target], {
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

// The signature flags from `codesign -dvvv`. It reports on stderr, and `flags=`
// sits in the middle of the CodeDirectory line, not at the start of one.
function signatureFlags(target) {
  const res = spawnSync('codesign', ['-dvvv', target], { encoding: 'utf8' })
  const text = `${res.stdout || ''}${res.stderr || ''}`
  const m = /\bflags=(\S+)/.exec(text)
  return m ? m[1] : null
}

// Every file under `dir` matching `test`, nested paths before their parents.
function walk(dir, test, found = []) {
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return found
  }
  for (const e of entries) {
    const abs = path.join(dir, e.name)
    if (e.isDirectory()) walk(abs, test, found)
    else if (e.isFile() && test(abs)) found.push(abs)
  }
  return found
}

function childrenEndingIn(dir, suffix) {
  try {
    return fs
      .readdirSync(dir)
      .filter((n) => n.endsWith(suffix))
      .map((n) => path.join(dir, n))
  } catch {
    return []
  }
}

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return

  const appName = context.packager.appInfo.productFilename
  const app = path.join(context.appOutDir, `${appName}.app`)
  if (!fs.existsSync(app)) throw new Error(`ad-hoc re-sign: no bundle at ${app}`)

  const frameworks = path.join(app, 'Contents', 'Frameworks')
  const targets = [
    ...walk(app, (f) => f.endsWith('.dylib') || f.endsWith('.node')),
    // Sign a framework's Versions/A, not the symlink façade over it.
    ...childrenEndingIn(frameworks, '.framework').map((f) => path.join(f, 'Versions', 'A')),
    ...childrenEndingIn(frameworks, '.app'),
    app,
  ].filter((t) => fs.existsSync(t))

  console.log(`  • ad-hoc re-signing  targets=${targets.length} app=${path.basename(app)}`)
  for (const t of targets) {
    try {
      sign(t)
    } catch (err) {
      const detail = `${err.stderr || err.stdout || err.message}`.trim()
      throw new Error(`ad-hoc signing failed for ${path.relative(app, t) || path.basename(t)}: ${detail}`)
    }
  }

  // A build that ships linker-signed looks fine here and is dead on the Mac, so
  // anything that isn't verifiably clean fails the build. An unreadable signature
  // counts as not clean.
  const bad = []
  for (const t of [app, ...childrenEndingIn(frameworks, '.app')]) {
    const flags = signatureFlags(t)
    console.log(`  • signature  ${path.basename(t)}  flags=${flags ?? '(unreadable)'}`)
    if (!flags || flags.includes('linker-signed')) bad.push(path.basename(t))
  }
  if (bad.length) {
    throw new Error(
      `not cleanly ad-hoc signed after re-signing: ${bad.join(', ')}. ` +
        'macOS Tahoe will block this build.',
    )
  }
}
