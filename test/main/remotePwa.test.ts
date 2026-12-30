import { readFileSync } from 'fs'
import vm from 'vm'
import { inflateSync } from 'zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PlayerStatus } from '@shared/index'
import { COOKIE_MAX_AGE_SECS } from '@main/remoteServer/auth'
import { PHONE_CSP } from '@main/remoteServer/phoneBundle'
import { RemoteServer, type RemoteServerDeps } from '@main/remoteServer/RemoteServer'
import { renderUnpairedHtml } from '@main/remoteServer/unpairedHtml'

const IDLE_PLAYER: PlayerStatus = {
  state: 'idle',
  positionSecs: 0,
  durationSecs: null,
  volume: 80,
  muted: false,
  fullscreen: false,
  source: null,
  title: null,
  recording: false
}

const servers: RemoteServer[] = []

/** La page Zapp construite, réduite à ce que ces essais reconnaissent. */
const ZAPP = '<!doctype html><title>Zapp</title><div id="root"></div>'

function makeMinimalDeps(): RemoteServerDeps {
  return {
    platform: 'win32',
    phoneBundle: { indexHtml: Buffer.from(ZAPP), assets: new Map() },
    emit: vi.fn() as unknown as RemoteServerDeps['emit'],
    getForbiddenUrlTokens: () => [],
    log: vi.fn(),
    listLibrary: () => [],
    getLibraryItem: (id) =>
      id === 10
        ? {
            id: 10,
            kind: 'movie',
            source: 'download',
            streamId: 42,
            seriesId: null,
            seriesName: null,
            season: null,
            episode: null,
            title: 'Test Movie',
            image: null,
            filePath: '/dl/test.mkv',
            sizeBytes: 1000,
            addedAt: 1,
            containerExtension: 'mkv'
          }
        : null,
    findLibraryByStream: () => null,
    resolveLibraryFile: async (p) => (p === '/dl/test.mkv' ? p : null),
    getCompletedDownloadPath: () => null,
    listCompletedMovieIds: () => [],
    listVodCategories: () => [],
    listVodStreams: () => ({ total: 0, page: 1, pageSize: 30, items: [] }),
    searchVodStreams: () => ({ total: 0, page: 1, pageSize: 20, items: [] }),
    getVodStream: () => null,
    getVodInfo: async () => null,
    catalogCounts: () => ({ categories: 0, streams: 0 }),
    listSeriesCategories: () => [],
    listSeries: () => ({ total: 0, page: 1, pageSize: 30, items: [] }),
    searchSeries: () => ({ total: 0, page: 1, pageSize: 20, items: [] }),
    getSeries: () => null,
    getSeriesInfo: async () => ({
      seriesId: 1,
      name: 'S',
      cover: null,
      plot: null,
      rating: 0,
      year: null,
      genre: null,
      seasons: []
    }),
    seriesCounts: () => ({ categories: 0, series: 0 }),
    listLiveCategories: () => [],
    listLiveChannels: () => ({ total: 0, page: 1, pageSize: 30, items: [] }),
    searchLiveChannels: () => ({ total: 0, page: 1, pageSize: 20, items: [] }),
    getLiveChannel: () => null,
    liveCounts: () => ({ categories: 0, channels: 0 }),
    refreshMovies: async () => ({ categories: 0, streams: 0 }),
    refreshSeries: async () => ({ categories: 0, series: 0 }),
    refreshLive: async () => ({ categories: 0, channels: 0 }),
    listFavorites: () => [],
    addFavorite: vi.fn(),
    removeFavorite: vi.fn(),
    listProgress: () => [],
    getProgress: () => null,
    enqueueDownload: vi.fn(async () => ({ ok: false as const, message: 'unused' })),
    player: {
      getStatus: () => IDLE_PLAYER,
      pause: async () => IDLE_PLAYER,
      resume: async () => IDLE_PLAYER,
      stopFromUser: async () => IDLE_PLAYER,
      seek: async () => IDLE_PLAYER,
      setVolume: async () => IDLE_PLAYER,
      setFullscreen: async () => IDLE_PLAYER,
      cycleAudio: async () => IDLE_PLAYER,
      cycleSubtitle: async () => IDLE_PLAYER,
      relayKey: async () => undefined
    },
    runPowerAction: () => ({ ok: true })
  }
}

