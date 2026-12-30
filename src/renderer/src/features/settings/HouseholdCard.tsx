/**
 * Réglages › Appareils de la maison : relie ce PC aux box, TV et téléphones Android de la
 * maison (même réseau). Un code à six chiffres affiché sur un appareil et tapé sur l'autre ;
 * rien ne passe par Internet.
 */
import { useEffect, useState, type FormEvent, type ReactElement } from 'react'
import type { HouseholdStatus, Result } from '@shared/index'
import { api, describeError, unwrap } from '../../lib/ipc'
import { useToast } from '../../lib/toast'
import { Badge, Button, Field, TextInput } from '../../components/ui'

/** « 123 456 » : plus facile à lire d'un écran à l'autre. */
export function spacedCode(code: string): string {
  return code.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code
}

/** Le temps qu'il reste au code, en minutes et secondes. */
export function remaining(expiresAt: number, now: number): string {
  const secs = Math.max(0, Math.ceil((expiresAt - now) / 1000))
  return `${Math.floor(secs / 60)} min ${String(secs % 60).padStart(2, '0')} s`
}

export interface Notice {
  tone: 'warn' | 'danger'
  text: string
}

/** Ce que la carte doit dire à la personne quand ce PC ne partage pas tout, ou plus rien. */
/**
 * While nothing is said of the providers, nothing is concluded about what was watched on
 * them either (a row without its account would read as removed): said with each cause.
 */
const WATCHED_WAITS =
  'les reprises de lecture et les « Vu » attendent aussi, dans les deux sens ; rien n’est perdu, ils repartent quelques minutes après la réparation.'

export function notices(status: HouseholdStatus): Notice[] {
  const out: Notice[] = []
  if (!status.available)
    out.push({
      tone: 'warn',
      text: 'Le chiffrement du système n’est pas disponible sur cet ordinateur : la clé partagée ne pourrait pas y être gardée en sécurité, l’association est donc désactivée.'
    })
  if (!status.discovery)
    out.push({
      tone: 'warn',
      text: 'La recherche d’appareils sur le réseau ne fonctionne pas sur cet ordinateur (un autre programme ou le pare-feu l’empêche).'
    })
  if (status.away)
    out.push({
      tone: 'warn',
      text:
        status.peers.length === 0
          ? 'Cet ordinateur ne connaît plus aucun appareil de la maison : il n’échange rien pour le moment. Ouvrez l’application sur un autre appareil de la maison, puis appuyez ici sur « Synchroniser maintenant ».'
          : 'Cet ordinateur ne reconnaît pas le réseau de la maison : il n’échange rien avec vos autres appareils pour le moment. Si vous êtes bien chez vous (nouvelle box, ou ordinateur tout juste allumé), ouvrez l’application sur un autre appareil de la maison, puis appuyez ici sur « Synchroniser maintenant ».'
    })
  if (status.providersDamaged)
    out.push({
      tone: 'danger',
      text: `Le fichier des connexions de cet ordinateur a été trouvé abîmé. Pour ne rien supprimer par erreur sur vos autres appareils, cet ordinateur n’envoie plus aucun changement de fournisseur ni de réglage partagé. Vérifiez vos connexions, puis quittez la maison et associez de nouveau cet ordinateur : il retrouvera les fournisseurs des autres appareils. En attendant, ${WATCHED_WAITS}`
    })
  if (status.blocked.length > 0)
    out.push({
      tone: 'danger',
      text: `L’adresse de ${status.blocked.join(', ')} a été modifiée sur cet ordinateur sous une forme que vos autres appareils ne savent pas lire (par exemple un « _ » dans le nom du serveur). Tant qu’elle n’est pas corrigée dans Connexions, cet ordinateur n’envoie plus aucun changement de fournisseur à la maison ; rien n’est supprimé sur vos autres appareils. En attendant, ${WATCHED_WAITS}`
    })
  // Les deux cas ci-dessus ont leur propre explication ; celui-ci couvre le reste.
  if (status.withheld && !status.providersDamaged && status.blocked.length === 0)
    out.push({
      tone: 'danger',
      text: `Des fournisseurs ou des réglages que la maison connaît ne se retrouvent plus sur cet ordinateur, ou ne peuvent pas y être lus (fichier effacé ou restauré, mot de passe illisible), sans avoir été retirés depuis l’application. Pour ne rien supprimer par erreur sur vos autres appareils, cet ordinateur n’envoie plus aucun changement de fournisseur ni de réglage partagé. Si c’est un mot de passe qui ne se lit plus, retapez-le dans Connexions. Sinon, pour repartir de ce qu’ont vos autres appareils : quittez la maison, puis associez de nouveau cet ordinateur. Quand ce sont des fournisseurs qui manquent, ${WATCHED_WAITS}`
    })
  if (status.unshared.length > 0)
    out.push({
      tone: 'warn',
      text: `${
        status.unshared.length === 1
          ? 'Ce fournisseur reste sur cet ordinateur seulement : '
          : 'Ces fournisseurs restent sur cet ordinateur seulement : '
      }${status.unshared.join(', ')}. Vos autres appareils ne savent pas lire une adresse écrite ainsi ; ajoutez-le-leur à la main si besoin.`
    })
  return out
}

