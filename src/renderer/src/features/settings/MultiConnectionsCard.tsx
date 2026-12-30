import { useCallback, useState, type FormEvent, type ReactElement } from 'react'
import type {
  ConnectionTestResult,
  IptvConnectionProfile,
  M3uInputKind,
  SourceType
} from '@shared/index'
import { api, describeError, unwrap } from '../../lib/ipc'
import { catalogueLine } from '../../lib/catalogueLoad'
import { useConnections } from '../../lib/connections'
import { REMOVED_EVERYWHERE, mustConfirmRemoval, useInHousehold } from '../../lib/household'
import {
  Badge,
  Button,
  Field,
  FocusButton,
  FocusCheckbox,
  IconFolder,
  IconRefresh,
  TextInput
} from '../../components/ui'

interface EditState {
  /** Undefined when creating a brand-new Child connection. */
  id?: string
  name: string
  sourceType: SourceType
  baseUrl: string
  username: string
  password: string
  m3uInputKind: M3uInputKind
  m3uUrl: string
  m3uFilePath: string
  m3uEpgUrl: string
  includeInMix: boolean
  maxOverride: string
}

const EMPTY_CHILD: EditState = {
  name: '',
  sourceType: 'xtream',
  baseUrl: '',
  username: '',
  password: '',
  m3uInputKind: 'url',
  m3uUrl: '',
  m3uFilePath: '',
  m3uEpgUrl: '',
  includeInMix: false,
  maxOverride: ''
}

