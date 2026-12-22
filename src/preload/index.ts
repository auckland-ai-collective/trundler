import { contextBridge, ipcRenderer } from 'electron'
import type {
  AgentEvent,
  AppConfig,
  AuthStatus,
  ClaudeCodeStatus,
  Favorite,
  OllamaModelsResult,
  Product,
  StoreStatus,
  ToolInfo
} from '../shared/types.js'

const api = {
  getConfig: (): Promise<AppConfig> => ipcRenderer.invoke('config:get'),
  setConfig: (cfg: AppConfig): Promise<AppConfig> => ipcRenderer.invoke('config:set', cfg),
  listTools: (): Promise<ToolInfo[]> => ipcRenderer.invoke('tools:list'),
  listOllamaModels: (baseUrl?: string): Promise<OllamaModelsResult> =>
    ipcRenderer.invoke('ollama:models', baseUrl),
  claudeCodeStatus: (command?: string): Promise<ClaudeCodeStatus> =>
    ipcRenderer.invoke('claudeCode:status', command),

  getFavorites: (): Promise<Favorite[]> => ipcRenderer.invoke('favorites:get'),
  toggleFavorite: (provider: string, product: Product): Promise<Favorite[]> =>
    ipcRenderer.invoke('favorites:toggle', provider, product),
  removeFavorite: (provider: string, sku: string): Promise<Favorite[]> =>
    ipcRenderer.invoke('favorites:remove', provider, sku),

  send: (text: string): Promise<void> => ipcRenderer.invoke('chat:send', text),
  cancel: (): Promise<void> => ipcRenderer.invoke('chat:cancel'),
  resetChat: (): Promise<boolean> => ipcRenderer.invoke('chat:reset'),

  mcpCall: (
    name: string,
    args: Record<string, unknown>
  ): Promise<{ ok: boolean; data: unknown }> => ipcRenderer.invoke('mcp:call', name, args),

  /** The store a per-store provider is set to. `refresh` re-reads it. */
  storeStatus: (provider: string, refresh?: boolean): Promise<StoreStatus> =>
    ipcRenderer.invoke('store:status', provider, refresh),

  respondApproval: (id: string, approved: boolean): Promise<void> =>
    ipcRenderer.invoke('approval:respond', id, approved),

  getDebugInfo: (): Promise<{ enabled: boolean; path: string }> =>
    ipcRenderer.invoke('debug:info'),
  openLogs: (): Promise<void> => ipcRenderer.invoke('debug:open'),

  authStatus: (provider: string): Promise<AuthStatus> => ipcRenderer.invoke('auth:status', provider),
  authLogin: (provider: string): Promise<AuthStatus> => ipcRenderer.invoke('auth:login', provider),
  authLogout: (provider: string): Promise<AuthStatus> => ipcRenderer.invoke('auth:logout', provider),

  /** Subscribe to streamed agent events. Returns an unsubscribe fn. */
  onAgentEvent: (cb: (evt: AgentEvent) => void): (() => void) => {
    const listener = (_e: unknown, evt: AgentEvent): void => cb(evt)
    ipcRenderer.on('agent:event', listener)
    return () => ipcRenderer.removeListener('agent:event', listener)
  }
}

contextBridge.exposeInMainWorld('trundler', api)

export type TrundlerApi = typeof api
