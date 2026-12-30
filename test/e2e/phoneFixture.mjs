/**
 * Un PC inventé pour essayer la page « Zapp » du téléphone : un serveur Node qui
 * sert `out/phone` et répond à toutes les routes de `src/shared/types/phoneApi.ts`.
 * Aucun vrai titre, fournisseur, adresse ni identifiant.
 *
 * La CSP et la lecture du dossier viennent du vrai `phoneBundle.ts` (Node retire
 * les types tout seul, dès la 22.18) : elles ne peuvent pas s'en écarter.
 */
/* global console, Buffer, URL, structuredClone */
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { loadPhoneBundle, PHONE_CSP } from '../../src/main/remoteServer/phoneBundle.ts'

/**
 * Les réponses des lectures, avec les types que la page attend.
 * @typedef {{
 *   '/api/state': () => import('../../src/shared/types/phoneApi').PhoneState,
 *   '/api/resume': () => import('../../src/shared/types/phoneApi').ResumeResponse,
 *   '/api/library': () => import('../../src/shared/types/phoneApi').LibraryResponse,
 *   '/api/favorites': () => import('../../src/shared/types/phoneApi').FavoritesResponse,
 *   '/api/browse': (query: URLSearchParams) => import('../../src/shared/types/phoneApi').BrowseResponse,
 *   '/api/search': (query: URLSearchParams) => import('../../src/shared/types/phoneApi').SearchResponse,
 *   '/api/guide/search': () => import('../../src/shared/types/phoneApi').GuideSearchResponse,
 *   '/api/for-you': () => import('../../src/shared/types/phoneApi').ForYouResponse,
 *   '/api/live/now': () => import('../../src/shared/types/phoneApi').LiveNowResponse,
 *   '/api/movie': (query: URLSearchParams) => import('../../src/shared/types/phoneApi').MovieDetail,
 *   '/api/series': (query: URLSearchParams) => import('../../src/shared/types/phoneApi').SeriesDetail
 * }} Reads
 */

const PHONE_OUT = fileURLToPath(new URL('../../out/phone', import.meta.url))
export { PHONE_CSP }

/** L'étiquette de langue du serveur (`languageBadgeLabel`) ; le catalogue inventé garde le filtre. */
const langBadge = ({ lang, subFr }) =>
  ({ fr: 'VF', multi: 'MULTI', vo: subFr ? 'VOSTFR' : 'VO' })[lang] ?? null

/** Les actions que `RemoteServer` accepte. */
const NAV_ACTIONS = new Set(['up', 'down', 'left', 'right', 'ok', 'back', 'home'])
const TV_ACTIONS = new Set([
  'toggle',
  'pause',
  'resume',
  'stop',
  'seek',
  'seekDelta',
  'cycleAudio',
  'cycleSubtitle',
  'resync',
  'toggleLiveSync',
  'next'
])
/** Celles du PC sans valeur ni effet sur l'état inventé. */
const PC_ACTIONS = new Set([
  'toggle',
  'pause',
  'resume',
  'stop',
  'cycleAudio',
  'cycleSubtitle',
  'next',
  'previous'
])

/** Les refus de `RemoteServer`, mot pour mot. */
export const REFUSALS = {
  tvUsesPc: {
    status: 409,
    error:
      'La TV utilise déjà la connexion IPTV. Arrête la lecture sur la TV, ou télécharge la vidéo pour regarder à deux en même temps.'
  },
  tvUsesSource: {
    status: 409,
    error:
      'La TV utilise déjà cette connexion IPTV. Arrête la lecture sur la TV, télécharge la vidéo ou utilise ta deuxième source.'
  },
  tvUsesConversion: {
    status: 409,
    error:
      'La TV utilise déjà la conversion vidéo du PC. Arrête la lecture sur la TV, ou utilise VLC pour un fichier de la bibliothèque.'
  },
  provider: { status: 502, error: 'Flux indisponible auprès du fournisseur.' },
  noFfmpeg: {
    status: 503,
    error: 'ffmpeg introuvable sur ce PC. Installe ffmpeg ou utilise « Ouvrir dans VLC ».'
  },
  noFolder: {
    status: 400,
    error: 'Aucun dossier de téléchargement configuré dans TV2026 (Réglages → Téléchargements).'
  },
  noAccount: { status: 400, error: 'Aucun identifiant IPTV configuré.' },
  internal: { status: 500, error: 'Erreur interne.' }
}

const MIN = 60
const HOUR = 3600
const now = () => Math.floor(Date.now() / 1000)
/** Sans accents ni casse ni ponctuation, comme la recherche du PC. */
const plain = (text) =>
  text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()

/** Les affiches des maquettes. */
const POSTERS = {
  1: '<path fill="#155e57" d="M0 0h100v150H0z"/><circle cx="68" cy="46" r="24" fill="#ffd36e"/><path fill="#0c2b28" d="M0 104l28-34 20 22 22-30 30 40v48H0z"/>',
  2: '<path fill="#ff7a59" d="M0 0h100v150H0z"/><path fill="#5a2a40" d="M14 150V62h30v88zM52 150V36h34v114z"/><path fill="#ffe597" d="M22 74h6v8h-6zM60 50h7v9h-7zM72 74h7v9h-7z"/>',
  3: '<path fill="#3a2f63" d="M0 0h100v150H0z"/><circle cx="50" cy="66" r="34" fill="#f5f2fb"/><circle cx="62" cy="58" r="30" fill="#3a2f63"/><path fill="#ff5c8a" d="M0 122h100v28H0z"/>',
  4: '<path fill="#ffd36e" d="M0 0h100v150H0z"/><path fill="#c02a59" d="M50 24l34 96H16z"/><circle cx="50" cy="88" r="12" fill="#ffd36e"/>'
}

/** 90 caractères, dont un mot très long. */
export const LONG_TITLE =
  'L’extraordinaire et interminable traversée des Hauts Plateaux anticonstitutionnellement vôtre'.slice(
    0,
    90
  )

const LONG_DETAIL =
  'Une raison bien trop longue pour tenir, même sur deux lignes, sous une petite affiche'

const CATEGORIES = [
  'Aventure',
  'Drame',
  'Comédie',
  'Policier',
  'Science-fiction',
  'Horreur',
  'Animation',
  'Documentaire',
  'Thriller',
  'Famille',
  'Western',
  'Histoire',
  'Musique',
  'Romance'
]

