// Publish the installer that `npm run dist` built as a GitHub release.
//
//   npm run release                      prompts for notes, then confirms
//   npm run release -- "<notes>"         notes given up front, still confirms
//   npm run release -- --dry-run         runs every check, publishes nothing
//
// The version always comes from package.json. Nothing is published unless the
// installer for exactly that version is in dist/, the commit it was built from
// is on GitHub, and that version has not been released already.

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { fileURLToPath } from 'node:url'

const REPO = 'auckland-ai-collective/trundler'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const notesArg = args.filter((a) => a !== '--dry-run').join(' ').trim()

function fail(message) {
  console.error(`\nrelease: ${message}`)
  process.exit(1)
}

function run(cmd, cmdArgs) {
  return execFileSync(cmd, cmdArgs, { cwd: root, encoding: 'utf8' }).trim()
}

function succeeds(cmd, cmdArgs) {
  try {
    execFileSync(cmd, cmdArgs, { cwd: root, stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const version = pkg.version
const product = pkg.build.productName
const tag = `v${version}`

// 1. The installer for this exact version is built.
const installer = join('dist', `${product} Setup ${version}.exe`)
const assets = [installer, `${installer}.blockmap`, join('dist', 'latest.yml')]
for (const asset of assets) {
  if (!existsSync(join(root, asset))) {
    fail(`${asset} is missing. Run "npm run dist" for ${version} first.`)
  }
}
const latest = readFileSync(join(root, 'dist', 'latest.yml'), 'utf8')
const latestVersion = /^version:\s*(\S+)/m.exec(latest)?.[1]
if (latestVersion !== version) {
  fail(
    `dist/latest.yml is for ${latestVersion}, but package.json is ${version}. ` +
      'Run "npm run dist" again.'
  )
}

// 2. The tag will land on the commit that was built.
if (run('git', ['status', '--porcelain']) !== '') {
  fail('the working tree has uncommitted changes. Commit them and rebuild first.')
}
const branch = run('git', ['rev-parse', '--abbrev-ref', 'HEAD'])
const head = run('git', ['rev-parse', 'HEAD'])
const remoteHead = run('git', ['ls-remote', 'origin', `refs/heads/${branch}`]).split(/\s+/)[0]
if (remoteHead !== head) {
  fail(`${branch} on GitHub is not at your local commit ${head.slice(0, 7)}. Push first.`)
}

// 3. This version is not already released.
if (!succeeds('gh', ['auth', 'status'])) {
  fail('the gh CLI is not signed in. Run "gh auth login".')
}
if (succeeds('gh', ['release', 'view', tag, '--repo', REPO])) {
  fail(`${tag} is already released. Bump the version and run "npm run dist".`)
}

console.log(`\n${product} ${version}`)
console.log(`  repo    ${REPO}`)
console.log(`  tag     ${tag} at ${head.slice(0, 7)} (${branch})`)
for (const asset of assets) console.log(`  asset   ${asset}`)

if (dryRun) {
  console.log('\nDry run: all checks passed, nothing published.')
  process.exit(0)
}

const rl = createInterface({ input: process.stdin, output: process.stdout })
const notes = notesArg || (await rl.question('\nRelease notes: ')).trim()
if (!notes) {
  rl.close()
  fail('release notes are required.')
}
console.log(`  notes   ${notes}`)
const answer = (await rl.question(`\nPublish ${tag} to GitHub? (y/N) `)).trim().toLowerCase()
rl.close()
if (answer !== 'y') fail('cancelled, nothing published.')

execFileSync(
  'gh',
  [
    'release', 'create', tag,
    ...assets,
    '--repo', REPO,
    '--target', head,
    '--title', `${product} ${version}`,
    '--notes', notes
  ],
  { cwd: root, stdio: 'inherit' }
)
console.log(`\nReleased ${product} ${version}.`)
