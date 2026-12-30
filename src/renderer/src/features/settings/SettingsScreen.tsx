import { useCallback, useEffect, useState, type FormEvent, type ReactElement } from 'react'
import type {
  AppSettings,
  ConnectionTestResult,
  CredentialsStatus,
  LogEntry,
  LogLevel,
  M3uInputKind,
  RefreshCatalogResult,
  SourceType,
  TmdbKeyStatus,
  UpdateStatusEvent
} from '@shared/index'
import { CHANGELOG, isVersionNewer } from '@shared/index'
import { api, describeError, unwrap } from '../../lib/ipc'
import {
  Button,
  Field,
  TextInput,
  Badge,
  Spinner,
  ProgressBar,
  IconFolder,
  IconRefresh,
  IconDownload,
  FocusButton,
  FocusCheckbox
} from '../../components/ui'
import { RemoteTester } from './RemoteTester'
import { PhoneRemoteCard } from './PhoneRemoteCard'
import { ExtraLibraryDirsCard } from './ExtraLibraryDirsCard'
import { MultiConnectionsCard } from './MultiConnectionsCard'
import { useConnections } from '../../lib/connections'
import { REMOVED_EVERYWHERE, mustConfirmRemoval, useInHousehold } from '../../lib/household'
import { RecoSettingsCard } from './RecoSettingsCard'
import { HouseholdCard } from './HouseholdCard'
import { formatDateFromEpochSecs, formatPercent, formatSpeed } from '../../lib/format'

/**
 * Fold an update event into the screen's state: a late 'available' (periodic
 * re-check) must not demote an ongoing download or a ready-to-install state —
 * unless it announces a STRICTLY NEWER version than the one downloading/downloaded.
 */
function foldUpdateEvent(
  prev: UpdateStatusEvent | null,
  e: UpdateStatusEvent | null
): UpdateStatusEvent | null {
  if (!e) return prev
  if (
    e.phase === 'available' &&
    (prev?.phase === 'downloading' || prev?.phase === 'downloaded') &&
    !(e.latestVersion && prev.latestVersion && isVersionNewer(e.latestVersion, prev.latestVersion))
  ) {
    return prev
  }
  return e
}

/** Settings tabs: label shown in the tab bar + the header hint for that page. */
type SettingsTab =
  | 'connexion'
  | 'catalogues'
  | 'telechargements'
  | 'telecommande'
  | 'application'
  | 'journal'
/** Block sizes offered, in MiB (mirrors BLOCK_SIZE_CHOICES in the main process). */
/** Nouveautés: versions shown before « Afficher les versions précédentes ». */
const RECENT_VERSIONS = 3

const BLOCK_SIZE_CHOICES_MIB = [1, 2, 4, 8, 16, 32] as const

const SETTINGS_TABS: Record<SettingsTab, { label: string; hint: string }> = {
  connexion: {
    label: 'Connexion',
    hint: 'Source IPTV (Xtream Codes ou playlist M3U) et test de connexion.'
  },
  catalogues: {
    label: 'Catalogues',
    hint: 'Rafraîchissement des films, séries et du direct, qualité des fichiers et notes TMDB.'
  },
  telechargements: {
    label: 'Téléchargements',
    hint: 'Dossier de destination, rappels et enregistrements programmés.'
  },
  telecommande: {
    label: 'Télécommande',
    hint: 'Télécommande téléphone (iPhone / Android), TV Samsung, QR code et test des touches.'
  },
  application: {
    label: 'Application',
    hint: 'Mises à jour, nouveautés, mode TV et démarrage Windows.'
  },
  journal: {
    label: 'Journal',
    hint: 'Trace des actions et des erreurs, pour diagnostiquer un problème.'
  }
}

const STATUS_LABELS: Record<
  ConnectionTestResult['status'],
  { label: string; tone: 'success' | 'danger' | 'warning' | 'neutral' }
> = {
  active: { label: 'Compte actif', tone: 'success' },
  expired: { label: 'Abonnement expiré', tone: 'danger' },
  banned: { label: 'Compte banni', tone: 'danger' },
  disabled: { label: 'Compte désactivé', tone: 'danger' },
  unknown: { label: 'Statut inconnu', tone: 'neutral' }
}

