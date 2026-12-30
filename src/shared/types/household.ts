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
  /**
   * Les fournisseurs de ce PC qui ne sont pas partagés avec le foyer (leur adresse serait
   * refusée par les autres appareils), par leur nom.
   */
  unshared: string[]
  /**
   * Les fournisseurs que le foyer a déjà, modifiés ici vers une adresse que les autres
   * appareils refuseraient : tant qu'ils ne sont pas corrigés, ce PC n'envoie plus rien au
   * sujet des fournisseurs (une modification ne doit jamais partir comme une suppression).
   */
  blocked: string[]
  /**
   * Le fichier des connexions de ce PC a été trouvé abîmé : ce PC n'envoie plus rien au sujet
   * des fournisseurs (il pourrait en manquer, qui seraient pris pour supprimés) jusqu'à ce
   * qu'il quitte la maison et s'y associe de nouveau.
   */
  providersDamaged: boolean
  /**
   * Au dernier regard, ce PC n'a rien dit de ses fournisseurs ou de ses réglages partagés :
   * ils n'ont pas pu être lus, ou certains que la maison connaît n'y sont plus sans avoir été
   * retirés par un geste dans l'application (fichier effacé à la main, restauré en partie).
   * Ce qui manque ainsi ne part jamais comme une suppression.
   */
  withheld: boolean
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