afterEach(async () => {
  for (const s of servers.splice(0)) await s.stop()
})

describe('RemoteServer permanent iOS PWA & PIN pairing', () => {
  it('serves opaque PNG icons, auth-gated manifest start_url, direct 200 /?pair= and sliding 365-day cookies', async () => {
    const srv = new RemoteServer(null, '127.0.0.1')
    servers.push(srv)
    srv.attach(makeMinimalDeps())
    const st = await srv.configure({ enabled: true, port: 0 })
    expect(st.pairingPin).toMatch(/^\d{6}$/)

    // 1. Public opaque PNG icons (PNG signature 89 50 4E 47)
    for (const p of ['/apple-touch-icon.png', '/icon-512.png']) {
      const r = await fetch(`${st.baseUrl}${p}`)
      expect(r.status).toBe(200)
      expect(r.headers.get('content-type')).toBe('image/png')
      const bytes = Buffer.from(await r.arrayBuffer())
      expect(bytes.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))).toBe(true)
    }

    // 2. Unpaired manifest NEVER exposes the pairing token
    const unauthManRes = await fetch(`${st.baseUrl}/manifest.webmanifest`)
    expect(unauthManRes.status).toBe(200)
    const unauthMan = (await unauthManRes.json()) as { start_url: string; display: string; short_name: string }
    expect(unauthMan.start_url).toBe('/')
    expect(unauthMan.display).toBe('standalone')
    expect(unauthMan.short_name).toBe('Zapp')

    // 3. Paired Safari manifest embeds a derived /?pair=<pwaLaunchToken> (NEVER the raw master pairingToken)
    const pairRes = await fetch(st.pairUrl!, { redirect: 'manual' })
    const rawMasterToken = new URL(st.pairUrl!).searchParams.get('t')!
    const cookie = pairRes.headers.get('set-cookie')!.split(';')[0]!
    const authManRes = await fetch(`${st.baseUrl}/manifest.webmanifest`, { headers: { Cookie: cookie } })
    const authMan = (await authManRes.json()) as { start_url: string }
    expect(authMan.start_url).toMatch(/^\/\?pair=.+/)
    expect(authMan.start_url).not.toContain(rawMasterToken)

    // 4. Opening start_url directly (as an isolated iOS WebClip without cookies) returns 200 OK + 365d cookie + page CSP
    const webclipRes = await fetch(`${st.baseUrl}${authMan.start_url}`, { redirect: 'manual' })
    expect(webclipRes.status).toBe(200)
    expect(webclipRes.headers.get('content-security-policy')).toBe(PHONE_CSP)
    const webclipCookie = webclipRes.headers.get('set-cookie') ?? ''
    expect(webclipCookie).toContain(`Max-Age=${COOKIE_MAX_AGE_SECS}`)
    expect(await webclipRes.text()).toBe(ZAPP)

    // 5. Authenticated GET / refreshes the sliding 365-day cookie
    const visitRes = await fetch(`${st.baseUrl}/`, { headers: { Cookie: cookie } })
    expect(visitRes.status).toBe(200)
    expect(visitRes.headers.get('set-cookie')).toContain(`Max-Age=${COOKIE_MAX_AGE_SECS}`)

    // 6. Invalid /?pair= WITHOUT valid cookie returns unpaired PIN screen without setting any cookie
    const badPair = await fetch(`${st.baseUrl}/?pair=invalid-token`)
    expect(badPair.status).toBe(200)
    expect(badPair.headers.get('set-cookie')).toBeNull()
    expect(await badPair.text()).toContain('id="pinForm"')

    // 7. Stale iOS Home Screen start_url (/?pair=old-token) WITH a valid cookie (re-paired via PIN after QR rotation)
    //    MUST still open the full mobile app instead of looping on the PIN screen!
    const staleStartUrlWithValidCookie = await fetch(`${st.baseUrl}/?pair=old-rotated-token`, {
      headers: { Cookie: cookie }
    })
    expect(staleStartUrlWithValidCookie.status).toBe(200)
    expect(staleStartUrlWithValidCookie.headers.get('set-cookie')).toContain(
      `Max-Age=${COOKIE_MAX_AGE_SECS}`
    )
    expect(await staleStartUrlWithValidCookie.text()).toBe(ZAPP)
  })

  it('pairs via 6-digit PIN with Bearer option, rate-limits brute force, and omits VLC x-success in standalone mode', async () => {
    const srv = new RemoteServer(null, '127.0.0.1')
    servers.push(srv)
    srv.attach(makeMinimalDeps())
    const st = await srv.configure({ enabled: true, port: 0 })
    const validPin = st.pairingPin!
    const wrongPin = validPin === '000000' ? '111111' : '000000'

    // 5 failed attempts → 6th is 429 rate-limited
    for (let i = 0; i < 5; i++) {
      const r = await fetch(`${st.baseUrl}/pair-pin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin: wrongPin })
      })
      expect(r.status).toBe(403)
    }
    const throttled = await fetch(`${st.baseUrl}/pair-pin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: validPin })
    })
    expect(throttled.status).toBe(429)

    // Rotating token clears rate-limiter and rotates the PIN
    const st2 = srv.regenerateToken()
    expect(st2.pairingPin).toMatch(/^\d{6}$/)
    const pinOk = await fetch(`${st2.baseUrl}/pair-pin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: st2.pairingPin, bearer: true })
    })
    expect(pinOk.status).toBe(200)
    expect(pinOk.headers.get('set-cookie')).toContain(`Max-Age=${COOKIE_MAX_AGE_SECS}`)
    const pinBody = (await pinOk.json()) as { ok: boolean; sessionToken?: string; otaKey?: string }
    expect(pinBody.ok).toBe(true)
    expect(pinBody.sessionToken).toBeTruthy()
    expect(pinBody.otaKey).toMatch(/^[0-9a-f]{64}$/)

    // Bearer-only client NEVER receives a launch token in /manifest.webmanifest
    const bearerManRes = await fetch(`${st2.baseUrl}/manifest.webmanifest`, {
      headers: { Authorization: `Bearer ${pinBody.sessionToken}` }
    })
    const bearerMan = (await bearerManRes.json()) as { start_url: string }
    expect(bearerMan.start_url).toBe('/')

    // Bearer token authenticates /api/state AND /api/media-link
    const stateRes = await fetch(`${st2.baseUrl}/api/state`, {
      headers: { Authorization: `Bearer ${pinBody.sessionToken}` }
    })
    expect(stateRes.status).toBe(200)

    // Standalone PWA omits x-success from vlcIosUrl so VLC does not bounce into Safari
    const vlcStandalone = await fetch(`${st2.baseUrl}/api/media-link`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${pinBody.sessionToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ type: 'library', id: 10, standalone: true })
    })
    const vlcBody = (await vlcStandalone.json()) as { vlcIosUrl: string }
    expect(vlcBody.vlcIosUrl).not.toContain('x-success=')
  })

  it('renders valid inline JS for the unpaired PIN page', () => {
    const html = renderUnpairedHtml()
    const startTag = html.indexOf('<script')
    const bodyStart = html.indexOf('>', startTag) + 1
    const bodyEnd = html.indexOf('</script>', bodyStart)
    expect(startTag).toBeGreaterThan(-1)
    expect(bodyEnd).toBeGreaterThan(bodyStart)
    expect(() => new vm.Script(html.slice(bodyStart, bodyEnd))).not.toThrow()
    expect(html).toContain('/manifest.webmanifest')
    expect(html).toContain('/apple-touch-icon.png')
  })
})

async function startServer() {
  const srv = new RemoteServer(null, '127.0.0.1')
  servers.push(srv)
  srv.attach(makeMinimalDeps())
  return srv.configure({ enabled: true, port: 0 })
}

/** Décode un PNG RVB 8 bits sans entrelacement : la forme d'une icône opaque. */
function decodeRgbPng(png: Buffer) {
  const width = png.readUInt32BE(16)
  const height = png.readUInt32BE(20)
  expect([png[24], png[25], png[28]]).toEqual([8, 2, 0]) // 8 bits, RVB sans alpha
  const idat: Buffer[] = []
  for (let at = 8; at < png.length; at += png.readUInt32BE(at) + 12) {
    const type = png.toString('latin1', at + 4, at + 8)
    expect(type).not.toBe('tRNS')
    if (type === 'IDAT') idat.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)))
  }
  const raw = inflateSync(Buffer.concat(idat))
  const stride = width * 3
  const pixels = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!
    for (let x = 0; x < stride; x++) {
      const a = x >= 3 ? pixels[y * stride + x - 3]! : 0
      const b = y > 0 ? pixels[(y - 1) * stride + x]! : 0
      const c = x >= 3 && y > 0 ? pixels[(y - 1) * stride + x - 3]! : 0
      const p = a + b - c
      const paeth =
        Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c)
          ? a
          : Math.abs(p - b) <= Math.abs(p - c)
            ? b
            : c
      const predicted = [0, a, b, (a + b) >> 1, paeth][filter]!
      pixels[y * stride + x] = (raw[y * (stride + 1) + 1 + x]! + predicted) & 255
    }
  }
  const at = (x: number, y: number) =>
    pixels.subarray(y * stride + x * 3, y * stride + x * 3 + 3).toString('hex')
  return { width, height, at }
}

const CORAL = 'ff7a59'

describe('identité Zapp sur le téléphone', () => {
  it('nomme le manifeste Zapp et sert ses icônes opaques, à de nouvelles adresses', async () => {
    const st = await startServer()
    const manifest = (await (await fetch(`${st.baseUrl}/manifest.webmanifest`)).json()) as {
      name: string
      short_name: string
      start_url: string
      background_color: string
      theme_color: string
      icons: { src: string; sizes: string; purpose: string }[]
    }
    expect(manifest).toMatchObject({
      name: 'Zapp',
      short_name: 'Zapp',
      start_url: '/',
      background_color: '#100d18',
      theme_color: '#100d18'
    })
    expect(manifest.icons.map((i) => [i.sizes, i.purpose])).toEqual([
      ['180x180', 'any'],
      ['512x512', 'any'],
      ['512x512', 'maskable']
    ])
    for (const icon of manifest.icons) {
      // Une adresse versionnée : le téléphone ne ressort pas l'ancienne icône de son cache.
      expect(icon.src).toMatch(/\?v=[0-9a-f]{8}$/)
      const res = await fetch(`${st.baseUrl}${icon.src}`)
      expect(res.headers.get('content-type')).toBe('image/png')
      const image = decodeRgbPng(Buffer.from(await res.arrayBuffer()))
      expect(`${image.width}x${image.height}`).toBe(icon.sizes)
      for (const [x, y] of [
        [0, 0],
        [image.width - 1, 0],
        [0, image.height - 1],
        [image.width - 1, image.height - 1]
      ] as const)
        expect(image.at(x, y)).toBe(CORAL)
      if (icon.purpose !== 'maskable') continue
      // Zone sûre d'Android : un disque de rayon 40 %. Rien d'autre que le fond au-dehors.
      let outside = 0
      for (let y = 0; y < image.height; y++)
        for (let x = 0; x < image.width; x++)
          if (Math.hypot(x - 255.5, y - 255.5) > 204.8 && image.at(x, y) !== CORAL) outside++
      expect(outside).toBe(0)
    }
  })

  it('met le même nom, la même couleur et la même icône dans les deux têtes de page', async () => {
    const st = await startServer()
    const manifest = (await (await fetch(`${st.baseUrl}/manifest.webmanifest`)).json()) as {
      icons: { src: string }[]
    }
    const touchIcon = `<link rel="apple-touch-icon" href="${manifest.icons[0]!.src}" />`
    for (const html of [renderUnpairedHtml(), readFileSync('src/phone/index.html', 'utf8')]) {
      expect(html).toContain('<meta name="theme-color" content="#100d18" />')
      expect(html).toContain(touchIcon)
      expect(html).toContain('<link rel="manifest" href="/manifest.webmanifest" />')
      expect(html).toMatch(/<title>Zapp[^<]*<\/title>/)
      // Posée sur l'écran d'accueil, la page s'ouvre sans la barre du navigateur.
      expect(html).toContain('<meta name="apple-mobile-web-app-title" content="Zapp" />')
      expect(html).toContain('<meta name="apple-mobile-web-app-capable" content="yes" />')
      expect(html).toContain('<meta name="mobile-web-app-capable" content="yes" />')
      expect(html).toContain(
        '<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />'
      )
    }
  })

  it('montre une page d’appairage Zapp autonome, qui échappe son message', () => {
    const html = renderUnpairedHtml()
    for (const part of [
      'id="pinForm"',
      '/pair-pin',
      'Zapp',
      'Scanne le QR code de Zapp sur le PC (Réglages → Application) ou saisis le code à 6 chiffres affiché au même endroit.',
      'inputmode="numeric"',
      'autocomplete="one-time-code"',
      '<label for="pinInput">',
      '#ff7a59'
    ])
      expect(html).toContain(part)
    expect(html).not.toContain('#6366f1')
    expect(html).not.toContain('/phone-assets/')
    expect(html).not.toMatch(/\b(vous|votre)\b|[a-zé]{2,}ez\b/i)
    // Sans script, rien du code ne doit partir dans l'adresse.
    expect(html).not.toMatch(/<input[^>]* name=/)
    // « 123 456 » collé ne doit pas être tronqué avant le nettoyage.
    expect(html).not.toContain('maxlength="6"')

    const hostile = renderUnpairedHtml('<img src=x onerror="a()">', 'abc')
    expect(hostile).not.toContain('<img src=x')
    expect(hostile).toContain('&lt;img src=x onerror=&quot;a()&quot;&gt;')
    expect(hostile).toContain('<script nonce="abc">')
  })

  it('tutoie dans les refus que le téléphone affiche, sans changer les statuts', async () => {
    const st = await startServer()
    const wrongPin = st.pairingPin === '000000' ? '111111' : '000000'
    const post = () =>
      fetch(`${st.baseUrl}/pair-pin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin: wrongPin })
      })

    const badQr = await fetch(`${st.baseUrl}/pair?t=faux`)
    expect(badQr.status).toBe(403)
    expect(await badQr.text()).toContain('Scanne le nouveau QR code dans Zapp sur le PC.')
    const stale = await fetch(`${st.baseUrl}/?pair=faux`)
    expect(await stale.text()).toContain('Saisis le nouveau code à 6 chiffres')
    const unpaired = await fetch(`${st.baseUrl}/api/state`)
    expect(unpaired.status).toBe(401)
    expect(await unpaired.json()).toEqual({
      error: 'Appareil non appairé. Scanne le QR code dans Zapp sur le PC.'
    })
    const wrong = await post()
    expect(wrong.status).toBe(403)
    expect(await wrong.json()).toEqual({
      error: 'Code PIN incorrect. Vérifie le code à 6 chiffres dans Zapp sur le PC.'
    })
    for (let i = 0; i < 4; i++) await post()
    const throttled = await post()
    expect(throttled.status).toBe(429)
    expect(((await throttled.json()) as { error: string }).error).toMatch(
      /^Trop de tentatives\. Réessaie dans \d+ s\.$/
    )
  })
})

