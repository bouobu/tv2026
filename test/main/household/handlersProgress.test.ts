/**
 * The three gestures of this PC's screens on what was watched: what each asks of the table,
 * and that the household is told at once. « Retirer de la reprise » must not un-mark, and
 * « Marquer comme non vu » must not take a resume point off the other devices.
 */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { InvokeChannels } from '@shared/index'

const dir = mkdtempSync(join(tmpdir(), 'tv2026-household-progress-'))
const told = vi.fn()
const removeProgress = vi.fn()
const saveProgress = vi.fn()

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
  householdChanged: () => undefined,
  householdProgressChanged: told
}))
vi.mock('@main/store', async (original) => ({
  ...(await original<typeof import('@main/store')>()),
  progressRepo: { removeProgress, saveProgress }
}))

const { connectionLockPool } = await import('@main/lock/ConnectionLock')
const { handlers } = await import('@main/ipc/handlers')

type Handler = (req: unknown) => unknown
const call = (channel: string, req?: unknown): unknown =>
  (handlers as unknown as Record<string, Handler>)[channel]!(req)

beforeEach(() => {
  told.mockClear()
  removeProgress.mockClear()
  saveProgress.mockClear()
})

afterAll(() => {
  connectionLockPool.resetAll()
  rmSync(dir, { recursive: true, force: true })
})

describe('what was watched, changed on this PC’s screens', () => {
  it('takes a film off the resume list only, and tells the household', async () => {
    expect(await call(InvokeChannels.PROGRESS_CLEAR, { kind: 'movie', itemId: 7 })).toMatchObject({
      ok: true
    })
    expect(removeProgress).toHaveBeenCalledTimes(1)
    expect(removeProgress.mock.calls[0]?.slice(0, 2)).toEqual(['movie', 7])
    expect(removeProgress.mock.calls[0]?.[3]).toEqual({ resumeOnly: true })
    expect(told).toHaveBeenCalledTimes(1)
  })

  it('un-marks a film without its resume point, and tells the household', async () => {
    expect(
      await call(InvokeChannels.PROGRESS_SET_WATCHED, { kind: 'movie', itemId: 7, watched: false })
    ).toMatchObject({ ok: true })
    expect(removeProgress).toHaveBeenCalledTimes(1)
    expect(removeProgress.mock.calls[0]?.[3]).toEqual({ markOnly: true })
    expect(saveProgress).not.toHaveBeenCalled()
    expect(told).toHaveBeenCalledTimes(1)
  })

  it('marks a film as « Vu », and tells the household', async () => {
    expect(
      await call(InvokeChannels.PROGRESS_SET_WATCHED, {
        kind: 'movie',
        itemId: 7,
        watched: true,
        name: 'Le Film'
      })
    ).toMatchObject({ ok: true })
    expect(saveProgress).toHaveBeenCalledTimes(1)
    expect(saveProgress.mock.calls[0]?.[0]).toMatchObject({
      itemId: 7,
      watched: true,
      positionSecs: 0
    })
    expect(removeProgress).not.toHaveBeenCalled()
    expect(told).toHaveBeenCalledTimes(1)
  })
})
