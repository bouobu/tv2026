/* global Response, Request, URL, caches, fetch */
/**
 * TV2026 Free Feedback Relay (Cloudflare Worker) -> GitHub Issues.
 *
 * Allows any TV2026 user (Windows, Ubuntu/Linux, iPhone Remote PWA, Samsung TV)
 * to submit bugs, A/V sync reports, or feature ideas WITHOUT needing a GitHub
 * account, while keeping the GitHub token strictly server-side.
 *
 * Security & abuse protections:
 *  - Fine-grained GitHub PAT scoped ONLY to `Issues: Read & Write` on `charles331/zapp`.
 *  - Strict 16 KiB body limit, field length caps, and category/source allowlists.
 *  - Defense-in-depth scrubbing of URLs with credentials/tokens inside logs.
 *  - Per-IP rate limiting (5 reports per 10 minutes via Cloudflare Cache API).
 *  - Requires `X-TV2026-Client` header to reject generic drive-by bots.
 */

const ALLOWED_CATEGORIES = {
  bug: { label: 'bug', emoji: '🐛', title: 'Bug' },
  sync: { label: 'sync-tv', emoji: '🔊', title: 'Décalage son/image' },
  feature: { label: 'enhancement', emoji: '💡', title: 'Suggestion' },
  other: { label: 'feedback', emoji: '💬', title: 'Retour' }
}

const ALLOWED_SOURCES = {
  'app-pc': 'App PC',
  'iphone-remote': 'Télécommande iPhone / Mobile',
  'tizen-tv': 'TV Samsung Tizen'
}

const MAX_BODY_BYTES = 16 * 1024
const RATE_LIMIT_MAX = 5
const RATE_LIMIT_WINDOW_SECS = 600

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    }
  })
}

function scrubText(text) {
  return String(text || '')
    .replace(/\bhttps?:\/\/[^\s)>"']+/gi, '[url-masquee]')
    .replace(/(password|pass|token|api_key|apikey|secret|authorization)\s*[:=]\s*[^\s,&;]+/gi, '$1=[masque]')
    .trim()
}

function clampString(val, maxLen) {
  if (typeof val !== 'string') return ''
  return val.replace(/\0/g, '').trim().slice(0, maxLen)
}

async function checkRateLimit(request) {
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown'
  const bucket = Math.floor(Date.now() / (RATE_LIMIT_WINDOW_SECS * 1000))
  const key = new Request(`https://rate.tv2026.internal/${encodeURIComponent(ip)}/${bucket}`)
  const cache = caches.default
  const existing = await cache.match(key)
  const count = existing ? Number(await existing.text()) || 0 : 0
  if (count >= RATE_LIMIT_MAX) {
    return false
  }
  await cache.put(
    key,
    new Response(String(count + 1), {
      headers: { 'Cache-Control': `public, max-age=${RATE_LIMIT_WINDOW_SECS}` }
    })
  )
  return true
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)

    if (request.method === 'GET' && url.pathname === '/health') {
      return jsonResponse({ ok: true, service: 'tv2026-feedback-relay' })
    }

    if (request.method !== 'POST' || url.pathname !== '/feedback') {
      return jsonResponse({ error: 'Not found' }, 404)
    }

    if (!request.headers.get('X-TV2026-Client')) {
      return jsonResponse({ error: 'Client non reconnu.' }, 400)
    }

    const contentLength = Number(request.headers.get('content-length') || '0')
    if (contentLength > MAX_BODY_BYTES) {
      return jsonResponse({ error: 'Message trop volumineux.' }, 413)
    }

    if (!env.GITHUB_TOKEN || !env.GITHUB_REPO) {
      return jsonResponse({ error: 'Relai feedback non configuré.' }, 503)
    }

    const allowed = await checkRateLimit(request)
    if (!allowed) {
      return jsonResponse(
        { error: 'Trop de retours envoyés récemment. Réessayez dans quelques minutes.' },
        429
      )
    }

    let raw
    try {
      raw = await request.text()
    } catch {
      return jsonResponse({ error: 'Requête illisible.' }, 400)
    }
    if (raw.length > MAX_BODY_BYTES) {
      return jsonResponse({ error: 'Message trop volumineux.' }, 413)
    }

    let payload
    try {
      payload = JSON.parse(raw)
    } catch {
      return jsonResponse({ error: 'JSON invalide.' }, 400)
    }

    const catKey = ALLOWED_CATEGORIES[payload.category] ? payload.category : 'other'
    const cat = ALLOWED_CATEGORIES[catKey]
    const sourceKey = ALLOWED_SOURCES[payload.source] ? payload.source : 'app-pc'
    const sourceLabel = ALLOWED_SOURCES[sourceKey]

    const title = clampString(payload.title, 120)
    const message = clampString(payload.message, 4000)
    if (message.length < 5) {
      return jsonResponse({ error: 'Veuillez décrire brièvement votre retour (5 caractères min).' }, 400)
    }

    const appVersion = clampString(payload.appVersion, 32) || 'inconnue'
    const platform = clampString(payload.platform, 32) || 'inconnue'
    const osRelease = clampString(payload.osRelease, 64)
    const playbackContext = clampString(payload.playbackContext, 200)
    const logs = scrubText(clampString(payload.logs, 6000))

    const issueTitle = `${cat.emoji} [${sourceLabel}] ${title || message.split('\n')[0].slice(0, 72)}`

    const sections = [
      `### Retour utilisateur (${cat.title})`,
      '',
      message,
      '',
      '### Contexte technique',
      `- **Source** : ${sourceLabel} (\`${sourceKey}\`)`,
      `- **Version TV2026** : \`${appVersion}\``,
      `- **Plateforme PC** : \`${platform}\`${osRelease ? ` (${osRelease})` : ''}`
    ]
    if (playbackContext) {
      sections.push(`- **Lecture active** : ${playbackContext}`)
    }
    if (logs) {
      sections.push('', '<details>', '<summary>Extrait du journal (nettoyé, opt-in)</summary>', '', '```text', logs, '```', '</details>')
    }
    sections.push('', '_Envoyé volontairement depuis TV2026 via le relai feedback._')

    const labels = ['feedback']
    if (cat.label !== 'feedback') labels.push(cat.label)

    const ghRes = await fetch(`https://api.github.com/repos/${env.GITHUB_REPO}/issues`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.GITHUB_TOKEN}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'User-Agent': 'tv2026-feedback-relay',
        'X-GitHub-Api-Version': '2022-11-28'
      },
      body: JSON.stringify({
        title: issueTitle.slice(0, 200),
        body: sections.join('\n'),
        labels
      })
    })

    if (!ghRes.ok) {
      return jsonResponse({ error: 'Impossible de créer le ticket GitHub pour le moment.' }, 502)
    }

    const created = await ghRes.json()
    return jsonResponse(
      {
        ok: true,
        issueNumber: created.number,
        issueUrl: created.html_url
      },
      201
    )
  }
}
