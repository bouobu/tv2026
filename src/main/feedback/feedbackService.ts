/**
 * Voluntary user feedback service (PC Windows / Ubuntu + iPhone Remote PWA).
 *
 * Privacy & security invariants:
 *  - Strictly opt-in: NEVER sends anything automatically or in the background.
 *  - Zero IPTV credentials, provider URLs, pairing tokens or local file paths:
 *    all attached logs and context go through `scrubSecrets()` + raw URL redaction.
 *  - Posts to the free Cloudflare Worker relay (which holds the Issues-only GitHub
 *    token server-side so users never need a GitHub account).
 *  - Always returns a pre-filled GitHub Issue fallback URL + sanitized Markdown so
 *    even offline or before the Worker URL is configured, feedback is never lost.
 */
import { release as osRelease } from 'os'
import type {
  FeedbackCategory,
  FeedbackSource,
  LogEntry,
  SendFeedbackRequest,
  SendFeedbackResponse
} from '@shared/index'
import { scrubSecrets } from '../log/scrub'

/**
 * Public URL of the deployed Cloudflare Worker feedback relay (`workers/feedback-relay`).
 * Leave empty until deployed, or override with `TV2026_FEEDBACK_URL`.
 */
export const DEFAULT_FEEDBACK_RELAY_URL = ''

const GITHUB_REPO = 'charles331/zapp'
const RELAY_TIMEOUT_MS = 12_000
const MAX_MESSAGE_LEN = 4000
const MAX_TITLE_LEN = 120
const MAX_LOGS_LEN = 5500

const CATEGORY_META: Record<FeedbackCategory, { label: string; emoji: string; title: string }> = {
  bug: { label: 'bug', emoji: '🐛', title: 'Bug' },
  sync: { label: 'sync-tv', emoji: '🔊', title: 'Décalage son/image' },
  feature: { label: 'enhancement', emoji: '💡', title: 'Suggestion' },
  other: { label: 'feedback', emoji: '💬', title: 'Retour' }
}

const SOURCE_LABEL: Record<FeedbackSource, string> = {
  'app-pc': 'App PC',
  'iphone-remote': 'Télécommande iPhone / Mobile',
  'tizen-tv': 'TV Samsung Tizen'
}

export function isFeedbackCategory(v: unknown): v is FeedbackCategory {
  return v === 'bug' || v === 'sync' || v === 'feature' || v === 'other'
}

export function isFeedbackSource(v: unknown): v is FeedbackSource {
  return v === 'app-pc' || v === 'iphone-remote' || v === 'tizen-tv'
}

