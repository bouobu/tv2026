import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { COOKIE_MAX_AGE_SECS } from '@main/remoteServer/auth'
import { loadPhoneBundle, PHONE_CSP } from '@main/remoteServer/phoneBundle'
import { RemoteServer, type RemoteServerDeps } from '@main/remoteServer/RemoteServer'
import { pairPhone } from './pairPhone'

const INDEX = '<!doctype html><title>Zapp</title><div id="root"></div>'

let dir: string
let base: string
let cookie: string
let pin: string
let srv: RemoteServer
const log = vi.fn()

/** Les routes de la page ne lisent ni les dépôts ni le lecteur. */
function makeDeps(phoneBundle: RemoteServerDeps['phoneBundle']): RemoteServerDeps {
  return {
    platform: 'win32',
    emit: vi.fn(),
    getForbiddenUrlTokens: () => [],
    log,
    phoneBundle
  } as unknown as RemoteServerDeps
}

/** L'adresse qu'une page posée sur l'écran d'accueil garde. */
async function launchPath(): Promise<string> {
  const res = await fetch(`${base}/manifest.webmanifest`, { headers: { cookie } })
  return ((await res.json()) as { start_url: string }).start_url
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'zapp-bundle-'))
  writeFileSync(join(dir, 'index.html'), INDEX)
  writeFileSync(join(dir, 'app-abc.js'), 'export {}')
  writeFileSync(join(dir, 'style-abc.css'), 'body{}')
  writeFileSync(join(dir, 'f-abc.woff2'), Buffer.from([0x77, 0x4f, 0x46, 0x32]))
  writeFileSync(join(dir, 'notes.txt'), 'privé')
  mkdirSync(join(dir, 'sous-dossier.js'))

  srv = new RemoteServer(null, '127.0.0.1')
  srv.attach(makeDeps(loadPhoneBundle(dir)))
  const st = await srv.configure({ enabled: true, port: 0 })
  base = st.baseUrl!
  pin = st.pairingPin!
  cookie = await pairPhone(st)
})

afterAll(async () => {
  await srv.stop()
  rmSync(dir, { recursive: true, force: true })
})

