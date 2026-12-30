import { describe, expect, it, vi } from 'vitest'
import { createNav, memoryHistory, type NavHistory, type Route } from '@phone/lib/nav'

const home: Route = { page: 'section', section: 'home' }
const film: Route = { page: 'movie', id: 7, sourceId: 'b' }

/** Comme un navigateur : `back()` n'aboutit qu'après coup. */
function slowHistory(): NavHistory & { settle(): void } {
  const inner = memoryHistory()
  const waiting: (() => void)[] = []
  return {
    get state() {
      return inner.state
    },
    get length() {
      return inner.length
    },
    pushState: inner.pushState,
    replaceState: inner.replaceState,
    onPop: inner.onPop,
    back: () => void waiting.push(inner.back),
    settle: () => waiting.splice(0).forEach((run) => run())
  }
}

describe('navigation', () => {
  it('ouvre l’accueil', () => {
    expect(createNav(memoryHistory()).current()).toMatchObject({
      route: home,
      sheet: null,
      scrollTop: 0,
      section: 'home'
    })
  })

  it('retour ferme la feuille avant de quitter la page', () => {
    const nav = createNav(memoryHistory())
    nav.push(film)
    nav.openSheet('target')
    expect(nav.current()).toMatchObject({ route: film, sheet: { name: 'target' } })
    nav.back()
    expect(nav.current()).toMatchObject({ route: film, sheet: null })
    nav.back()
    expect(nav.current().route).toEqual(home)
  })

  it('le bouton Retour du téléphone fait la même chose', () => {
    const history = memoryHistory()
    const nav = createNav(history)
    nav.push(film)
    nav.openSheet('category', { kind: 'movie' })
    expect(nav.current().sheet).toEqual({ name: 'category', data: { kind: 'movie' } })
    history.back()
    expect(nav.current()).toMatchObject({ route: film, sheet: null })
    history.back()
    expect(nav.current().route).toEqual(home)
  })

  it('garde ce que la page retient avec son entrée, et rien pour une autre visite', () => {
    const history = memoryHistory()
    const nav = createNav(history)
    const heard = vi.fn()
    nav.push(film)
    nav.subscribe(heard)
    nav.keep({ season: 1 })
    expect(heard).toHaveBeenCalledTimes(1)
    expect(createNav(history).current().kept).toEqual({ season: 1 })
    nav.back()
    expect(nav.current().kept).toBeUndefined()
    history.forward()
    expect(nav.current().kept).toEqual({ season: 1 })
    nav.back()
    nav.push(film)
    expect(nav.current().kept).toBeUndefined()
  })

  it('… aussi écrit pendant qu’une feuille est ouverte', () => {
    const history = memoryHistory()
    const nav = createNav(history)
    nav.push(film)
    nav.keep({ season: 1 })
    nav.openSheet('target')
    expect(nav.current().kept).toEqual({ season: 1 })
    nav.keep({ season: 2 })
    nav.back()
    expect(nav.current()).toMatchObject({ sheet: null, kept: { season: 2 } })
    expect(createNav(history).current().kept).toEqual({ season: 2 })
  })

  it('… mais pas pendant un retour, qui viserait une autre page', () => {
    const history = slowHistory()
    const nav = createNav(history)
    nav.push(film)
    nav.back()
    nav.keep({ season: 1 })
    history.settle()
    expect(nav.current().kept).toBeUndefined()
  })

  it('rend la hauteur de défilement de la page précédente', () => {
    const nav = createNav(memoryHistory())
    nav.setScroll(840)
    nav.push(film)
    expect(nav.current().scrollTop).toBe(0)
    nav.setScroll(120)
    nav.back()
    expect(nav.current()).toMatchObject({ route: home, scrollTop: 840 })
  })

  it('une feuille ne fait pas bouger la page', () => {
    const nav = createNav(memoryHistory())
    nav.setScroll(300)
    const { pageId } = nav.current()
    nav.openSheet('menu')
    expect(nav.current()).toMatchObject({ pageId, scrollTop: 300 })
    nav.back()
    expect(nav.current()).toMatchObject({ pageId, scrollTop: 300 })
  })

  it('garde la hauteur atteinte depuis, quand une feuille se rouvre puis se ferme', () => {
    const history = memoryHistory()
    const nav = createNav(history)
    nav.setScroll(300)
    nav.openSheet('menu')
    nav.back()
    nav.setScroll(900)
    history.forward()
    expect(nav.current()).toMatchObject({ sheet: { name: 'menu' }, scrollTop: 900 })
    nav.back()
    expect(nav.current()).toMatchObject({ sheet: null, scrollTop: 900 })
  })

  it('changer de rubrique ne remplit pas l’historique', () => {
    const history = memoryHistory()
    const nav = createNav(history)
    const before = history.length
    nav.setScroll(500)
    for (const section of ['movies', 'series', 'live', 'mine'] as const) {
      nav.push({ page: 'section', section })
      expect(nav.current()).toMatchObject({ section, scrollTop: 0 })
    }
    expect(history.length).toBe(before)
  })

  it('se souvient de la rubrique quittée', () => {
    const nav = createNav(memoryHistory())
    nav.push({ page: 'section', section: 'live' })
    nav.push({ page: 'search' })
    expect(nav.current().section).toBe('live')
  })

  it('une autre version prend la place de la fiche : Retour mène où celle-ci menait', () => {
    const nav = createNav(memoryHistory())
    nav.push(film)
    const before = nav.current().pageId
    nav.replace({ page: 'movie', id: 8, sourceId: 'a' })
    expect(nav.current()).toMatchObject({ route: { id: 8, sourceId: 'a' }, scrollTop: 0 })
    expect(nav.current().pageId, 'une autre page, qui ne garde rien').not.toBe(before)
    nav.back()
    expect(nav.current().route).toEqual(home)
  })

  it('une feuille en remplace une autre, et une page remplace la feuille', () => {
    const history = memoryHistory()
    const nav = createNav(history)
    nav.openSheet('menu')
    const { length } = history
    nav.openSheet('sources')
    expect(history.length).toBe(length)
    nav.push(film)
    expect(history.length).toBe(length)
    expect(nav.current()).toMatchObject({ route: film, sheet: null })
    nav.back()
    expect(nav.current()).toMatchObject({ route: home, sheet: null })
  })

  it('reprend au milieu de l’historique après un rechargement', () => {
    const history = memoryHistory()
    const before = createNav(history)
    before.setScroll(840)
    before.push(film)
    before.setScroll(60)
    before.openSheet('target')
    before.save()

    const nav = createNav(history)
    expect(nav.current()).toMatchObject({ route: film, scrollTop: 60, sheet: { name: 'target' } })
    nav.back()
    expect(nav.current()).toMatchObject({ route: film, sheet: null })
    nav.back()
    expect(nav.current()).toMatchObject({ route: home, scrollTop: 840 })
  })

  it('n’accepte pas un état laissé par une autre page', () => {
    for (const foreign of [{ tvSheet: true }, 'x', { zapp: 1, route: { page: 'disparue' } }]) {
      const history = memoryHistory()
      history.replaceState(foreign)
      expect(createNav(history).current()).toMatchObject({ route: home, sheet: null })
    }
  })

  it('ne quitte pas l’app depuis la première page', () => {
    const history = memoryHistory()
    const back = vi.spyOn(history, 'back')
    createNav(history).back()
    expect(back).not.toHaveBeenCalled()
  })

  it('deux appuis rapides ne reculent que d’un pas', () => {
    const history = slowHistory()
    const nav = createNav(history)
    nav.push(film)
    nav.openSheet('target')
    nav.back()
    nav.back()
    history.settle()
    expect(nav.current()).toMatchObject({ route: film, sheet: null })
  })

  it('ouvre après coup ce qui est demandé pendant un retour', () => {
    const history = slowHistory()
    const nav = createNav(history)
    nav.openSheet('target')
    nav.back()
    nav.push(film)
    nav.openSheet('category')
    history.settle()
    expect(nav.current()).toMatchObject({ route: film, sheet: { name: 'category' } })
    nav.back()
    history.settle()
    nav.back()
    history.settle()
    expect(nav.current()).toMatchObject({ route: home, sheet: null })
  })

  it('prévient les abonnés, sauf pour un simple défilement', () => {
    const nav = createNav(memoryHistory())
    const listener = vi.fn()
    const stop = nav.subscribe(listener)
    nav.setScroll(10)
    expect(listener).not.toHaveBeenCalled()
    nav.push(film)
    nav.back()
    expect(listener).toHaveBeenCalledTimes(2)
    stop()
    nav.push(film)
    expect(listener).toHaveBeenCalledTimes(2)
  })
})
