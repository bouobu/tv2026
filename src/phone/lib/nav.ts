/**
 * Où l'on est dans la page. Chaque page ou feuille ouverte est une entrée de
 * l'historique du navigateur : le bouton Retour, le geste du bord de l'écran et
 * un rechargement marchent sans rien d'autre. L'adresse ne change jamais.
 */
import { useSyncExternalStore } from 'react'

export type Section = 'home' | 'movies' | 'series' | 'live' | 'mine'

export type Route =
  | { page: 'section'; section: Section }
  /**
   * `latest` : une carte, qui ouvre la copie du titre regardée en dernier. `scope` : les
   * sources de la liste d'où l'on vient, si ce ne sont pas celles choisies pour la page.
   */
  | { page: 'movie'; id: number; sourceId?: string; latest?: boolean; scope?: string }
  /** `episodeId` : celui à proposer, venu d'une reprise. */
  | {
      page: 'series'
      id: number
      sourceId?: string
      latest?: boolean
      scope?: string
      episodeId?: number
    }
  | { page: 'libraryMovie'; libraryId: number }
  | { page: 'librarySeries'; key: string }
  | { page: 'search' }
  | { page: 'remote' }
  | { page: 'player' }

export type SheetName =
  'target' | 'menu' | 'sources' | 'refresh' | 'feedback' | 'power' | 'category' | 'more' | 'vlc'

export interface NavView {
  route: Route
  sheet: { name: SheetName; data?: unknown } | null
  /** Hauteur à rendre à la page quand on y arrive. */
  scrollTop: number
  /** La dernière rubrique ouverte, aussi depuis une fiche ou la recherche. */
  section: Section
  /** Change avec la page, pas quand une feuille s'ouvre ou se ferme. */
  pageId: string
  /** Ce que la page retient d'une visite : voir `keep`. */
  kept?: unknown
}

export interface Nav {
  /** Ouvre une page. D'une rubrique à l'autre, l'entrée est remplacée. */
  push(route: Route): void
  /** Ouvre une page à la place de celle-ci : Retour mène où celle-ci menait. */
  replace(route: Route): void
  /** Ouvre une feuille, à la place de celle déjà ouverte. `data` : valeurs copiables, sans fonction. */
  openSheet(name: SheetName, data?: unknown): void
  /** Ferme la feuille, sinon revient à la page précédente. */
  back(): void
  current(): NavView
  subscribe(listener: () => void): () => void
  /**
   * Retient des valeurs copiables avec cette entrée de l'historique : la page les
   * retrouve par Retour, Suivant ou un rechargement ; une nouvelle visite, non.
   */
  keep(kept: unknown): void
  /** Retient la hauteur de la page affichée, sans prévenir les abonnés. */
  setScroll(top: number): void
  /** Écrit la hauteur dans l'historique, avant que la page ne disparaisse. */
  save(): void
}

/** Ce qu'on utilise de l'historique du navigateur. */
export interface NavHistory {
  readonly state: unknown
  readonly length: number
  pushState(state: unknown): void
  replaceState(state: unknown): void
  back(): void
  onPop(listener: (state: unknown) => void): void
}

interface Entry extends NavView {
  zapp: 1
  /** Nombre d'entrées à nous derrière celle-ci. */
  depth: number
}

const PAGES: Record<Route['page'], true> = {
  section: true,
  movie: true,
  series: true,
  libraryMovie: true,
  librarySeries: true,
  search: true,
  remote: true,
  player: true
}

let lastId = 0
/** Unique aussi après un rechargement, quand le compteur repart de zéro. */
const newId = (): string => `${Date.now().toString(36)}-${++lastId}`

function rootEntry(): Entry {
  return {
    zapp: 1,
    depth: 0,
    route: { page: 'section', section: 'home' },
    sheet: null,
    scrollTop: 0,
    section: 'home',
    pageId: newId()
  }
}

/** Un état d'une autre page, ou d'une version qui avait d'autres pages, est ignoré. */
function readEntry(state: unknown): Entry | null {
  const entry = state as Partial<Entry> | null
  if (typeof entry !== 'object' || entry?.zapp !== 1) return null
  return entry.route && Object.keys(PAGES).includes(entry.route.page) ? (entry as Entry) : null
}