describe('page Zapp du téléphone', () => {
  it('charge seulement les types connus', () => {
    const b = loadPhoneBundle(dir)!
    expect(b.indexHtml.toString()).toBe(INDEX)
    expect([...b.assets.keys()].sort()).toEqual(['app-abc.js', 'f-abc.woff2', 'style-abc.css'])
    expect(b.assets.get('app-abc.js')!.type).toBe('text/javascript; charset=utf-8')
    expect(b.assets.get('style-abc.css')!.type).toBe('text/css; charset=utf-8')
    expect(b.assets.get('f-abc.woff2')!.type).toBe('font/woff2')
    expect(loadPhoneBundle(join(dir, 'absent'))).toBeNull()
  })

  it('applique la CSP stricte prévue', () => {
    expect(PHONE_CSP).toBe(
      "default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' http: https: data:; media-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
    )
  })

  it('sert / aux téléphones appairés seulement', async () => {
    const anon = await fetch(`${base}/`)
    expect(await anon.text()).toContain('id="pinForm"')
    expect(anon.headers.get('set-cookie')).toBeNull()
    // La page d'appairage garde sa propre CSP, à jeton unique.
    expect(anon.headers.get('content-security-policy')).toMatch(/script-src 'nonce-[^']+'/)

    const ok = await fetch(`${base}/`, { headers: { cookie } })
    expect(ok.status).toBe(200)
    expect(await ok.text()).toBe(INDEX)
    expect(ok.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(ok.headers.get('content-security-policy')).toBe(PHONE_CSP)
    expect(ok.headers.get('cache-control')).toBe('no-store')
    expect(ok.headers.get('set-cookie')).toContain(`Max-Age=${COOKIE_MAX_AGE_SECS}`)
  })

  it('appaire par jeton de lancement', async () => {
    const ok = await fetch(`${base}${await launchPath()}`)
    expect(await ok.text()).toBe(INDEX)
    expect(ok.headers.get('content-security-policy')).toBe(PHONE_CSP)
    expect(ok.headers.get('set-cookie')).toContain(`Max-Age=${COOKIE_MAX_AGE_SECS}`)

    const stale = await fetch(`${base}/?pair=perime`)
    expect(await stale.text()).toContain('Le QR code a changé')
    expect(stale.headers.get('set-cookie')).toBeNull()
  })

  it('garde les téléphones appairés avant la bascule', async () => {
    // Jeton, cookie et jeton de lancement tels que la version d'avant les produisait.
    const token = 'jeton-d-essai-0123456789abcdefgh'
    const data = mkdtempSync(join(tmpdir(), 'zapp-ancien-'))
    writeFileSync(join(data, 'remote-token.json'), JSON.stringify({ token }))
    const old = new RemoteServer(data, '127.0.0.1')
    try {
      old.attach(makeDeps(loadPhoneBundle(dir)))
      const { baseUrl } = await old.configure({ enabled: true, port: 0 })
      const before = 'tv2026_remote=m3uL1tFq7Wm3qm9adSrdKzI1zXuZ3RUUsvyyXlbzk2w'
      const page = await fetch(`${baseUrl}/`, { headers: { cookie: before } })
      expect(await page.text()).toBe(INDEX)
      expect(page.headers.get('set-cookie')).toContain(before)
      const icon = await fetch(`${baseUrl}/?pair=r1xYo_nv9eu7bGalZfSaHpOp7JAvHJnFJoT3d3XPYb0`)
      expect(await icon.text()).toBe(INDEX)
      const qr = await fetch(`${baseUrl}/pair?t=${token}`, { redirect: 'manual' })
      expect([qr.status, qr.headers.get('location')]).toEqual([302, '/'])
      // Même sans la page construite.
      old.attach(makeDeps(null))
      expect((await fetch(`${baseUrl}/pair?t=${token}`, { redirect: 'manual' })).status).toBe(302)
    } finally {
      await old.stop()
      rmSync(data, { recursive: true, force: true })
    }
  })

  it('renvoie /zapp vers /, sans perdre le jeton ni l’écrire au journal', async () => {
    const go = (path: string, headers = {}) =>
      fetch(`${base}${path}`, { headers, redirect: 'manual' })
    const plain = await go('/zapp', { cookie })
    expect([plain.status, plain.headers.get('location')]).toEqual([302, '/'])
    expect(plain.headers.get('cache-control')).toBe('no-store')
    expect(plain.headers.get('x-content-type-options')).toBe('nosniff')
    expect(plain.headers.get('x-frame-options')).toBe('DENY')
    const launch = await launchPath()
    const withToken = await go(launch.replace('/?', '/zapp?'))
    expect([withToken.status, withToken.headers.get('location')]).toEqual([302, launch])
    // Suivie, l'adresse gardée d'un essai ouvre la page.
    expect(await (await fetch(`${base}${launch.replace('/?', '/zapp?')}`)).text()).toBe(INDEX)
    // Rien d'autre de l'adresse demandée ne passe dans la redirection.
    for (const query of ['?pair=perime', '?pair=', '?pair=//ailleurs.example&x=1'])
      expect((await go(`/zapp${query}`)).headers.get('location')).toBe('/?pair=expired')
    expect((await go('/zapp?x=//ailleurs.example')).headers.get('location')).toBe('/')
    expect(await (await fetch(`${base}/zapp?pair=perime`)).text()).toContain('Le QR code a changé')
    expect(log).not.toHaveBeenCalled()
  })

  it('sert les fichiers avec un cache long, et rien d’autre', async () => {
    const js = await fetch(`${base}/phone-assets/app-abc.js`)
    expect(js.status).toBe(200)
    expect(await js.text()).toBe('export {}')
    expect(js.headers.get('content-type')).toBe('text/javascript; charset=utf-8')
    expect(js.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    expect(js.headers.get('x-content-type-options')).toBe('nosniff')
    for (const p of ['old-123.js', 'index.html', 'notes.txt', '..%2f..%2fpackage.json'])
      expect((await fetch(`${base}/phone-assets/${p}`)).status).toBe(404)
  })

  it('sans la page construite, l’explique et laisse appairer', async () => {
    srv.attach(makeDeps(null))
    const res = await fetch(`${base}/`, { headers: { cookie } })
    expect(res.status).toBe(503)
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(res.headers.get('content-security-policy')).toBe(PHONE_CSP)
    const html = await res.text()
    expect(html).toContain('<h1>Zapp ne peut pas s’ouvrir</h1>')
    expect(html).toContain('Réinstalle Zapp')
    expect(html).toContain('npm run build:phone')
    expect(html).toContain('<a href="/">')
    // Rien que la CSP bloquerait.
    expect(html).not.toMatch(/<style|<script|style=/)
    expect((await fetch(`${base}/phone-assets/app-abc.js`)).status).toBe(404)

    // Un nouvel appareil voit la page d'appairage, et s'appaire ; la TV aussi.
    expect(await (await fetch(`${base}/`)).text()).toContain('id="pinForm"')
    expect(await pairPhone({ baseUrl: base, pairingPin: pin })).toBe(cookie)
    const tv = await fetch(`${base}/pair-pin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin, bearer: true })
    })
    expect(tv.status).toBe(200)
    expect(await tv.json()).toMatchObject({ ok: true, sessionToken: expect.any(String) })
  })
})
