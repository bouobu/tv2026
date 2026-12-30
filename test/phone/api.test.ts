import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Api = typeof import('@phone/lib/api')

const UNREACHABLE = 'PC injoignable. Vérifie le Wi-Fi et que Zapp est ouvert sur le PC.'
const TIMEOUT = 'Délai dépassé. Vérifie le Wi-Fi et que Zapp est ouvert sur le PC.'

const fetchMock = vi.fn()
const reload = vi.fn()
let session: Map<string, string>
let mod: Api

const reply = (status: number, body: unknown): Response =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })

/** Un `fetch` qui ne répond jamais, mais s'interrompt avec son signal. */
const hang = (_url: string, init: RequestInit): Promise<Response> =>
  new Promise((_, reject) => {
    const abort = (): void => reject(new DOMException('Aborted', 'AbortError'))
    if (init.signal?.aborted) abort()
    else init.signal?.addEventListener('abort', abort)
  })

beforeEach(async () => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  reload.mockClear()
  vi.stubGlobal('location', { reload })
  session = new Map()
  vi.stubGlobal('sessionStorage', {
    getItem: (k: string) => session.get(k) ?? null,
    setItem: (k: string, v: string) => void session.set(k, v)
  })
  vi.resetModules()
  mod = await import('@phone/lib/api')
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('api', () => {
  it('lit du JSON avec les paramètres et le cookie de la même origine', async () => {
    fetchMock.mockResolvedValue(reply(200, { ok: true }))
    await expect(
      mod.api.get('/api/search', { q: 'été & co', source: ['a', 'b'] })
    ).resolves.toEqual({ ok: true })
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe('/api/search?q=%C3%A9t%C3%A9+%26+co&source=a&source=b')
    expect(init).toMatchObject({ method: 'GET', credentials: 'same-origin' })
  })

  it('laisse partir une demande quand la page se ferme, si on le veut', async () => {
    fetchMock.mockImplementation(async () => reply(200, { ok: true }))
    await mod.api.post('/api/hls/stop', {}, { keepalive: true })
    await mod.api.post('/api/play', {})
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({ keepalive: true })
    expect(fetchMock.mock.calls[1]![1]).not.toHaveProperty('keepalive')
  })

  it('envoie un corps JSON', async () => {
    fetchMock.mockResolvedValue(reply(200, { ok: true }))
    await mod.api.post('/api/play', { id: 7 })
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe('/api/play')
    expect(init).toMatchObject({
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: '{"id":7}'
    })
  })

  it('reprend le message du serveur, avec le statut', async () => {
    fetchMock.mockResolvedValue(reply(409, { error: 'La TV est hors ligne.' }))
    const error = await mod.api.post('/api/play', {}).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(mod.ApiError)
    expect(error).toMatchObject({ message: 'La TV est hors ligne.', status: 409 })
  })

  it('donne un message court sans texte du serveur', async () => {
    fetchMock.mockResolvedValue(reply(500, '<html>'))
    await expect(mod.api.get('/api/state')).rejects.toThrow('Erreur du PC (500).')
    fetchMock.mockResolvedValue(reply(200, '<html>'))
    await expect(mod.api.get('/api/state')).rejects.toThrow('Réponse illisible du PC.')
  })

  it('traduit une panne réseau et un délai dépassé', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'))
    await expect(mod.api.get('/api/state')).rejects.toThrow(UNREACHABLE)

    vi.useFakeTimers()
    fetchMock.mockImplementation(hang)
    const failed = expect(mod.api.get('/api/state')).rejects.toThrow(TIMEOUT)
    await vi.advanceTimersByTimeAsync(12_000)
    await failed
  })

  it('laisse 25 s au démarrage de la lecture, ou le délai demandé', async () => {
    vi.useFakeTimers()
    fetchMock.mockImplementation(hang)
    const settled = vi.fn()
    mod.api.post('/api/hls/start', {}).catch(settled)
    await vi.advanceTimersByTimeAsync(24_999)
    expect(settled).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(settled).toHaveBeenCalledTimes(1)

    const short = vi.fn()
    mod.api.get('/api/state', undefined, { timeoutMs: 50 }).catch(short)
    await vi.advanceTimersByTimeAsync(50)
    expect(short).toHaveBeenCalledTimes(1)
  })

  it('une annulation demandée reste une annulation', async () => {
    fetchMock.mockImplementation(hang)
    const controller = new AbortController()
    const pending = mod.api.get('/api/search', {}, { signal: controller.signal })
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    // Signal déjà annulé avant l'appel.
    await expect(
      mod.api.get('/api/search', {}, { signal: controller.signal })
    ).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('recharge la page une seule fois sur 401', async () => {
    fetchMock.mockImplementation(async () => reply(401, { error: 'Appairage requis' }))
    for (let i = 0; i < 3; i++) {
      await expect(mod.api.get('/api/state')).rejects.toMatchObject({ status: 401 })
    }
    expect(reload).toHaveBeenCalledTimes(1)
  })

  /** La page rechargée : modules neufs, même `sessionStorage`. */
  const reloadedPage = async (): Promise<Api> => {
    vi.resetModules()
    return import('@phone/lib/api')
  }
  const refused = async (page: Api): Promise<void> => {
    await expect(page.api.get('/api/state')).rejects.toMatchObject({ status: 401 })
  }

  it('ne recharge pas en boucle une page que l’API refuse', async () => {
    vi.useFakeTimers()
    fetchMock.mockImplementation(async () => reply(401, {}))
    await refused(mod)
    const again = await reloadedPage()
    await refused(again)
    expect(reload).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(60_000)
    await refused(again)
    expect(reload).toHaveBeenCalledTimes(2)
  })

  it('recharge quand même si le stockage de session est bloqué', async () => {
    const blocked = (): never => {
      throw new Error('SecurityError')
    }
    vi.stubGlobal('sessionStorage', { getItem: blocked, setItem: blocked })
    fetchMock.mockImplementation(async () => reply(401, {}))
    await refused(mod)
    await refused(mod)
    expect(reload).toHaveBeenCalledTimes(1)
  })
})