export function SettingsScreen({
  onCatalogRefreshed,
  onSourceChanged
}: {
  onCatalogRefreshed?: (result: RefreshCatalogResult) => void
  onSourceChanged?: (catalogCleared?: boolean) => void
}): ReactElement {
  const [tab, setTab] = useState<SettingsTab>('connexion')
  const [showAllVersions, setShowAllVersions] = useState(false)
  const [creds, setCreds] = useState<CredentialsStatus | null>(null)
  const [settings, setSettings] = useState<AppSettings | null>(null)

  const [baseUrl, setBaseUrl] = useState('')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')

  const [savingCreds, setSavingCreds] = useState(false)
  const inHousehold = useInHousehold()
  const [confirmClearCreds, setConfirmClearCreds] = useState(false)
  const [credsMessage, setCredsMessage] = useState<string | null>(null)
  const [credsError, setCredsError] = useState<string | null>(null)

  // M3U source form state
  const [m3uInputKind, setM3uInputKind] = useState<M3uInputKind>('url')
  const [m3uUrl, setM3uUrl] = useState('')
  const [m3uFilePath, setM3uFilePath] = useState('')
  const [m3uEpgUrl, setM3uEpgUrl] = useState('')
  const [pickingM3u, setPickingM3u] = useState(false)
  const [savingM3u, setSavingM3u] = useState(false)
  const [m3uMessage, setM3uMessage] = useState<string | null>(null)
  const [m3uError, setM3uError] = useState<string | null>(null)
  const [switchingSource, setSwitchingSource] = useState(false)

  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<ConnectionTestResult | null>(null)
  const [testError, setTestError] = useState<string | null>(null)

  const [refreshing, setRefreshing] = useState(false)
  const [refreshResult, setRefreshResult] = useState<RefreshCatalogResult | null>(null)
  const [refreshError, setRefreshError] = useState<string | null>(null)

  const [pickingDir, setPickingDir] = useState(false)
  const [chunkedMessage, setChunkedMessage] = useState<string | null>(null)

  // Reminder lead / recording padding (in minutes, persisted as seconds).
  const [leadMin, setLeadMin] = useState('')
  const [padBeforeMin, setPadBeforeMin] = useState('')
  const [padAfterMin, setPadAfterMin] = useState('')
  const [savingReminderSettings, setSavingReminderSettings] = useState(false)
  const [reminderSettingsMessage, setReminderSettingsMessage] = useState<string | null>(null)

  const [tmdbKey, setTmdbKey] = useState('')
  const [tmdbStatus, setTmdbStatus] = useState<TmdbKeyStatus | null>(null)
  const [savingTmdb, setSavingTmdb] = useState(false)
  const [tmdbMessage, setTmdbMessage] = useState<string | null>(null)

  const [appVersion, setAppVersion] = useState<string | null>(null)
  const [checkingUpdate, setCheckingUpdate] = useState(false)
  const [updateMessage, setUpdateMessage] = useState<{ tone: 'ok' | 'info' | 'error'; text: string } | null>(null)
  // App-update lifecycle (available → downloading → downloaded), pushed by main.
  const [updateStatus, setUpdateStatus] = useState<UpdateStatusEvent | null>(null)
  const [startingDownload, setStartingDownload] = useState(false)

  // Journal de l'application (viewer).
  const [logs, setLogs] = useState<LogEntry[]>([])
  const [logsLoading, setLogsLoading] = useState(true)
  const [logLevel, setLogLevel] = useState<LogLevel | 'all'>('all')
  const [logsMessage, setLogsMessage] = useState<string | null>(null)

  const loadLogs = useCallback(async () => {
    setLogsLoading(true)
    setLogsMessage(null)
    try {
      setLogs(unwrap(await api().logs.list(500, logLevel)))
    } catch (err) {
      setLogsMessage(describeError(err))
    } finally {
      setLogsLoading(false)
    }
  }, [logLevel])

  useEffect(() => {
    void loadLogs()
  }, [loadLogs])

  const handleCopyLogs = useCallback(async () => {
    try {
      const { count } = unwrap(await api().logs.copy(300, logLevel))
      setLogsMessage(
        count > 1
          ? `${count} entrées copiées dans le presse-papiers.`
          : 'Journal copié dans le presse-papiers.'
      )
    } catch (err) {
      setLogsMessage(describeError(err))
    }
  }, [logLevel])

  const handleClearLogs = useCallback(async () => {
    try {
      unwrap(await api().logs.clear())
      setLogs([])
      setLogsMessage('Journal vidé.')
    } catch (err) {
      setLogsMessage(describeError(err))
    }
  }, [])

  // Prefill from stored (non-secret) status.
  useEffect(() => {
    void api()
      .connection.getCredentialsStatus()
      .then((r) => {
        if (r.ok) {
          setCreds(r.data)
          setBaseUrl(r.data.baseUrl ?? '')
          setUsername(r.data.username ?? '')
          if (r.data.m3u.inputKind) {
            setM3uInputKind(r.data.m3u.inputKind)
            if (r.data.m3u.inputKind === 'file' && r.data.m3u.displayLocation) {
              setM3uFilePath(r.data.m3u.displayLocation)
            }
          }
        }
      })
    void api()
      .settings.get()
      .then((r) => {
        if (r.ok) {
          setSettings(r.data)
          setLeadMin(String(Math.round(r.data.reminderLeadSecs / 60)))
          setPadBeforeMin(String(Math.round(r.data.recordPadBeforeSecs / 60)))
          setPadAfterMin(String(Math.round(r.data.recordPadAfterSecs / 60)))
        }
      })
    void api()
      .tmdb.getStatus()
      .then((r) => {
        if (r.ok) setTmdbStatus(r.data)
      })
    void api()
      .app.info()
      .then((r) => {
        if (r.ok) setAppVersion(r.data.version)
      })
  }, [])

  const handleSaveCreds = useCallback(
    async (e: FormEvent) => {
      e.preventDefault()
      setSavingCreds(true)
      setCredsMessage(null)
      setCredsError(null)
      try {
        const trimmedUrl = baseUrl.trim().replace(/\/+$/, '')
        const status = unwrap(
          await api().connection.setCredentials({
            baseUrl: trimmedUrl,
            username: username.trim(),
            password
          })
        )
        setCreds(status)
        setBaseUrl(trimmedUrl)
        setPassword('')
        setCredsMessage('Identifiants enregistrés (mot de passe chiffré).')
        setTestResult(null)
        onSourceChanged?.(false)
      } catch (err) {
        setCredsError(describeError(err))
      } finally {
        setSavingCreds(false)
      }
    },
    [baseUrl, username, password, onSourceChanged]
  )

  const handleClearCreds = useCallback(
    async (confirmed: boolean) => {
      setCredsError(null)
      setCredsMessage(null)
      // Shared with the household: said first, done from the warning's own button.
      if (mustConfirmRemoval(inHousehold, true, confirmed)) {
        setConfirmClearCreds(true)
        return
      }
      setConfirmClearCreds(false)
      try {
        const status = unwrap(await api().connection.clearCredentials())
        setCreds(status)
        setUsername('')
        setPassword('')
        setBaseUrl('')
        setTestResult(null)
        setCredsMessage('Identifiants effacés.')
        onSourceChanged?.(false)
      } catch (err) {
        setCredsError(describeError(err))
      }
    },
    [onSourceChanged, inHousehold]
  )

  const handleSwitchSource = useCallback(
    async (next: SourceType) => {
      if ((settings?.sourceType ?? creds?.sourceType ?? 'xtream') === next) return
      setSwitchingSource(true)
      setTestResult(null)
      setTestError(null)
      setCredsMessage(null)
      setCredsError(null)
      setM3uMessage(null)
      setM3uError(null)
      try {
        const updated = unwrap(await api().settings.set({ sourceType: next }))
        setSettings(updated)
        const status = unwrap(await api().connection.getCredentialsStatus())
        setCreds(status)
        onSourceChanged?.(true)
      } catch (err) {
        setM3uError(describeError(err))
      } finally {
        setSwitchingSource(false)
      }
    },
    [settings?.sourceType, creds?.sourceType, onSourceChanged]
  )

  const handlePickM3uFile = useCallback(async () => {
    setPickingM3u(true)
    setM3uError(null)
    try {
      const { path } = unwrap(await api().connection.pickM3uFile())
      if (path) setM3uFilePath(path)
    } catch (err) {
      setM3uError(describeError(err))
    } finally {
      setPickingM3u(false)
    }
  }, [])

  const handleSaveM3u = useCallback(
    async (e: FormEvent) => {
      e.preventDefault()
      setSavingM3u(true)
      setM3uMessage(null)
      setM3uError(null)
      try {
        const location = m3uInputKind === 'url' ? m3uUrl.trim() : m3uFilePath.trim()
        if (!location) {
          setM3uError(
            m3uInputKind === 'url'
              ? 'Saisissez l’URL de la playlist M3U.'
              : 'Sélectionnez un fichier .m3u ou .m3u8 local.'
          )
          return
        }
        const status = unwrap(
          await api().connection.setM3uConfig({
            inputKind: m3uInputKind,
            location,
            epgUrl: m3uEpgUrl.trim() || null
          })
        )
        setCreds(status)
        if (m3uInputKind === 'url') setM3uUrl('')
        setM3uEpgUrl('')
        setTestResult(null)
        setM3uMessage(
          m3uInputKind === 'url'
            ? 'Playlist M3U enregistrée (URL chiffrée localement).'
            : 'Fichier M3U enregistré.'
        )
        onSourceChanged?.(false)
      } catch (err) {
        setM3uError(describeError(err))
      } finally {
        setSavingM3u(false)
      }
    },
    [m3uInputKind, m3uUrl, m3uFilePath, m3uEpgUrl, onSourceChanged]
  )

  const handleClearM3u = useCallback(async () => {
    setM3uError(null)
    setM3uMessage(null)
    try {
      const status = unwrap(await api().connection.clearM3uConfig())
      setCreds(status)
      setM3uUrl('')
      setM3uFilePath('')
      setM3uEpgUrl('')
      setTestResult(null)
      setM3uMessage('Configuration M3U effacée.')
      onSourceChanged?.(true)
    } catch (err) {
      setM3uError(describeError(err))
    }
  }, [onSourceChanged])

  const { reload: reloadConnections } = useConnections()
  const handleTest = useCallback(async () => {
    setTesting(true)
    setTestError(null)
    setTestResult(null)
    try {
      setTestResult(unwrap(await api().connection.test()))
      void reloadConnections()
    } catch (err) {
      setTestError(describeError(err))
    } finally {
      setTesting(false)
    }
  }, [reloadConnections])

  const handlePickDir = useCallback(async () => {
    setPickingDir(true)
    try {
      const { path } = unwrap(await api().settings.pickDownloadDir())
      if (path) {
        const next = unwrap(await api().settings.set({ downloadDir: path }))
        setSettings(next)
      }
    } catch (err) {
      setCredsError(describeError(err))
    } finally {
      setPickingDir(false)
    }
  }, [])

  const [qualityMessage, setQualityMessage] = useState<string | null>(null)
  // Start with Windows (null: not offered on this system).
  const [loginItem, setLoginItem] = useState<boolean | null>(null)
  useEffect(() => {
    void api()
      .app.info()
      .then(async (r) => {
        if (!r.ok || r.data.platform !== 'win32') return
        setLoginItem(unwrap(await api().app.getLoginItem()).enabled)
      })
      .catch(() => undefined)
  }, [])
  const handleToggleLoginItem = useCallback(async (enabled: boolean) => {
    try {
      setLoginItem(unwrap(await api().app.setLoginItem({ enabled })).enabled)
    } catch (err) {
      setQualityMessage(describeError(err))
    }
  }, [])

  const handleToggleTvMode = useCallback(async (enabled: boolean) => {
    try {
      setSettings(unwrap(await api().settings.set({ tvMode: enabled })))
    } catch (err) {
      setQualityMessage(describeError(err))
    }
  }, [])

  const handleToggleQuality = useCallback(async (enabled: boolean) => {
    setQualityMessage(null)
    try {
      setSettings(unwrap(await api().settings.set({ qualityCheck: enabled })))
    } catch (err) {
      setQualityMessage(describeError(err))
    }
  }, [])

  const handleToggleChunked = useCallback(async (enabled: boolean) => {
    setChunkedMessage(null)
    try {
      setSettings(unwrap(await api().settings.set({ chunkedDownloads: enabled })))
      setChunkedMessage(
        enabled
          ? 'Mode par blocs activé. Il s’applique au prochain téléchargement démarré.'
          : 'Mode continu rétabli. Il s’applique au prochain téléchargement démarré.'
      )
    } catch (err) {
      setChunkedMessage(describeError(err))
    }
  }, [])

  const handleSetBlockSize = useCallback(async (bytes: number) => {
    setChunkedMessage(null)
    try {
      setSettings(unwrap(await api().settings.set({ downloadBlockBytes: bytes })))
      setChunkedMessage(
        `Blocs de ${bytes / (1024 * 1024)} Mio. S’applique au prochain téléchargement démarré.`
      )
    } catch (err) {
      setChunkedMessage(describeError(err))
    }
  }, [])

  const handleSetConnections = useCallback(async (n: number) => {
    setChunkedMessage(null)
    try {
      setSettings(unwrap(await api().settings.set({ downloadConnections: n })))
      setChunkedMessage(
        n === 1
          ? 'Une seule connexion (comportement d’origine).'
          : `${n} connexions en parallèle. S’applique au prochain téléchargement démarré.`
      )
    } catch (err) {
      setChunkedMessage(describeError(err))
    }
  }, [])

  const handleSetUserAgent = useCallback(async (ua: 'browser' | 'player') => {
    setChunkedMessage(null)
    try {
      setSettings(unwrap(await api().settings.set({ downloadUserAgent: ua })))
      setChunkedMessage(
        `Identité client : ${ua === 'player' ? 'lecteur vidéo (VLC)' : 'navigateur'}.`
      )
    } catch (err) {
      setChunkedMessage(describeError(err))
    }
  }, [])

  const handleSaveReminderSettings = useCallback(
    async (e: FormEvent) => {
      e.preventDefault()
      setSavingReminderSettings(true)
      setReminderSettingsMessage(null)
      try {
        // Inputs are in minutes; clamp to 0..60 min then persist as seconds.
        const toSecs = (v: string): number =>
          Math.max(0, Math.min(60, Math.round(Number(v) || 0))) * 60
        const next = unwrap(
          await api().settings.set({
            reminderLeadSecs: toSecs(leadMin),
            recordPadBeforeSecs: toSecs(padBeforeMin),
            recordPadAfterSecs: toSecs(padAfterMin)
          })
        )
        setSettings(next)
        setLeadMin(String(Math.round(next.reminderLeadSecs / 60)))
        setPadBeforeMin(String(Math.round(next.recordPadBeforeSecs / 60)))
        setPadAfterMin(String(Math.round(next.recordPadAfterSecs / 60)))
        setReminderSettingsMessage('Réglages des rappels enregistrés.')
      } catch (err) {
        setReminderSettingsMessage(describeError(err))
      } finally {
        setSavingReminderSettings(false)
      }
    },
    [leadMin, padBeforeMin, padAfterMin]
  )

  const handleSaveTmdb = useCallback(
    async (e: FormEvent) => {
      e.preventDefault()
      setSavingTmdb(true)
      setTmdbMessage(null)
      try {
        const next = unwrap(await api().tmdb.setKey(tmdbKey.trim()))
        setTmdbStatus(next)
        setTmdbKey('')
        setTmdbMessage(
          next.hasKey
            ? 'Clé TMDB enregistrée (chiffrée). Les notes TMDB s’afficheront sur les fiches films.'
            : 'Clé TMDB effacée. Les fiches affichent à nouveau la note du fournisseur.'
        )
      } catch (err) {
        setTmdbMessage(describeError(err))
      } finally {
        setSavingTmdb(false)
      }
    },
    [tmdbKey]
  )

  const handleClearTmdb = useCallback(async () => {
    setTmdbMessage(null)
    try {
      const next = unwrap(await api().tmdb.clearKey())
      setTmdbStatus(next)
      setTmdbKey('')
      setTmdbMessage('Clé TMDB effacée.')
    } catch (err) {
      setTmdbMessage(describeError(err))
    }
  }, [])

  const handleRefresh = useCallback(async () => {
    setRefreshing(true)
    setRefreshError(null)
    setRefreshResult(null)
    try {
      const result = unwrap(await api().catalog.refresh({ force: true }))
      setRefreshResult(result)
      onCatalogRefreshed?.(result)
    } catch (err) {
      setRefreshError(describeError(err))
    } finally {
      setRefreshing(false)
    }
  }, [onCatalogRefreshed])

  const [refreshingSeries, setRefreshingSeries] = useState(false)
  const [seriesMessage, setSeriesMessage] = useState<string | null>(null)
  const [seriesError, setSeriesError] = useState<string | null>(null)

  const handleRefreshSeries = useCallback(async () => {
    setRefreshingSeries(true)
    setSeriesError(null)
    setSeriesMessage(null)
    try {
      const result = unwrap(await api().series.refresh({ force: true }))
      setSeriesMessage(
        `Séries à jour : ${result.categories} catégories, ${result.series} séries.`
      )
    } catch (err) {
      setSeriesError(describeError(err))
    } finally {
      setRefreshingSeries(false)
    }
  }, [])

  const [refreshingLive, setRefreshingLive] = useState(false)
  const [liveMessage, setLiveMessage] = useState<string | null>(null)
  const [liveError, setLiveError] = useState<string | null>(null)

  const handleRefreshLive = useCallback(async () => {
    setRefreshingLive(true)
    setLiveError(null)
    setLiveMessage(null)
    try {
      const result = unwrap(await api().live.refresh({ force: true }))
      setLiveMessage(`Direct à jour : ${result.categories} catégories, ${result.channels} chaînes.`)
    } catch (err) {
      setLiveError(describeError(err))
    } finally {
      setRefreshingLive(false)
    }
  }, [])

  const handleCheckUpdates = useCallback(async () => {
    setCheckingUpdate(true)
    setUpdateMessage(null)
    try {
      const r = await api().app.checkForUpdates()
      if (!r.ok) {
        setUpdateMessage({ tone: 'error', text: describeError(new Error(r.error.message)) })
        return
      }
      const o = r.data
      const tone = o.status === 'error' ? 'error' : o.status === 'available' ? 'ok' : 'info'
      setUpdateMessage({ tone, text: o.message ?? o.status })
      // The check itself makes main emit/refresh its state; re-sync through the
      // same fold so an ongoing download is never clobbered.
      const s = await api().app.getUpdateState()
      if (s.ok) setUpdateStatus((prev) => foldUpdateEvent(prev, s.data))
    } catch (err) {
      setUpdateMessage({ tone: 'error', text: describeError(err) })
    } finally {
      setCheckingUpdate(false)
    }
  }, [])

  // App-update lifecycle from main: sync on mount (events may have fired while
  // this screen was unmounted / before it subscribed), then follow live events.
  useEffect(() => {
    void api()
      .app.getUpdateState()
      .then((r) => {
        if (r.ok) setUpdateStatus((prev) => foldUpdateEvent(prev, r.data))
      })
    return api().app.onUpdateStatus((e) => {
      setUpdateStatus((prev) => foldUpdateEvent(prev, e))
    })
  }, [])

  const handleDownloadUpdate = useCallback(async () => {
    setStartingDownload(true)
    setUpdateMessage(null)
    try {
      unwrap(await api().app.downloadUpdate())
      // Progress/downloaded arrive via onUpdateStatus.
    } catch (err) {
      setUpdateMessage({ tone: 'error', text: describeError(err) })
    } finally {
      setStartingDownload(false)
    }
  }, [])

  const handleInstallUpdate = useCallback(async () => {
    try {
      unwrap(await api().app.installUpdate())
      // On success the app quits and the visible installer takes over.
    } catch (err) {
      setUpdateMessage({ tone: 'error', text: describeError(err) })
    }
  }, [])

  const statusInfo = testResult ? STATUS_LABELS[testResult.status] : null
  const encryptionUnavailable = creds && !creds.encryptionAvailable
  const activeSource: SourceType = settings?.sourceType ?? creds?.sourceType ?? 'xtream'

  const [testerOpen, setTesterOpen] = useState(false)

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-3xl space-y-6 p-6 fade-in">
      <header>
        <h1 className="text-4xl font-extrabold leading-none text-white">Réglages</h1>
        <p className="mt-1 text-sm text-gray-400">{SETTINGS_TABS[tab].hint}</p>
      </header>

      {/* Onglets : chaque groupe de réglages sur sa propre page (fini le long défilement). */}
      <nav className="flex flex-wrap gap-2" aria-label="Sections des réglages">
        {(Object.keys(SETTINGS_TABS) as SettingsTab[]).map((key) => (
          <FocusButton
            key={key}
            type="button"
            onClick={() => setTab(key)}
            className={
              'rounded-lg px-3 py-1.5 text-sm transition-colors ' +
              (tab === key
                ? 'bg-accent/20 font-medium text-accent-hover'
                : 'bg-white/[0.06] text-gray-300 hover:bg-white/[0.12]')
            }
            aria-current={tab === key ? 'page' : undefined}
          >
            {SETTINGS_TABS[key].label}
          </FocusButton>
        ))}
      </nav>

      {/* Connexion */}
      {tab === 'connexion' && (
      <>
      <section className="rounded-2xl border border-gray-800 bg-surface-raised p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-medium text-gray-100">Source IPTV</h2>
            <p className="mt-1 text-xs text-gray-500">
              {activeSource === 'xtream'
                ? 'Le mot de passe est chiffré localement (safeStorage) et n’est jamais renvoyé en clair.'
                : 'Les URLs M3U et EPG sont chiffrées localement (safeStorage) et ne sont jamais renvoyées en clair.'}
            </p>
          </div>
          <div className="inline-flex rounded-lg border border-white/10 bg-surface-sunken p-1">
            {(['xtream', 'm3u'] as const).map((kind) => (
              <FocusButton
                key={kind}
                type="button"
                disabled={switchingSource}
                onClick={() => void handleSwitchSource(kind)}
                className={
                  'rounded-md px-3 py-1.5 text-xs font-medium transition-colors ' +
                  (activeSource === kind
                    ? 'bg-accent text-accent-fg'
                    : 'text-gray-300 hover:bg-white/[0.08]')
                }
                aria-pressed={activeSource === kind}
              >
                {kind === 'xtream' ? 'Xtream Codes' : 'Playlist M3U'}
              </FocusButton>
            ))}
          </div>
        </div>

        {encryptionUnavailable && (
          <div className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
            Le chiffrement OS n’est pas disponible sur cette machine — les identifiants et URLs
            distantes ne pourront pas être stockés de façon sécurisée.
          </div>
        )}

        {activeSource === 'xtream' ? (
          <form className="mt-4 space-y-4" onSubmit={handleSaveCreds}>
            <Field label="URL de base" hint="Ex. http://mon-panel.exemple:8080 (sans barre finale)">
              <TextInput
                type="url"
                inputMode="url"
                autoComplete="off"
                placeholder="http://exemple.com:8080"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                required
              />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Identifiant">
                <TextInput
                  autoComplete="off"
                  placeholder="utilisateur"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  required
                />
              </Field>
              <Field
                label="Mot de passe"
                hint={
                  creds?.hasXtreamCredentials
                    ? 'Un mot de passe est déjà enregistré ; ressaisissez-le pour le modifier.'
                    : undefined
                }
              >
                <TextInput
                  type="password"
                  autoComplete="new-password"
                  placeholder="••••••••"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                />
              </Field>
            </div>

            {credsError && <p className="text-sm text-red-300">{credsError}</p>}
            {credsMessage && <p className="text-sm text-emerald-300">{credsMessage}</p>}
            {confirmClearCreds && (
              <div className="rounded-lg border border-red-400/30 bg-red-500/10 px-3 py-2 text-sm text-red-100">
                <p>{REMOVED_EVERYWHERE}</p>
                <div className="mt-1.5 flex flex-wrap items-center gap-3">
                  <Button type="button" variant="ghost" onClick={() => setConfirmClearCreds(false)}>
                    Annuler
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    className="text-red-300 hover:text-red-200"
                    onClick={() => void handleClearCreds(true)}
                  >
                    Effacer partout
                  </Button>
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3">
              <Button type="submit" variant="primary" loading={savingCreds}>
                Enregistrer
              </Button>
              <Button type="button" variant="secondary" onClick={handleTest} loading={testing}>
                Tester la connexion
              </Button>
              {creds?.hasXtreamCredentials && (
                <Button type="button" variant="ghost" onClick={() => void handleClearCreds(false)}>
                  Effacer
                </Button>
              )}
            </div>
          </form>
        ) : (
          <form className="mt-4 space-y-4" onSubmit={handleSaveM3u}>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-gray-400">Type de playlist :</span>
              {(['url', 'file'] as const).map((k) => (
                <FocusButton
                  key={k}
                  type="button"
                  onClick={() => setM3uInputKind(k)}
                  className={
                    'rounded-md px-2.5 py-1 text-xs transition-colors ' +
                    (m3uInputKind === k
                      ? 'bg-accent/20 font-medium text-accent-hover'
                      : 'bg-white/[0.06] text-gray-300 hover:bg-white/[0.12]')
                  }
                  aria-pressed={m3uInputKind === k}
                >
                  {k === 'url' ? 'URL distante' : 'Fichier local (.m3u / .m3u8)'}
                </FocusButton>
              ))}
            </div>

            {m3uInputKind === 'url' ? (
              <Field
                label="URL de la playlist M3U / M3U8"
                hint={
                  creds?.m3u.hasConfig && creds.m3u.inputKind === 'url'
                    ? `Enregistrée (chiffrée) : ${creds.m3u.displayLocation ?? '…'} — saisissez une nouvelle URL pour la remplacer.`
                    : 'Ex. https://exemple.com/playlist.m3u8 (détection auto Direct / Films / Séries).'
                }
              >
                <TextInput
                  type="url"
                  inputMode="url"
                  autoComplete="off"
                  placeholder="https://exemple.com/playlist.m3u8"
                  value={m3uUrl}
                  onChange={(e) => setM3uUrl(e.target.value)}
                  required
                />
              </Field>
            ) : (
              <Field
                label="Fichier M3U / M3U8 local"
                hint="Sélectionnez un fichier sur cet ordinateur."
              >
                <div className="flex flex-wrap items-center gap-2">
                  <code className="flex-1 truncate rounded-lg border border-white/10 bg-surface-sunken px-3 py-2 text-sm text-gray-300">
                    {m3uFilePath || 'Aucun fichier sélectionné'}
                  </code>
                  <Button
                    type="button"
                    variant="secondary"
                    icon={<IconFolder size={16} />}
                    onClick={handlePickM3uFile}
                    loading={pickingM3u}
                  >
                    Choisir…
                  </Button>
                </div>
              </Field>
            )}

            <Field
              label="URL du guide EPG XMLTV (optionnel)"
              hint={
                creds?.m3u.displayEpgUrl
                  ? `Guide configuré (chiffré) : ${creds.m3u.displayEpgUrl} — laissez vide pour supprimer, ou saisissez une nouvelle URL.`
                  : 'Supporte .xml et .xml.gz. Si laissé vide, l’attribut url-tvg de la playlist est utilisé automatiquement.'
              }
            >
              <TextInput
                type="url"
                inputMode="url"
                autoComplete="off"
                placeholder="https://exemple.com/epg.xml.gz"
                value={m3uEpgUrl}
                onChange={(e) => setM3uEpgUrl(e.target.value)}
              />
            </Field>

            {m3uError && <p className="text-sm text-red-300">{m3uError}</p>}
            {m3uMessage && <p className="text-sm text-emerald-300">{m3uMessage}</p>}

            <div className="flex flex-wrap items-center gap-3">
              <Button type="submit" variant="primary" loading={savingM3u}>
                Enregistrer
              </Button>
              <Button
                type="button"
                variant="secondary"
                onClick={handleTest}
                loading={testing}
                disabled={!creds?.m3u.hasConfig}
              >
                Tester la playlist
              </Button>
              {creds?.m3u.hasConfig && (
                <Button type="button" variant="ghost" onClick={handleClearM3u}>
                  Effacer
                </Button>
              )}
            </div>
          </form>
        )}

        {/* Résultat du test */}
        {(testResult || testError) && (
          <div className="mt-4 rounded-lg border border-white/10 bg-surface-sunken p-4">
            {testError ? (
              <p className="text-sm text-red-300">{testError}</p>
            ) : testResult?.m3uSummary ? (
              <div className="space-y-2 text-sm">
                <div className="flex items-center gap-2">
                  <Badge tone="success">Playlist M3U valide</Badge>
                  {testResult.m3uSummary.hasEpgUrl && <Badge tone="neutral">Guide XMLTV</Badge>}
                </div>
                <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-gray-400">
                  <dt>Chaînes (Direct)</dt>
                  <dd className="text-gray-200">{testResult.m3uSummary.live}</dd>
                  <dt>Films (VOD)</dt>
                  <dd className="text-gray-200">{testResult.m3uSummary.movies}</dd>
                  <dt>Séries</dt>
                  <dd className="text-gray-200">{testResult.m3uSummary.series}</dd>
                  <dt>Total des flux</dt>
                  <dd className="text-gray-200">{testResult.m3uSummary.total}</dd>
                </dl>
                <p className="text-xs text-gray-500">
                  Lancez « Tout mettre à jour » (barre de gauche) ou rafraîchissez dans l’onglet
                  Catalogues pour importer la playlist.
                </p>
              </div>
            ) : testResult && statusInfo ? (
              <div className="space-y-2 text-sm">
                <div className="flex items-center gap-2">
                  <Badge tone={statusInfo.tone}>{statusInfo.label}</Badge>
                  {testResult.isTrial && <Badge tone="warning">Essai</Badge>}
                </div>
                <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-gray-400">
                  <dt>Expiration</dt>
                  <dd className="text-gray-200">
                    {testResult.expiresAt == null
                      ? 'Illimité / inconnu'
                      : formatDateFromEpochSecs(testResult.expiresAt)}
                  </dd>
                  <dt>Connexions max.</dt>
                  <dd className="text-gray-200">{testResult.maxConnections ?? '—'}</dd>
                  <dt>Connexions actives</dt>
                  <dd className="text-gray-200">{testResult.activeConnections ?? '—'}</dd>
                </dl>
              </div>
            ) : null}
          </div>
        )}
      </section>
      <MultiConnectionsCard
        onChanged={(catalogChanged) => {
          void api()
            .connection.getCredentialsStatus()
            .then((r) => {
              if (r.ok) {
                setCreds(r.data)
                setBaseUrl(r.data.baseUrl ?? '')
                setUsername(r.data.username ?? '')
              }
            })
          onSourceChanged?.(catalogChanged)
        }}
      />
      <HouseholdCard />
      </>
      )}

      {/* Dossier de téléchargement */}
      {tab === 'telechargements' && (
      <section className="rounded-2xl border border-gray-800 bg-surface-raised p-6">
        <h2 className="text-base font-medium text-gray-100">Dossier de téléchargement</h2>
        <p className="mt-1 text-xs text-gray-500">
          Emplacement où les films seront enregistrés (nommage :{' '}
          {settings?.filenameTemplate ?? '{title} ({year})'}).
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <code className="flex-1 truncate rounded-lg border border-white/10 bg-surface-sunken px-3 py-2 text-sm text-gray-300">
            {settings?.downloadDir ?? 'Aucun dossier sélectionné'}
          </code>
          <Button
            variant="secondary"
            icon={<IconFolder size={16} />}
            onClick={handlePickDir}
            loading={pickingDir}
          >
            Choisir…
          </Button>
        </div>
      </section>
      )}

      {/* Dossiers supplémentaires de la bibliothèque (serveur / NAS, lecture seule) */}
      {tab === 'telechargements' && (
        <ExtraLibraryDirsCard settings={settings} onSettingsUpdated={setSettings} />
      )}

      {/* Vitesse de téléchargement (moteur par blocs) */}
      {tab === 'telechargements' && (
      <section className="rounded-2xl border border-gray-800 bg-surface-raised p-6">
        <h2 className="text-base font-medium text-gray-100">Vitesse de téléchargement</h2>
        <p className="mt-1 text-xs text-gray-500">
          Les fournisseurs envoient une grosse rafale au début puis ralentissent fortement (le débit
          est ramené à celui de la lecture). Le mode « par blocs » redemande le fichier morceau par
          morceau — comme un déplacement dans un film — pour rester dans la phase rapide. Une seule
          connexion à la fois est utilisée. Si le serveur ne le gère pas, l’application revient
          automatiquement au mode continu.
        </p>
        <label className="mt-4 flex cursor-pointer items-start gap-3">
          <FocusCheckbox
            className="mt-0.5 h-4 w-4 accent-accent"
            checked={settings?.chunkedDownloads ?? true}
            onChange={(e) => void handleToggleChunked(e.target.checked)}
          />
          <span className="text-sm text-gray-200">
            Téléchargement par blocs
            <span className="ml-2 text-xs text-gray-500">
              (recommandé — désactivez pour comparer avec l’ancien comportement)
            </span>
          </span>
        </label>
        <div className="mt-5 border-t border-white/10 pt-4">
          <h3 className="text-sm font-medium text-gray-200">Taille des blocs</h3>
          <p className="mt-1 text-xs text-gray-500">
            C’est le réglage qui compte le plus. Chaque bloc ouvre une{' '}
            <strong>nouvelle connexion</strong>, et le fournisseur en laisse passer environ 1 Mio à
            pleine vitesse avant d’appliquer sa limite. Des blocs <strong>petits</strong> profitent
            donc de ce bonus plus souvent : mesuré à ~471 Kio/s en connexion continue, contre ~510
            Kio/s dès qu’un bloc se termine.
          </p>
          <p className="mt-2 text-xs text-gray-500">
            Essayez 1 ou 2 Mio. Si la vitesse baisse (trop de reconnexions pour rien), remontez.
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {BLOCK_SIZE_CHOICES_MIB.map((mib) => (
              <FocusButton
                key={mib}
                type="button"
                onClick={() => void handleSetBlockSize(mib * 1024 * 1024)}
                className={
                  'rounded-lg px-3 py-1.5 text-sm transition-colors ' +
                  ((settings?.downloadBlockBytes ?? 2 * 1024 * 1024) === mib * 1024 * 1024
                    ? 'bg-accent/20 font-medium text-accent-hover'
                    : 'bg-white/[0.06] text-gray-300 hover:bg-white/[0.12]')
                }
              >
                {mib === 2 ? '2 Mio (défaut)' : `${mib} Mio`}
              </FocusButton>
            ))}
          </div>
        </div>

        <div className="mt-5 border-t border-white/10 pt-4">
          <h3 className="text-sm font-medium text-gray-200">Connexions en parallèle</h3>
          <p className="mt-1 text-xs text-gray-500">
            Le fournisseur limite <strong>chaque connexion</strong> (environ 0,5 Mio/s), très en
            dessous de ce que votre ligne peut faire. Télécharger plusieurs morceaux en parallèle
            peut donc multiplier la vitesse d’autant.
          </p>
          <p className="mt-2 text-xs text-amber-200/80">
            À garder ≤ « Connexions max. » de votre compte (visible dans l’onglet{' '}
            <strong>Connexion</strong> après « Tester la connexion »), et laissez-en une pour la
            lecture si vous regardez en même temps. Trop de connexions peut faire bloquer le compte.
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {[1, 2, 3, 4, 6, 8].map((n) => (
              <FocusButton
                key={n}
                type="button"
                onClick={() => void handleSetConnections(n)}
                className={
                  'rounded-lg px-3 py-1.5 text-sm transition-colors ' +
                  ((settings?.downloadConnections ?? 1) === n
                    ? 'bg-accent/20 font-medium text-accent-hover'
                    : 'bg-white/[0.06] text-gray-300 hover:bg-white/[0.12]')
                }
              >
                {n === 1 ? '1 (défaut)' : n}
              </FocusButton>
            ))}
          </div>
        </div>

        <div className="mt-5 border-t border-white/10 pt-4">
          <h3 className="text-sm font-medium text-gray-200">Identité du client</h3>
          <p className="mt-1 text-xs text-gray-500">
            Certains fournisseurs appliquent des limitations différentes selon le logiciel qui
            télécharge. À essayer si la vitesse reste faible.
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {(['browser', 'player'] as const).map((ua) => (
              <FocusButton
                key={ua}
                type="button"
                onClick={() => void handleSetUserAgent(ua)}
                className={
                  'rounded-lg px-3 py-1.5 text-sm transition-colors ' +
                  ((settings?.downloadUserAgent ?? 'browser') === ua
                    ? 'bg-accent/20 font-medium text-accent-hover'
                    : 'bg-white/[0.06] text-gray-300 hover:bg-white/[0.12]')
                }
              >
                {ua === 'browser' ? 'Navigateur (défaut)' : 'Lecteur vidéo (VLC)'}
              </FocusButton>
            ))}
          </div>
        </div>

        <p className="mt-4 text-xs text-gray-500">
          Le débit mesuré est écrit dans l’onglet <strong>Journal</strong> toutes les 30 s, avec le
          mode et le nombre de connexions — de quoi comparer les réglages chiffres en main.
        </p>
        {chunkedMessage && <p className="mt-2 text-sm text-emerald-300">{chunkedMessage}</p>}
      </section>
      )}

      {/* Rafraîchir le catalogue */}
      {tab === 'catalogues' && (
      <section className="rounded-2xl border border-gray-800 bg-surface-raised p-6">
        <h2 className="text-base font-medium text-gray-100">Catalogue</h2>
        <p className="mt-1 text-xs text-gray-500">
          Récupère les catégories et l’ensemble des films depuis votre fournisseur vers le cache
          local. L’opération peut durer plusieurs minutes selon la taille du catalogue.
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <Button
            variant="primary"
            icon={!refreshing ? <IconRefresh size={16} /> : undefined}
            onClick={handleRefresh}
            loading={refreshing}
          >
            {refreshing ? 'Rafraîchissement…' : 'Rafraîchir le catalogue'}
          </Button>
          {refreshing && (
            <span className="flex items-center gap-2 text-sm text-gray-400">
              <Spinner size={14} /> Cela peut prendre un moment, ne fermez pas l’application.
            </span>
          )}
        </div>
        {refreshError && <p className="mt-3 text-sm text-red-300">{refreshError}</p>}
        {refreshResult && (
          <p className="mt-3 text-sm text-emerald-300">
            Catalogue à jour : {refreshResult.categories} catégories, {refreshResult.streams} films.
          </p>
        )}
      </section>
      )}

      {/* Rafraîchir les séries */}
      {tab === 'catalogues' && (
      <section className="rounded-2xl border border-gray-800 bg-surface-raised p-6">
        <h2 className="text-base font-medium text-gray-100">Qualité des films</h2>
        <p className="mt-1 text-xs text-gray-500">
          Le fournisseur n’indique ni la taille ni la résolution des films. À l’ouverture d’une fiche,
          l’application peut demander au serveur la taille réelle du fichier (1 octet téléchargé,
          moins d’une seconde) et en déduire le débit : une copie filmée en salle (« CAM ») descend
          sous 1,2 Mbit/s. Cette vérification utilise la connexion unique ; elle n’a jamais lieu
          pendant un téléchargement ou une lecture. Le badge « CAM » tiré du titre reste toujours
          affiché.
        </p>
        <label className="mt-4 flex cursor-pointer items-start gap-3">
          <FocusCheckbox
            className="mt-0.5 h-4 w-4 accent-accent"
            checked={settings?.qualityCheck ?? true}
            onChange={(e) => void handleToggleQuality(e.target.checked)}
          />
          <span className="text-sm text-gray-200">
            Vérifier la qualité des fichiers à l’ouverture d’une fiche
            <span className="ml-2 text-xs text-gray-500">
              (désactivé : vérification seulement sur demande, via « vérifier »)
            </span>
          </span>
        </label>
        {qualityMessage && <p className="mt-2 text-sm text-red-300">{qualityMessage}</p>}
      </section>
      )}

      {tab === 'catalogues' && (
      <section className="rounded-2xl border border-gray-800 bg-surface-raised p-6">
        <h2 className="text-base font-medium text-gray-100">Séries</h2>
        <p className="mt-1 text-xs text-gray-500">
          Récupère les catégories et la liste des séries depuis le fournisseur vers le cache local.
          Les saisons et épisodes sont chargés à l’ouverture d’une série.
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <Button
            variant="primary"
            icon={!refreshingSeries ? <IconRefresh size={16} /> : undefined}
            onClick={handleRefreshSeries}
            loading={refreshingSeries}
          >
            {refreshingSeries ? 'Rafraîchissement…' : 'Rafraîchir les séries'}
          </Button>
          {refreshingSeries && (
            <span className="flex items-center gap-2 text-sm text-gray-400">
              <Spinner size={14} /> Patientez, ne fermez pas l’application.
            </span>
          )}
        </div>
        {seriesError && <p className="mt-3 text-sm text-red-300">{seriesError}</p>}
        {seriesMessage && <p className="mt-3 text-sm text-emerald-300">{seriesMessage}</p>}
      </section>
      )}

      {/* Rafraîchir le direct */}
      {tab === 'catalogues' && (
      <section className="rounded-2xl border border-gray-800 bg-surface-raised p-6">
        <h2 className="text-base font-medium text-gray-100">Direct (TV)</h2>
        <p className="mt-1 text-xs text-gray-500">
          Récupère les catégories et la liste des chaînes en direct. Le programme (EPG) est chargé
          à la volée à l’ouverture de la section Direct.
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <Button
            variant="primary"
            icon={!refreshingLive ? <IconRefresh size={16} /> : undefined}
            onClick={handleRefreshLive}
            loading={refreshingLive}
          >
            {refreshingLive ? 'Rafraîchissement…' : 'Rafraîchir le direct'}
          </Button>
          {refreshingLive && (
            <span className="flex items-center gap-2 text-sm text-gray-400">
              <Spinner size={14} /> Patientez, ne fermez pas l’application.
            </span>
          )}
        </div>
        {liveError && <p className="mt-3 text-sm text-red-300">{liveError}</p>}
        {liveMessage && <p className="mt-3 text-sm text-emerald-300">{liveMessage}</p>}
      </section>
      )}

      {/* Rappels & enregistrements programmés */}
      {tab === 'telechargements' && (
      <section className="rounded-2xl border border-gray-800 bg-surface-raised p-6">
        <h2 className="text-base font-medium text-gray-100">Rappels & enregistrements</h2>
        <p className="mt-1 text-xs text-gray-500">
          Réglages par défaut pour les rappels de programmes (Direct → Guide). Les rappels et
          enregistrements ne sont actifs que lorsque l’application est ouverte.
        </p>
        <form className="mt-4 space-y-4" onSubmit={handleSaveReminderSettings}>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Rappel avant (min)" hint="Notification avant le début">
              <TextInput
                type="number"
                inputMode="numeric"
                min={0}
                max={60}
                value={leadMin}
                onChange={(e) => setLeadMin(e.target.value)}
              />
            </Field>
            <Field label="Marge avant (min)" hint="Enregistrer avant le début">
              <TextInput
                type="number"
                inputMode="numeric"
                min={0}
                max={60}
                value={padBeforeMin}
                onChange={(e) => setPadBeforeMin(e.target.value)}
              />
            </Field>
            <Field label="Marge après (min)" hint="Enregistrer après la fin">
              <TextInput
                type="number"
                inputMode="numeric"
                min={0}
                max={60}
                value={padAfterMin}
                onChange={(e) => setPadAfterMin(e.target.value)}
              />
            </Field>
          </div>
          {reminderSettingsMessage && (
            <p className="text-sm text-emerald-300">{reminderSettingsMessage}</p>
          )}
          <Button type="submit" variant="secondary" loading={savingReminderSettings}>
            Enregistrer les réglages
          </Button>
        </form>
      </section>
      )}

      {/* Recommandations */}
      {tab === 'catalogues' && <RecoSettingsCard />}

      {/* Notes TMDB */}
      {tab === 'catalogues' && (
      <section className="rounded-2xl border border-gray-800 bg-surface-raised p-6">
        <h2 className="text-base font-medium text-gray-100">Notes des films (TMDB)</h2>
        <p className="mt-1 text-xs text-gray-500">
          Par défaut, la note affichée vient du fournisseur (souvent figée ou approximative).
          Renseignez une clé API <strong>TMDB</strong> (gratuite) pour afficher la note communautaire
          à jour sur les fiches films. Laissez vide pour désactiver.
        </p>
        <p className="mt-1 text-xs text-gray-500">
          Obtenir une clé :{' '}
          <a
            href="https://www.themoviedb.org/settings/api"
            target="_blank"
            rel="noreferrer"
            className="text-accent-hover underline"
          >
            themoviedb.org → Paramètres → API
          </a>{' '}
          (clé « API Key (v3 auth) »).
        </p>
        <p className="mt-2 text-[11px] italic text-gray-600">
          This product uses the TMDB API but is not endorsed or certified by TMDB.
        </p>

        {tmdbStatus && !tmdbStatus.encryptionAvailable && (
          <div className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
            Le chiffrement OS n’est pas disponible sur cette machine — la clé ne pourra pas être
            stockée de façon sécurisée.
          </div>
        )}

        <form className="mt-4 space-y-3" onSubmit={handleSaveTmdb}>
          <Field
            label="Clé API TMDB (v3)"
            hint={
              tmdbStatus?.hasKey
                ? 'Une clé est déjà enregistrée (chiffrée). Saisissez-en une nouvelle pour la remplacer.'
                : undefined
            }
          >
            <TextInput
              type="password"
              autoComplete="off"
              placeholder={tmdbStatus?.hasKey ? '•••••••• (clé enregistrée)' : 'ex. 0123456789abcdef…'}
              value={tmdbKey}
              onChange={(e) => setTmdbKey(e.target.value)}
            />
          </Field>
          {tmdbMessage && <p className="text-sm text-emerald-300">{tmdbMessage}</p>}
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" variant="secondary" loading={savingTmdb} disabled={!tmdbKey.trim()}>
              Enregistrer la clé
            </Button>
            {tmdbStatus?.hasKey && (
              <Button type="button" variant="ghost" onClick={handleClearTmdb}>
                Effacer
              </Button>
            )}
          </div>
        </form>
      </section>
      )}

      {/* Télécommande (téléphone, TV Samsung & testeur de touches) */}
      {tab === 'telecommande' && (
        <>
          <PhoneRemoteCard settings={settings} onSettingsUpdated={setSettings} />
          <section className="rounded-2xl border border-gray-800 bg-surface-raised p-6">
            <h2 className="text-base font-medium text-gray-100">Télécommande physique / PC</h2>
            <p className="mt-1 text-sm text-gray-400">
              Vérifiez ce que chaque touche de votre télécommande envoie et si l’application la
              reconnaît (flèches, OK, Retour).
            </p>
            <Button className="mt-4" onClick={() => setTesterOpen(true)}>
              Tester la télécommande
            </Button>
            {testerOpen && <RemoteTester onClose={() => setTesterOpen(false)} />}
          </section>
        </>
      )}

      {/* Application : affichage & démarrage, puis mises à jour & nouveautés */}
      {tab === 'application' && (
        <section className="rounded-2xl border border-gray-800 bg-surface-raised p-6">
          <h2 className="text-base font-medium text-gray-100">Affichage &amp; Démarrage</h2>
          <label className="mt-4 flex cursor-pointer items-start gap-3">
            <FocusCheckbox
              className="mt-0.5 h-4 w-4 accent-accent"
              checked={settings?.tvMode ?? false}
              onChange={(e) => void handleToggleTvMode(e.target.checked)}
            />
            <span className="text-sm text-gray-300">
              <span className="font-medium text-gray-100">Mode TV</span> — plein écran, textes
              plus grands, vidéo plein écran pilotée à la télécommande. Le raccourci du mini PC
              peut aussi le forcer avec l’option <code>--tv</code>.
            </span>
          </label>
          {loginItem !== null && (
            <>
              <label className="mt-3 flex cursor-pointer items-start gap-3">
                <FocusCheckbox
                  className="mt-0.5 h-4 w-4 accent-accent"
                  checked={loginItem}
                  onChange={(e) => void handleToggleLoginItem(e.target.checked)}
                />
                <span className="text-sm text-gray-300">
                  Lancer TV2026 automatiquement au démarrage de Windows.
                </span>
              </label>
              {loginItem && (
                <label className="mt-2 ml-7 flex cursor-pointer items-start gap-3">
                  <FocusCheckbox
                    className="mt-0.5 h-4 w-4 accent-accent"
                    checked={settings?.startInBackground ?? false}
                    onChange={(e) =>
                      void api()
                        .settings.set({ startInBackground: e.target.checked })
                        .then((r) => {
                          if (r.ok) setSettings(r.data)
                        })
                    }
                  />
                  <span className="text-xs text-gray-400">
                    Démarrer discrètement en arrière-plan (zone de notification,{' '}
                    <code>--background</code>) au lieu d’ouvrir en plein écran TV (<code>--tv</code>
                    ).
                  </span>
                </label>
              )}
            </>
          )}
        </section>
      )}

      {tab === 'application' && (
      <section className="rounded-2xl border border-gray-800 bg-surface-raised p-6">
        <div className="flex items-center gap-3">
          <h2 className="text-base font-medium text-gray-100">Mises à jour &amp; Nouveautés</h2>
          {appVersion && <Badge tone="neutral">Version {appVersion}</Badge>}
          <Button
            className="ml-auto"
            variant="secondary"
            size="sm"
            icon={!checkingUpdate ? <IconRefresh size={14} /> : undefined}
            loading={checkingUpdate}
            onClick={handleCheckUpdates}
          >
            Vérifier les mises à jour
          </Button>
        </div>
        <p className="mt-1 text-xs text-gray-500">
          Historique des modifications de l’application.
        </p>
        {updateMessage && (
          <p
            className={
              'mt-2 text-sm ' +
              (updateMessage.tone === 'error'
                ? 'text-red-300'
                : updateMessage.tone === 'ok'
                  ? 'text-emerald-300'
                  : 'text-gray-400')
            }
          >
            {updateMessage.text}
          </p>
        )}

        {/* App-update flow: the user drives everything (download, then a visible installer). */}
        {updateStatus?.phase === 'available' && (
          <div className="mt-3 flex flex-wrap items-center gap-3 rounded-lg border border-accent/30 bg-accent/10 px-3 py-2.5">
            <p className="text-sm text-gray-200">
              Mise à jour <strong>{updateStatus.latestVersion}</strong> disponible.
            </p>
            <Button
              className="ml-auto"
              variant="primary"
              size="sm"
              icon={<IconDownload size={14} />}
              loading={startingDownload}
              onClick={handleDownloadUpdate}
            >
              Télécharger la mise à jour
            </Button>
          </div>
        )}
        {updateStatus?.phase === 'downloading' && (
          <div className="mt-3 space-y-2 rounded-lg border border-white/10 bg-surface-sunken px-3 py-2.5">
            <div className="flex items-center justify-between text-xs text-gray-400">
              <span>
                Téléchargement de la mise à jour {updateStatus.latestVersion ?? ''}…{' '}
                {formatPercent((updateStatus.percent ?? 0) / 100)}
              </span>
              {updateStatus.bytesPerSecond != null && (
                <span>{formatSpeed(updateStatus.bytesPerSecond)}</span>
              )}
            </div>
            <ProgressBar value={(updateStatus.percent ?? 0) / 100} />
          </div>
        )}
        {updateStatus?.phase === 'downloaded' && (
          <div className="mt-3 flex flex-wrap items-center gap-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2.5">
            <p className="text-sm text-emerald-200">
              Mise à jour {updateStatus.latestVersion ?? ''} prête. L’application va se fermer et
              l’installateur s’affichera à l’écran.
            </p>
            <Button className="ml-auto" variant="primary" size="sm" onClick={handleInstallUpdate}>
              Installer maintenant
            </Button>
          </div>
        )}
        {updateStatus?.phase === 'error' && (
          <p className="mt-2 text-sm text-red-300">
            Échec du téléchargement de la mise à jour : {updateStatus.message ?? 'erreur inconnue'}.
          </p>
        )}

        <ol className="mt-4 space-y-4">
          {(showAllVersions ? CHANGELOG : CHANGELOG.slice(0, RECENT_VERSIONS)).map((entry) => {
            const isCurrent = entry.version === appVersion
            return (
              <li
                key={entry.version}
                className="rounded-lg border border-white/10 bg-surface-sunken p-4"
              >
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold text-gray-100">v{entry.version}</span>
                  {isCurrent && <Badge tone="success">Actuelle</Badge>}
                  <span className="ml-auto text-xs text-gray-500">{entry.date}</span>
                </div>
                <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-gray-300">
                  {entry.changes.map((change, i) => (
                    <li key={i}>{change}</li>
                  ))}
                </ul>
              </li>
            )
          })}
        </ol>
        {CHANGELOG.length > RECENT_VERSIONS && (
          <Button
            className="mt-3"
            variant="ghost"
            size="sm"
            onClick={() => setShowAllVersions((v) => !v)}
          >
            {showAllVersions
              ? 'Masquer les versions précédentes'
              : `Afficher les versions précédentes (${CHANGELOG.length - RECENT_VERSIONS})`}
          </Button>
        )}
      </section>
      )}

      {/* Mentions légales & Confidentialité */}
      {tab === 'application' && (
      <section className="rounded-2xl border border-gray-800 bg-surface-raised p-6">
        <h2 className="text-base font-medium text-gray-100">
          Mentions légales &amp; Confidentialité
        </h2>
        <p className="mt-1.5 text-xs leading-relaxed text-gray-400">
          <strong>TV2026</strong> est un lecteur multimédia générique (Xtream Codes &amp; M3U) :
          l’application ne fournit, n’héberge ni ne recommande aucun flux, chaîne ou contenu. Chaque
          utilisateur est responsable des sources qu’il configure.
        </p>
        <p className="mt-2 text-xs leading-relaxed text-gray-500">
          Aucune télémétrie ni donnée personnelle n’est collectée ou envoyée à un serveur tiers :
          vos identifiants restent chiffrés localement sur votre appareil, et les échanges réseau se
          limitent à votre fournisseur, à TMDB (si vous renseignez une clé) et à votre réseau local
          (télécommande téléphone / TV Samsung).
        </p>
      </section>
      )}

      {/* Journal de l'application */}
      {tab === 'journal' && (
      <section className="rounded-2xl border border-gray-800 bg-surface-raised p-6">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-base font-medium text-gray-100">Journal de l’application</h2>
          <div className="ml-auto flex items-center gap-2">
            {(['all', 'info', 'warn', 'error'] as const).map((lvl) => (
              <FocusButton
                key={lvl}
                type="button"
                onClick={() => setLogLevel(lvl)}
                className={
                  'rounded-md px-2 py-1 text-xs transition-colors ' +
                  (logLevel === lvl
                    ? 'bg-accent/20 font-medium text-accent-hover'
                    : 'bg-white/[0.06] text-gray-400 hover:bg-white/[0.12]')
                }
              >
                {lvl === 'all' ? 'Tout' : lvl === 'info' ? 'Infos' : lvl === 'warn' ? 'Avert.' : 'Erreurs'}
              </FocusButton>
            ))}
          </div>
        </div>
        <p className="mt-1 text-xs text-gray-500">
          Trace les actions importantes (lecture, téléchargements, enregistrements, mises à jour) et
          les erreurs — utile pour comprendre un arrêt de lecture inattendu. Identifiants et URLs de
          flux sont masqués.
        </p>

        <div className="mt-3 max-h-72 overflow-y-auto rounded-lg border border-white/10 bg-surface-sunken p-2 font-mono text-xs">
          {logsLoading ? (
            <div className="flex items-center gap-2 p-2 text-gray-500">
              <Spinner size={14} /> Chargement du journal…
            </div>
          ) : logs.length === 0 ? (
            <p className="p-2 text-gray-600">Journal vide pour le moment.</p>
          ) : (
            [...logs].reverse().map((e) => (
              <div key={e.id} className="flex gap-2 px-1 py-0.5 leading-relaxed">
                <span className="shrink-0 text-gray-600">{formatLogTime(e.tsMs)}</span>
                <span
                  className={
                    'shrink-0 ' +
                    (e.level === 'error'
                      ? 'text-red-400'
                      : e.level === 'warn'
                        ? 'text-amber-400'
                        : 'text-gray-500')
                  }
                >
                  [{e.scope}]
                </span>
                <span className="min-w-0 break-words text-gray-300">{e.message}</span>
              </div>
            ))
          )}
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-3">
          <Button
            variant="secondary"
            size="sm"
            icon={<IconRefresh size={14} />}
            onClick={() => void loadLogs()}
          >
            Actualiser
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void handleCopyLogs()}
            disabled={logsLoading || logs.length === 0}
          >
            Copier
          </Button>
          <Button variant="ghost" size="sm" onClick={() => void api().logs.openFolder()}>
            Ouvrir le dossier des journaux
          </Button>
          <Button variant="ghost" size="sm" onClick={handleClearLogs}>
            Vider
          </Button>
          {logsMessage && <span className="text-xs text-gray-500">{logsMessage}</span>}
        </div>
      </section>
      )}
      </div>
    </div>
  )
}

/** "dd/MM HH:mm:ss" for a journal line. */
function formatLogTime(tsMs: number): string {
  try {
    return new Intl.DateTimeFormat('fr-FR', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    }).format(new Date(tsMs))
  } catch {
    return ''
  }
}