/** Le script en ligne de la page d'appairage, joué contre une page et un réseau factices. */
function runPairingScript() {
  const html = renderUnpairedHtml()
  const js = html.slice(html.indexOf('>', html.indexOf('<script')) + 1, html.indexOf('</script>'))
  const element = () => ({
    value: '',
    textContent: '',
    disabled: false,
    attributes: {} as Record<string, string>,
    setAttribute(name: string, value: string) {
      this.attributes[name] = value
    },
    removeAttribute(name: string) {
      delete this.attributes[name]
    },
    focus: () => undefined,
    oninput: null as null | (() => void),
    onsubmit: null as null | ((e: { preventDefault: () => void }) => void)
  })
  const els = { pinForm: element(), pinInput: element(), pinBtn: element(), pinErr: element() }
  const sent: FakeXhr[] = []
  class FakeXhr {
    status = 0
    responseText = ''
    timeout = 0
    url = ''
    body = ''
    onload: () => void = () => undefined
    onerror: () => void = () => undefined
    ontimeout: () => void = () => undefined
    open(_method: string, url: string) {
      this.url = url
    }
    setRequestHeader() {}
    send(body: string) {
      this.body = body
      sent.push(this)
    }
  }
  const replace = vi.fn()
  vm.runInNewContext(js, {
    document: { getElementById: (id: keyof typeof els) => els[id] },
    location: { replace },
    XMLHttpRequest: FakeXhr
  })
  const type = (value: string) => {
    els.pinInput.value = value
    els.pinInput.oninput!()
  }
  const submit = () => els.pinForm.onsubmit!({ preventDefault: () => undefined })
  const answer = (status: number, body: string) => {
    const xhr = sent[sent.length - 1]!
    xhr.status = status
    xhr.responseText = body
    xhr.onload()
  }
  return { ...els, sent, replace, type, submit, answer }
}