/** Scrub secrets and raw HTTP(S) URLs from a string before attaching it to a public GitHub issue. */
export function sanitizeFeedbackText(raw: string): string {
  return scrubSecrets(raw)
    .replace(/\bhttps?:\/\/[^\s)>"']+/gi, '[url]')
    .replace(/\0/g, '')
    .trim()
}

/** Format & aggressively redact the most recent log lines (never exposes IPTV URLs or credentials). */
export function sanitizeFeedbackLogs(entries: LogEntry[]): string {
  if (!entries.length) return ''
  const lines = entries.slice(-30).map((e) => {
    const ts = new Date(e.tsMs).toISOString().slice(11, 19)
    return `${ts} ${e.level.toUpperCase()} [${e.scope}] ${sanitizeFeedbackText(e.message)}`
  })
  const joined = lines.join('\n')
  return joined.length > MAX_LOGS_LEN ? joined.slice(joined.length - MAX_LOGS_LEN) : joined
}

export interface SubmitFeedbackContext {
  appVersion: string
  platform?: NodeJS.Platform
  osVersion?: string
  playbackContext?: string
  logs?: LogEntry[]
  relayUrl?: string
  fetchImpl?: typeof fetch
}

export function buildFeedbackMarkdown(opts: {
  category: FeedbackCategory
  source: FeedbackSource
  message: string
  appVersion: string
  platform: string
  osVersion: string
  playbackContext?: string
  logsText?: string
}): string {
  const cat = CATEGORY_META[opts.category]
  const srcLabel = SOURCE_LABEL[opts.source]
  const lines = [
    `### Retour utilisateur (${cat.title})`,
    '',
    opts.message,
    '',
    '### Contexte technique',
    `- **Source** : ${srcLabel} (\`${opts.source}\`)`,
    `- **Version TV2026** : \`${opts.appVersion}\``,
    `- **Plateforme** : \`${opts.platform}\`${opts.osVersion ? ` (${opts.osVersion})` : ''}`
  ]
  if (opts.playbackContext) {
    lines.push(`- **Lecture active** : ${opts.playbackContext}`)
  }
  if (opts.logsText) {
    lines.push(
      '',
      '<details>',
      '<summary>Extrait du journal (nettoyé)</summary>',
      '',
      '```text',
      opts.logsText,
      '```',
      '</details>'
    )
  }
  return lines.join('\n')
}

export function buildGithubIssueFallbackUrl(opts: {
  category: FeedbackCategory
  source: FeedbackSource
  title: string
  markdown: string
}): string {
  const cat = CATEGORY_META[opts.category]
  const srcLabel = SOURCE_LABEL[opts.source]
  const issueTitle = `${cat.emoji} [${srcLabel}] ${opts.title}`.slice(0, 160)
  const labels = cat.label === 'feedback' ? 'feedback' : `feedback,${cat.label}`
  const body =
    opts.markdown.length > 3200
      ? `${opts.markdown.slice(0, 3150)}\n\n_(extrait tronqué — copie le rapport complet si besoin)_`
      : opts.markdown
  const params = new URLSearchParams({
    title: issueTitle,
    labels,
    body
  })
  return `https://github.com/${GITHUB_REPO}/issues/new?${params.toString()}`
}

export async function submitFeedback(
  req: SendFeedbackRequest,
  ctx: SubmitFeedbackContext
): Promise<SendFeedbackResponse> {
  const category: FeedbackCategory = isFeedbackCategory(req.category) ? req.category : 'other'
  const source: FeedbackSource = isFeedbackSource(req.source) ? req.source : 'app-pc'
  const message = scrubSecrets(String(req.message ?? '')).replace(/\0/g, '').trim().slice(0, MAX_MESSAGE_LEN)
  if (message.length < 5) {
    throw new Error('Décris brièvement ton retour (5 caractères minimum).')
  }
  const rawTitle = scrubSecrets(String(req.title ?? '')).replace(/\0/g, '').trim().slice(0, MAX_TITLE_LEN)
  const effectiveTitle = rawTitle || message.split('\n')[0]!.slice(0, 72)

  const platform = ctx.platform ?? process.platform
  const osVersion = ctx.osVersion ?? osRelease()
  const playbackContext = ctx.playbackContext ? sanitizeFeedbackText(ctx.playbackContext).slice(0, 180) : undefined
  const logsText = req.includeLogs && ctx.logs ? sanitizeFeedbackLogs(ctx.logs) : ''

  const markdown = buildFeedbackMarkdown({
    category,
    source,
    message,
    appVersion: ctx.appVersion,
    platform,
    osVersion,
    playbackContext,
    logsText: logsText || undefined
  })

  const fallbackUrl = buildGithubIssueFallbackUrl({
    category,
    source,
    title: effectiveTitle,
    markdown
  })

  const configuredRelay = (
    ctx.relayUrl ??
    process.env['TV2026_FEEDBACK_URL'] ??
    DEFAULT_FEEDBACK_RELAY_URL
  ).trim()

  if (!configuredRelay) {
    return {
      mode: 'fallback',
      fallbackUrl,
      markdown,
      relayError: 'Relai feedback non encore configuré : utilise le lien GitHub pré-rempli.'
    }
  }

  let endpoint: string
  try {
    const parsed = new URL(configuredRelay)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error('Protocole relai invalide')
    }
    const base = configuredRelay.replace(/\/+$/, '')
    endpoint = base.endsWith('/feedback') ? base : `${base}/feedback`
  } catch {
    return {
      mode: 'fallback',
      fallbackUrl,
      markdown,
      relayError: 'URL du relai feedback invalide.'
    }
  }

  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), RELAY_TIMEOUT_MS)
  timer.unref?.()
  try {
    const fetchFn = ctx.fetchImpl ?? fetch
    const res = await fetchFn(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-TV2026-Client': `tv2026/${ctx.appVersion}`
      },
      body: JSON.stringify({
        category,
        title: effectiveTitle,
        message,
        source,
        appVersion: ctx.appVersion,
        platform,
        osRelease: osVersion,
        playbackContext,
        logs: logsText
      }),
      signal: abort.signal
    })
    if (!res.ok) {
      let detail = `HTTP ${res.status}`
      try {
        const errBody = (await res.json()) as { error?: string }
        if (typeof errBody.error === 'string' && errBody.error) detail = errBody.error
      } catch {
        // ignore parse error
      }
      return {
        mode: 'fallback',
        fallbackUrl,
        markdown,
        relayError: detail
      }
    }
    const data = (await res.json()) as { issueNumber?: number; issueUrl?: string }
    if (typeof data.issueUrl === 'string' && data.issueUrl.startsWith('https://github.com/')) {
      return {
        mode: 'relay',
        issueNumber: typeof data.issueNumber === 'number' ? data.issueNumber : undefined,
        issueUrl: data.issueUrl,
        fallbackUrl,
        markdown
      }
    }
    return {
      mode: 'fallback',
      fallbackUrl,
      markdown,
      relayError: 'Réponse inattendue du relai feedback.'
    }
  } catch (e) {
    return {
      mode: 'fallback',
      fallbackUrl,
      markdown,
      relayError: e instanceof Error ? e.message : 'Erreur réseau'
    }
  } finally {
    clearTimeout(timer)
  }
}
