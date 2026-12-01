// Install the current build on a Mac over the LAN. No GitHub release involved.
//
// A macOS app can only be packaged ON macOS, and `npm run release` publishes the
// Windows installer only. So this compiles main/preload/renderer here, then
// streams the built out/ and what electron-builder needs to the Mac over ONE ssh
// connection (one auth prompt). The Mac installs its own node_modules (they are
// platform-specific and never copied), packages Trundler.app, and copies it into
// /Applications.
//
//   npm run deploy:mac                    build, package, install into /Applications
//   npm run deploy:mac -- --run           ...and open it
//   npm run deploy:mac -- --dmg           ...and also leave a .dmg in <dir>/dist
//   npm run deploy:mac -- --no-install    package only; leave /Applications alone
//   npm run deploy:mac -- --no-build      push the existing out/ as-is
//   npm run deploy:mac -- user@host       target a Mac other than the configured one
//
// The target comes from (first one wins) the bare CLI argument, $TRUNDLER_MAC, or
// deploy-mac.local.json at the repo root, which is gitignored:
//   { "host": "user@host", "identity": "<path to ssh key>", "dir": "<build dir on the Mac>" }
// `identity` is optional (ssh's own config and default keys apply without it).
// `dir` defaults to ~/Builds/trundler. It is a scratch build folder that this
// script overwrites, so never point it at a git checkout.
//
// The installed app is ad-hoc signed by scripts/after-pack.cjs, which is what
// lets it launch on macOS Tahoe. It is NOT notarized: that is fine on your own
// Mac, because a bundle that arrived over ssh carries no quarantine flag, but a
// copy given to anyone else will be refused by Gatekeeper.
//
// Needs `ssh` and `tar` on PATH; both ship with Windows 10/11 and macOS.

import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const APP = 'Trundler.app'

let host = ''
let doBuild = true
let doInstall = true
let doDmg = false
let doRun = false
for (const a of process.argv.slice(2)) {
  if (a === '--no-build') doBuild = false
  else if (a === '--no-install') doInstall = false
  else if (a === '--dmg') doDmg = true
  else if (a === '--run') doRun = true
  else if (a.startsWith('-')) fail(`unknown flag: ${a}`)
  else host = a
}

let cfg = {}
const cfgPath = resolve(root, 'deploy-mac.local.json')
if (existsSync(cfgPath)) {
  try {
    cfg = JSON.parse(readFileSync(cfgPath, 'utf8'))
  } catch (e) {
    fail(`could not read deploy-mac.local.json: ${e.message}`)
  }
}

host = host || process.env.TRUNDLER_MAC || cfg.host || ''
const dir = cfg.dir || '~/Builds/trundler'
const identity = cfg.identity ? cfg.identity.replace(/^~(?=$|[\\/])/, homedir()) : ''

if (!host) {
  fail(
    'no Mac target. Provide one of:\n' +
      '  • npm run deploy:mac -- user@host\n' +
      '  • $env:TRUNDLER_MAC = "user@host"\n' +
      '  • deploy-mac.local.json  { "host": "user@host" }',
  )
}
if (/['"\s;&|`$]/.test(dir)) fail(`dir must be a plain path (no quotes, spaces or shell characters): ${dir}`)

function fail(message) {
  console.error(`✗ deploy:mac: ${message}`)
  process.exit(1)
}

const step = (m) => console.log(`▸ ${m}`)

// A fixed command line run through the shell, so `npm` resolves on Windows.
function runSync(command) {
  const r = spawnSync(command, { stdio: 'inherit', cwd: root, shell: true })
  if (r.error) throw new Error(`${command}: ${r.error.message}`)
  if (r.status !== 0) throw new Error(`${command} (exit ${r.status})`)
}

// Pipe a tarball of the build into a single ssh session that runs `remoteCmd`.
function deployOverSsh(remoteCmd) {
  return new Promise((res, rej) => {
    // build/ carries the icons and scripts/ the afterPack hook; electron-builder
    // needs both on the Mac. src/ stays behind: out/ is already compiled.
    const tar = spawn('tar', ['czf', '-', 'out', 'build', 'scripts', 'package.json', 'package-lock.json'], {
      cwd: root,
      stdio: ['ignore', 'pipe', 'inherit'],
    })
    const sshArgs = [...(identity ? ['-i', identity] : []), host, remoteCmd]
    const sh = spawn('ssh', sshArgs, { stdio: [tar.stdout, 'inherit', 'inherit'] })
    let pending = 2
    const done = () => (--pending === 0 ? res() : undefined)
    tar.on('error', rej)
    sh.on('error', rej)
    tar.on('close', (c) => (c ? rej(new Error(`tar exited ${c}`)) : done()))
    sh.on('close', (c) =>
      c === 3
        ? rej(new Error('Trundler is running on the Mac. Quit it and run this again.'))
        : c
          ? rej(new Error(`ssh exited ${c}`))
          : done(),
    )
  })
}

async function main() {
  if (!existsSync(resolve(root, 'out')) && !doBuild) fail('no out/ to push; drop --no-build')
  if (doBuild) {
    step('building main/preload/renderer…')
    runSync('npm run build')
  }

  const extras = [doDmg && 'dmg', doInstall && 'install', doRun && 'open'].filter(Boolean)
  step(`pushing to ${host}:${dir}  (package${extras.length ? ` + ${extras.join(' + ')}` : ''})`)

  const builder = `npx --no-install electron-builder --mac${doDmg ? '' : ' --dir'}`
  const built = `"$(ls -d dist/mac*/${APP} | head -1)"`
  const target = doInstall ? `/Applications/${APP}` : built
  const provision = [
    `mkdir -p ${dir}`,
    `cd ${dir}`,
    // Drop the previous compile so stale hashed assets don't ride along into the app.
    'rm -rf out',
    'tar xzf -',
    // Install when node_modules is missing or the lockfile has changed since the
    // last install; otherwise a newly added dependency never reaches the Mac.
    'if [ ! -d node_modules ] || ! cmp -s package-lock.json node_modules/.deploy-lock; then npm ci --no-audit --no-fund && cp package-lock.json node_modules/.deploy-lock; fi',
    builder,
    doDmg ? '{ ls -1 dist/*.dmg 2>/dev/null || true; }' : ':',
    // Replacing the bundle under a running app breaks it, and killing it could
    // lose a session in progress, so stop and say so instead (exit 3).
    // Match the main app process only: its MCP child runs the same binary with a
    // script path argument, and can outlive a crashed app.
    doInstall ? 'if pgrep -f "MacOS/Trundler( -[^/]*)?$" >/dev/null; then exit 3; fi' : ':',
    doInstall ? `rm -rf /Applications/${APP} && ditto ${built} /Applications/${APP}` : ':',
    `codesign --verify --deep --strict ${target}`,
    `echo "  app version: $(/usr/libexec/PlistBuddy -c "Print CFBundleShortVersionString" ${target}/Contents/Info.plist)"`,
    doRun ? `open ${target}` : ':',
  ].join(' && ')

  // `ssh host cmd` runs a non-login, non-interactive shell, so macOS never reads
  // /etc/zprofile or ~/.zprofile and `npm` isn't on PATH. A login zsh fixes that,
  // and the explicit prefix covers the Node pkg installer and Apple Silicon Homebrew.
  await deployOverSsh(`zsh -lc 'export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"; ${provision}'`)

  if (doInstall) console.log(`✓ installed /Applications/${APP} on ${host}${doRun ? ' and opened it' : ''}.`)
  else console.log(`✓ packaged on ${host} in ${dir}/dist (not installed).`)
}

main().catch((e) => fail(e.message))
