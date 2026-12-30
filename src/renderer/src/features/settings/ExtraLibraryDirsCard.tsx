import { useCallback, useMemo, useState, type FormEvent, type ReactElement } from 'react'
import type { AppSettings } from '@shared/index'
import { api, describeError, unwrap } from '../../lib/ipc'
import { Button, IconFolder, IconRefresh, IconX, TextInput } from '../../components/ui'

/**
 * Réglages → Téléchargements : read-only additional folders (local drives or
 * LAN SMB shares such as `\\192.168.1.6\video`) scanned into the Bibliothèque.
 */
export function ExtraLibraryDirsCard({
  settings,
  onSettingsUpdated
}: {
  settings: AppSettings | null
  onSettingsUpdated: (next: AppSettings) => void
}): ReactElement {
  const [networkPath, setNetworkPath] = useState('')
  const [picking, setPicking] = useState(false)
  const [saving, setSaving] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [feedback, setFeedback] = useState<{ tone: 'ok' | 'info' | 'error'; text: string } | null>(
    null
  )

  const dirs = useMemo(() => settings?.extraLibraryDirs ?? [], [settings?.extraLibraryDirs])

  const saveList = useCallback(
    async (nextDirs: string[], successMsg: string) => {
      setSaving(true)
      setFeedback(null)
      try {
        const updated = unwrap(await api().settings.set({ extraLibraryDirs: nextDirs }))
        onSettingsUpdated(updated)
        setFeedback({ tone: 'ok', text: successMsg })
        return true
      } catch (err) {
        setFeedback({ tone: 'error', text: describeError(err) })
        return false
      } finally {
        setSaving(false)
      }
    },
    [onSettingsUpdated]
  )

  const handlePick = useCallback(async () => {
    setPicking(true)
    setFeedback(null)
    try {
      const picked = unwrap(await api().settings.pickDownloadDir())
      if (!picked.path) return
      await saveList(
        [...dirs, picked.path],
        'Dossier ajouté. Cliquez sur « Scanner maintenant » pour indexer ses vidéos.'
      )
    } catch (err) {
      setFeedback({ tone: 'error', text: describeError(err) })
    } finally {
      setPicking(false)
    }
  }, [dirs, saveList])

  const handleAddNetwork = useCallback(
    async (e: FormEvent) => {
      e.preventDefault()
      const cleaned = networkPath.trim()
      if (!cleaned) return
      const ok = await saveList(
        [...dirs, cleaned],
        'Dossier réseau ajouté. Cliquez sur « Scanner maintenant » pour indexer ses vidéos.'
      )
      if (ok) setNetworkPath('')
    },
    [dirs, networkPath, saveList]
  )

  const handleRemove = useCallback(
    async (target: string) => {
      const next = dirs.filter((d) => d !== target)
      await saveList(next, 'Dossier retiré de la bibliothèque (vos fichiers restent intacts).')
    },
    [dirs, saveList]
  )

  const handleScanNow = useCallback(async () => {
    setScanning(true)
    setFeedback(null)
    try {
      const res = unwrap(await api().library.refresh())
      const parts = [
        `${res.added} ajouté${res.added > 1 ? 's' : ''}`,
        `${res.removed} retiré${res.removed > 1 ? 's' : ''}`
      ]
      if (res.missingExtraDirs && res.missingExtraDirs.length > 0) {
        setFeedback({
          tone: 'info',
          text: `Scan terminé (${parts.join(', ')}), mais dossier(s) inaccessible(s) : ${res.missingExtraDirs.join(', ')}.`
        })
      } else {
        setFeedback({ tone: 'ok', text: `Bibliothèque actualisée : ${parts.join(', ')}.` })
      }
    } catch (err) {
      setFeedback({ tone: 'error', text: describeError(err) })
    } finally {
      setScanning(false)
    }
  }, [])

  return (
    <section className="rounded-2xl border border-gray-800 bg-surface-raised p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-medium text-gray-100">
          Dossiers supplémentaires de la bibliothèque (lecture seule)
        </h2>
        {dirs.length > 0 && (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            icon={<IconRefresh size={14} />}
            loading={scanning}
            onClick={() => void handleScanNow()}
          >
            Scanner maintenant
          </Button>
        )}
      </div>
      <p className="mt-1 text-xs text-gray-500">
        Ajoutez des dossiers locaux ou des partages réseau de votre serveur (ex.{' '}
        <code className="text-gray-400">\\192.168.1.6\video</code>) pour lire vos films sur le PC,
        l’iPhone et la TV Samsung sans connexion IPTV. Ces dossiers sont strictement en{' '}
        <strong>lecture seule</strong> : Zapp n’y écrit ni n’y supprime aucun fichier.
      </p>

      {dirs.length > 0 && (
        <ul className="mt-4 space-y-2">
          {dirs.map((dir) => (
            <li
              key={dir}
              className="flex items-center gap-2 rounded-lg border border-white/10 bg-surface-sunken px-3 py-2"
            >
              <code className="min-w-0 flex-1 truncate text-sm text-gray-200" title={dir}>
                {dir}
              </code>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                icon={<IconX size={14} />}
                disabled={saving}
                onClick={() => void handleRemove(dir)}
              >
                Retirer
              </Button>
            </li>
          ))}
        </ul>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="secondary"
          icon={<IconFolder size={16} />}
          loading={picking}
          disabled={saving}
          onClick={() => void handlePick()}
        >
          Choisir un dossier…
        </Button>
      </div>

      <form
        className="mt-3 flex flex-wrap items-center gap-2"
        onSubmit={(e) => void handleAddNetwork(e)}
      >
        <div className="min-w-[16rem] flex-1">
          <TextInput
            type="text"
            placeholder="Chemin réseau local, ex. \\192.168.1.6\video"
            value={networkPath}
            onChange={(e) => setNetworkPath(e.target.value)}
            disabled={saving}
          />
        </div>
        <Button type="submit" variant="secondary" loading={saving} disabled={!networkPath.trim()}>
          Ajouter le partage
        </Button>
      </form>

      {feedback && (
        <p
          className={
            'mt-3 text-sm ' +
            (feedback.tone === 'error'
              ? 'text-red-300'
              : feedback.tone === 'info'
                ? 'text-amber-300'
                : 'text-emerald-300')
          }
        >
          {feedback.text}
        </p>
      )}
    </section>
  )
}
