/** Stand-ins shared by the household sync tests (the same shapes as the Kotlin tests'). */

import { SyncEngine, type LocalValue, type SyncSource, type ValueBox } from '@main/household/engine'
import type { Household, NodeStore } from '@main/household/node'
import { MemoryRecordStore, SyncTypes } from '@main/household/records'
import type { DeviceInfo } from '@main/household/wire'

/** A key/value store standing for one kind of local data. */
export class MapSource implements SyncSource {
  readonly data = new Map<string, string>()
  /** Keys that can't be applied yet (their provider is missing). */
  readonly blocked = new Set<string>()

  constructor(readonly type: string) {}

  snapshot(): Map<string, LocalValue> {
    return new Map([...this.data].map(([k, value]) => [k, { value }]))
  }

  apply(key: string, value: string | null): boolean {
    if (this.blocked.has(key)) return false
    if (value === null) this.data.delete(key)
    else this.data.set(key, value)
    return true
  }
}

export class MemStore implements NodeStore {
  h: Household | null = null
  readonly cursors = new Map<string, number>()
  readonly seenPeers = new Map<string, { host: string; port: number }>()

  constructor(readonly device: DeviceInfo) {}

  household(): Household | null {
    return this.h
  }
  join(h: Household): void {
    this.h = h
  }
  epoch(): string {
    return `e-${this.device.id}`
  }
  cursor(peer: string, epoch: string): number {
    return this.cursors.get(`${peer}/${epoch}`) ?? 0
  }
  setCursor(peer: string, epoch: string, seq: number): void {
    this.cursors.set(`${peer}/${epoch}`, seq)
  }
  seen(peer: DeviceInfo, host: string, port: number): void {
    this.seenPeers.set(peer.id, { host, port })
  }
}

export const REVERSING_BOX: ValueBox = {
  seal: (plain) => 'sealed:' + [...plain].reverse().join(''),
  open: (sealed) => [...sealed.replace(/^sealed:/, '')].reverse().join('')
}

export class Device {
  readonly records = new MemoryRecordStore()
  readonly providers = new MapSource(SyncTypes.PROVIDER)
  readonly progress = new MapSource(SyncTypes.PROGRESS)
  readonly engine: SyncEngine
  readonly store: MemStore

  constructor(
    readonly name: string,
    public clock = 1000
  ) {
    this.engine = new SyncEngine(
      this.records,
      [this.providers, this.progress],
      () => name,
      () => this.clock++,
      REVERSING_BOX
    )
    this.store = new MemStore({ id: name, name })
  }
}
