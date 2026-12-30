/**
 * The TV app (tizen-app/js, shared by Samsung Tizen and LG webOS) with several providers on
 * the PC: two of them may give the same number to two titles, so what the TV asks, plays,
 * stars, downloads and saves says the source of the title on screen.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

const read = (f: string): string => fs.readFileSync(path.resolve(__dirname, '../..', f), 'utf8')
const APP = read('tizen-app/js/app.js')
/** Each brand has its own player, with its own way of saving the position. */
const PLAYERS = ['tizen-app/js/avplay.js', 'webos-app/js/player-webos.js']

type Json = Record<string, unknown>
interface El {
  innerHTML: string
  onclick: (() => unknown) | null
  click: () => Promise<void>
  querySelectorAll: (selector: string) => El[]
  [k: string]: unknown
}

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

/** What took the focus, in order. */
const focused: Record<string, string>[] = []

/** Just enough of a page: buttons are found again in the HTML the app wrote. */
function makeEl(attrs: Record<string, string> = {}): El {
  let html = ''
  let tags: { attrs: Record<string, string>; el: El }[] = []
  const all = (selector: string): El[] =>
    tags
      .filter(({ attrs: a }) =>
        selector.split(',').some((part) => {
          const one = part.trim()
          const attr = /^\[([\w-]+)(?:="(.*)")?\]$/.exec(one)
          if (attr) return attr[2] === undefined ? attr[1]! in a : a[attr[1]!] === attr[2]
          return one
            .split('.')
            .filter(Boolean)
            .every((c) => (a['class'] ?? '').split(' ').includes(c))
        })
      )
      .map((t) => t.el)
  const el: El = {
    get innerHTML() {
      return html
    },
    set innerHTML(value: string) {
      html = value
      tags = [...value.matchAll(/<button([^>]*)>/g)].map(([, text]) => {
        const own = Object.fromEntries(
          [...text!.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, k, v]) => [k!, v!])
        )
        return { attrs: own, el: makeEl(own) }
      })
    },
    onclick: null,
    async click() {
      await el.onclick!.call(el)
      await settle()
    },
    getAttribute: (name: string) => attrs[name] ?? null,
    querySelectorAll: all,
    querySelector: (selector: string) => all(selector)[0] ?? null,
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    style: {},
    focus() {
      focused.push(attrs)
    },
    contains: () => false,
    scrollIntoView() {}
  }
  return el
}

/** The catalogue and detail pages of the real app.js; `answers` by path, without its query. */
function tv(answers: Record<string, unknown>) {
  const start = APP.indexOf('  function el(id)')
  const end = APP.indexOf('/* --- Samsung TV remote keyboard events --- */')
  const state = APP.slice(APP.indexOf('  var S = {'), start)
  expect(start).toBeGreaterThan(0)
  expect(end).toBeGreaterThan(start)
  const els = new Map<string, El>()
  const el = (id: string): El => {
    if (!els.has(id)) els.set(id, makeEl())
    return els.get(id)!
  }
  // The guide's results are written in a box of the page: their buttons are the page's too.
  const page = el('contentScroll')
  const own = page.querySelectorAll
  page.querySelectorAll = (selector) => [
    ...own(selector),
    ...el('tvGuideOut').querySelectorAll(selector)
  ]
  const asked: string[] = []
  const pc = { off: false }
  const posted: [string, Json][] = []
  const play = vi.fn()
  let direct = false
  const window = {
    addEventListener() {},
    TV2026Player: { play, isActive: () => false },
    TV2026Xtream: null,
    TV2026Api: {
      loadConfig: () => null,
      isDirectMode: () => direct,
      hasDirectConfig: () => true,
      setMode: (mode: string) => void (direct = mode === 'direct'),
      get: async (url: string) => {
        asked.push(url)
        if (!direct && pc.off)
          throw Object.assign(new Error('PC injoignable'), { networkError: true })
        return structuredClone(answers[url.split('?')[0]!] ?? {})
      },
      post: async (url: string, body: Json) => {
        posted.push([url, body])
        return { ok: true, favorite: body['favorite'], added: 1 }
      }
    }
  }
  const { loadSection, S } = new Function(
    'window',
    'document',
    'localStorage',
    'setInterval',
    'setTimeout',
    `${state}${APP.slice(start, end)}\nreturn { loadSection: loadSection, S: S }`
  )(
    window,
    { getElementById: el, body: { contains: () => false }, activeElement: null },
    { getItem: () => null, setItem() {}, removeItem() {} },
    () => 0,
    () => 0
  ) as {
    loadSection: (section: string, reset: boolean) => Promise<void>
    S: { detailOpen: boolean }
  }
  return {
    el,
    posted,
    play,
    pc,
    pageOpen: () => S.detailOpen,
    standalone: () => direct,
    /** What was asked about one title. */
    titles: () => asked.filter((u) => /^\/api\/(movie|series)\?/.test(u)),
    open: async (section: string) => {
      await loadSection(section, true)
      await settle()
    },
    cards: (selector: string) => el('contentScroll').querySelectorAll(selector),
    panel: (selector: string) => el('detailPanel').querySelectorAll(selector)
  }
}

