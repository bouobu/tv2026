/**
 * A provider, the main one or the TMDB key changed on this PC's screens is looked at for
 * the household at once: without that word from the handler, the change waits for the
 * five-minute check.
 */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { InvokeChannels } from '@shared/index'

const dir = mkdtempSync(join(tmpdir(), 'tv2026-household-handlers-'))
const told = vi.fn()

vi.mock('electron', () => ({
  app: { getPath: () => dir, getAppPath: () => dir, isPackaged: true },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(`ENC:${s}`, 'utf-8'),
    decryptString: (b: Buffer) => b.toString('utf-8').slice(4)
  }
}))
vi.mock('@main/household/service', () => ({
  household: () => {
    throw new Error('not started')
  },
  householdChanged: told,
  householdProgressChanged: () => undefined
}))
vi.mock('@main/store', async (original) => ({
  ...(await original<typeof import('@main/store')>()),
  settingsRepo: {
    getSettings: () => ({ sourceType: 'xtream' }),
    setSettings: () => undefined
  }
}))
vi.mock('@main/m3u/m3uService', async (original) => ({
  ...(await original<typeof import('@main/m3u/m3uService')>()),
  clearAllCatalogCaches: () => undefined,
  invalidateM3uImportCache: () => undefined
}))

const { connectionLockPool } = await import('@main/lock/ConnectionLock')
const { handlers } = await import('@main/ipc/handlers')

type Handler = (req: unknown) => unknown
const call = (channel: string, req?: unknown): unknown =>
  (handlers as unknown as Record<string, Handler>)[channel]!(req)

const ACCOUNT = { baseUrl: 'http://panel.example:8080', username: 'alice', password: 'pw-one' }

beforeEach(() => {
  for (const f of ['connections.json', 'credentials.json', 'tmdb.json', 'household-removed.json'])
    rmSync(join(dir, f), { force: true })
  told.mockClear()
})

afterAll(() => {
  connectionLockPool.resetAll()
  rmSync(dir, { recursive: true, force: true })
})

describe('the screens of this PC tell the household at once', () => {
  it('when a connection is saved, chosen as the main one, or deleted', async () => {
    const saved = (await call(InvokeChannels.CONNECTIONS_SAVE, {
      name: 'Secours',
      sourceType: 'xtream',
      xtream: ACCOUNT
    })) as { ok: boolean; data: { id: string } }
    expect(saved.ok).toBe(true)
    expect(told).toHaveBeenCalledTimes(1)

    expect(await call(InvokeChannels.CONNECTIONS_SET_MASTER, { id: saved.data.id })).toMatchObject({
      ok: true
    })
    expect(told).toHaveBeenCalledTimes(2)

    await call(InvokeChannels.CONNECTIONS_SAVE, { name: 'Autre', sourceType: 'xtream' })
    told.mockClear()
    expect(await call(InvokeChannels.CONNECTIONS_DELETE, { id: saved.data.id })).toMatchObject({
      ok: true
    })
    expect(told).toHaveBeenCalledTimes(1)
  })

  it('when the account is typed or disconnected', async () => {
    expect(await call(InvokeChannels.CREDENTIALS_SET, ACCOUNT)).toMatchObject({ ok: true })
    expect(told).toHaveBeenCalledTimes(1)
    expect(await call(InvokeChannels.CREDENTIALS_CLEAR)).toMatchObject({ ok: true })
    expect(told).toHaveBeenCalledTimes(2)
  })

  it('when the TMDB key is typed or cleared', async () => {
    expect(await call(InvokeChannels.TMDB_SET_KEY, { key: 'k3y' })).toMatchObject({ ok: true })
    expect(told).toHaveBeenCalledTimes(1)
    expect(await call(InvokeChannels.TMDB_CLEAR_KEY)).toMatchObject({ ok: true })
    expect(told).toHaveBeenCalledTimes(2)
  })
})
