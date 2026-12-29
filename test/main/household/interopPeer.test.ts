/**
 * The PC half of the live exchange with the real Android implementation. It does nothing in
 * an ordinary test run: the Kotlin test `PcInteropTest.kt` starts it, with a folder the two
 * sides leave small files in to take turns (see that test for how to run it).
 *
 *  1. PC → Android: the PC types the code shown by an Android node, then syncs with it.
 *  2. Android → PC: the Android node calls the PC's server to sync, and sends it a command.
 *  3. A second PC node shows a code; an Android node types a wrong one, then the right one.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SyncNode } from '@main/household/node'
import { Device } from './helpers'

const DIR = process.env['HOUSEHOLD_PEER_DIR']
const HOST = '127.0.0.1'

async function waitFor<T>(name: string): Promise<T> {
  const file = join(DIR!, name)
  for (let i = 0; i < 600; i++) {
    if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8')) as T
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error(`the Android side never wrote ${name}`)
}

function say(name: string, value: unknown): void {
  // Written whole under another name first: the other side never reads half a file.
  writeFileSync(join(DIR!, `${name}.tmp`), JSON.stringify(value))
  renameSync(join(DIR!, `${name}.tmp`), join(DIR!, name))
}

describe.skipIf(!DIR)('live exchange with the Android implementation', () => {
  it('pairs and syncs with a real Android node, both ways', async () => {
    const start = await waitFor<{ port: number; code: string }>('android-ready.json')

    // 1. The PC joins the Android node's household and syncs.
    const pc = new Device('pc')
    const commands: string[] = []
    const node = new SyncNode(pc.store, pc.engine, {
      allowLoopback: true,
      onCommand: (from, body) => {
        commands.push(`${from.id}:${body}`)
        return body === 'refuse' ? 'Refus du PC' : null
      }
    })
    const pcPort = await node.serve(0)
    pc.progress.data.set('M|acc|2', 'film du PC')
    await pc.engine.scan()
    const box = await node.pair(HOST, start.port, start.code)
    expect(box).toEqual({ id: 'box', name: 'Box du salon', tv: true })
    await node.syncWith(HOST, start.port)
    expect(pc.providers.data.get('acc')).toBe('mot de passe é€')
    expect(pc.progress.data.get('M|acc|1')).toBe('film de la box')
    // Sealed here with the PC's own box, never as received.
    expect(pc.records.get('provider', 'acc')?.value).not.toContain('mot de passe')

    pc.progress.data.set('M|acc|4', 'plus tard, sur le PC')
    await pc.engine.scan()
    say('pc-paired.json', { port: pcPort })

    // 2. The Android node called this server: its change and its removal are here.
    await waitFor('android-synced.json')
    expect(pc.progress.data.get('M|acc|3')).toBe('plus tard, sur la box')
    expect(pc.progress.data.has('M|acc|1'), 'removed on the box, so removed here').toBe(false)
    expect(commands).toEqual(['box:lecture', 'box:refuse'])
    node.stop()

    // 3. A PC that starts a household: an Android device joins it.
    const first = new Device('pc2')
    let joined: unknown = null
    let closed = 0
    const host = new SyncNode(first.store, first.engine, {
      allowLoopback: true,
      onPaired: (dev) => (joined = dev),
      onPairingClosed: () => closed++
    })
    const hostPort = await host.serve(0)
    first.providers.data.set('acc2', 'secret du PC')
    first.progress.data.set('E|acc2|7', 'épisode du PC')
    host.startPairing('271828', 60_000)
    say('pc-hosting.json', { port: hostPort, code: '271828' })

    await waitFor('android-joined.json')
    expect(joined).toEqual({ id: 'phone', name: 'Téléphone' })
    expect(first.store.h).not.toBeNull()
    expect(first.progress.data.get('M|acc2|9')).toBe('film du téléphone')
    expect(closed).toBe(0)
    host.stop()
    say('pc-done.json', { ok: true })
  }, 90_000)
})
