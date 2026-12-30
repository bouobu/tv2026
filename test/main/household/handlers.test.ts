/**
 * « Appareils de la maison » as the settings screen reaches it: the checks on what it sends,
 * and the text of a refusal that comes back to it. The manager is a stand-in; the handlers
 * and the wrapper that answers the screen are the app's own.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PairError, SyncError } from '@main/household/wire'
import { InvokeChannels, type HouseholdStatus } from '@shared/index'

type Listener = (event: unknown, request: unknown) => Promise<unknown>

const { listeners, loads, manager, STATUS } = vi.hoisted(() => {
  const STATUS = {
    available: true,
    discovery: true,
    member: false,
    deviceName: 'PC',
    peers: [],
    pairing: null,
    lastSync: null
  }
  return {
    STATUS,
    loads: new Map<string, unknown>(),
    listeners: new Map<string, (event: unknown, request: unknown) => Promise<unknown>>(),
    manager: {
      status: vi.fn(() => STATUS),
      startPairing: vi.fn(() => ({ code: '123456', expiresAt: 1 })),
      cancelPairing: vi.fn(),
      join: vi.fn((_code: string) => Promise.resolve('Box')),
      leave: vi.fn(() => Promise.resolve()),
      forget: vi.fn((_peerId: string) => undefined),
      syncNow: vi.fn(() => Promise.resolve(true))
    }
  }
})

vi.mock('electron', () => ({
  app: { isPackaged: true, getPath: () => '/nonexistent', getVersion: () => '0.0.0' },
  ipcMain: {
    handle: (channel: string, listener: Listener) => void listeners.set(channel, listener),
    removeHandler: (channel: string) => void listeners.delete(channel)
  },
  clipboard: {},
  dialog: {},
  shell: {},
  safeStorage: { isEncryptionAvailable: () => false }
}))
vi.mock('@main/household/service', () => ({
  household: () => manager,
  firstCatalogueState: (id: string) => loads.get(id)
}))
vi.mock('@main/secrets/connectionsStore', async (original) => ({
  ...(await original<typeof import('@main/secrets/connectionsStore')>()),
  listConnectionProfiles: () => [{ id: 'a' }, { id: 'b' }]
}))

import { registerIpcHandlers } from '@main/ipc/register'

/** What the screen gets for `request` on `channel`, sent from the app's own window. */
function invoke(channel: string, request?: unknown): Promise<unknown> {
  const listener = listeners.get(channel)
  if (!listener) throw new Error(`no handler for ${channel}`)
  return listener({ senderFrame: { url: 'file:///app/index.html' } }, request)
}

const status = { ok: true, data: STATUS as HouseholdStatus }

