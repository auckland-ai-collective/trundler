import { app } from 'electron'
import { join, dirname } from 'node:path'
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import type { AppConfig } from '../shared/types.js'

const require = createRequire(import.meta.url)
const MCP_PACKAGE = '@auckland-ai-collective/trundler-mcp'
// Fallback only if the package isn't installed (e.g. running from a dev checkout
// without the dependency). Normal path is resolution from the installed package.
const LEGACY_MCP_PATH = 'D:/Projects/MCP/trundler-mcp/dist/index.js'

/**
 * Locate the trundler-mcp stdio server entry. The package's `exports` map blocks
 * deep imports, so we resolve its package.json (always allowed) and derive
 * dist/index.js from there. Env var wins for overrides / packaged layouts.
 */
function resolveMcpServerPath(): string {
  if (process.env.TRUNDLER_MCP_PATH) return process.env.TRUNDLER_MCP_PATH
  try {
    const pkgJson = require.resolve(`${MCP_PACKAGE}/package.json`)
    const serverPath = join(dirname(pkgJson), 'dist', 'index.js')
    if (existsSync(serverPath)) return serverPath
  } catch {
    /* package not installed — fall through to legacy path */
  }
  return LEGACY_MCP_PATH
}

/** A path into an installed copy of the package (any checkout's or app's node_modules). */
const INSTALLED_PACKAGE = /[\\/]node_modules[\\/]@auckland-ai-collective[\\/]trundler-mcp[\\/]/

/**
 * Whether a saved MCP path is a frozen default rather than a deliberate choice.
 * saveConfig used to persist the resolved default along with everything else, so
 * whichever install ran first pinned the server to ITS node_modules copy and its
 * version: a packaged app kept running a dev checkout's older trundler-mcp
 * instead of the one it ships with. A path into some installed package that isn't
 * this app's own is treated as that. A deliberate override (an MCP checkout's
 * dist/, or TRUNDLER_MCP_PATH) doesn't point into node_modules and is kept.
 */
function isFrozenDefault(saved: string, resolved: string): boolean {
  return saved !== resolved && INSTALLED_PACKAGE.test(saved)
}

function defaults(): AppConfig {
  return {
    backend: (process.env.TRUNDLER_BACKEND as AppConfig['backend']) || 'ollama',
    ollama: {
      baseUrl: process.env.OLLAMA_HOST || 'http://localhost:11434',
      // llama3.1:8b and qwen3:14b both support native tool-calling. 8b is faster
      // to load for dev; switch to qwen3:14b in the UI for stronger tool use.
      model: process.env.TRUNDLER_OLLAMA_MODEL || 'llama3.1:8b'
    },
    anthropic: {
      apiKey: process.env.ANTHROPIC_API_KEY || '',
      model: process.env.TRUNDLER_ANTHROPIC_MODEL || 'claude-sonnet-4-6'
    },
    claudeCode: {
      // Resolved off PATH by default — the CLI installs a shim there. No key:
      // the CLI carries its own OAuth, so this route bills the subscription.
      command: process.env.TRUNDLER_CLAUDE_CODE_CMD || 'claude',
      // An alias, not a pinned id, so it tracks the latest model in the family.
      model: process.env.TRUNDLER_CLAUDE_CODE_MODEL || 'sonnet'
    },
    mcpServerPath: resolveMcpServerPath(),
    defaultProvider: process.env.TRUNDLER_PROVIDER || 'countdown',
    requireCartApproval: process.env.TRUNDLER_CART_APPROVAL !== 'off',
    debugLogging: process.env.TRUNDLER_DEBUG === '1'
  }
}

function configPath(): string {
  const dir = app.getPath('userData')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return join(dir, 'config.json')
}

export function loadConfig(): AppConfig {
  const base = defaults()
  try {
    const path = configPath()
    if (existsSync(path)) {
      const saved = JSON.parse(readFileSync(path, 'utf-8')) as Partial<AppConfig>
      const mcpServerPath =
        saved.mcpServerPath && !isFrozenDefault(saved.mcpServerPath, base.mcpServerPath)
          ? saved.mcpServerPath
          : base.mcpServerPath
      return {
        ...base,
        ...saved,
        mcpServerPath,
        ollama: { ...base.ollama, ...saved.ollama },
        anthropic: { ...base.anthropic, ...saved.anthropic },
        claudeCode: { ...base.claudeCode, ...saved.claudeCode }
      }
    }
  } catch (err) {
    console.error('[config] failed to load, using defaults:', err)
  }
  return base
}

export function saveConfig(cfg: AppConfig): void {
  // Persist the MCP path only when it's an override, so the default keeps
  // following whichever copy of the package this install resolves.
  const { mcpServerPath, ...rest } = cfg
  const toSave = mcpServerPath === resolveMcpServerPath() ? rest : cfg
  try {
    writeFileSync(configPath(), JSON.stringify(toSave, null, 2), 'utf-8')
  } catch (err) {
    console.error('[config] failed to save:', err)
  }
}
