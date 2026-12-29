import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildGithubIssueFallbackUrl,
  sanitizeFeedbackLogs,
  submitFeedback
} from '../../src/main/feedback/feedbackService'

describe('feedbackService', () => {
  const servers: Server[] = []

  afterEach(async () => {
    while (servers.length > 0) {
      const s = servers.pop()!
      await new Promise<void>((r) => s.close(() => r()))
    }
  })

  it('tutoie dans la note d’un rapport coupé', () => {
    const url = buildGithubIssueFallbackUrl({
      category: 'bug',
      source: 'iphone-remote',
      title: 'Titre',
      markdown: 'a'.repeat(4000)
    })
    expect(new URL(url).searchParams.get('body')).toContain(
      '_(extrait tronqué — copie le rapport complet si besoin)_'
    )
  })

  it('redacts credentials, Bearer tokens and raw HTTP(S) URLs from attached logs', () => {
    const out = sanitizeFeedbackLogs([
      {
        id: 1,
        tsMs: Date.UTC(2026, 11, 20, 14, 0, 0),
        level: 'warn',
        scope: 'live',
        message:
          'Échec flux http://panel.example:8080/live/user/super-secret-pass-99/123.ts Bearer tok123'
      }
    ])
    expect(out).not.toContain('super-secret-pass-99')
    expect(out).not.toContain('panel.example')
    expect(out).not.toContain('tok123')
    expect(out).toContain('[url]')
  })

  it('returns a pre-filled GitHub fallback URL when relayUrl is not configured', async () => {
    const res = await submitFeedback(
      {
        category: 'sync',
        title: 'Décalage son Direct TF1',
        message: 'Après 15 minutes le son se décale de 1 seconde sur la TV Samsung.',
        includeLogs: true,
        source: 'iphone-remote'
      },
      {
        appVersion: '0.30.0',
        platform: 'win32',
        osVersion: '10.0.22631',
        playbackContext: 'TV Samsung (playing, direct)',
        logs: [
          {
            id: 1,
            tsMs: Date.UTC(2026, 11, 20, 14, 5, 0),
            level: 'info',
            scope: 'remote',
            message: 'Chaîne lancée'
          }
        ],
        relayUrl: ''
      }
    )

    expect(res.mode).toBe('fallback')
    expect(res.fallbackUrl).toMatch(/^https:\/\/github\.com\/charles331\/zapp\/issues\/new\?/)
    expect(res.fallbackUrl).toContain('labels=feedback%2Csync-tv')
    expect(res.markdown).toContain('Télécommande iPhone / Mobile')
    expect(res.markdown).toContain('0.30.0')
    expect(res.markdown).toContain('Chaîne lancée')
  })

  it('submits cleanly to the Cloudflare relay and returns the created GitHub issue', async () => {
    let capturedHeader = ''
    let capturedBody: Record<string, unknown> | null = null

    const srv = createServer((req, res) => {
      capturedHeader = String(req.headers['x-tv2026-client'] ?? '')
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => chunks.push(c))
      req.on('end', () => {
        capturedBody = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>
        res.writeHead(201, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            ok: true,
            issueNumber: 142,
            issueUrl: 'https://github.com/charles331/zapp/issues/142'
          })
        )
      })
    })
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
    servers.push(srv)
    const port = (srv.address() as AddressInfo).port

    const res = await submitFeedback(
      {
        category: 'bug',
        title: 'Crash sur Ubuntu',
        message: 'L’écran réglages ne charge pas correctement sur Ubuntu 24.04.',
        includeLogs: false,
        source: 'app-pc'
      },
      {
        appVersion: '0.30.0',
        platform: 'linux',
        osVersion: '6.8.0-ubuntu',
        relayUrl: `http://127.0.0.1:${port}`
      }
    )

    expect(res.mode).toBe('relay')
    expect(res.issueNumber).toBe(142)
    expect(res.issueUrl).toBe('https://github.com/charles331/zapp/issues/142')
    expect(capturedHeader).toBe('tv2026/0.30.0')
    expect(capturedBody).toMatchObject({
      category: 'bug',
      title: 'Crash sur Ubuntu',
      source: 'app-pc',
      platform: 'linux',
      logs: ''
    })
  })

  it('falls back gracefully when the relay returns an HTTP error', async () => {
    const srv = createServer((_req, res) => {
      res.writeHead(429, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'Trop de retours envoyés récemment.' }))
    })
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
    servers.push(srv)
    const port = (srv.address() as AddressInfo).port

    const res = await submitFeedback(
      {
        category: 'feature',
        message: 'Ajouter un raccourci pour la resynchro audio',
        source: 'app-pc'
      },
      {
        appVersion: '0.30.0',
        relayUrl: `http://127.0.0.1:${port}`
      }
    )

    expect(res.mode).toBe('fallback')
    expect(res.relayError).toBe('Trop de retours envoyés récemment.')
    expect(res.fallbackUrl).toContain('github.com/charles331/zapp/issues/new')
  })

  it('rejects empty or too-short messages', async () => {
    await expect(
      submitFeedback({ category: 'other', message: 'abc' }, { appVersion: '0.30.0' })
    ).rejects.toThrow(/5 caractères/i)
  })
})
