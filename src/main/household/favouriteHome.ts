/**
 * « Appareils de la maison » — which provider account a favourite belongs to, for the
 * favourite channels (`liveFavourites.ts`) and « Ma liste » (`myList.ts`). A favourite is
 * kept under a connection, and a connection can be given another provider, or be typed
 * again under another id: each favourite says the account it was starred on, and that is
 * what the household is told by.
 */

import { MAX_REMOTE_ID, type MediaAccounts } from './media'

export const IDENTITY = /^[0-9a-f]{24}$/

export interface FavouriteRow {
  /** The connection id on this PC. */
  sourceId: string
  /** The provider's own id. */
  itemId: number
  /** The provider account it was starred on; null when not known. */
  identity: string | null
}

export interface SharedConnections {
  ofConnection: Map<string, string>
  ofIdentity: Map<string, string>
  /** The other connections of an account set up twice here. */
  twins: Map<string, string>
}

/** Connection of each identity and back; the first connection stands for an account. */
export function sharedConnections(accounts: MediaAccounts): SharedConnections {
  const ofConnection = new Map<string, string>()
  const ofIdentity = new Map<string, string>()
  const twins = new Map<string, string>()
  for (const [connection, identity] of accounts.identities()) {
    if (!IDENTITY.test(identity)) continue
    if (ofIdentity.has(identity)) {
      twins.set(connection, identity)
      continue
    }
    ofIdentity.set(identity, connection)
    ofConnection.set(connection, identity)
  }
  return { ofConnection, ofIdentity, twins }
}

/**
 * Every favourite, each under the connection that has its account now. A connection typed
 * again (after its file was lost, or deleted then set up anew) gets another id: its
 * favourites follow their account, or the household would read them as removed.
 */
export function atHome<R extends FavouriteRow>(
  shared: SharedConnections,
  all: () => R[],
  rehome: (row: R, to: string) => void
): R[] {
  const away = (rows: R[]): [R, string][] => {
    const out: [R, string][] = []
    for (const r of rows) {
      const home = r.identity === null ? undefined : shared.ofIdentity.get(r.identity)
      if (home === undefined || home === r.sourceId) continue
      // Its own connection still has that account (the same one set up twice): it stays.
      const here = shared.ofConnection.get(r.sourceId) ?? shared.twins.get(r.sourceId)
      if (here === r.identity) continue
      out.push([r, home])
    }
    return out
  }
  let rows = all()
  let left = away(rows)
  // A favourite may find its place still held by one that is itself about to move (two
  // accounts typed again in the other order): the pass is done again while it moves
  // some, or that favourite would be left out of this look and told as removed.
  while (left.length > 0) {
    for (const [r, home] of left) rehome(r, home)
    rows = all()
    const still = away(rows)
    if (still.length >= left.length) break
    left = still
  }
  return rows
}

/** The identity a favourite is told under; null when the household isn't told of it. */
export function toldUnder(shared: SharedConnections, r: FavouriteRow): string | null {
  const fits = Number.isInteger(r.itemId) && r.itemId >= 0 && r.itemId <= MAX_REMOTE_ID
  const now = shared.ofConnection.get(r.sourceId)
  // Starred on the provider this connection had before: not this provider's.
  if (!fits || now === undefined || (r.identity !== null && r.identity !== now)) return null
  return now
}
