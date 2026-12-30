/** « Signaler un problème » : une panne, un décalage, une idée. */
import { useEffect, useRef, type FormEvent, type ReactElement, type ReactNode } from 'react'
import { IconCheck } from '@renderer/components/ui/icons'
import type { FeedbackCategory } from '@shared/types/feedback'
import {
  editFeedback,
  feedback,
  resetFeedbackResult,
  sendFeedback,
  useFeedback,
  type FeedbackResult
} from '../lib/feedback'
import { ButtonLink, Button } from '../ui/Button'
import { Chips } from '../ui/Chips'
import { Sheet } from '../ui/Sheet'

const CATEGORIES: { value: FeedbackCategory; label: string }[] = [
  { value: 'bug', label: 'Bug' },
  { value: 'sync', label: 'Décalage son' },
  { value: 'feature', label: 'Idée' },
  { value: 'other', label: 'Autre' }
]
/** 16 px : en dessous, iOS zoome sur la page. */
const FIELD = 'w-full rounded-xl bg-surface-overlay px-3.5 text-base'

export function FeedbackSheet(): ReactElement {
  const { category, title, message, logs, sending, result } = useFeedback()

  // Le résultat lu s'efface ; le texte, lui, reste.
  useEffect(
    () => () => {
      if (!feedback().sending) resetFeedbackResult()
    },
    []
  )

  const submit = (e: FormEvent): void => {
    e.preventDefault()
    void sendFeedback()
  }

  return (
    <Sheet name="feedback" title="Signaler un problème">
      <Chips
        label="Genre de retour"
        options={CATEGORIES}
        value={category}
        onChange={(value) => editFeedback({ category: value })}
      />
      <form onSubmit={submit} noValidate className="flex flex-col gap-2.5 px-5">
        <input
          type="text"
          maxLength={120}
          value={title}
          onChange={(e) => editFeedback({ title: e.target.value })}
          aria-label="Résumé court (facultatif)"
          placeholder="Résumé court (facultatif)"
          className={`${FIELD} h-12 flex-none`}
        />
        <textarea
          rows={4}
          maxLength={4000}
          value={message}
          onChange={(e) => editFeedback({ message: e.target.value })}
          aria-label="Ton retour"
          placeholder="Raconte ce qui s’est passé : quel titre, sur quel écran…"
          className={`${FIELD} flex-none resize-none py-3`}
        />
        <label className="relative flex min-h-12 items-start gap-3 py-1">
          <input
            type="checkbox"
            checked={logs}
            onChange={(e) => editFeedback({ logs: e.target.checked })}
            aria-describedby="feedback-logs"
            aria-label="Joindre le journal du PC"
            className="peer absolute inset-0 size-full opacity-0"
          />
          <span className="mt-0.5 grid size-6 flex-none place-items-center rounded-md border border-gray-600 text-transparent peer-checked:border-accent peer-checked:bg-accent peer-checked:text-accent-fg peer-focus-visible:outline-2 peer-focus-visible:outline-gray-100">
            <IconCheck size={16} strokeWidth={3} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-semibold">Joindre le journal du PC</span>
            <span id="feedback-logs" className="block text-[13px] text-gray-400">
              Ses 30 dernières lignes, sans identifiants ni liens web ; des noms de fichiers, des
              titres et des adresses locales peuvent y rester.
            </span>
          </span>
        </label>
        <p className="text-[13px] text-gray-400">
          Ton retour, avec la version de Zapp et du système et l’état de lecture, sera publié dans
          un ticket GitHub du projet.
        </p>
        {result && <Result result={result} />}
        <Button type="submit" disabled={sending} className="flex-none">
          {sending ? 'Envoi en cours…' : 'Envoyer le retour'}
        </Button>
      </form>
    </Sheet>
  )
}

function Result({ result }: { result: FeedbackResult }): ReactElement {
  const shown = useRef<HTMLDivElement>(null)
  // Arrivé sous le bord de la feuille : on l'amène à l'écran, une seule fois.
  useEffect(() => {
    // Un bloc : des navigateurs rendent une promesse, que React prendrait pour un nettoyage.
    shown.current?.scrollIntoView({ block: 'nearest' })
  }, [result])

  const box = (role: 'status' | 'alert', tone: string, children: ReactNode): ReactElement => (
    <div
      role={role}
      ref={shown}
      className={`flex flex-col gap-2 rounded-xl bg-surface-overlay px-3.5 py-3 text-sm wrap-anywhere ${tone}`}
    >
      {children}
    </div>
  )
  const link = (href: string | undefined, label: string): ReactNode =>
    href && (
      <ButtonLink href={href} target="_blank" rel="noreferrer">
        {label}
      </ButtonLink>
    )

  if (result.kind === 'error') return box('alert', 'text-amber-300', <p>{result.message}</p>)
  if (result.kind === 'sent') {
    const number = result.issueNumber ? ` (#${result.issueNumber})` : ''
    return box(
      'status',
      'text-emerald-400',
      <>
        <p>Merci ! Retour enregistré sur GitHub{number}.</p>
        {link(result.issueUrl, 'Voir le ticket')}
      </>
    )
  }
  return box(
    'alert',
    'text-amber-300',
    <>
      <p>Le retour n’a pas pu partir tout seul. Ton texte est gardé.</p>
      {link(result.url, 'Ouvrir sur GitHub')}
    </>
  )
}