/**
 * @param {{ tvOnline?: boolean, tvPlaying?: boolean, pcPlaying?: boolean, longTitles?: boolean, empty?: boolean, pcOnly?: boolean, seasonStops?: boolean, failing?: boolean | string[], mix?: boolean, noGuide?: boolean, extraChannels?: number, orphanEpisode?: boolean, canPowerOff?: boolean, oneSource?: boolean, noRelay?: boolean, hls?: boolean, guide?: boolean, tvPayload?: boolean, counts?: boolean, defaultRows?: boolean, masterId?: string, retryMs?: number }} [options]
 *   `mix` : la page s'ouvre sur les deux sources.
 *   `noGuide` : le guide est vide jusqu'à `endGuideRefresh()`.
 *   `extraChannels` : des chaînes en plus, pour faire défiler « Toutes ».
 *   `pcPlaying` : le PC lit un film.
 *   `canPowerOff` : faux, le PC n'est pas sous Windows. `oneSource` : une seule connexion.
 *   `noRelay` : les retours ne partent pas, le PC donne le lien GitHub.
 *   `orphanEpisode` : la dernière reprise est un épisode sans série, avec son fichier.
 *   `hls` : faux, le PC n'a pas ffmpeg. `guide` : faux, il n'a pas de guide TV.
 *   `tvPayload` : faux, la TV ne dit pas quel titre elle lit.
 *   `counts` : faux, les catégories sont sans nombre de titres.
 *   `defaultRows` : des reprises d'une source « default », que le PC n'a plus.
 *   `masterId` : le nom de la source principale, « default » sur une installation simple.
 *   `retryMs` : le délai de reconnexion annoncé par `/events` ; 2000 sur le vrai PC.
 *   `failing` : toutes les routes `/api/*` sauf `/api/state` échouent (500), ou seulement celles nommées.
 */