describe('saisie du code sur la page d’appairage', () => {
  it('accepte « 123 456 » collé, n’envoie qu’une fois et ouvre la page', () => {
    const page = runPairingScript()
    page.type('123 456')
    expect(page.pinInput.value).toBe('123456')
    page.submit()
    page.submit()
    expect(page.sent).toHaveLength(1)
    expect(page.sent[0]!.url).toBe('/pair-pin')
    expect(JSON.parse(page.sent[0]!.body)).toEqual({ pin: '123456' })
    expect(page.pinBtn.disabled).toBe(true)
    page.answer(200, '{"ok":true}')
    expect(page.replace).toHaveBeenCalledWith('/')
  })

  it('refuse un code incomplet sans rien envoyer', () => {
    const page = runPairingScript()
    page.type('12')
    page.submit()
    expect(page.sent).toHaveLength(0)
    expect(page.pinErr.textContent).toBe('Saisis les 6 chiffres affichés dans Zapp sur le PC.')
    expect(page.pinInput.attributes['aria-invalid']).toBe('true')
    expect(page.pinBtn.disabled).toBe(false)
    page.type('123')
    expect(page.pinErr.textContent).toBe('')
    expect(page.pinInput.attributes['aria-invalid']).toBeUndefined()
  })

  it('montre le refus du PC sous le champ et garde la saisie', () => {
    const page = runPairingScript()
    page.type('000000')
    page.submit()
    page.answer(403, '{"error":"Refus du PC."}')
    expect(page.pinErr.textContent).toBe('Refus du PC.')
    expect(page.pinInput.attributes['aria-invalid']).toBe('true')
    expect(page.pinInput.value).toBe('000000')
    expect(page.pinBtn.disabled).toBe(false)
    expect(page.replace).not.toHaveBeenCalled()
  })

  // Le code n'y est pour rien : le champ n'est pas annoncé « non valide ».
  it.each([429, 500, 503])('ne met pas en cause le code quand le PC répond %i', (status) => {
    const page = runPairingScript()
    page.type('000000')
    page.submit()
    page.answer(status, '{"error":"Réessaie plus tard."}')
    expect(page.pinErr.textContent).toBe('Réessaie plus tard.')
    expect(page.pinInput.attributes['aria-invalid']).toBeUndefined()
    expect(page.pinBtn.disabled).toBe(false)
  })

  it.each(['onerror', 'ontimeout'] as const)('garde la saisie après un échec réseau (%s)', (on) => {
    const page = runPairingScript()
    page.type('000000')
    page.submit()
    expect(page.sent[0]!.timeout).toBeGreaterThan(0)
    page.sent[0]![on]()
    expect(page.pinErr.textContent).toContain('PC injoignable')
    expect(page.pinInput.attributes['aria-invalid']).toBeUndefined()
    expect(page.pinInput.value).toBe('000000')
    expect(page.pinBtn.disabled).toBe(false)
    page.submit()
    expect(page.sent).toHaveLength(2)
  })
})