export function createNav(history: NavHistory): Nav {
  const listeners = new Set<() => void>()
  let entry = readEntry(history.state) ?? rootEntry()
  /** Un retour est demandé et le navigateur n'a pas encore répondu. */
  let leaving = false
  let queue: (() => void)[] = []

  const notify = (): void => listeners.forEach((listener) => listener())

  history.replaceState(entry)
  history.onPop((state) => {
    const next = readEntry(state) ?? rootEntry()
    // Une feuille s'ouvre ou se ferme : la page est restée où l'utilisateur l'a laissée.
    if (next.pageId === entry.pageId) {
      const { scrollTop, kept } = entry
      entry = { ...next, scrollTop, kept }
      history.replaceState(entry)
    } else entry = next
    leaving = false
    notify()
    const waiting = queue
    queue = []
    waiting.forEach((run) => run())
  })

  /** Pendant un retour, écrire dans l'historique viserait la mauvaise entrée. */
  const whenSettled = (run: () => void): void => {
    if (leaving) queue.push(run)
    else run()
  }

  const go = (
    next: Pick<Entry, 'route' | 'sheet' | 'scrollTop' | 'pageId' | 'kept'>,
    replace: boolean
  ) => {
    const section = next.route.page === 'section' ? next.route.section : entry.section
    if (!replace) history.replaceState(entry)
    entry = { zapp: 1, ...next, section, depth: entry.depth + (replace ? 0 : 1) }
    if (replace) history.replaceState(entry)
    else history.pushState(entry)
    notify()
  }

  return {
    push(route) {
      whenSettled(() => {
        const sideways = route.page === 'section' && entry.route.page === 'section'
        go({ route, sheet: null, scrollTop: 0, pageId: newId() }, sideways || entry.sheet !== null)
      })
    },
    replace(route) {
      whenSettled(() => go({ route, sheet: null, scrollTop: 0, pageId: newId() }, true))
    },
    openSheet(name, data) {
      whenSettled(() => {
        const { route, scrollTop, pageId, kept } = entry
        const sheet = data === undefined ? { name } : { name, data }
        go({ route, scrollTop, pageId, kept, sheet }, entry.sheet !== null)
      })
    },
    back() {
      if (leaving || entry.depth === 0) return
      leaving = true
      history.back()
    },
    current: () => entry,
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    keep(kept) {
      // Un retour est en route : l'entrée affichée n'est déjà plus la bonne.
      if (leaving) return
      entry = { ...entry, kept }
      history.replaceState(entry)
      notify()
    },
    setScroll(scrollTop) {
      entry = { ...entry, scrollTop }
    },
    save() {
      if (!leaving) history.replaceState(entry)
    }
  }
}

function browserHistory(): NavHistory {
  const { history, location } = window
  return {
    get state() {
      return history.state
    },
    get length() {
      return history.length
    },
    // Sans paramètres : l'icône d'accueil ouvre l'app avec un jeton d'appairage.
    replaceState: (state) => history.replaceState(state, '', location.pathname),
    pushState: (state) => history.pushState(state, '', location.pathname),
    back: () => history.back(),
    onPop: (listener) => window.addEventListener('popstate', (e) => listener(e.state))
  }
}

/** Un historique sans navigateur, pour les tests. */
export function memoryHistory(): NavHistory & { forward(): void } {
  const states: unknown[] = [null]
  const listeners: ((state: unknown) => void)[] = []
  let index = 0
  const move = (step: number): void => {
    if (index + step < 0 || index + step >= states.length) return
    index += step
    listeners.forEach((listener) => listener(states[index]))
  }
  /** Comme le vrai historique, qui garde une copie. */
  const copy = (state: unknown): unknown => JSON.parse(JSON.stringify(state))
  return {
    get state() {
      return states[index]
    },
    get length() {
      return states.length
    },
    pushState(state) {
      states.splice(++index, states.length, copy(state))
    },
    replaceState(state) {
      states[index] = copy(state)
    },
    back: () => move(-1),
    forward: () => move(1),
    onPop: (listener) => void listeners.push(listener)
  }
}

/** La navigation de la page, utilisable aussi hors de React. */
export const nav = createNav(typeof window === 'undefined' ? memoryHistory() : browserHistory())

export function useNav(): Nav & NavView {
  const view = useSyncExternalStore(nav.subscribe, nav.current, nav.current)
  return { ...nav, ...view }
}