export async function startPhoneFixture({
  tvOnline = true,
  tvPlaying = true,
  longTitles = false,
  empty = false,
  pcOnly = false,
  seasonStops = false,
  failing = false,
  pcPlaying = false,
  mix = false,
  noGuide = false,
  extraChannels = 0,
  orphanEpisode = false,
  canPowerOff = true,
  oneSource = false,
  noRelay = false,
  hls = true,
  guide = true,
  tvPayload = true,
  counts = true,
  defaultRows = false,
  masterId = 'a',
  retryMs = 300
} = {}) {
  const bundle = loadPhoneBundle(PHONE_OUT)
  if (!bundle) throw new Error('out/phone est absent : lance « npm run build:phone ».')

  /** Toutes les demandes reçues sur `/api/*`, dans l'ordre. */
  const calls = []
  const streams = new Set()
  const extras = new Map()
  /** Par route, les réponses à donner à la place : voir `answer`. */
  const planned = new Map()
  let refuseEvents = false

  const t = (title) => (longTitles ? LONG_TITLE : title)
  const poster = (n) => (longTitles ? null : `/fixture/poster-${n}.svg`)
  const list = (items) => (empty ? [] : items)

  const connections = [
    { id: 'a', name: 'Principale', isMaster: true, includeInMix: true, maxConnections: 1 },
    {
      id: 'b',
      name: longTitles ? LONG_TITLE : 'Secondaire',
      isMaster: false,
      includeInMix: true,
      maxConnections: 1
    }
  ]
  const sourceName = (id) => (id === 'b' ? { sourceName: connections[1].name } : {})

  // --- Catalogue. Le film 7 existe dans les deux sources : ce sont deux titres. ---
  const movie = (id, sourceId, title, art, extra = {}) => ({
    id,
    sourceId,
    ...sourceName(sourceId),
    title: t(title),
    categoryId: '1',
    categoryName: 'Aventure',
    image: poster(art),
    rating: 7.8,
    year: 2025,
    ext: 'mkv',
    local: false,
    lang: 'fr',
    ...extra
  })
  const movies = list([
    movie(7, 'a', 'La Marée haute', 3, { local: true }),
    // Même id de catégorie que dans « a », sous un autre nom.
    movie(7, 'b', 'Marée noire', 4, { categoryName: 'Jeunesse' }),
    movie(8, 'a', 'Trois Sommets', 4, { rating: 8.1, categoryId: '2', categoryName: 'Drame' }),
    movie(9, 'a', 'Minuit rue Basse', 2, { lang: null }),
    // De quoi charger plusieurs pages : des catégories à chercher, des affiches
    // qui manquent et des titres de 90 caractères.
    ...Array.from({ length: 126 }, (_, i) => {
      const category = i % CATEGORIES.length
      const title = i % 10 === 4 ? LONG_TITLE : `Contre-marée ${i + 1}`
      return movie(100 + i, 'a', title, (i % 4) + 1, {
        categoryId: String(category < 2 ? category + 1 : category + 20),
        categoryName: CATEGORIES[category],
        ...(i % 7 === 3 ? { image: null } : {}),
        ...(i % 9 === 5 ? { lang: 'vo', subFr: true } : {})
      })
    })
  ])
  // « Trois Sommets » a une seconde copie : une carte dans les listes, un choix sur la fiche.
  const otherCopy = movie(88, 'a', 'Trois Sommets', 4, { rating: 8.1 })
  const versionsOf = (m) =>
    m.sourceId === 'a' && (m.id === 8 || m.id === 88)
      ? [
          { id: 8, sourceId: 'a', label: 'FR · 4K', current: m.id === 8 },
          { id: 88, sourceId: 'a', label: 'VOSTFR · HD', current: m.id === 88 }
        ]
      : []
  const serie = (id, sourceId, title, art, extra = {}) => ({
    id,
    sourceId,
    ...sourceName(sourceId),
    title: t(title),
    categoryId: '5',
    categoryName: 'Drame',
    image: poster(art),
    rating: 8.3,
    year: 2024,
    plot: 'Une bergère, un col et un hiver de trop.',
    local: false,
    localEpisodes: 0,
    lang: 'fr',
    ...extra
  })
  const series = list([
    serie(3, 'a', 'Les Hauts Plateaux', 1, { localEpisodes: 1 }),
    serie(4, 'b', 'Quai 9', 2),
    serie(5, 'a', 'Marée basse', 3)
  ])
  const channel = (id, number, title) => ({
    id,
    sourceId: 'a',
    title: t(title),
    categoryId: '9',
    categoryName: 'Général',
    image: null,
    number
  })
  const channels = list([
    channel(201, 1, 'Chaîne Une'),
    channel(207, 7, 'Ciné Sept'),
    channel(212, 12, 'Sport Douze'),
    channel(204, 4, 'Quatre Docs'),
    ...Array.from({ length: extraChannels }, (_, i) =>
      channel(300 + i, 20 + i, `Chaîne ${20 + i}`)
    ),
    // La même chaîne chez l'autre source : seul le nom de la source les distingue.
    { ...channel(201, 1, 'Chaîne Une'), sourceId: 'b', ...sourceName('b') }
  ])
  let guideEmpty = noGuide
  const programmes = [
    ['Le grand journal', 20, 60],
    ['Minuit rue Basse', 45, 105],
    ['Match du soir', 90, 120],
    ['Vivre en altitude', 20, 55]
  ]

  /** Mis en file par la page. */
  const queuedEpisodes = new Set()
  const queuedMovies = new Set()
  const episodes = (season) =>
    ['Le col', 'Neige de juin', 'La bergerie', 'Refuge', 'Avalanche', 'Le retour'].map(
      (title, i) => ({
        id: season * 100 + i + 1,
        season,
        episodeNum: i + 1,
        // Plus long que le nom de la série, que la fiche ne répète pas.
        title: longTitles ? `${title} : ${LONG_TITLE}` : title,
        durationSecs: 50 * MIN,
        resumeSecs: season === 2 && i === 3 ? 1752 : 0,
        watched: season === 1 || i < 3,
        local: season === 2 && i === 4,
        queued: (season === 2 && i === 2) || queuedEpisodes.has(season * 100 + i + 1)
      })
    )

  // --- État, modifié par les commandes reçues. ---
  const favorites = new Set([
    'movie:a:7',
    'movie:a:999',
    'series:a:3',
    ...channels.filter((c) => c.sourceId === 'a').map((c) => `live:a:${c.id}`)
  ])
  /** Un favori que le fournisseur a retiré du catalogue. */
  const gone = list([{ id: 999, sourceId: 'a', title: t('La Dernière Île'), image: null }])
  /** @type {import('../../src/shared/types/phoneApi').TvStatus} */
  const tv = {
    online: tvOnline,
    lastSeenAt: tvOnline ? Date.now() : null,
    player:
      tvOnline && tvPlaying && !empty
        ? {
            active: true,
            state: 'playing',
            title: t('Les Hauts Plateaux'),
            live: false,
            local: false,
            positionSecs: 1752,
            durationSecs: 3136,
            audioTrack: 'Français',
            subtitleTrack: null,
            ...(tvPayload
              ? { payload: { type: 'episode', id: 204, seriesId: 3, sourceId: 'a' } }
              : {})
          }
        : {
            active: false,
            state: 'idle',
            title: '',
            live: false,
            local: false,
            positionSecs: 0,
            durationSecs: 0,
            audioTrack: null,
            subtitleTrack: null
          }
  }
  /** @type {import('../../src/shared/types/player').PlayerStatus} */
  let player = {
    state: 'idle',
    positionSecs: 0,
    durationSecs: null,
    volume: 60,
    muted: false,
    fullscreen: false,
    source: null,
    title: null,
    recording: false,
    ...(pcPlaying
      ? {
          state: /** @type {const} */ ('playing'),
          source: /** @type {const} */ ('stream'),
          title: t('Trois Sommets'),
          positionSecs: 2285,
          durationSecs: 6000,
          audioTrack: 'Français'
        }
      : {})
  }
  /**
   * Le titre lancé d'un téléphone et que le PC lit encore.
   * @type {import('../../src/shared/types/phoneApi').MediaPayload | null}
   */
  let pcPayload = pcPlaying ? { type: 'movie', id: 8, sourceId: 'a' } : null
  /** La conversion en cours : sans `sessionId`, elle se prépare. */
  let conversion = null
  /** @type {import('../../src/shared/types/phoneApi').RefreshState} */
  let refresh = {
    running: false,
    target: null,
    step: null,
    summary: null,
    error: null,
    finishedAt: null
  }

  /** La source principale s'appelle « a » ici et `masterId` sur le réseau. */
  const toWire = (data) =>
    JSON.stringify(data, (key, value) =>
      value === 'a' && (key === 'sourceId' || key === 'id') ? masterId : value
    )
  const fromWire = (source) => (source === masterId ? 'a' : source)
  const eventText = (event, data) => `event: ${event}\ndata: ${toWire(data)}\n\n`
  function sse(event, data) {
    for (const res of streams) res.write(eventText(event, data))
  }

  class HttpError extends Error {
    constructor(status, message) {
      super(message)
      this.status = status
    }
  }
  const needTv = (body) => {
    if (body.target === 'samsung' && !tv.online) {
      throw new HttpError(409, 'La TV est hors ligne. Ouvre Zapp sur la TV, puis réessaie.')
    }
  }
  const find = (items, id, sourceId, message) => {
    const hit = items.find((i) => i.id === id && i.sourceId === (sourceId || 'a'))
    if (!hit) throw new HttpError(404, message)
    return hit
  }
  const inScope = (query) => {
    const source = query.get('source') || 'master'
    return (i) => source === 'mix' || i.sourceId === (source === 'master' ? 'a' : source)
  }
  const titleOf = ({ type, id, seriesId, sourceId }) => {
    if (type === 'movie') return find(movies, id, sourceId, 'Film introuvable.').title
    if (type === 'live') return find(channels, id, sourceId, 'Chaîne introuvable.').title
    if (type === 'episode') {
      // Comme `resolveMediaDescriptor` : un épisode ne se résout que par sa série.
      if (!seriesId) throw new HttpError(400, 'Identifiant de série requis.')
      return find(series, seriesId, sourceId, 'Série introuvable.').title
    }
    return t('Souvenirs de juillet')
  }

  const inLang = (query) => (i) => {
    const audio = query.get('audio')
    const known = ['fr', 'vo', 'multi'].includes(audio)
    return (!known || i.lang === audio) && (query.get('subFr') !== '1' || Boolean(i.subFr))
  }
  /** Le tri demandé, ou celui du type : un tri inconnu ne compte pas. */
  const sortOf = (kind, query) => {
    const recent = { movie: 'addedAt', series: 'lastModified', live: 'number' }[kind]
    const allowed = kind === 'live' ? ['name', recent] : ['name', recent, 'rating', 'year']
    const asked = query.get('sortBy')
    const sortBy = allowed.includes(asked) ? asked : recent
    const dir = query.get('sortDir')
    const natural = sortBy === 'name' || kind === 'live' ? 'asc' : 'desc'
    return { sortBy, sortDir: ['asc', 'desc'].includes(dir) ? dir : natural }
  }
  /** En place. Le catalogue inventé est écrit du plus récent au plus ancien. */
  const sortTitles = (items, sortBy, sortDir) => {
    if (sortBy === 'addedAt' || sortBy === 'lastModified') {
      return sortDir === 'desc' ? items : items.reverse()
    }
    const way = sortDir === 'asc' ? 1 : -1
    return items.sort((a, b) =>
      sortBy === 'name'
        ? way * plain(a.title).localeCompare(plain(b.title), 'fr')
        : way * ((a[sortBy] ?? 0) - (b[sortBy] ?? 0))
    )
  }
  /** Les fichiers du PC, comme `/api/search` les rend. */
  const libraryFiles = () => {
    const { movies: films, series: shows, others } = GET['/api/library']()
    const file = { streamId: null, seriesId: null, seriesName: null, season: null, episode: null }
    return [
      ...films.map(({ libraryId, streamId, source, title, image, sizeBytes }) => ({
        ...file,
        ...{ libraryId, kind: /** @type {const} */ ('movie'), source, streamId, title },
        ...{ image, sizeBytes }
      })),
      ...shows.flatMap((show) =>
        show.episodes.map(({ libraryId, streamId, season, episode, title, sizeBytes }) => ({
          ...{ libraryId, kind: /** @type {const} */ ('episode'), streamId, title },
          ...{ source: /** @type {const} */ ('download'), season, episode, sizeBytes },
          ...{ seriesId: show.seriesId, seriesName: show.title, image: show.image }
        }))
      ),
      ...others.map(({ libraryId, kind, source, seriesName, title, image, sizeBytes }) => ({
        ...file,
        ...{ libraryId, kind, source, seriesName, title, image, sizeBytes }
      }))
    ]
  }

  // --- Réponses. ---
  /** @type {Reads} */
  const GET = {
    '/api/state': () => ({
      player,
      pcPayload: player.state === 'idle' ? (pcPayload = null) : pcPayload,
      tizen: tv,
      refresh,
      platform: canPowerOff ? 'win32' : 'linux',
      canPowerOff,
      hlsAvailable: hls,
      guideAvailable: guide,
      connections: oneSource ? connections.slice(0, 1) : connections,
      defaultSourceScope: mix ? 'mix' : 'master',
      counts: {
        movies: movies.length,
        series: series.length,
        live: channels.length,
        library: empty ? 0 : 6
      }
    }),
    '/api/resume': () => ({
      items: list([
        ...(defaultRows
          ? [
              {
                kind: /** @type {const} */ ('live'),
                id: 212,
                seriesId: null,
                sourceId: 'default',
                title: t('Sport Douze'),
                image: null,
                positionSecs: 0,
                durationSecs: null,
                local: false
              },
              {
                kind: /** @type {const} */ ('movie'),
                id: 7,
                seriesId: null,
                sourceId: 'default',
                title: t('Marée ancienne'),
                image: poster(4),
                positionSecs: 900,
                durationSecs: 6000,
                local: false
              }
            ]
          : []),
        ...(orphanEpisode
          ? [
              {
                kind: /** @type {const} */ ('series'),
                id: 901,
                seriesId: null,
                sourceId: 'a',
                title: t('Les Veilleurs S01E03'),
                image: poster(2),
                positionSecs: 605,
                durationSecs: 2700,
                local: true,
                libraryId: 31
              }
            ]
          : []),
        {
          kind: 'series',
          id: 204,
          seriesId: 3,
          sourceId: 'a',
          title: t('Les Hauts Plateaux S02E04'),
          image: poster(1),
          positionSecs: 1752,
          durationSecs: 3136,
          local: false
        },
        {
          kind: 'movie',
          id: 7,
          seriesId: null,
          sourceId: 'b',
          ...sourceName('b'),
          title: t('Marée noire'),
          image: poster(4),
          positionSecs: 2285,
          durationSecs: 6000,
          local: false
        },
        {
          kind: 'movie',
          id: 7,
          seriesId: null,
          sourceId: 'a',
          title: t('La Marée haute'),
          image: poster(3),
          positionSecs: 2285,
          durationSecs: 6720,
          local: true
        },
        {
          kind: 'series',
          id: 101,
          seriesId: 4,
          sourceId: 'b',
          ...sourceName('b'),
          title: t('Quai 9 S01E01'),
          image: poster(2),
          positionSecs: 0,
          durationSecs: 3000,
          local: false,
          nextUp: true
        },
        {
          kind: 'live',
          id: 207,
          seriesId: null,
          sourceId: 'a',
          title: t('Ciné Sept'),
          image: null,
          positionSecs: 0,
          durationSecs: null,
          local: false
        }
      ])
    }),
    '/api/library': () => ({
      movies: list([
        {
          libraryId: 1,
          streamId: 7,
          source: 'download',
          nas: false,
          addedAt: Date.now() - 86_400_000,
          title: t('La Marée haute'),
          image: poster(3),
          sizeBytes: 4_200_000_000,
          progressPct: 34,
          resumeSecs: 2285
        },
        {
          libraryId: 2,
          streamId: null,
          source: 'scan',
          nas: false,
          addedAt: Date.now() - 172_800_000,
          title: t('Le Phare'),
          image: null,
          sizeBytes: 1_500_000_000,
          progressPct: 0,
          resumeSecs: 0
        },
        {
          libraryId: 5,
          streamId: null,
          source: 'scan',
          nas: !pcOnly,
          addedAt: Date.now() - 259_200_000,
          title: t('Les Grèves'),
          image: poster(2),
          sizeBytes: 8_100_000_000,
          progressPct: 0,
          resumeSecs: 0
        }
      ]),
      series: list([
        {
          key: 'serie-3',
          seriesId: 3,
          title: t('Les Hauts Plateaux'),
          image: poster(1),
          totalSizeBytes: 900_000_000,
          episodes: [
            {
              libraryId: 3,
              streamId: 205,
              nas: false,
              season: 2,
              episode: 5,
              title: longTitles ? `Avalanche : ${LONG_TITLE}` : 'Avalanche',
              sizeBytes: 900_000_000,
              resumeSecs: 0,
              watched: false
            },
            {
              libraryId: 6,
              streamId: 206,
              nas: false,
              season: 2,
              episode: 6,
              title: t('Le retour'),
              sizeBytes: 800_000_000,
              resumeSecs: 0,
              watched: false
            }
          ]
        }
      ]),
      others: list([
        {
          libraryId: 4,
          kind: 'recording',
          source: 'recording',
          nas: false,
          addedAt: Date.now(),
          seriesName: null,
          image: null,
          title: t('Souvenirs de juillet'),
          sizeBytes: 700_000_000
        }
      ])
    }),
    '/api/favorites': () => {
      const pick = (kind, items) =>
        items
          .filter((i) => favorites.has(`${kind}:${i.sourceId}:${i.id}`))
          .map((i) => ({
            kind,
            id: i.id,
            sourceId: i.sourceId,
            ...sourceName(i.sourceId),
            title: i.title,
            image: i.image,
            available: !gone.includes(i)
          }))
      return {
        movies: pick('movie', [...movies, ...gone]),
        series: pick('series', series),
        live: pick('live', [...channels, ...gone])
      }
    },
    '/api/browse': (query) => {
      const kind = query.get('kind') || 'movie'
      const all = { movie: movies, series, live: channels }[kind]
      if (!all) throw new HttpError(400, 'Type invalide (movie, series ou live).')
      const scoped = all.filter(inScope(query))
      // Une catégorie est source + id.
      const keyOf = (i) => `${i.sourceId}:${i.categoryId}`
      const groups = new Map(scoped.map((i) => [keyOf(i), i]))
      const items = scoped.filter(
        (i) =>
          (!query.get('categoryId') || i.categoryId === query.get('categoryId')) &&
          (!query.get('categorySource') || i.sourceId === query.get('categorySource')) &&
          (kind === 'live' || inLang(query)(i))
      )
      const { sortBy, sortDir } = sortOf(kind, query)
      sortTitles(items, sortBy, sortDir)
      const page = Math.max(1, Number(query.get('page') || 1))
      const pageSize = Math.min(60, Number(query.get('pageSize') || 30))
      return {
        kind,
        sortBy,
        sortDir,
        categories: [...groups].map(([key, i]) => ({
          id: i.categoryId,
          sourceId: i.sourceId,
          name: i.categoryName,
          count: counts ? scoped.filter((other) => keyOf(other) === key).length : null
        })),
        total: items.length,
        page,
        pageSize,
        items: items
          .slice((page - 1) * pageSize, page * pageSize)
          .map((i) => (kind === 'live' ? i : { ...i, lang: langBadge(i) }))
      }
    },
    // Comme le vrai serveur : les totaux des quatre types quelle que soit la portée,
    // les titres de la seule portée demandée, la langue pour les films et séries.
    '/api/search': (query) => {
      const q = plain((query.get('q') || '').trim())
      const asked = query.get('scope') || 'all'
      const scope = ['movie', 'series', 'live', 'library'].includes(asked) ? asked : 'all'
      const page = Math.max(1, Number(query.get('page') || 1))
      const pageSize = Math.min(60, Number(query.get('pageSize') || (scope === 'all' ? 20 : 30)))
      const words = q.split(' ').filter(Boolean)
      const named = (title) => words.every((w) => plain(title).includes(w))
      const hit = (kind, items) => {
        const hits = q ? items.filter(inScope(query)).filter((i) => named(i.title)) : []
        const { sortBy, sortDir } = sortOf(kind, query)
        return sortTitles(hits, sortBy, sortDir)
      }
      const found = {
        movie: hit('movie', movies).filter(inLang(query)),
        series: hit('series', series).filter(inLang(query)),
        live: hit('live', channels),
        library: q
          ? libraryFiles().filter((file) => named(`${file.title} ${file.seriesName ?? ''}`))
          : []
      }
      const slice = (type) => {
        if (scope !== 'all' && scope !== type) return []
        const from = scope === type ? (page - 1) * pageSize : 0
        return found[type].slice(from, from + pageSize)
      }
      const fields = ({ id, sourceId, title, image }) => ({
        id,
        sourceId,
        ...sourceName(sourceId),
        title,
        image
      })
      const titleFields = (i) => ({
        ...fields(i),
        rating: i.rating,
        year: i.year,
        local: i.local,
        lang: langBadge(i)
      })
      return {
        movies: slice('movie').map(titleFields),
        series: slice('series').map((i) => ({
          ...titleFields(i),
          local: i.localEpisodes > 0,
          localEpisodes: i.localEpisodes
        })),
        live: slice('live').map(fields),
        library: slice('library'),
        totals: {
          movies: found.movie.length,
          series: found.series.length,
          live: found.live.length,
          library: found.library.length
        },
        scope,
        page,
        pageSize
      }
    },
    '/api/guide/search': (query) => {
      if (!guide) throw new HttpError(503, 'Recherche dans le guide TV indisponible.')
      // Sous 2 caractères, le vrai serveur ne cherche pas.
      const none = guideEmpty || empty || (query.get('q') || '').trim().length < 2
      const air = (c) => ({
        id: c.id,
        sourceId: c.sourceId,
        ...sourceName(c.sourceId),
        title: c.title,
        image: c.image
      })
      return {
        hits: none
          ? []
          : [
              {
                title: t('Match du soir'),
                description: 'En direct du stade.',
                startSecs: now() - 30 * MIN,
                endSecs: now() + HOUR,
                onAir: true,
                channels: channels.slice(2, 3).map(air)
              },
              {
                title: t('Vivre en altitude'),
                description: null,
                startSecs: now() + 2 * HOUR,
                endSecs: now() + 3 * HOUR,
                onAir: false,
                channels: channels.slice(3, 4).map(air)
              }
            ],
        truncated: false,
        guideFetchedAt: none ? null : Date.now() - HOUR * 1000,
        guideProgrammes: none ? 0 : 1200
      }
    },
    '/api/for-you': () => ({
      items: list([
        {
          kind: 'movie',
          id: 9,
          sourceId: 'a',
          title: t('Minuit rue Basse'),
          image: poster(2),
          reason: longTitles ? LONG_DETAIL : 'Comme Quai 9'
        },
        {
          kind: 'movie',
          id: 7,
          sourceId: 'b',
          title: t('Marée noire'),
          image: poster(3),
          reason: longTitles ? LONG_DETAIL : 'Dans tes favoris SF'
        },
        {
          kind: 'movie',
          id: 8,
          sourceId: 'a',
          title: t('Trois Sommets'),
          image: poster(4),
          reason: longTitles ? LONG_DETAIL : 'Noté 8,1'
        },
        {
          kind: 'series',
          id: 5,
          sourceId: 'a',
          title: t('Marée basse'),
          image: poster(3),
          reason: longTitles ? LONG_DETAIL : 'Une seule saison'
        }
      ])
    }),
    '/api/live/now': (query) => {
      const refs = query.getAll('ch')
      if (refs.length > 20) throw new HttpError(400, 'Trop de chaînes demandées.')
      if (refs.some((ref) => !/^[ab]:[1-9]\d*$/.test(ref))) {
        throw new HttpError(400, 'Référence de chaîne invalide.')
      }
      return {
        items: channels.flatMap((c, i) => {
          if (!refs.includes(`${c.sourceId}:${c.id}`)) return []
          const [title, since, length] = programmes[i % programmes.length]
          return {
            id: c.id,
            sourceId: c.sourceId,
            title: t(title),
            startSecs: now() - since * MIN,
            endSecs: now() + (length - since) * MIN
          }
        })
      }
    },
    '/api/movie': (query) => {
      const id = Number(query.get('id'))
      const m = find(
        [...movies, otherCopy],
        id,
        query.get('sourceId'),
        'Film introuvable dans le catalogue.'
      )
      return {
        id: m.id,
        sourceId: m.sourceId,
        ...sourceName(m.sourceId),
        title: m.title,
        image: m.image,
        rating: m.rating,
        tmdbRating: 7.6,
        tmdbVoteCount: 1200,
        imdbId: null,
        year: m.year,
        genre: 'Science-fiction',
        plot: 'Quand la mer cesse de redescendre, la gardienne d’un phare découvre que la lune s’est arrêtée. Elle a trois nuits pour comprendre pourquoi.',
        director: 'Inès Valmont',
        cast: 'Théo Marsan, Lou Kerbrat',
        durationSecs: 6720,
        local: m.local,
        queued: queuedMovies.has(`${m.sourceId}:${m.id}`),
        resumeSecs: m.id === 7 ? 2285 : 0,
        watched: false,
        favorite: favorites.has(`movie:${m.sourceId}:${m.id}`),
        versions: versionsOf(m)
      }
    },
    '/api/series': (query) => {
      const s = find(series, Number(query.get('id')), query.get('sourceId'), 'Série introuvable.')
      return {
        id: s.id,
        sourceId: s.sourceId,
        ...sourceName(s.sourceId),
        title: s.title,
        image: s.image,
        rating: s.rating,
        year: s.year,
        genre: 'Drame',
        plot: s.plot,
        favorite: favorites.has(`series:${s.sourceId}:${s.id}`),
        versions: [],
        seasons: [1, 2].map((n) => ({ seasonNumber: n, name: null, episodes: episodes(n) }))
      }
    }
  }

  const POST = {
    '/api/play': (body) => {
      needTv(body)
      const title = titleOf(body)
      if (body.target === 'samsung') {
        Object.assign(tv.player, {
          active: true,
          state: 'playing',
          title,
          live: body.type === 'live',
          positionSecs: body.startSecs ?? 0
        })
        sse('tizen', tv)
        return { ok: true, target: 'samsung', title, kind: 'stream' }
      }
      const { type, id, seriesId, sourceId } = body
      pcPayload = { type, id, ...(seriesId ? { seriesId } : {}), sourceId: sourceId || 'a' }
      player = { ...player, state: 'playing', source: 'stream', title, durationSecs: 6720 }
      sse('player', player)
      return { ok: true, target: 'pc', title, kind: 'stream' }
    },
    '/api/media-link': (body) => ({
      ok: true,
      streamUrl: `${url}/media/essai`,
      vlcIosUrl: 'vlc-x-callback://x-callback-url/stream?url=essai',
      vlcAndroidUrl: 'intent://essai#Intent;package=org.videolan.vlc;end',
      title: titleOf(body),
      local: false
    }),
    '/api/hls/start': (body) => {
      if (!hls) throw new HttpError(REFUSALS.noFfmpeg.status, REFUSALS.noFfmpeg.error)
      const title = titleOf(body)
      const sessionId = randomUUID()
      conversion = { sessionId }
      return {
        ok: true,
        sessionId,
        client: 'safari',
        title,
        local: false,
        live: body.type === 'live',
        startSecs: body.startSecs ?? 0,
        durationSecs: body.type === 'live' ? null : 6720,
        videoMode: 'copy-ts',
        audioTracks: [
          { audioOrder: 0, language: 'fre', title: 'Français', codec: 'aac', channels: 2 },
          { audioOrder: 1, language: 'eng', title: 'Anglais', codec: 'aac', channels: 2 }
        ],
        selectedAudio: body.audioOrder ?? 0,
        playlistPath: `/hls/${sessionId}/index.m3u8`,
        playlistUrl: `${url}/hls/${sessionId}/index.m3u8`
      }
    },
    // Nommé, il n'arrête que cette session ; sans nom, même celle qui se prépare.
    '/api/hls/stop': ({ sessionId }) => {
      if (sessionId && conversion?.sessionId !== sessionId) return { ok: true, stopped: false }
      conversion?.interrupt?.()
      conversion = null
      return { ok: true, stopped: true }
    },
    '/api/progress': () => ({ ok: true }),
    // Comme le vrai serveur : l'action et la valeur sont contrôlées, sur la TV après
    // sa présence.
    '/api/player': (body) => {
      needTv(body)
      const { action } = body
      const value = Number(body.value)
      const flip = (state) =>
        ({
          toggle: state === 'playing' ? 'paused' : 'playing',
          pause: 'paused',
          resume: 'playing',
          stop: 'idle'
        })[action] ?? state
      if (body.target === 'samsung') {
        if (!TV_ACTIONS.has(action)) {
          throw new HttpError(400, 'Cette action n’est pas disponible sur la TV.')
        }
        if ((action === 'seek' || action === 'seekDelta') && !Number.isFinite(value)) {
          throw new HttpError(400, 'Valeur numérique attendue.')
        }
        // Comme le vrai PC : la réponse part avant que la TV n'ait obéi. Elle
        // n'annonce sa nouvelle position que plus tard.
        const before = structuredClone(tv)
        tv.player.state = flip(tv.player.state)
        tv.player.active = tv.player.state !== 'idle'
        if (tv.player.state !== before.player.state) sse('tizen', tv)
        return { ok: true, target: 'samsung', tizen: before }
      }
      const need = (ok, message) => {
        if (!ok) throw new HttpError(400, message)
      }
      const volume = (next) => {
        player.volume = Math.max(0, Math.min(100, Math.round(next)))
        player.muted = false
      }
      player = { ...player, state: flip(player.state) }
      if (action === 'seek') {
        need(Number.isFinite(value) && value >= 0, 'Position invalide.')
        player.positionSecs = value
      } else if (action === 'seekDelta') {
        need(Number.isFinite(value), 'Décalage invalide.')
        player.positionSecs = Math.max(0, player.positionSecs + value)
      } else if (action === 'volume') {
        need(Number.isFinite(value), 'Volume invalide.')
        volume(value)
      } else if (action === 'volumeDelta') {
        need(Number.isFinite(value), 'Décalage volume invalide.')
        volume(player.volume + value)
      } else if (action === 'mute') player.muted = !player.muted
      else if (action === 'fullscreen') player.fullscreen = !player.fullscreen
      else need(PC_ACTIONS.has(action), 'Action lecteur inconnue.')
      sse('player', player)
      return { ok: true, target: 'pc', player }
    },
    '/api/nav': (body) => {
      if (!NAV_ACTIONS.has(body.action)) {
        throw new HttpError(400, 'Action de navigation invalide.')
      }
      needTv(body)
      return { ok: true, target: body.target === 'samsung' ? 'samsung' : 'pc' }
    },
    '/api/tv-search': (body) => {
      if (!body.query?.trim()) throw new HttpError(400, 'Requête vide.')
      needTv(body)
      return { ok: true, target: body.target === 'samsung' ? 'samsung' : 'pc' }
    },
    '/api/favorite': (body) => {
      const all = { movie: movies, series, live: channels }[body.kind]
      if (!all || !(body.id > 0)) throw new HttpError(400, 'Favori invalide.')
      if (body.favorite) {
        const what = { movie: 'Film', series: 'Série', live: 'Chaîne' }[body.kind]
        find(all, body.id, body.sourceId, `${what} introuvable.`)
      }
      const key = `${body.kind}:${body.sourceId || 'a'}:${body.id}`
      if (body.favorite) favorites.add(key)
      else favorites.delete(key)
      return { ok: true, favorite: body.favorite === true }
    },
    '/api/download': (body) => {
      if (body.kind === 'movie') queuedMovies.add(`${body.sourceId || 'a'}:${body.id}`)
      else if (body.kind === 'series') queuedEpisodes.add(body.id)
      else {
        const all = episodes(body.seasonNumber)
        const added = all.filter((e) => !e.local && !e.queued)
        if (seasonStops) {
          added.slice(0, 2).forEach((e) => queuedEpisodes.add(e.id))
          throw new HttpError(REFUSALS.noAccount.status, REFUSALS.noAccount.error)
        }
        added.forEach((e) => queuedEpisodes.add(e.id))
        return { ok: true, added: added.length, skipped: all.length - added.length }
      }
      return { ok: true, id: 1 }
    },
    '/api/refresh': (body) => {
      if (!['all', 'movie', 'series', 'live', 'guide'].includes(body.target)) {
        throw new HttpError(400, 'Cible de mise à jour invalide (all, movie, series, live, guide).')
      }
      if (body.target === 'guide' && !guide) {
        throw new HttpError(503, 'Mise à jour du guide TV indisponible.')
      }
      if (refresh.running) {
        throw new HttpError(409, 'Une mise à jour des catalogues est déjà en cours.')
      }
      refresh = {
        running: true,
        target: body.target,
        step: 'Mise à jour des films…',
        summary: null,
        error: null,
        finishedAt: null
      }
      sse('refresh', refresh)
      return { ok: true, refresh }
    },
    '/api/feedback': (body) => {
      if ((body.message ?? '').trim().length < 5)
        throw new HttpError(400, 'Décris ton retour (5 caractères minimum).')
      const fallbackUrl = 'https://github.com/exemple/tv2026/issues/new?title=Retour'
      return noRelay
        ? {
            ok: true,
            mode: 'fallback',
            fallbackUrl,
            markdown: '## Retour',
            relayError: 'connect ECONNREFUSED 127.0.0.1:9'
          }
        : {
            ok: true,
            mode: 'relay',
            issueNumber: 12,
            issueUrl: 'https://github.com/exemple/tv2026/issues/12',
            fallbackUrl,
            markdown: '## Retour'
          }
    },
    '/api/power': (body) => {
      if (!['quit', 'sleep', 'shutdown'].includes(body.action)) {
        throw new HttpError(400, 'Action d’alimentation invalide.')
      }
      if (body.confirm !== true) throw new HttpError(400, 'Confirmation explicite requise.')
      if (body.action !== 'quit' && !canPowerOff) {
        throw new HttpError(
          400,
          'La veille et l’extinction du PC ne sont disponibles que sous Windows.'
        )
      }
      return { ok: true }
    }
  }

  const fails = (path) =>
    failing === true ? path !== '/api/state' : Array.isArray(failing) && failing.includes(path)

  const send = (res, status, type, body, headers = {}) => {
    res.writeHead(status, { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', ...headers })
    res.end(body)
  }
  const html = (res, body) =>
    send(res, 200, 'text/html; charset=utf-8', body, {
      'Cache-Control': 'no-store',
      'X-Frame-Options': 'DENY',
      'Content-Security-Policy': PHONE_CSP
    })

  async function handle(req, res) {
    const { pathname, searchParams } = new URL(req.url, 'http://localhost')
    if (pathname === '/') return html(res, bundle.indexHtml)
    if (pathname.startsWith('/phone-assets/')) {
      const asset = bundle.assets.get(pathname.slice('/phone-assets/'.length))
      if (asset) return send(res, 200, asset.type, asset.body)
    }
    const extra = extras.get(pathname)
    if (extra?.type.startsWith('text/html')) return html(res, extra.body)
    if (extra) return send(res, 200, extra.type, extra.body)
    const art = POSTERS[/^\/fixture\/poster-(\d)\.svg$/.exec(pathname)?.[1]]
    if (art)
      return send(
        res,
        200,
        'image/svg+xml',
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 150">${art}</svg>`
      )
    if (pathname === '/manifest.webmanifest') {
      return send(
        res,
        200,
        'application/manifest+json',
        JSON.stringify({ name: 'Zapp', start_url: '/', display: 'standalone', icons: [] })
      )
    }
    if (pathname === '/apple-touch-icon.png' || pathname === '/favicon.ico')
      return send(res, 200, 'image/png', '')
    if (pathname === '/events') {
      if (refuseEvents) {
        const error = 'Trop de télécommandes connectées simultanément.'
        return send(res, 503, 'application/json; charset=utf-8', JSON.stringify({ error }))
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store'
      })
      res.write(`retry: ${retryMs}\n\n`)
      streams.add(res)
      res.on('close', () => streams.delete(res))
      for (const [event, data] of [
        ['player', player],
        ['refresh', refresh],
        ['tizen', tv]
      ]) {
        res.write(eventText(event, data))
      }
      return
    }

    const json = (status, body) =>
      send(res, status, 'application/json; charset=utf-8', toWire(body), {
        'Cache-Control': 'no-store'
      })
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {}
    if (pathname.startsWith('/api/')) {
      calls.push({
        method: req.method,
        path: pathname,
        query: Object.fromEntries(searchParams),
        ...(searchParams.has('ch') ? { refs: searchParams.getAll('ch') } : {}),
        body
      })
    }
    if (body.sourceId) body.sourceId = fromWire(body.sourceId)
    for (const [key, value] of [...searchParams]) {
      if (/source$/i.test(key) || key === 'sourceId') searchParams.set(key, fromWire(value))
    }
    const refs = searchParams.getAll('ch').map((ref) => ref.split(':'))
    searchParams.delete('ch')
    refs.forEach(([source, id]) => searchParams.append('ch', `${fromWire(source)}:${id}`))
    const route = (req.method === 'POST' ? POST : GET)[pathname]
    if (!route) return json(404, { error: 'Route inconnue.' })
    if (fails(pathname)) return json(500, { error: 'Erreur interne.' })
    const plan = planned.get(pathname)?.shift()
    if (plan) {
      // Une conversion qui se prépare s'arrête avant sa réponse.
      const starting = pathname === '/api/hls/start' ? {} : null
      const interrupted = new Promise((resolve) => starting && (starting.interrupt = resolve))
      if (starting) conversion = starting
      const stopped = await Promise.race([plan.until, interrupted.then(() => true)])
      if (stopped === true) return json(502, { error: 'Session interrompue.' })
      if (plan.status) return json(plan.status, { error: plan.error })
    }
    try {
      return json(
        pathname === '/api/refresh' ? 202 : 200,
        route(req.method === 'POST' ? body : searchParams)
      )
    } catch (e) {
      if (e instanceof HttpError) return json(e.status, { error: e.message })
      throw e
    }
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((e) => {
      console.error('phoneFixture :', e)
      if (!res.headersSent) send(res, 500, 'text/plain', 'Erreur interne.')
    })
  })
  let port = 0
  const listen = () => new Promise((done) => server.listen(port, '127.0.0.1', done))
  const stop = () => {
    const closed = new Promise((done) => server.close(done))
    server.closeAllConnections()
    return closed
  }
  await listen()
  port = server.address().port
  const url = `http://127.0.0.1:${port}`

  return {
    url,
    calls,
    /** Fichiers servis en plus : chemin → `{ body, type }`. */
    extras,
    /** Le catalogue gagne `count` films, en tête des « Récents ». */
    addMovies(count) {
      movies.unshift(
        ...Array.from({ length: count }, (_, i) => movie(900 + i, 'a', `Nouveauté ${i + 1}`, 1))
      )
    },
    /** Le fournisseur retire une chaîne de la source principale. */
    dropChannel(id) {
      const at = channels.findIndex((c) => c.id === id && c.sourceId === 'a')
      gone.push(...channels.splice(at, 1))
    },
    /** La mise à jour du guide finit : il a des programmes. */
    endGuideRefresh() {
      guideEmpty = false
      refresh = { ...refresh, running: false, step: null, finishedAt: Date.now() }
      sse('refresh', refresh)
    },
    /** La mise à jour change, avec ou sans page branchée. */
    setRefresh(patch) {
      refresh = { ...refresh, ...patch }
      sse('refresh', refresh)
    },
    /** Envoie un événement du direct : `player`, `tizen`, `refresh` ou `ping`. */
    sse,
    /**
     * La prochaine demande sur `path` : attend `until`, puis refuse avec `status` et
     * `error` (voir `REFUSALS`), ou sans eux répond comme d'habitude.
     */
    answer(path, plan) {
      planned.set(path, [...(planned.get(path) ?? []), plan])
    },
    /** `/events` : 503 comme avec trop de téléphones, et coupe ceux qui sont là. */
    refuseEvents(refused) {
      refuseEvents = refused
      if (refused) streams.forEach((res) => res.end())
    },
    /** Les pages branchées sur le direct. */
    listeners: () => streams.size,
    /** Le PC disparaît, puis revient à la même adresse. */
    pause: stop,
    resume: listen,
    close: stop
  }
}
