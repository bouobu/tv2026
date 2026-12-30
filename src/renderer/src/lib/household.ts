import { useEffect, useState } from 'react'
import { api } from './ipc'

/** Said before a provider is removed on a PC that shares its providers with other devices. */
export const REMOVED_EVERYWHERE =
  'Ce PC partage ses fournisseurs avec les appareils de la maison : celui-ci sera aussi retiré des autres appareils, avec ce qu’ils gardent pour lui (reprises de lecture, Ma liste, chaînes favorites, rappels).'

/**
 * True when removing a provider has to be said first: this PC is in a household, the
 * connection holds a provider account (a playlist alone is not shared), and the person has
 * not pressed a second time yet.
 */
export function mustConfirmRemoval(
  inHousehold: boolean,
  holdsAccount: boolean,
  alreadyAsked: boolean
): boolean {
  return inHousehold && holdsAccount && !alreadyAsked
}

/** True while this PC is one of the « Appareils de la maison ». */
export function useInHousehold(): boolean {
  const [member, setMember] = useState(false)
  useEffect(() => {
    let alive = true
    void api()
      .household.status()
      .then((r) => {
        if (alive && r.ok) setMember(r.data.member)
      })
      .catch(() => undefined)
    const off = api().household.onStatus((s) => setMember(s.member))
    return () => {
      alive = false
      off()
    }
  }, [])
  return member
}
