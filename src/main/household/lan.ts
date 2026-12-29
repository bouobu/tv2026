/**
 * Home network addresses only, as the Android app judges them (`isLanAddress` in
 * `SyncNode.kt`): private IPv4 (RFC 1918), link-local, IPv6 site-local and unique local
 * (fc00::/7); loopback only when asked (tests). Never a public address, whatever the
 * interface the server listens on. Only address literals are accepted: a name is refused.
 */

import { isIPv4, isIPv6 } from 'node:net'

function v4Bytes(text: string): number[] | null {
  return isIPv4(text) ? text.split('.').map(Number) : null
}

/** The 16 bytes of an IPv6 literal (zone left out); null when it isn't one. */
function v6Bytes(text: string): number[] | null {
  const zone = text.indexOf('%')
  let s = zone >= 0 ? text.slice(0, zone) : text
  if (!isIPv6(s)) return null
  const tail: number[] = []
  const lastColon = s.lastIndexOf(':')
  const last = s.slice(lastColon + 1)
  if (last.includes('.')) {
    const v4 = v4Bytes(last)
    if (!v4) return null
    tail.push(...v4)
    // The two groups the IPv4 part stands for are added back below.
    s = s.slice(0, lastColon + 1) + '0:0'
  }
  const [head = '', rest] = s.split('::')
  const groups = (part: string): number[] =>
    part === '' ? [] : part.split(':').map((g) => parseInt(g, 16))
  const left = groups(head)
  const right = rest === undefined ? [] : groups(rest)
  const missing = 8 - left.length - right.length
  if (missing < 0 || (rest === undefined && missing !== 0)) return null
  const all = [...left, ...new Array<number>(missing).fill(0), ...right]
  const bytes = all.flatMap((g) => [(g >> 8) & 0xff, g & 0xff])
  if (tail.length === 4) bytes.splice(12, 4, ...tail)
  return bytes
}

function lanV4(b: number[], loopback: boolean): boolean {
  if (b[0] === 127) return loopback
  return (
    b[0] === 10 ||
    (b[0] === 172 && b[1]! >= 16 && b[1]! <= 31) ||
    (b[0] === 192 && b[1] === 168) ||
    (b[0] === 169 && b[1] === 254)
  )
}

export function isLanAddress(address: string, loopback = false): boolean {
  const v4 = v4Bytes(address)
  if (v4) return lanV4(v4, loopback)
  const b = v6Bytes(address)
  if (!b) return false
  if (b.slice(0, 15).every((x) => x === 0) && b[15] === 1) return loopback
  // IPv4-mapped (::ffff:a.b.c.d): judged as the IPv4 address.
  if (b.slice(0, 10).every((x) => x === 0) && b[10] === 0xff && b[11] === 0xff)
    return lanV4(b.slice(12), loopback)
  // fe80::/10 link-local, fec0::/10 site-local, fc00::/7 unique local.
  if (b[0] === 0xfe && (b[1]! & 0xc0) === 0x80) return true
  if (b[0] === 0xfe && (b[1]! & 0xc0) === 0xc0) return true
  return (b[0]! & 0xfe) === 0xfc
}