export function HouseholdCard(): ReactElement | null {
  const { show: showToast } = useToast()
  const [status, setStatus] = useState<HouseholdStatus | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [code, setCode] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [confirmLeave, setConfirmLeave] = useState(false)
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    let alive = true
    void api()
      .household.status()
      .then((r) => {
        if (alive && r.ok) setStatus(r.data)
      })
    const offStatus = api().household.onStatus((s) => setStatus(s))
    const offNotice = api().household.onNotice((n) => showToast(n.message, 'info'))
    return () => {
      alive = false
      offStatus()
      offNotice()
    }
  }, [showToast])

  const shown = status?.pairing ?? null
  useEffect(() => {
    if (!shown) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [shown])

  if (!status) return null

  const run = async (
    name: string,
    call: () => Promise<Result<HouseholdStatus>>,
    done?: string
  ): Promise<void> => {
    setBusy(name)
    setError(null)
    try {
      setStatus(unwrap(await call()))
      if (done) showToast(done, 'success')
    } catch (e) {
      setError(describeError(e))
    } finally {
      setBusy(null)
    }
  }

  const join = (e: FormEvent): void => {
    e.preventDefault()
    const typed = code.replace(/\s/g, '')
    if (!/^\d{6}$/.test(typed)) {
      setError('Le code compte six chiffres.')
      return
    }
    void run('join', () => api().household.join(typed), 'Ce PC est associé.').then(() =>
      setCode('')
    )
  }

  return (
    <section className="rounded-2xl border border-gray-800 bg-surface-raised p-6">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-base font-medium text-gray-100">Appareils de la maison</h2>
        {status.member && <Badge tone="success">Associé</Badge>}
      </div>
      <p className="mt-1 text-xs leading-relaxed text-gray-400">
        Reliez ce PC aux box, TV et téléphones Android de la maison qui utilisent l’application, sur
        le même réseau. Rien ne passe par Internet ni par un compte.
      </p>

      {notices(status).map((n) => (
        <div
          key={n.text}
          className={
            n.tone === 'danger'
              ? 'mt-3 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-200'
              : 'mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200'
          }
        >
          {n.text}
        </div>
      ))}

      {status.member && (
        <div className="mt-4">
          {status.peers.length === 0 ? (
            <p className="text-sm text-gray-400">Aucun autre appareil pour le moment.</p>
          ) : (
            <ul className="divide-y divide-white/5 rounded-lg border border-white/10 bg-surface-sunken">
              {status.peers.map((p) => (
                <li key={p.id} className="flex items-center gap-3 px-3 py-2">
                  <span className="min-w-0 flex-1 truncate text-sm text-gray-200">{p.name}</span>
                  <span className="text-xs text-gray-500">{p.tv ? 'TV' : 'Appareil'}</span>
                  <Badge tone={p.online ? 'success' : 'neutral'}>
                    {p.online ? 'En ligne' : 'Hors ligne'}
                  </Badge>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy !== null}
                    onClick={() => void run('forget', () => api().household.forget(p.id))}
                  >
                    Retirer de la liste
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-2 text-xs text-gray-500">
            {status.lastSync
              ? `Dernier échange : ${new Date(status.lastSync).toLocaleString('fr-FR')}.`
              : 'Aucun échange pour le moment.'}{' '}
            Les autres appareils répondent quand l’application y est ouverte.
          </p>
        </div>
      )}

      {shown ? (
        <div className="mt-4 rounded-lg border border-accent/30 bg-accent/10 p-4">
          <p className="text-xs text-gray-300">
            Sur l’autre appareil : Réglages › Appareils de la maison › Rejoindre, puis tapez ce
            code.
          </p>
          <p
            className="mt-2 font-mono text-4xl font-semibold tracking-widest text-white"
            aria-label={`Code ${shown.code.split('').join(' ')}`}
          >
            {spacedCode(shown.code)}
          </p>
          <p className="mt-1 text-xs text-gray-400">
            Valable encore {remaining(shown.expiresAt, now)}.
          </p>
          <Button
            className="mt-3"
            size="sm"
            variant="secondary"
            disabled={busy !== null}
            onClick={() => void run('cancel', () => api().household.cancelPairing())}
          >
            Masquer le code
          </Button>
        </div>
      ) : (
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <Button
            variant="primary"
            disabled={!status.available || busy !== null}
            loading={busy === 'pair'}
            onClick={() => void run('pair', () => api().household.startPairing())}
          >
            Ajouter un appareil
          </Button>
          {status.member && (
            <Button
              variant="secondary"
              disabled={busy !== null}
              loading={busy === 'sync'}
              onClick={() => void run('sync', () => api().household.syncNow())}
            >
              Synchroniser maintenant
            </Button>
          )}
        </div>
      )}

      {!status.member && !shown && (
        <form className="mt-5 border-t border-white/10 pt-4" onSubmit={join}>
          <Field
            label="Rejoindre avec un code"
            hint="Le code affiché par l’autre appareil (Réglages › Appareils de la maison › Ajouter un appareil)."
          >
            <TextInput
              inputMode="numeric"
              autoComplete="off"
              placeholder="123 456"
              maxLength={7}
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          </Field>
          <Button
            className="mt-3"
            type="submit"
            disabled={!status.available || busy !== null}
            loading={busy === 'join'}
          >
            Rejoindre
          </Button>
        </form>
      )}

      {error && <p className="mt-3 text-sm text-red-300">{error}</p>}

      {status.member && (
        <div className="mt-5 border-t border-white/10 pt-4">
          {confirmLeave ? (
            <div className="flex flex-wrap items-center gap-3">
              <p className="text-sm text-gray-300">
                Ce PC garde tout ce qu’il a ; les autres appareils aussi. Ils ne s’échangeront plus
                rien avec lui.
              </p>
              <Button
                variant="danger"
                size="sm"
                disabled={busy !== null}
                loading={busy === 'leave'}
                onClick={() =>
                  void run(
                    'leave',
                    () => api().household.leave(),
                    'Ce PC n’est plus associé.'
                  ).then(() => setConfirmLeave(false))
                }
              >
                Quitter
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setConfirmLeave(false)}>
                Annuler
              </Button>
            </div>
          ) : (
            <Button size="sm" variant="ghost" onClick={() => setConfirmLeave(true)}>
              Quitter les appareils de la maison
            </Button>
          )}
        </div>
      )}
    </section>
  )
}
