/** Quitter Zapp, mettre le PC en veille ou l'éteindre : toujours en deux appuis. */
import { useEffect, useState, type ReactElement } from 'react'
import { cn } from '@renderer/components/ui/cn'
import { IconPower } from '@renderer/components/ui/icons'
import { useNav } from '../lib/nav'
import { CONFIRM_MS, confirmTap, sendPower, type Armed } from '../lib/power'
import { usePhone, type PowerAction } from '../lib/store'
import { Sheet } from '../ui/Sheet'

const LOSES = 'La TV et ce téléphone perdront l’accès jusqu’'
const ACTIONS: { action: PowerAction; title: string; confirm: string; detail: string }[] = [
  {
    action: 'quit',
    title: 'Quitter Zapp sur le PC',
    confirm: 'Touche encore pour quitter Zapp sur le PC',
    detail: `${LOSES}à sa réouverture sur le PC.`
  },
  {
    action: 'sleep',
    title: 'Mettre en veille',
    confirm: 'Touche encore pour mettre en veille',
    detail: `${LOSES}au réveil du PC.`
  },
  {
    action: 'shutdown',
    title: 'Éteindre',
    confirm: 'Touche encore pour éteindre',
    detail: `${LOSES}au redémarrage du PC.`
  }
]

export function PowerSheet(): ReactElement {
  const { back, current } = useNav()
  const connected = usePhone((s) => s.connected)
  const known = usePhone((s) => s.server !== null)
  const canPowerOff = usePhone((s) => s.server?.canPowerOff === true)
  /** Perdu avec la feuille : la quitter annule la confirmation. */
  const [armed, setArmed] = useState<Armed | null>(null)
  /** En route ou accepté : pas de second ordre, même la feuille rouverte. */
  const ordered = usePhone((s) => s.powerSending || s.power !== null)

  useEffect(() => {
    if (!armed) return
    const timer = setTimeout(() => setArmed(null), CONFIRM_MS)
    const hidden = (): void => {
      if (document.hidden) setArmed(null)
    }
    document.addEventListener('visibilitychange', hidden)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', hidden)
    }
  }, [armed])

  const tap = (action: PowerAction): void => {
    const step = confirmTap(armed, action, Date.now())
    if (step === 'arm') setArmed({ action, at: Date.now() })
    if (step !== 'send') return
    setArmed(null)
    void sendPower(action).then((sent) => {
      if (sent && current().sheet?.name === 'power') back()
    })
  }

  return (
    <Sheet name="power" title={canPowerOff ? 'Alimentation du PC' : 'Quitter Zapp sur le PC'}>
      <div aria-live="polite">
        {ACTIONS.filter(({ action }) => canPowerOff || action === 'quit').map(
          ({ action, title, confirm, detail }) => {
            const waiting = armed?.action === action
            return (
              <button
                key={action}
                type="button"
                disabled={!connected || ordered}
                onClick={() => tap(action)}
                className={cn(
                  'flex min-h-16 w-full items-center gap-3.5 px-5 py-2 text-left -outline-offset-3! disabled:opacity-60',
                  waiting ? 'bg-red-700 text-white' : 'active:bg-gray-800'
                )}
              >
                <IconPower size={22} className="flex-none" />
                <span className="min-w-0 flex-1">
                  <span className="block text-base font-semibold">{waiting ? confirm : title}</span>
                  <span className={cn('block text-[13px]', waiting ? '' : 'text-gray-400')}>
                    {detail}
                  </span>
                </span>
              </button>
            )
          }
        )}
      </div>
      {known && !canPowerOff && (
        <p className="px-5 pt-2 text-sm text-gray-300">
          La veille et l’extinction demandent un PC sous Windows.
        </p>
      )}
    </Sheet>
  )
}
