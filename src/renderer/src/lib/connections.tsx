/**
 * Multi-IPTV connections context (`1 Master + 0..N Children`).
 *
 * Holds the configured connection profiles, the currently selected browse/search
 * scope (`'master' | 'mix' | <connectionId>`), and helpers to display a subtle
 * source badge on Child items when multiple connections exist.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactElement,
  type ReactNode
} from 'react'
import { DEFAULT_SOURCE_ID } from '@shared/index'
import type { IptvConnectionProfile, SourceScope } from '@shared/index'
import { api, describeError, unwrap } from './ipc'

interface ConnectionsContextValue {
  connections: IptvConnectionProfile[]
  master: IptvConnectionProfile | null
  masterId: string
  hasMultiple: boolean
  /** Active browse/search scope for this session ('master' | 'mix' | childId). */
  scope: SourceScope
  setScope: (next: SourceScope) => void
  /** Persisted startup default ('master' | 'mix'). */
  defaultScope: 'master' | 'mix'
  setDefaultScope: (next: 'master' | 'mix') => Promise<void>
  /** Name of a Child connection (returns null for Master or when only 1 connection exists). */
  childLabel: (sourceId?: string) => string | null
  /** Full name of any connection by id. */
  nameOf: (sourceId?: string) => string | null
  reload: () => Promise<void>
}

const ConnectionsContext = createContext<ConnectionsContextValue | null>(null)

export function ConnectionsProvider({ children }: { children: ReactNode }): ReactElement {
  const [connections, setConnections] = useState<IptvConnectionProfile[]>([])
  const [defaultScope, setDefaultScopeState] = useState<'master' | 'mix'>('master')
  const [scope, setScopeState] = useState<SourceScope>('master')
  const [initializedScope, setInitializedScope] = useState(false)

  const reload = useCallback(async () => {
    try {
      const [listRes, settingsRes] = await Promise.all([
        api().connection.list(),
        api().settings.get()
      ])
      const list = listRes.ok ? listRes.data : []
      setConnections(list)
      const def: 'master' | 'mix' =
        settingsRes.ok && settingsRes.data.defaultSourceScope === 'mix' ? 'mix' : 'master'
      setDefaultScopeState(def)
      setScopeState((prev) => {
        if (!initializedScope) return list.length > 1 ? def : 'master'
        if (list.length <= 1) return 'master'
        if (prev === 'master' || prev === 'mix') return prev
        return list.some((c) => c.id === prev) ? prev : def
      })
      setInitializedScope(true)
    } catch (e) {
      console.warn('connections.list a échoué :', describeError(e))
    }
  }, [initializedScope])

  useEffect(() => {
    void reload()
  }, [reload])

  // A provider added, changed or removed on another device of the household.
  useEffect(() => api().connection.onChanged(() => void reload()), [reload])

  const setScope = useCallback((next: SourceScope) => {
    setScopeState(next)
  }, [])

  const setDefaultScope = useCallback(async (next: 'master' | 'mix') => {
    const saved = unwrap(await api().settings.set({ defaultSourceScope: next }))
    setDefaultScopeState(saved.defaultSourceScope)
    setScopeState(saved.defaultSourceScope)
  }, [])

  const value = useMemo<ConnectionsContextValue>(() => {
    const master = connections.find((c) => c.isMaster) ?? connections[0] ?? null
    const masterId = master?.id ?? DEFAULT_SOURCE_ID
    const hasMultiple = connections.length > 1
    const byId = new Map(connections.map((c) => [c.id, c]))
    return {
      connections,
      master,
      masterId,
      hasMultiple,
      scope: hasMultiple ? scope : 'master',
      setScope,
      defaultScope,
      setDefaultScope,
      childLabel: (sourceId?: string) => {
        if (!hasMultiple || !sourceId || sourceId === masterId) return null
        return byId.get(sourceId)?.name ?? null
      },
      nameOf: (sourceId?: string) => {
        if (!sourceId) return master?.name ?? null
        return byId.get(sourceId)?.name ?? null
      },
      reload
    }
  }, [connections, scope, setScope, defaultScope, setDefaultScope, reload])

  return <ConnectionsContext.Provider value={value}>{children}</ConnectionsContext.Provider>
}

export function useConnections(): ConnectionsContextValue {
  const ctx = useContext(ConnectionsContext)
  if (!ctx) throw new Error('useConnections must be used within a ConnectionsProvider')
  return ctx
}
