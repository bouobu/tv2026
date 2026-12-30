/**
 * Accès à l'API du PC. Tout échec est une `ApiError` au message affichable ;
 * seule une annulation demandée par l'appelant reste une `AbortError`.
 */
const TIMEOUT_MS = 12_000
/** Démarrer la lecture attend le fournisseur. */
const HLS_START_TIMEOUT_MS = 25_000

const HINT = 'Vérifie le Wi-Fi et que Zapp est ouvert sur le PC.'

export class ApiError extends Error {
  constructor(
    message: string,
    /** Statut HTTP, ou 0 si le PC n'a pas répondu. */
    public status: number
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

export interface RequestOptions {
  signal?: AbortSignal
  timeoutMs?: number
  /** La demande part même si la page se ferme. */
  keepalive?: boolean
}

export type Params = Record<string, string | string[]>

const RELOAD_KEY = 'tv2026_reload_401'
const RELOAD_GAP_MS = 60_000

let reloading = false

/**
 * La page rechargée affiche l'appairage. Une seule fois par minute : une page
 * servie alors que l'API refuse tournerait sinon en boucle.
 */
function reloadForPairing(): void {
  if (reloading) return
  try {
    if (Date.now() - Number(sessionStorage.getItem(RELOAD_KEY)) < RELOAD_GAP_MS) return
    sessionStorage.setItem(RELOAD_KEY, String(Date.now()))
  } catch {
    // Stockage bloqué : on recharge sans mémoire des fois d'avant.
  }
  reloading = true
  location.reload()
}

async function request<T>(path: string, init: RequestInit, opts: RequestOptions): Promise<T> {
  const { signal } = opts
  const aborted = (): DOMException => new DOMException('Aborted', 'AbortError')
  if (signal?.aborted) throw aborted()

  const controller = new AbortController()
  const abort = (): void => controller.abort()
  signal?.addEventListener('abort', abort, { once: true })
  const route = path.split('?')[0]
  const timer = setTimeout(
    abort,
    opts.timeoutMs ?? (route === '/api/hls/start' ? HLS_START_TIMEOUT_MS : TIMEOUT_MS)
  )
  try {
    const response = await fetch(path, {
      ...init,
      credentials: 'same-origin',
      ...(opts.keepalive ? { keepalive: true } : {}),
      signal: controller.signal
    })
    if (response.status === 401) {
      reloadForPairing()
      throw new ApiError('Appairage requis', 401)
    }
    const data: unknown = await response.json().catch((e: unknown) => {
      // Corps coupé en route : une panne. Corps qui n'est pas du JSON : `null`.
      if (e instanceof SyntaxError) return null
      throw e
    })
    if (!response.ok) {
      const text = (data as { error?: unknown } | null)?.error
      throw new ApiError(
        typeof text === 'string' && text ? text : `Erreur du PC (${response.status}).`,
        response.status
      )
    }
    if (data === null) throw new ApiError('Réponse illisible du PC.', response.status)
    return data as T
  } catch (e) {
    if (signal?.aborted) throw aborted()
    if (e instanceof ApiError) throw e
    if (controller.signal.aborted) throw new ApiError(`Délai dépassé. ${HINT}`, 0)
    throw new ApiError(`PC injoignable. ${HINT}`, 0)
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
  }
}

function withParams(path: string, params?: Params): string {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(params ?? {})) {
    for (const v of Array.isArray(value) ? value : [value]) query.append(key, v)
  }
  const text = query.toString()
  return text ? `${path}?${text}` : path
}

export const api = {
  get<T>(path: string, params?: Params, opts: RequestOptions = {}): Promise<T> {
    return request<T>(withParams(path, params), { method: 'GET' }, opts)
  },
  post<T>(path: string, body: unknown, opts: RequestOptions = {}): Promise<T> {
    return request<T>(
      path,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      },
      opts
    )
  }
}
