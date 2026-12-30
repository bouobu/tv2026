import { useCallback, useEffect, useState, type FormEvent, type ReactElement } from 'react'
import {
  REMOTE_SERVER_DEFAULT_PORT,
  REMOTE_SERVER_MAX_PORT,
  REMOTE_SERVER_MIN_PORT,
  type AppSettings,
  type RemoteServerStatus
} from '@shared/index'
import { api, describeError, unwrap } from '../../lib/ipc'
import { remoteActivityDeviceLabel } from '../../lib/remoteStatus'
import { Badge, Button, Field, FocusCheckbox, IconRefresh, TextInput } from '../../components/ui'

/**
 * Réglages → Application : « Télécommande sur téléphone » card.
 * Opt-in LAN server toggle, port configuration, offline QR code SVG, connected
 * clients indicator and one-click token rotation.
 */
export function PhoneRemoteCard({
  settings,
  onSettingsUpdated
}: {
  settings: AppSettings | null
  onSettingsUpdated: (next: AppSettings) => void
}): ReactElement {
  const [status, setStatus] = useState<RemoteServerStatus | null>(null)
  const [optimisticEnabled, setOptimisticEnabled] = useState<boolean | null>(null)
  const [portText, setPortText] = useState(String(REMOTE_SERVER_DEFAULT_PORT))
  const [savingPort, setSavingPort] = useState(false)
  const [regenerating, setRegenerating] = useState(false)
  const [feedback, setFeedback] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null)

  useEffect(() => {
    if (settings) setPortText(String(settings.remoteServerPort))
  }, [settings])

  useEffect(() => {
    void api()
      .remoteServer.status()
      .then((r) => {
        if (r.ok) setStatus(r.data)
      })
    return api().remoteServer.onStatus((next) => setStatus(next))
  }, [])

  const handleToggle = useCallback(
    async (enabled: boolean) => {
      setFeedback(null)
      setOptimisticEnabled(enabled)
      try {
        const next = unwrap(await api().settings.set({ remoteServerEnabled: enabled }))
        onSettingsUpdated(next)
      } catch (err) {
        setFeedback({ tone: 'error', text: describeError(err) })
      } finally {
        setOptimisticEnabled(null)
      }
    },
    [onSettingsUpdated]
  )

  const handleToggleOption = useCallback(
    async (key: 'minimizeToTray' | 'remoteServerKeepAwake', value: boolean) => {
      setFeedback(null)
      try {
        const next = unwrap(await api().settings.set({ [key]: value }))
        onSettingsUpdated(next)
      } catch (err) {
        setFeedback({ tone: 'error', text: describeError(err) })
      }
    },
    [onSettingsUpdated]
  )

  const handleSavePort = useCallback(
    async (e: FormEvent) => {
      e.preventDefault()
      setFeedback(null)
      const parsed = Math.trunc(Number(portText))
      if (
        !Number.isFinite(parsed) ||
        parsed < REMOTE_SERVER_MIN_PORT ||
        parsed > REMOTE_SERVER_MAX_PORT
      ) {
        setFeedback({
          tone: 'error',
          text: `Choisissez un port entre ${REMOTE_SERVER_MIN_PORT} et ${REMOTE_SERVER_MAX_PORT}.`
        })
        return
      }
      setSavingPort(true)
      try {
        const next = unwrap(await api().settings.set({ remoteServerPort: parsed }))
        onSettingsUpdated(next)
        setPortText(String(next.remoteServerPort))
        setFeedback({ tone: 'ok', text: `Port ${next.remoteServerPort} enregistré.` })
      } catch (err) {
        setFeedback({ tone: 'error', text: describeError(err) })
      } finally {
        setSavingPort(false)
      }
    },
    [portText, onSettingsUpdated]
  )

  const handleRegenerate = useCallback(async () => {
    setRegenerating(true)
    setFeedback(null)
    try {
      const next = unwrap(await api().remoteServer.regenerateToken())
      setStatus(next)
      setFeedback({
        tone: 'ok',
        text: 'Nouveau QR code généré. Les téléphones précédents ont été déconnectés.'
      })
    } catch (err) {
      setFeedback({ tone: 'error', text: describeError(err) })
    } finally {
      setRegenerating(false)
    }
  }, [])

  const handleCopyPairUrl = useCallback(async () => {
    if (!status?.pairUrl) return
    try {
      await navigator.clipboard.writeText(status.pairUrl)
      setFeedback({ tone: 'ok', text: 'Lien d’appairage copié dans le presse-papiers.' })
    } catch {
      setFeedback({ tone: 'error', text: 'Impossible de copier le lien.' })
    }
  }, [status?.pairUrl])

  const enabled = optimisticEnabled ?? settings?.remoteServerEnabled ?? status?.enabled ?? false
  const qrDataUri = status?.qrSvg
    ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(status.qrSvg)}`
    : null

  return (
    <section className="rounded-2xl border border-gray-800 bg-surface-raised p-6">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-base font-medium text-gray-100">Télécommande sur téléphone</h2>
        {status?.running ? (
          <>
            <Badge tone="success">
              Serveur actif · {status.connectedClients}{' '}
              {status.connectedClients > 1 ? 'téléphones connectés' : 'téléphone connecté'}
            </Badge>
            {status.tizenOnline && <Badge tone="success">📺 TV Samsung en ligne</Badge>}
          </>
        ) : enabled && status?.error ? (
          <Badge tone="danger">Erreur</Badge>
        ) : (
          <Badge tone="neutral">Désactivé</Badge>
        )}
      </div>

      <p className="mt-1 text-xs text-gray-500">
        Pilotez Zapp et parcourez tout votre catalogue depuis un téléphone connecté au même Wi-Fi,
        sans installer d’application. L’accès est protégé par appairage QR code obligatoire.
      </p>

      <label className="mt-4 flex cursor-pointer items-start gap-3">
        <FocusCheckbox
          className="mt-0.5 h-4 w-4 accent-accent"
          checked={enabled}
          onChange={(e) => void handleToggle(e.target.checked)}
        />
        <span className="text-sm text-gray-200">
          Activer le serveur télécommande sur le réseau local
        </span>
      </label>

      <label className="mt-3 flex cursor-pointer items-start gap-3">
        <FocusCheckbox
          className="mt-0.5 h-4 w-4 accent-accent"
          checked={settings?.minimizeToTray ?? false}
          onChange={(e) => void handleToggleOption('minimizeToTray', e.target.checked)}
        />
        <span className="text-sm text-gray-300">
          <span className="font-medium text-gray-200">
            Réduire dans la zone de notification à la fermeture
          </span>{' '}
          — garde la télécommande et les téléchargements actifs même quand la fenêtre est fermée.
        </span>
      </label>

      <label className="mt-3 flex cursor-pointer items-start gap-3">
        <FocusCheckbox
          className="mt-0.5 h-4 w-4 accent-accent"
          checked={settings?.remoteServerKeepAwake ?? false}
          onChange={(e) => void handleToggleOption('remoteServerKeepAwake', e.target.checked)}
        />
        <span className="text-sm text-gray-300">
          <span className="font-medium text-gray-200">
            Empêcher la mise en veille du PC tant que la télécommande est active
          </span>{' '}
          — l’écran peut s’éteindre, mais le PC reste joignable 24 h/24 depuis l’iPhone.
        </span>
      </label>

      {status?.error && (
        <div className="mt-3 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-200">
          {status.error}
        </div>
      )}

      {status?.running && status.activities.length > 0 && (
        <div className="mt-3 rounded-lg border border-emerald-500/25 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-100">
          <p className="font-medium text-emerald-200">
            {status.activities.length > 1
              ? 'Lectures distantes en cours'
              : 'Lecture distante en cours'}
          </p>
          <ul className="mt-1 space-y-1">
            {status.activities.map((act) => (
              <li key={act.id} className="flex flex-wrap items-center gap-1.5 text-gray-200">
                <span>
                  {act.device === 'samsung' ? '📺' : '📱'} {remoteActivityDeviceLabel(act)}
                </span>
                <span className="text-gray-500">·</span>
                <span className="font-medium text-white">{act.title}</span>
                <span className="text-gray-400">
                  ({act.state === 'paused' ? 'En pause · ' : ''}
                  {act.live ? 'En direct' : act.local ? 'Local' : 'Streaming'})
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="mt-4 grid gap-5 sm:grid-cols-[1fr_auto] sm:items-start">
        <div className="space-y-4">
          <form className="flex flex-wrap items-end gap-2" onSubmit={handleSavePort}>
            <div className="w-32">
              <Field label="Port réseau" hint="Défaut : 8765">
                <TextInput
                  type="number"
                  inputMode="numeric"
                  min={REMOTE_SERVER_MIN_PORT}
                  max={REMOTE_SERVER_MAX_PORT}
                  value={portText}
                  onChange={(e) => setPortText(e.target.value)}
                />
              </Field>
            </div>
            <Button type="submit" variant="secondary" size="sm" loading={savingPort}>
              Appliquer le port
            </Button>
          </form>

          {status?.running && status.baseUrl && (
            <div className="space-y-2">
              <p className="text-xs font-medium text-gray-400">Adresse locale</p>
              <code className="block truncate rounded-lg border border-white/10 bg-surface-sunken px-3 py-2 text-sm text-gray-200">
                {status.baseUrl}
              </code>
              {status.altUrls.length > 0 && (
                <p className="text-xs text-gray-500">
                  Autres adresses :{' '}
                  {status.altUrls.map((u, idx) => (
                    <span key={u}>
                      {idx > 0 ? ', ' : ''}
                      <code className="text-gray-400">{u}</code>
                    </span>
                  ))}
                </p>
              )}
              <div className="flex flex-wrap gap-2 pt-1">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  icon={<IconRefresh size={14} />}
                  loading={regenerating}
                  onClick={() => void handleRegenerate()}
                >
                  Régénérer le QR code
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => void handleCopyPairUrl()}
                >
                  Copier le lien d’appairage
                </Button>
              </div>
              <p className="text-[11px] text-gray-500">
                Régénérer le QR code déconnecte immédiatement les téléphones déjà appairés. Sous
                Windows, si le pare-feu le demande, autorisez l’app (il l’affiche sous le nom
                TV2026) sur le <strong>réseau privé</strong>.
              </p>
              <div className="rounded-lg border border-accent/25 bg-accent/10 px-3 py-2 text-[11.5px] leading-relaxed text-gray-200">
                <p className="font-medium text-accent-hover">
                  Créer une app permanente sur l’écran d’accueil iPhone :
                </p>
                <p className="mt-1 text-gray-300">
                  1. Réservez l’IP <code className="text-white">{status.baseUrl}</code> en{' '}
                  <strong>IP fixe (DHCP statique)</strong> sur votre box pour qu’elle ne change pas.
                  <br />
                  2. Scannez le QR dans Safari, puis touchez{' '}
                  <strong>Partager → Sur l’écran d’accueil</strong>.
                  <br />
                  3. L’app reste connectée 1 an (renouvelée automatiquement) ; en cas de rotation du
                  QR, saisissez simplement le code PIN ci-contre.
                </p>
              </div>
            </div>
          )}

          {feedback && (
            <p
              className={
                'text-sm ' + (feedback.tone === 'error' ? 'text-red-300' : 'text-emerald-300')
              }
            >
              {feedback.text}
            </p>
          )}
        </div>

        {status?.running && qrDataUri && (
          <div className="flex flex-col items-center gap-2">
            <div className="rounded-2xl bg-white p-3 shadow-lg">
              <img
                src={qrDataUri}
                alt="QR code d’appairage Zapp"
                className="h-44 w-44"
                style={{ imageRendering: 'pixelated' }}
              />
            </div>
            {status.pairingPin && (
              <div className="rounded-lg border border-white/10 bg-surface-sunken px-3 py-1.5 text-center">
                <div className="text-[10px] uppercase tracking-wider text-gray-400">
                  Code PIN (iPhone PWA &amp; TV Samsung)
                </div>
                <div className="font-mono text-lg font-bold tracking-[0.22em] text-accent-hover">
                  {status.pairingPin.slice(0, 3)} {status.pairingPin.slice(3)}
                </div>
              </div>
            )}
            <span className="max-w-44 text-center text-[11px] text-gray-400">
              Scannez avec votre téléphone (même Wi-Fi)
            </span>
          </div>
        )}
      </div>
    </section>
  )
}
