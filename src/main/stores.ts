import type { StoreInfo, StoreStatus } from '../shared/types.js'

/** Providers whose prices are per-store, so a store must be chosen before any
 *  product lookup. The others have a single national price list. */
const STORE_PROVIDERS = new Set(['newworld', 'paknsave'])

export function usesStores(provider: string): boolean {
  return STORE_PROVIDERS.has(provider)
}

type StoreProvider = { getStore?: () => Promise<StoreInfo | null> }
type Registry = { get(id: string): StoreProvider }

/**
 * Which store each per-store provider is set to.
 *
 * trundler-mcp persists the selection itself but has no tool that reports it
 * back, so the running server can't be asked. The package's library surface
 * can: its provider objects read the same on-disk selection. That is used here,
 * read-only, purely to learn the current store — every tool call still goes
 * through the one MCP server.
 *
 * The answer is cached so that building the agent's prompt costs nothing per
 * message; the cache is kept current by `remember` whenever a set_store call
 * goes through the app.
 */
export class ActiveStores {
  private known = new Map<string, StoreInfo | null>()
  private loading = new Map<string, Promise<StoreStatus>>()
  private registry: Promise<Registry> | null = null

  /** The cached selection: a store, null for "none chosen", or undefined when
   *  it hasn't been (or couldn't be) read. */
  peek(provider: string): StoreInfo | null | undefined {
    return this.known.get(provider)
  }

  /** Record a selection made through the app (the result of a set_store call). */
  remember(provider: string, store: StoreInfo): void {
    if (!usesStores(provider) || !store?.id) return
    this.known.set(provider, { id: store.id, name: store.name, region: store.region, address: store.address })
  }

  /** Read the selection, from cache unless `refresh` is set. Never throws. */
  resolve(provider: string, refresh = false): Promise<StoreStatus> {
    if (!usesStores(provider)) {
      return Promise.resolve({ provider, usesStores: false, store: null })
    }
    if (!refresh && this.known.has(provider)) {
      return Promise.resolve({ provider, usesStores: true, store: this.known.get(provider) ?? null })
    }
    // Share one lookup between callers that ask at the same moment (startup
    // has the top bar and the first message racing each other).
    const inFlight = this.loading.get(provider)
    if (inFlight) return inFlight

    const lookup = this.read(provider).finally(() => this.loading.delete(provider))
    this.loading.set(provider, lookup)
    return lookup
  }

  /** `resolve`, but give up waiting after `ms` so a slow network can't hold a
   *  message back. The lookup carries on and lands in the cache for next time. */
  async settle(provider: string, ms: number): Promise<void> {
    let timer: NodeJS.Timeout | undefined
    await Promise.race([
      this.resolve(provider),
      new Promise<void>((done) => {
        timer = setTimeout(done, ms)
      })
    ])
    clearTimeout(timer)
  }

  private async read(provider: string): Promise<StoreStatus> {
    let lastError = ''
    // The lookup mints a guest token, which the chain's site occasionally
    // refuses for a moment; one more go is usually all it takes.
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const registry = await this.loadRegistry()
        const store = (await registry.get(provider).getStore?.()) ?? null
        this.known.set(provider, store)
        return { provider, usesStores: true, store }
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err)
      }
    }
    // Deliberately not cached: "couldn't read it" must not harden into "none".
    return { provider, usesStores: true, store: this.known.get(provider) ?? null, error: lastError }
  }

  private loadRegistry(): Promise<Registry> {
    // Lazy, so the package's Playwright-laden graph stays out of startup.
    this.registry ??= import('@auckland-ai-collective/trundler-mcp').then(
      (lib) => lib.buildRegistry() as unknown as Registry
    )
    // A failed import shouldn't be remembered forever.
    this.registry.catch(() => {
      this.registry = null
    })
    return this.registry
  }
}