describe('household settings requests', () => {
  beforeEach(() => {
    registerIpcHandlers()
    manager.status.mockImplementation(() => STATUS)
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
  })

  it('gives the screens what there is to say of a first catalogue', async () => {
    loads.set('b', { state: 'waiting' })
    expect(await invoke(InvokeChannels.CONNECTIONS_LIST)).toEqual({
      ok: true,
      data: [{ id: 'a' }, { id: 'b', catalogueLoad: { state: 'waiting' } }]
    })
  })

  it('answers each action with the new status', async () => {
    expect(await invoke(InvokeChannels.HOUSEHOLD_STATUS)).toEqual(status)
    expect(await invoke(InvokeChannels.HOUSEHOLD_START_PAIRING)).toEqual(status)
    expect(manager.startPairing).toHaveBeenCalledTimes(1)
    expect(await invoke(InvokeChannels.HOUSEHOLD_CANCEL_PAIRING)).toEqual(status)
    expect(manager.cancelPairing).toHaveBeenCalledTimes(1)
    expect(await invoke(InvokeChannels.HOUSEHOLD_JOIN, { code: '123456' })).toEqual(status)
    expect(manager.join).toHaveBeenCalledWith('123456')
    expect(await invoke(InvokeChannels.HOUSEHOLD_LEAVE)).toEqual(status)
    expect(manager.leave).toHaveBeenCalledTimes(1)
    expect(await invoke(InvokeChannels.HOUSEHOLD_FORGET, { peerId: 'box' })).toEqual(status)
    expect(manager.forget).toHaveBeenCalledWith('box')
    expect(await invoke(InvokeChannels.HOUSEHOLD_SYNC_NOW)).toEqual(status)
    expect(manager.syncNow).toHaveBeenCalledTimes(1)
  })

  it('gives the screen the wording of a refusal meant for the person', async () => {
    manager.join.mockRejectedValueOnce(new PairError('Code incorrect', true))
    expect(await invoke(InvokeChannels.HOUSEHOLD_JOIN, { code: '000000' })).toEqual({
      ok: false,
      error: { code: 'INVALID_INPUT', message: 'Code incorrect' }
    })
    manager.leave.mockRejectedValueOnce(new SyncError('Cet ordinateur a quitté la maison, mais…'))
    expect(await invoke(InvokeChannels.HOUSEHOLD_LEAVE)).toEqual({
      ok: false,
      error: { code: 'INVALID_INPUT', message: 'Cet ordinateur a quitté la maison, mais…' }
    })
    manager.startPairing.mockImplementationOnce(() => {
      throw new SyncError('Une association est en cours sur cet ordinateur.')
    })
    expect(await invoke(InvokeChannels.HOUSEHOLD_START_PAIRING)).toEqual({
      ok: false,
      error: { code: 'INVALID_INPUT', message: 'Une association est en cours sur cet ordinateur.' }
    })
  })

  it('gives a fixed text for any other failure, never its own', async () => {
    const fixed = {
      ok: false,
      error: { code: 'UNKNOWN', message: 'Internal error handling the request.' }
    }
    manager.join.mockRejectedValueOnce(new Error('EACCES: /home/someone/household.json'))
    expect(await invoke(InvokeChannels.HOUSEHOLD_JOIN, { code: '123456' })).toEqual(fixed)
    manager.syncNow.mockRejectedValueOnce(new TypeError('x is not a function'))
    expect(await invoke(InvokeChannels.HOUSEHOLD_SYNC_NOW)).toEqual(fixed)
    manager.forget.mockImplementationOnce(() => {
      throw new Error('disk')
    })
    expect(await invoke(InvokeChannels.HOUSEHOLD_FORGET, { peerId: 'box' })).toEqual(fixed)
    // The status failing after the action is one of them.
    manager.status.mockImplementationOnce(() => {
      throw new Error('disk')
    })
    expect(await invoke(InvokeChannels.HOUSEHOLD_LEAVE)).toEqual(fixed)
  })

  it('checks what the screen sends before joining or forgetting', async () => {
    const invalid = (message: string): unknown => ({
      ok: false,
      error: { code: 'INVALID_INPUT', message }
    })
    for (const bad of [undefined, null, 'x', 42, ['123456']])
      expect(await invoke(InvokeChannels.HOUSEHOLD_JOIN, bad)).toEqual(invalid('invalid request'))
    for (const bad of [{}, { code: 123456 }, { code: null }])
      expect(await invoke(InvokeChannels.HOUSEHOLD_JOIN, bad)).toEqual(
        invalid('"code" must be a string')
      )
    expect(await invoke(InvokeChannels.HOUSEHOLD_JOIN, { code: '1'.repeat(17) })).toEqual(
      invalid('"code" too long')
    )
    expect(manager.join).not.toHaveBeenCalled()
    expect(await invoke(InvokeChannels.HOUSEHOLD_JOIN, { code: '1'.repeat(16) })).toEqual(status)

    for (const bad of [undefined, null, 'box', ['box']])
      expect(await invoke(InvokeChannels.HOUSEHOLD_FORGET, bad)).toEqual(invalid('invalid request'))
    for (const bad of [{}, { peerId: 7 }])
      expect(await invoke(InvokeChannels.HOUSEHOLD_FORGET, bad)).toEqual(
        invalid('"peerId" must be a string')
      )
    expect(await invoke(InvokeChannels.HOUSEHOLD_FORGET, { peerId: 'p'.repeat(129) })).toEqual(
      invalid('"peerId" too long')
    )
    expect(manager.forget).not.toHaveBeenCalled()
    expect(await invoke(InvokeChannels.HOUSEHOLD_FORGET, { peerId: 'p'.repeat(128) })).toEqual(
      status
    )
  })

  it('answers nothing to a sender that is not the app’s own window', async () => {
    const listener = listeners.get(InvokeChannels.HOUSEHOLD_LEAVE)!
    expect(await listener({ senderFrame: { url: 'https://example.invalid/' } }, undefined)).toEqual(
      { ok: false, error: { code: 'INVALID_INPUT', message: 'Untrusted IPC sender.' } }
    )
    expect(manager.leave).not.toHaveBeenCalled()
  })
})
