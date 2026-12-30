/** « Appareils de la maison » : ce que l'écran Réglages affiche. */

export interface HouseholdPeer {
  id: string
  name: string
  /** Une TV ou une box (Android TV). */
  tv: boolean
  /** A répondu depuis l'ouverture de l'app. */
  online: boolean
  /** Dernière réponse (ms depuis 1970). */
  seenAt: number
}

export interface HouseholdStatus {
  /** Le chiffrement du système est utilisable : sans lui, pas de foyer sur ce PC. */
  available: boolean
  /** La recherche d'appareils sur le réseau fonctionne. */
  discovery: boolean
  /** Ce PC fait partie d'un foyer. */
  member: boolean
  /**
   * Dans un foyer, mais sur un réseau où aucun de ses appareils n'a été joint : ce PC n'y
   * écoute pas et ne s'y annonce pas (« Synchroniser maintenant » l'y fait chercher).
   */
  away: boolean
  deviceName: string
  peers: HouseholdPeer[]
  /** Le code affiché pour ajouter un appareil, s'il y en a un. */
  pairing: { code: string; expiresAt: number } | null
  /** Dernière synchronisation réussie (ms depuis 1970). */
  lastSync: number | null
}

/** Un message court à montrer (« Salon ajouté », « Trop d'essais… »). */
export interface HouseholdNotice {
  message: string
}