const film = (id: number, sourceId?: string): Json => ({
  id,
  ...(sourceId ? { sourceId } : {}),
  title: 'Dune',
  image: null
})
const EPISODES = [301, 302].map((id, i) => ({
  id,
  season: 1,
  episodeNum: i + 1,
  title: `E${i + 1}`,
  durationSecs: 1500,
  resumeSecs: 0,
  watched: false,
  local: false
}))
const SERIES = {
  ...film(3, 'b'),
  favorite: false,
  seasons: [{ seasonNumber: 1, name: null, episodes: EPISODES }]
}

describe('the TV app says the source of a title', () => {
  it('opens, plays, stars and downloads a film of the second provider', async () => {
    const t = tv({
      '/api/browse': { items: [film(7, 'a'), film(7, 'b')], total: 2, categories: [] },
      '/api/movie': { ...film(7, 'b'), resumeSecs: 60, favorite: false, local: false }
    })
    await t.open('movies')
    await t.cards('.poster-card')[1]!.click()
    expect(t.titles()).toEqual(['/api/movie?id=7&sourceId=b&latest=1'])

    await t.el('dPlay').click()
    await t.el('dStart').click()
    for (const [payload] of t.play.mock.calls) {
      expect(payload).toEqual({ type: 'movie', id: 7, sourceId: 'b' })
    }
    expect(t.play).toHaveBeenCalledTimes(2)
    await t.el('dFav').click()
    await t.el('dDl').click()
    expect(t.posted.map(([url, body]) => [url, body['id'], body['sourceId']])).toEqual([
      ['/api/favorite', 7, 'b'],
      ['/api/download', 7, 'b']
    ])
  })

  it('does the same for a series, its episodes and the ones that follow', async () => {
    const t = tv({
      '/api/browse': { items: [film(3, 'b')], total: 1, categories: [] },
      '/api/series': SERIES
    })
    await t.open('series')
    await t.cards('.poster-card')[0]!.click()
    expect(t.titles()).toEqual(['/api/series?id=3&sourceId=b&latest=1'])
    await t.panel('[data-ep-idx]')[0]!.click()
    const [payload, opts] = t.play.mock.calls[0]!
    expect(payload).toEqual({ type: 'episode', id: 301, seriesId: 3, sourceId: 'b' })
    expect(opts.nextEp.payload).toEqual({ type: 'episode', id: 302, seriesId: 3, sourceId: 'b' })
    await t.panel('[data-ep-dl]')[1]!.click()
    await t.el('sFav').click()
    await t.el('sDlSeason').click()
    expect(t.posted.map(([url, body]) => [url, body['kind'], body['sourceId']])).toEqual([
      ['/api/download', 'series', 'b'],
      ['/api/favorite', 'series', 'b'],
      ['/api/download', 'season', 'b']
    ])
  })

  it('resumes the right one of two titles of the same number, and channels too', async () => {
    const resume = (sourceId: string): Json => ({
      kind: 'series',
      id: 9,
      seriesId: 3,
      sourceId,
      title: `Dark ${sourceId}`,
      image: null,
      positionSecs: 50,
      durationSecs: 1500
    })
    const t = tv({
      '/api/resume': {
        items: [resume('a'), resume('b'), { kind: 'live', ...film(4, 'b') }]
      }
    })
    await t.open('resume')
    await t.cards('.poster-card')[1]!.click()
    expect(t.play.mock.calls[0]).toEqual([
      { type: 'episode', id: 9, seriesId: 3, sourceId: 'b' },
      { title: 'Dark b', startSecs: 50 }
    ])
    await t.cards('[data-live-id]')[0]!.click()
    expect(t.play.mock.calls[1]![0]).toEqual({ type: 'live', id: 4, sourceId: 'b' })
  })

  it('shows and plays the banner of the home page from its source', async () => {
    const t = tv({
      '/api/resume': { items: [] },
      '/api/browse': { items: [film(7, 'b')], total: 1 },
      '/api/movie': { ...film(7, 'b'), plot: 'x' }
    })
    await t.open('home')
    await t.el('heroPlay').click()
    expect(t.play.mock.calls[0]![0]).toEqual({ type: 'movie', id: 7, sourceId: 'b' })
    await t.el('heroInfo').click()
    expect(t.titles()).toEqual([
      '/api/movie?id=7&sourceId=b',
      '/api/movie?id=7&sourceId=b&latest=1'
    ])
  })

  it('resumes an episode from the home page, by its banner or its card, from its source', async () => {
    const episode = {
      kind: 'series',
      id: 301,
      seriesId: 3,
      sourceId: 'b',
      title: 'Dark',
      image: null,
      positionSecs: 50,
      durationSecs: 1500
    }
    const t = tv({
      '/api/resume': { items: [episode] },
      '/api/browse': { items: [], total: 0 },
      '/api/series': SERIES
    })
    await t.open('home')
    await t.el('heroPlay').click()
    await t.cards('.wide-card')[0]!.click()
    const wanted = [
      { type: 'episode', id: 301, seriesId: 3, sourceId: 'b' },
      { title: 'Dark', startSecs: 50 }
    ]
    expect(t.play.mock.calls).toEqual([wanted, wanted])
    await t.el('heroInfo').click()
    expect(t.titles()).toEqual(['/api/series?id=3&sourceId=b'])
  })

  it('plays a channel found in the guide from its source', async () => {
    const t = tv({
      '/api/guide/search': {
        hits: [{ title: 'Journal', startSecs: 0, endSecs: 60, channels: [film(4, 'b')] }]
      }
    })
    await t.open('guide')
    await t.el('tvGuideOut').querySelectorAll('[data-gchip]')[0]!.click()
    await t.cards('[data-live-id]')[0]!.click()
    expect(t.play.mock.calls[0]![0]).toEqual({ type: 'live', id: 4, sourceId: 'b' })
  })

  it('closes the page of a title when the TV goes on without the PC', async () => {
    const t = tv({
      '/api/browse': { items: [film(7, 'a')], total: 90, categories: [] },
      '/api/movie': { ...film(7, 'a'), favorite: false, local: false }
    })
    await t.open('movies')
    await t.cards('.poster-card')[0]!.click()
    expect(t.pageOpen()).toBe(true)
    // « Afficher plus » does not get its answer while the page is open.
    t.pc.off = true
    await t.el('tvLoadMore').click()
    await settle()
    expect([t.standalone(), t.pageOpen()]).toEqual([true, false])
  })

  it('opens the starred copy, not the one watched last', async () => {
    const t = tv({
      '/api/favorites': { movies: [film(7, 'b')], series: [film(3, 'b')], live: [] },
      '/api/movie': film(7, 'b'),
      '/api/series': SERIES
    })
    await t.open('favorites')
    await t.cards('.poster-card')[0]!.click()
    await t.cards('.poster-card')[1]!.click()
    expect(t.titles()).toEqual(['/api/movie?id=7&sourceId=b', '/api/series?id=3&sourceId=b'])
  })

  it('shows the copy the PC answers with, and opens the version picked', async () => {
    const versions = (a: number, b: number): Json[] => [
      { id: a, sourceId: 'a', label: 'FR · 4K', current: false },
      { id: b, sourceId: 'b', label: 'VOSTFR · HD', current: true }
    ]
    const t = tv({
      '/api/browse': { items: [{ ...film(7, 'a'), versionCount: 2 }], total: 1, categories: [] },
      // Watched last: not the card's own copy.
      '/api/movie': { ...film(8, 'b'), versions: versions(7, 8) },
      '/api/series': { ...SERIES, versions: versions(5, 3) }
    })
    await t.open('movies')
    expect(t.el('contentScroll').innerHTML).toContain('2 versions')
    await t.cards('.poster-card')[0]!.click()
    await t.el('dPlay').click()
    expect(t.play.mock.calls[0]![0]).toEqual({ type: 'movie', id: 8, sourceId: 'b' })
    await t.el('dFav').click()
    expect(t.posted[0]![1]).toMatchObject({ id: 8, sourceId: 'b' })
    expect(t.panel('[data-ver]').map((b) => b['getAttribute'])).toHaveLength(2)
    await t.panel('[data-ver="1"]')[0]!.click()
    expect(t.titles(), 'the one on screen').toHaveLength(1)
    await t.panel('[data-ver="0"]')[0]!.click()
    expect(t.titles()[1]).toBe('/api/movie?id=7&sourceId=a')
    expect(focused.at(-1), 'the focus stays on the picker').toMatchObject({ 'data-ver': '0' })

    await t.open('series')
    await t.cards('.poster-card')[0]!.click()
    // Shown by the PC under another number than the card's.
    await t.panel('[data-ep-idx]')[0]!.click()
    expect(t.play.mock.calls[1]![0]).toMatchObject({ seriesId: 3, sourceId: 'b' })
    await t.el('sFav').click()
    expect(t.posted.at(-1)![1]).toMatchObject({ kind: 'series', id: 3, sourceId: 'b' })
    await t.panel('[data-ver="0"]')[0]!.click()
    expect(t.titles()[3]).toBe('/api/series?id=5&sourceId=a')
    expect(focused.at(-1)).toMatchObject({ 'data-ver': '0' })
  })

  it('resumes on the copy left off, not the one watched last', async () => {
    const left = { kind: 'movie', ...film(7, 'a'), positionSecs: 60, durationSecs: 6000 }
    const t = tv({
      '/api/resume': { items: [left] },
      '/api/browse': { items: [], total: 0, categories: [] },
      '/api/movie': film(7, 'a')
    })
    await t.open('home')
    await t.cards('.wide-card')[0]!.click()
    await t.open('resume')
    await t.cards('.poster-card')[0]!.click()
    expect(new Set(t.titles())).toEqual(new Set(['/api/movie?id=7&sourceId=a']))
    expect(t.titles().length).toBeGreaterThanOrEqual(2)
  })

  it('offers no version for a title that has one copy', async () => {
    const t = tv({
      '/api/browse': { items: [film(7, 'b')], total: 1, categories: [] },
      '/api/movie': { ...film(7, 'b'), versions: [] }
    })
    await t.open('movies')
    await t.cards('.poster-card')[0]!.click()
    expect(t.panel('[data-ver]')).toEqual([])
  })

  it('says nothing of a source when there is none (TV mode)', async () => {
    const t = tv({
      '/api/browse': { items: [film(7)], total: 1, categories: [] },
      '/api/movie': { ...film(7), favorite: false, local: false }
    })
    await t.open('movies')
    await t.cards('.poster-card')[0]!.click()
    expect(t.titles()).toEqual(['/api/movie?id=7'])
    await t.el('dPlay').click()
    expect(t.play.mock.calls[0]![0]).toEqual({ type: 'movie', id: 7 })
  })

  it.each(PLAYERS)('saves the position under the source being played: %s', (file) => {
    const player = read(file)
    const from = player.indexOf('  function syncProgress(force)')
    const to = player.indexOf('\n  }\n', from) + 5
    expect(from).toBeGreaterThan(0)
    const post = vi.fn(async () => ({}))
    const state = {
      active: true,
      hasPlayed: true,
      live: false,
      payload: { type: 'movie', id: 7, sourceId: 'b' },
      lastProgressSentAt: 0,
      positionSecs: 90,
      durationSecs: 6000,
      title: 'Dune'
    }
    new Function('state', 'window', `${player.slice(from, to)}\nsyncProgress(true)`)(state, {
      TV2026Api: { post }
    })
    expect(post).toHaveBeenCalledWith(
      '/api/progress',
      expect.objectContaining({ type: 'movie', id: 7, sourceId: 'b', positionSecs: 90 }),
      6000
    )
  })
})
