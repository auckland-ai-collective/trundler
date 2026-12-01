import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'

/**
 * Give the app the PATH a terminal would have.
 *
 * An app opened from Finder or the Dock on macOS gets launchd's minimal PATH
 * (/usr/bin:/bin:/usr/sbin:/sbin), not the one the user's shell profile builds.
 * The Claude Code CLI's own installer puts `claude` in ~/.local/bin and adds that
 * to ~/.zshrc, so a packaged app couldn't find a CLI that works fine in every
 * terminal. Running the user's shell as an interactive login shell (`-ilc`;
 * `.zshrc` is only read by interactive shells) recovers the real PATH.
 *
 * Common install locations are appended as a fallback in case the shell can't
 * be run, times out, or its profile doesn't set PATH. Not needed on Windows,
 * where GUI apps inherit the user's PATH.
 */

const MARKER = '__TRUNDLER_PATH__'
const SHELL_TIMEOUT_MS = 5_000

let ready: Promise<void> | null = null

/** Resolve once per run; every caller awaits the same promise. */
export function ensureShellPath(): Promise<void> {
  if (process.platform === 'win32') return Promise.resolve()
  ready ??= readShellPath().then((shellPath) => {
    const home = homedir()
    const fallbacks = [
      join(home, '.local', 'bin'),
      join(home, '.claude', 'local'),
      '/opt/homebrew/bin',
      '/usr/local/bin'
    ]
    const merged = [
      ...split(shellPath),
      ...split(process.env.PATH ?? ''),
      ...fallbacks
    ]
    process.env.PATH = [...new Set(merged)].join(delimiter)
  })
  return ready
}

function split(path: string): string[] {
  return path.split(delimiter).filter(Boolean)
}

/** The PATH printed by the user's login shell, or '' if it can't be read. The
 *  markers fence it off from anything the profile itself prints. */
function readShellPath(): Promise<string> {
  const shell = process.env.SHELL || '/bin/zsh'
  return new Promise((resolve) => {
    execFile(
      shell,
      ['-ilc', `printf '${MARKER}%s${MARKER}' "$PATH"`],
      { timeout: SHELL_TIMEOUT_MS, encoding: 'utf8' },
      (_err, stdout) => {
        const m = new RegExp(`${MARKER}(.*?)${MARKER}`, 's').exec(String(stdout ?? ''))
        resolve(m ? m[1] : '')
      }
    )
  })
}