export function MultiConnectionsCard({
  onChanged
}: {
  onChanged?: (catalogChanged: boolean) => void
}): ReactElement {
  const { connections, hasMultiple, defaultScope, setDefaultScope, reload } = useConnections()
  const [editing, setEditing] = useState<EditState | null>(null)
  const [saving, setSaving] = useState(false)
  const [pickingFile, setPickingFile] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const inHousehold = useInHousehold()
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [testResults, setTestResults] = useState<Record<string, ConnectionTestResult | string>>({})

  const openAdd = useCallback(() => {
    setFormError(null)
    setStatusMessage(null)
    setEditing({
      ...EMPTY_CHILD,
      name: `Secondaire ${connections.length}`
    })
  }, [connections.length])

  const openEdit = useCallback((p: IptvConnectionProfile) => {
    setFormError(null)
    setStatusMessage(null)
    setEditing({
      id: p.id,
      name: p.name,
      sourceType: p.sourceType,
      baseUrl: p.baseUrl ?? '',
      username: p.username ?? '',
      password: '',
      m3uInputKind: p.m3u.inputKind ?? 'url',
      m3uUrl: '',
      m3uFilePath: p.m3u.inputKind === 'file' ? (p.m3u.displayLocation ?? '') : '',
      m3uEpgUrl: '',
      includeInMix: p.includeInMix,
      maxOverride: p.maxConnectionsOverride != null ? String(p.maxConnectionsOverride) : ''
    })
  }, [])

  const handlePickM3u = useCallback(async () => {
    setPickingFile(true)
    try {
      const { path } = unwrap(await api().connection.pickM3uFile())
      if (path) setEditing((prev) => (prev ? { ...prev, m3uFilePath: path } : prev))
    } catch (e) {
      setFormError(describeError(e))
    } finally {
      setPickingFile(false)
    }
  }, [])

  const handleSaveForm = useCallback(
    async (e: FormEvent) => {
      e.preventDefault()
      if (!editing) return
      setSaving(true)
      setFormError(null)
      setStatusMessage(null)
      try {
        const trimmedName = editing.name.trim()
        if (!trimmedName) {
          setFormError('Donnez un nom à cette connexion.')
          return
        }
        const parsedOverride =
          editing.maxOverride.trim() === '' ? null : Math.trunc(Number(editing.maxOverride))
        if (
          parsedOverride !== null &&
          (!Number.isFinite(parsedOverride) || parsedOverride < 1 || parsedOverride > 16)
        ) {
          setFormError('Le nombre de flux simultanés doit être compris entre 1 et 16 (ou vide pour auto).')
          return
        }

        const isNew = !editing.id
        let xtream: { baseUrl: string; username: string; password?: string } | undefined
        let m3u: { inputKind: M3uInputKind; location: string; epgUrl?: string | null } | undefined

        if (editing.sourceType === 'xtream') {
          const url = editing.baseUrl.trim().replace(/\/+$/, '')
          const user = editing.username.trim()
          if (isNew || url || user || editing.password) {
            if (!url || !user) {
              setFormError('Renseignez l’URL de base et l’identifiant Xtream.')
              return
            }
            if (isNew && !editing.password) {
              setFormError('Renseignez le mot de passe Xtream.')
              return
            }
            xtream = {
              baseUrl: url,
              username: user,
              ...(editing.password ? { password: editing.password } : {})
            }
          }
        } else {
          const loc =
            editing.m3uInputKind === 'url' ? editing.m3uUrl.trim() : editing.m3uFilePath.trim()
          if (isNew && !loc) {
            setFormError(
              editing.m3uInputKind === 'url'
                ? 'Saisissez l’URL de la playlist M3U.'
                : 'Sélectionnez un fichier .m3u ou .m3u8.'
            )
            return
          }
          if (loc) {
            m3u = {
              inputKind: editing.m3uInputKind,
              location: loc,
              epgUrl: editing.m3uEpgUrl.trim() || null
            }
          }
        }

        const saved = unwrap(
          await api().connection.save({
            id: editing.id,
            name: trimmedName,
            sourceType: editing.sourceType,
            includeInMix: editing.includeInMix,
            maxConnectionsOverride: parsedOverride,
            xtream,
            m3u
          })
        )
        await reload()
        setEditing(null)
        setStatusMessage(
          isNew
            ? `Connexion « ${saved.name} » ajoutée. Cliquez sur « Tester » puis « Actualiser » pour charger son catalogue.`
            : `Connexion « ${saved.name} » mise à jour.`
        )
        onChanged?.(false)
      } catch (err) {
        setFormError(describeError(err))
      } finally {
        setSaving(false)
      }
    },
    [editing, reload, onChanged]
  )

  const handleTest = useCallback(
    async (profile: IptvConnectionProfile) => {
      setBusyId(`test:${profile.id}`)
      setStatusMessage(null)
      try {
        const res = unwrap(await api().connection.testById(profile.id))
        setTestResults((prev) => ({ ...prev, [profile.id]: res }))
        await reload()
      } catch (e) {
        setTestResults((prev) => ({ ...prev, [profile.id]: describeError(e) }))
      } finally {
        setBusyId(null)
      }
    },
    [reload]
  )

  const handleRefresh = useCallback(
    async (profile: IptvConnectionProfile) => {
      setBusyId(`refresh:${profile.id}`)
      setStatusMessage(null)
      const parts: string[] = []
      const errors: string[] = []
      try {
        try {
          const vod = unwrap(await api().catalog.refresh({ force: true, sourceId: profile.id }))
          parts.push(`${vod.streams} films`)
        } catch (e) {
          errors.push(`Films : ${describeError(e)}`)
        }
        try {
          const ser = unwrap(await api().series.refresh({ force: true, sourceId: profile.id }))
          parts.push(`${ser.series} séries`)
        } catch (e) {
          errors.push(`Séries : ${describeError(e)}`)
        }
        try {
          const liv = unwrap(await api().live.refresh({ force: true, sourceId: profile.id }))
          parts.push(`${liv.channels} chaînes`)
        } catch (e) {
          errors.push(`Direct : ${describeError(e)}`)
        }
        if (parts.length > 0) onChanged?.(true)
        if (errors.length === 0) {
          setStatusMessage(`« ${profile.name} » à jour : ${parts.join(', ')}.`)
        } else if (parts.length > 0) {
          setStatusMessage(
            `« ${profile.name} » partiellement à jour (${parts.join(', ')}) — erreur ${errors.join(' ; ')}`
          )
        } else {
          setStatusMessage(`Erreur d’actualisation (${profile.name}) : ${errors.join(' ; ')}`)
        }
      } finally {
        setBusyId(null)
      }
    },
    [onChanged]
  )

  const handleSetMaster = useCallback(
    async (profile: IptvConnectionProfile) => {
      setBusyId(`master:${profile.id}`)
      setStatusMessage(null)
      try {
        unwrap(await api().connection.setMaster(profile.id))
        await reload()
        setStatusMessage(`« ${profile.name} » est maintenant votre connexion Master.`)
        onChanged?.(true)
      } catch (e) {
        setStatusMessage(describeError(e))
      } finally {
        setBusyId(null)
      }
    },
    [reload, onChanged]
  )

  const handleToggleMix = useCallback(
    async (profile: IptvConnectionProfile, includeInMix: boolean) => {
      setBusyId(`mix:${profile.id}`)
      try {
        unwrap(
          await api().connection.save({
            id: profile.id,
            name: profile.name,
            sourceType: profile.sourceType,
            includeInMix
          })
        )
        await reload()
        onChanged?.(true)
      } catch (e) {
        setStatusMessage(describeError(e))
      } finally {
        setBusyId(null)
      }
    },
    [reload, onChanged]
  )

  const handleDelete = useCallback(
    async (profile: IptvConnectionProfile, confirmed = false) => {
      // Shared with the household: said first, done from the warning's own button.
      if (mustConfirmRemoval(inHousehold, !!profile.baseUrl, confirmed)) {
        setConfirmDeleteId(profile.id)
        return
      }
      setConfirmDeleteId(null)
      setBusyId(`del:${profile.id}`)
      setStatusMessage(null)
      try {
        unwrap(await api().connection.remove(profile.id))
        await reload()
        setStatusMessage(`Connexion « ${profile.name} » supprimée (son cache local a été purgé).`)
        onChanged?.(true)
      } catch (e) {
        setStatusMessage(describeError(e))
      } finally {
        setBusyId(null)
      }
    },
    [reload, onChanged, inHousehold]
  )

  return (
    <section className="rounded-xl border border-white/10 bg-surface-raised p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-medium text-gray-100">
            Multi-connexions IPTV (Master &amp; secondaires)
          </h2>
          <p className="mt-1 text-xs text-gray-500">
            Ajoutez une ou plusieurs connexions secondaires sans polluer vos recherches : par défaut
            seule la connexion Master est affichée, avec bascule rapide ou mode Mix. Le nombre de
            flux simultanés est détecté automatiquement à chaque connexion.
          </p>
        </div>
        {!editing && (
          <Button type="button" variant="secondary" size="sm" onClick={openAdd}>
            + Ajouter une connexion
          </Button>
        )}
      </div>

      {/* Default search/browse scope selector (only when 2+ connections exist) */}
      {hasMultiple && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-white/10 bg-surface-sunken px-3.5 py-2.5">
          <div>
            <p className="text-sm font-medium text-gray-200">Catalogue et recherche par défaut</p>
            <p className="text-xs text-gray-500">
              Choisissez si les catalogues démarrent sur Master uniquement ou en mode Mix.
            </p>
          </div>
          <div className="inline-flex rounded-lg border border-white/10 bg-surface p-0.5">
            {(['master', 'mix'] as const).map((mode) => (
              <FocusButton
                key={mode}
                type="button"
                onClick={() => void setDefaultScope(mode)}
                className={
                  'rounded-md px-3 py-1 text-xs font-medium transition-colors ' +
                  (defaultScope === mode
                    ? 'bg-accent text-white'
                    : 'text-gray-300 hover:bg-white/[0.08]')
                }
                aria-pressed={defaultScope === mode}
              >
                {mode === 'master' ? 'Master uniquement' : 'Mode Mix'}
              </FocusButton>
            ))}
          </div>
        </div>
      )}

      {/* Connection cards */}
      <div className="mt-4 space-y-2.5">
        {connections.map((c) => {
          const testOutcome = testResults[c.id]
          const isTesting = busyId === `test:${c.id}`
          const isRefreshing = busyId === `refresh:${c.id}`
          return (
            <div
              key={c.id}
              className={
                'rounded-lg border p-3.5 ' +
                (c.isMaster
                  ? 'border-accent/40 bg-accent/[0.06]'
                  : 'border-white/10 bg-surface-sunken')
              }
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-gray-100">{c.name}</span>
                    {c.isMaster ? (
                      <Badge tone="info">★ Master</Badge>
                    ) : (
                      <Badge tone="neutral">Secondaire</Badge>
                    )}
                    <Badge tone="neutral">{c.sourceType === 'm3u' ? 'M3U' : 'Xtream'}</Badge>
                    <span
                      className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-300"
                      title={
                        c.maxConnectionsOverride != null
                          ? 'Limite de flux simultanés définie manuellement'
                          : 'Nombre de flux simultanés détecté automatiquement à la connexion'
                      }
                    >
                      {c.maxConnectionsOverride ?? c.maxConnections} flux simultané
                      {(c.maxConnectionsOverride ?? c.maxConnections) > 1 ? 's' : ''}
                      {c.maxConnectionsOverride != null ? ' (manuel)' : ' (auto)'}
                    </span>
                    {!c.configured && <Badge tone="warning">Non configurée</Badge>}
                  </div>
                  <p className="mt-1 truncate text-xs text-gray-500">
                    {c.sourceType === 'xtream'
                      ? c.baseUrl
                        ? `${c.baseUrl}${c.username ? ` · ${c.username}` : ''}`
                        : 'Aucun identifiant Xtream enregistré'
                      : c.m3u.displayLocation ?? 'Aucune playlist M3U enregistrée'}
                  </p>
                  {c.catalogueLoad && (
                    <p
                      className={
                        'mt-1 text-xs ' +
                        (c.catalogueLoad.state === 'failed' ? 'text-amber-300' : 'text-gray-400')
                      }
                    >
                      {catalogueLine(c.catalogueLoad)}
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    loading={isTesting}
                    disabled={busyId !== null && !isTesting}
                    onClick={() => void handleTest(c)}
                  >
                    Tester
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    icon={<IconRefresh size={13} />}
                    loading={isRefreshing}
                    disabled={!c.configured || (busyId !== null && !isRefreshing)}
                    onClick={() => void handleRefresh(c)}
                  >
                    Actualiser
                  </Button>
                  {!c.isMaster && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={busyId !== null}
                      onClick={() => void handleSetMaster(c)}
                    >
                      Définir Master
                    </Button>
                  )}
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={busyId !== null}
                    onClick={() => openEdit(c)}
                  >
                    Modifier
                  </Button>
                  {!c.isMaster && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={busyId !== null}
                      onClick={() => void handleDelete(c)}
                      className="text-red-300 hover:text-red-200"
                    >
                      Supprimer
                    </Button>
                  )}
                </div>
              </div>

              {confirmDeleteId === c.id && (
                <div className="mt-2.5 rounded-lg border border-red-400/30 bg-red-500/10 px-3 py-2 text-xs text-red-100">
                  <p>{REMOVED_EVERYWHERE}</p>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="mt-1.5"
                    onClick={() => setConfirmDeleteId(null)}
                  >
                    Annuler
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={busyId !== null}
                    className="ml-2 mt-1.5 text-red-300 hover:text-red-200"
                    onClick={() => void handleDelete(c, true)}
                  >
                    Supprimer partout
                  </Button>
                </div>
              )}

              {!c.isMaster && (
                <label className="mt-2.5 flex w-fit cursor-pointer select-none items-center gap-2 text-xs text-gray-400">
                  <FocusCheckbox
                    className="h-3.5 w-3.5 accent-accent"
                    checked={c.includeInMix}
                    disabled={busyId !== null}
                    onChange={(e) => void handleToggleMix(c, e.target.checked)}
                  />
                  Inclure dans le mode Mix
                </label>
              )}

              {testOutcome && (
                <p
                  className={
                    'mt-2 text-xs ' +
                    (typeof testOutcome === 'string' ? 'text-red-300' : 'text-emerald-300')
                  }
                >
                  {typeof testOutcome === 'string'
                    ? `Échec du test : ${testOutcome}`
                    : testOutcome.m3uSummary
                      ? `Playlist valide : ${testOutcome.m3uSummary.live} chaînes, ${testOutcome.m3uSummary.movies} films, ${testOutcome.m3uSummary.series} séries.`
                      : `Compte ${testOutcome.status} · Connexions simultanées détectées : ${testOutcome.maxConnections ?? 1} (actives : ${testOutcome.activeConnections ?? 0}).`}
                </p>
              )}
            </div>
          )
        })}
      </div>

      {statusMessage && <p className="mt-3 text-sm text-emerald-300">{statusMessage}</p>}

      {/* Inline create / edit form */}
      {editing && (
        <form
          onSubmit={handleSaveForm}
          className="mt-4 space-y-4 rounded-xl border border-accent/30 bg-surface-sunken p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-gray-100">
              {editing.id ? `Modifier « ${editing.name} »` : 'Nouvelle connexion secondaire'}
            </h3>
            <div className="inline-flex rounded-lg border border-white/10 bg-surface p-0.5">
              {(['xtream', 'm3u'] as const).map((kind) => (
                <FocusButton
                  key={kind}
                  type="button"
                  onClick={() => setEditing((prev) => (prev ? { ...prev, sourceType: kind } : prev))}
                  className={
                    'rounded-md px-2.5 py-1 text-xs font-medium transition-colors ' +
                    (editing.sourceType === kind
                      ? 'bg-accent text-white'
                      : 'text-gray-300 hover:bg-white/[0.08]')
                  }
                >
                  {kind === 'xtream' ? 'Xtream Codes' : 'Playlist M3U'}
                </FocusButton>
              ))}
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Nom de la connexion" hint="Ex. Backup, Sport, Famille…">
              <TextInput
                value={editing.name}
                onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                placeholder="Secondaire"
                required
              />
            </Field>
            <Field
              label="Flux simultanés (optionnel)"
              hint="Laissez vide pour la détection automatique à la connexion."
            >
              <TextInput
                type="number"
                min={1}
                max={16}
                placeholder="Auto"
                value={editing.maxOverride}
                onChange={(e) => setEditing({ ...editing, maxOverride: e.target.value })}
              />
            </Field>
          </div>

          {editing.sourceType === 'xtream' ? (
            <>
              <Field label="URL de base" hint="Ex. http://serveur.exemple:8080">
                <TextInput
                  type="url"
                  inputMode="url"
                  autoComplete="off"
                  placeholder="http://exemple.com:8080"
                  value={editing.baseUrl}
                  onChange={(e) => setEditing({ ...editing, baseUrl: e.target.value })}
                  required={!editing.id}
                />
              </Field>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Identifiant">
                  <TextInput
                    autoComplete="off"
                    value={editing.username}
                    onChange={(e) => setEditing({ ...editing, username: e.target.value })}
                    required={!editing.id}
                  />
                </Field>
                <Field
                  label="Mot de passe"
                  hint={editing.id ? 'Laissez vide pour conserver le mot de passe actuel.' : undefined}
                >
                  <TextInput
                    type="password"
                    autoComplete="new-password"
                    placeholder="••••••••"
                    value={editing.password}
                    onChange={(e) => setEditing({ ...editing, password: e.target.value })}
                    required={!editing.id}
                  />
                </Field>
              </div>
            </>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-gray-400">Type de playlist :</span>
                {(['url', 'file'] as const).map((k) => (
                  <FocusButton
                    key={k}
                    type="button"
                    onClick={() => setEditing({ ...editing, m3uInputKind: k })}
                    className={
                      'rounded-md px-2.5 py-1 text-xs transition-colors ' +
                      (editing.m3uInputKind === k
                        ? 'bg-accent/20 font-medium text-accent-hover'
                        : 'bg-white/[0.06] text-gray-300 hover:bg-white/[0.12]')
                    }
                  >
                    {k === 'url' ? 'URL distante' : 'Fichier local'}
                  </FocusButton>
                ))}
              </div>
              {editing.m3uInputKind === 'url' ? (
                <Field
                  label="URL de la playlist M3U"
                  hint={editing.id ? 'Laissez vide pour conserver l’URL actuelle.' : undefined}
                >
                  <TextInput
                    type="url"
                    inputMode="url"
                    autoComplete="off"
                    placeholder="https://exemple.com/playlist.m3u8"
                    value={editing.m3uUrl}
                    onChange={(e) => setEditing({ ...editing, m3uUrl: e.target.value })}
                    required={!editing.id}
                  />
                </Field>
              ) : (
                <Field label="Fichier M3U local">
                  <div className="flex items-center gap-2">
                    <code className="flex-1 truncate rounded-lg border border-white/10 bg-surface px-3 py-2 text-xs text-gray-300">
                      {editing.m3uFilePath || 'Aucun fichier sélectionné'}
                    </code>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      icon={<IconFolder size={14} />}
                      loading={pickingFile}
                      onClick={() => void handlePickM3u()}
                    >
                      Choisir…
                    </Button>
                  </div>
                </Field>
              )}
              <Field label="URL du guide EPG XMLTV (optionnel)">
                <TextInput
                  type="url"
                  inputMode="url"
                  autoComplete="off"
                  placeholder="https://exemple.com/epg.xml.gz"
                  value={editing.m3uEpgUrl}
                  onChange={(e) => setEditing({ ...editing, m3uEpgUrl: e.target.value })}
                />
              </Field>
            </>
          )}

          {(!editing.id || !connections.find((c) => c.id === editing.id)?.isMaster) && (
            <label className="flex cursor-pointer select-none items-center gap-2 text-xs text-gray-300">
              <FocusCheckbox
                className="h-4 w-4 accent-accent"
                checked={editing.includeInMix}
                onChange={(e) => setEditing({ ...editing, includeInMix: e.target.checked })}
              />
              Inclure dans le mode Mix (fusionner avec Master quand le mode Mix est sélectionné)
            </label>
          )}

          {formError && <p className="text-sm text-red-300">{formError}</p>}

          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" variant="primary" size="sm" loading={saving}>
              Enregistrer
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setEditing(null)
                setFormError(null)
              }}
            >
              Annuler
            </Button>
          </div>
        </form>
      )}
    </section>
  )
}
