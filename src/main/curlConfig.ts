import { join } from 'node:path'
import { mkdirSync, writeFileSync } from 'node:fs'

/**
 * Make every `curl` this app (or its trundler-mcp child) runs speak HTTP/1.1.
 *
 * trundler-mcp gets its New World / Pak'nSave guest token by shelling out to
 * curl. Those sites' bot protection challenges curl over HTTP/2 (a 403, so no
 * token and no store list or search at all) but lets the same request through
 * over HTTP/1.1. Windows' bundled curl only speaks HTTP/1.1, so it works there
 * by accident; macOS' curl negotiates HTTP/2 and is refused every time.
 *
 * The package builds its own curl command line and can't be edited from here,
 * but curl reads a config file from `$CURL_HOME` before its arguments. Pointing
 * that at a directory the app owns pins the protocol without touching the
 * package or the user's own ~/.curlrc. Must run before the MCP child is
 * spawned, since the child inherits this process's environment.
 */
export function pinCurlToHttp1(userDataDir: string): void {
  try {
    const dir = join(userDataDir, 'curl')
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      join(dir, '.curlrc'),
      '# Written by Trundler on every launch. See src/main/curlConfig.ts.\nhttp1.1\n',
      'utf-8'
    )
    process.env.CURL_HOME = dir
  } catch (err) {
    // Not fatal: Countdown doesn't use curl, and Windows works without this.
    console.warn('[trundler] could not write curl config:', err)
  }
}
