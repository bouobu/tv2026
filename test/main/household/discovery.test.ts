import { describe, expect, it } from 'vitest'
import { foundFrom, keepLanRecords, lanAddresses, serviceName } from '@main/household/discovery'

describe('household discovery', () => {
  it('names the service as the Android app does', () => {
    expect(serviceName('0123456789abcdef')).toBe('tv2026-01234567')
    expect(serviceName('abc')).toBe('tv2026-abc')
  })

  it('reads a device from what it announces', () => {
    expect(
      foundFrom({
        name: 'tv2026-0a1b2c3d',
        port: 47820,
        txt: { d: '0a1b2c3d4e5f', h: 'aabbccdd00112233', p: '1' },
        addresses: ['192.168.1.20'],
        referer: { address: '192.168.1.20' }
      })
    ).toEqual({
      deviceId: '0a1b2c3d4e5f',
      tag: 'aabbccdd00112233',
      pairing: true,
      host: '192.168.1.20',
      port: 47820,
      name: 'tv2026-0a1b2c3d'
    })
    // No household yet, no code on show.
    const alone = foundFrom({
      name: 'n',
      port: 1,
      txt: { d: 'x', h: '', p: '0' },
      addresses: ['10.0.0.2']
    })
    expect(alone?.tag).toBe('')
    expect(alone?.pairing).toBe(false)
  })

  it('prefers the address the announcement came from to the ones it lists', () => {
    const f = foundFrom({
      name: 'n',
      port: 47820,
      txt: { d: 'x' },
      // A computer with a virtual network card lists it too.
      addresses: ['172.28.0.1', '192.168.1.30'],
      referer: { address: '192.168.1.30' }
    })
    expect(f?.host).toBe('192.168.1.30')
  })

  it('takes IPv4 before IPv6, and a home network address only', () => {
    const txt = { d: 'x' }
    expect(
      foundFrom({
        port: 1,
        txt,
        addresses: ['fe80::1', '192.168.1.5'],
        referer: { address: 'fe80::1' }
      })?.host
    ).toBe('192.168.1.5')
    expect(foundFrom({ port: 1, txt, addresses: ['fe80::1'] })?.host).toBe('fe80::1')
    expect(
      foundFrom({ port: 1, txt, addresses: ['8.8.8.8'], referer: { address: '8.8.8.8' } })
    ).toBeNull()
    expect(foundFrom({ port: 1, txt, addresses: ['127.0.0.1'] })).toBeNull()
    expect(foundFrom({ port: 1, txt, addresses: ['127.0.0.1'] }, true)?.host).toBe('127.0.0.1')
    expect(foundFrom({ port: 1, txt, addresses: [] })).toBeNull()
  })

  it('ignores what is not one of the app’s devices', () => {
    const addresses = ['192.168.1.5']
    expect(foundFrom({ port: 47820, addresses })).toBeNull()
    expect(foundFrom({ port: 47820, txt: {}, addresses })).toBeNull()
    expect(foundFrom({ port: 47820, txt: { d: '' }, addresses })).toBeNull()
    expect(foundFrom({ port: 47820, txt: { d: 7 }, addresses })).toBeNull()
    expect(foundFrom({ port: 47820, txt: 'd=x', addresses })).toBeNull()
    expect(foundFrom({ txt: { d: 'x' }, addresses })).toBeNull()
    expect(foundFrom({ port: 0, txt: { d: 'x' }, addresses })).toBeNull()
    expect(foundFrom({ port: 70000, txt: { d: 'x' }, addresses })).toBeNull()
    expect(foundFrom({ port: 1.5, txt: { d: 'x' }, addresses })).toBeNull()
  })

  it('announces home network IPv4 addresses only', () => {
    expect(
      lanAddresses({
        lo: [
          {
            address: '127.0.0.1',
            family: 'IPv4',
            internal: true,
            netmask: '255.0.0.0',
            mac: '00:00:00:00:00:00',
            cidr: '127.0.0.1/8'
          }
        ],
        eth0: [
          {
            address: '192.168.1.40',
            family: 'IPv4',
            internal: false,
            netmask: '255.255.255.0',
            mac: '02:00:00:00:00:01',
            cidr: '192.168.1.40/24'
          },
          {
            address: 'fe80::1',
            family: 'IPv6',
            internal: false,
            netmask: 'ffff:ffff:ffff:ffff::',
            mac: '02:00:00:00:00:01',
            cidr: 'fe80::1/64',
            scopeid: 2
          }
        ],
        vpn: [
          {
            address: '100.64.0.9',
            family: 'IPv4',
            internal: false,
            netmask: '255.192.0.0',
            mac: '02:00:00:00:00:02',
            cidr: '100.64.0.9/10'
          }
        ],
        gone: undefined
      })
    ).toEqual(['192.168.1.40'])
    const records = [
      { type: 'PTR', data: 'x' },
      { type: 'SRV', data: { port: 1, target: 't' } },
      { type: 'TXT', data: [] },
      { type: 'A', data: '192.168.1.40' },
      { type: 'A', data: '100.64.0.9' },
      { type: 'A', data: '8.8.8.8' },
      { type: 'AAAA', data: 'fe80::1' }
    ]
    expect(keepLanRecords(records).map((r) => `${r.type}:${String(r.data)}`)).toEqual([
      'PTR:x',
      'SRV:[object Object]',
      'TXT:',
      'A:192.168.1.40'
    ])
  })
})
