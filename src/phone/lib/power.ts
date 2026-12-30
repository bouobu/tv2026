/** Quitter TV2026, mettre le PC en veille ou l'éteindre. */
import { api } from './api'
import { safeMessage } from './safeMessage'
import { phoneStore, type PhoneStoreState, type PowerAction } from './store'

/** Plus proches, deux appuis n'en font qu'un : ce n'est pas une confirmation. */
const MIN_CONFIRM_MS = 600
/** Au-delà, la confirmation n'est plus attendue. */
export const CONFIRM_MS = 4000
/** Un PC qui répond toujours après ce temps n'a pas obéi, ou est déjà revenu. */
const FORGET_MS = 60_000

export interface Armed {
  action: PowerAction
  at: number
}

/** Ce que fait un appui : demander confirmation, rien, ou envoyer l'ordre. */
export function confirmTap(
  armed: Armed | null,
  action: PowerAction,
  now: number
): 'arm' | 'ignore' | 'send' {
  if (armed?.action !== action || now - armed.at >= CONFIRM_MS) return 'arm'
  return now - armed.at < MIN_CONFIRM_MS ? 'ignore' : 'send'
}

/**
 * Envoie une fois, sans jamais réessayer, et rien tant qu'un ordre est en route ou
 * accepté. Rend `false`, message affiché, si ça échoue.
 */
export async function sendPower(action: PowerAction): Promise<boolean> {
  const { powerSending, power } = phoneStore.get()
  if (powerSending || power) return false
  phoneStore.set({ powerSending: true })
  try {
    await api.post('/api/power', { action, confirm: true })
  } catch (e) {
    phoneStore.set({
      powerSending: false,
      toast: safeMessage(
        e,
        'Le PC n’a pas répondu. La commande est peut-être partie : vérifie avant de recommencer.'
      )
    })
    return false
  }
  phoneStore.set({ powerSending: false, power: { action, lost: false } })
  return true
}

const ASKED: Record<PowerAction, string> = {
  quit: 'Fermeture de Zapp sur le PC demandée.',
  sleep: 'Mise en veille du PC demandée.',
  shutdown: 'Extinction du PC demandée.'
}
const GONE: Record<PowerAction, string> = {
  quit: 'Zapp est fermé sur le PC. Rouvre-le pour reprendre.',
  sleep: 'PC en veille. Réveille-le pour reprendre Zapp.',
  shutdown: 'PC éteint. Rallume-le et ouvre Zapp pour reprendre.'
}

export function powerMessage({ action, lost }: NonNullable<PhoneStoreState['power']>): string {
  return (lost ? GONE : ASKED)[action]
}

// L'ordre est oublié quand le PC revient, ou s'il n'est jamais parti.
let timer: ReturnType<typeof setTimeout> | undefined
let seen = phoneStore.get().power
phoneStore.subscribe(() => {
  const { power, connected } = phoneStore.get()
  const sent = power !== seen && power !== null && !power.lost
  seen = power
  if (sent) {
    clearTimeout(timer)
    timer = setTimeout(() => phoneStore.set({ power: null }), FORGET_MS)
  }
  if (!power) return
  if (!connected && !power.lost) {
    clearTimeout(timer)
    phoneStore.set({ power: { ...power, lost: true } })
  } else if (connected && power.lost) {
    phoneStore.set({ power: null })
  }
})
