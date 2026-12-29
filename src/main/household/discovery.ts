/**
 * « Appareils de la maison » — finding the app's devices on the home network, the way the
 * Android app does (`Discovery.kt`): DNS-SD service `_tv2026._tcp`, named `tv2026-<id8>`,
 * with three attributes: `d` the device id, `h` the household tag, `p` whether it shows a
 * pairing code (`1`/`0`).
 *
 * The multicast DNS itself is the `bonjour-service` library's; this file only says what is
 * announced and what a found service means.
 */

import type { EventEmitter } from 'node:events'
import { networkInterfaces } from 'node:os'
import { Bonjour, type Browser, type Service } from 'bonjour-service'
import { isLanAddress } from './lan'

const TYPE = 'tv2026'

/** A device seen on the network. */
export interface Found {
  deviceId: string
  /** Its household tag ('' when it has none). */
  tag: string
  /** It shows a pairing code. */
  pairing: boolean
  host: string
  port: number
  /** Its service name, the one a later `onLost` gives. */
  name: string
}

export interface DiscoveryEvents {
  onFound: (found: Found) => void
  /** A service gone from the network (its name). */
  onLost?: (name: string) => void
}

export interface Discovery {
  /** False once the network refused the search (port taken, no permission). */
  readonly available?: boolean
  /** (Re)announces this device. */
  advertise(deviceId: string, port: number, tag: string, pairing: boolean): void
  unadvertise(): void
  startSearch(): void
  stopSearch(): void
  /** Asks the network again (a device that just arrived answers at once). */
  refresh(): void
  /** Everything stopped and the network socket closed. */
  close(): void
}

export function serviceName(deviceId: string): string {
  return 'tv2026-' + deviceId.slice(0, 8)
}

/** What a resolved service says, as far as this file reads it. */
export interface SeenService {
  name?: string
  port?: number
  txt?: unknown
  addresses?: readonly string[]
  referer?: { address?: string }
}

/**
 * The device behind a service, or null when it isn't one of the app's or gives no address on
 * the home network. The address the announcement came from is preferred to the ones it
 * lists: a device with several network cards lists them all, reachable from here or not.
 */
export function foundFrom(service: SeenService, allowLoopback = false): Found | null {
  const txt =
    typeof service.txt === 'object' && service.txt !== null
      ? (service.txt as Record<string, unknown>)
      : {}
  const attr = (k: string): string => {
    const v = txt[k]
    return typeof v === 'string' ? v : ''
  }
  const deviceId = attr('d')
  const port = service.port
  if (!deviceId || typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535)
    return null
  const candidates = [service.referer?.address, ...(service.addresses ?? [])].filter(
    (a): a is string => typeof a === 'string' && isLanAddress(a, allowLoopback)
  )
  // IPv4 first: an IPv6 link-local address is only good with the network card it came by.
  const host = candidates.find((a) => !a.includes(':')) ?? candidates[0]
  if (!host) return null
  return {
    deviceId,
    tag: attr('h'),
    pairing: attr('p') === '1',
    host,
    port,
    name: service.name ?? ''
  }
}

/** This computer's IPv4 addresses on a home network, the ones worth announcing. */
export function lanAddresses(
  interfaces: ReturnType<typeof networkInterfaces> = networkInterfaces()
): string[] {
  const out: string[] = []
  for (const list of Object.values(interfaces)) {
    for (const a of list ?? []) {
      if (!a.internal && a.family === 'IPv4' && isLanAddress(a.address)) out.push(a.address)
    }
  }
  return out
}

/** The records announced, without the addresses that aren't home network IPv4 ones. */
export function keepLanRecords<T extends { type: string; data: unknown }>(records: T[]): T[] {
  return records.filter(
    (r) =>
      r.type !== 'AAAA' && (r.type !== 'A' || (typeof r.data === 'string' && isLanAddress(r.data)))
  )
}

export class BonjourDiscovery implements Discovery {
  private bonjour: Bonjour | null = null
  private service: Service | null = null
  private browser: Browser | null = null
  private ownName: string | null = null
  /** False once the network refused multicast DNS (port taken, no permission). */
  available = true

  constructor(
    private readonly events: DiscoveryEvents,
    private readonly onError: (e: unknown) => void = () => undefined
  ) {}

  private open(): Bonjour | null {
    if (this.bonjour || !this.available) return this.bonjour
    try {
      const bonjour = new Bonjour({}, (e: unknown) => this.onError(e))
      // The library leaves socket errors unlistened: one would end the whole app.
      const mdns = (bonjour as unknown as { server: { mdns: EventEmitter } }).server.mdns
      mdns.on('error', (e: unknown) => {
        this.available = false
        this.onError(e)
        this.close()
      })
      mdns.on('warning', () => undefined)
      this.bonjour = bonjour
    } catch (e) {
      this.available = false
      this.onError(e)
    }
    return this.bonjour
  }

  advertise(deviceId: string, port: number, tag: string, pairing: boolean): void {
    this.unadvertise()
    const bonjour = this.open()
    if (!bonjour) return
    const name = serviceName(deviceId)
    this.ownName = name
    try {
      const service = bonjour.publish({
        name,
        type: TYPE,
        port,
        // Its own name on the network, not the computer's.
        host: `${name}.local`,
        txt: { d: deviceId, h: tag, p: pairing ? '1' : '0' },
        // The name holds the device id: no other device can have it.
        probe: false,
        disableIPv6: true
      })
      const records = service.records.bind(service)
      service.records = () => keepLanRecords(records())
      this.service = service
    } catch (e) {
      this.onError(e)
    }
  }

  unadvertise(): void {
    const service = this.service
    this.service = null
    try {
      service?.stop()
    } catch (e) {
      this.onError(e)
    }
  }

  startSearch(): void {
    if (this.browser) return
    const bonjour = this.open()
    if (!bonjour) return
    try {
      const browser = bonjour.find({ type: TYPE })
      const found = (s: Service): void => {
        if (s.name === this.ownName) return
        const f = foundFrom(s)
        if (f) this.events.onFound(f)
      }
      browser.on('up', found)
      browser.on('txt-update', found)
      browser.on('srv-update', found)
      browser.on('down', (s: Service) => {
        if (s.name !== this.ownName) this.events.onLost?.(s.name)
      })
      this.browser = browser
    } catch (e) {
      this.onError(e)
    }
  }

  stopSearch(): void {
    const browser = this.browser
    this.browser = null
    try {
      browser?.stop()
    } catch (e) {
      this.onError(e)
    }
  }

  refresh(): void {
    try {
      this.browser?.update()
    } catch (e) {
      this.onError(e)
    }
  }

  close(): void {
    this.stopSearch()
    this.unadvertise()
    const bonjour = this.bonjour
    this.bonjour = null
    if (!bonjour) return
    try {
      // After the goodbye of `unadvertise` has had a moment to leave.
      setTimeout(() => {
        try {
          bonjour.destroy()
        } catch (e) {
          this.onError(e)
        }
      }, 250).unref()
    } catch (e) {
      this.onError(e)
    }
  }
}
