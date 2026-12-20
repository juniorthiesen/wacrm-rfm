import { describe, expect, it } from 'vitest'
import { isDeliverableUrl, isPrivateOrReservedIp } from './ssrf'

describe('isPrivateOrReservedIp', () => {
  it('flags loopback, private, link-local and metadata addresses', () => {
    for (const ip of ['127.0.0.1', '10.0.0.5', '172.16.1.1', '192.168.0.1', '169.254.169.254', '0.0.0.0']) {
      expect(isPrivateOrReservedIp(ip), ip).toBe(true)
    }
  })

  it('flags IPv6 loopback, ULA, link-local and mapped IPv4', () => {
    for (const ip of ['::1', '::', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:7f00:1']) {
      expect(isPrivateOrReservedIp(ip), ip).toBe(true)
    }
  })

  it('flags transition encodings embedding a private IPv4', () => {
    // 6to4 2002::/16 embedding 169.254.169.254, NAT64, Teredo.
    expect(isPrivateOrReservedIp('2002:a9fe:a9fe::')).toBe(true)
    expect(isPrivateOrReservedIp('64:ff9b::a9fe:a9fe')).toBe(true)
    expect(isPrivateOrReservedIp('2001:0:4136:e378:8000:63bf:3fff:fdd2')).toBe(true)
  })

  it('accepts public addresses and fails closed on garbage', () => {
    expect(isPrivateOrReservedIp('8.8.8.8')).toBe(false)
    expect(isPrivateOrReservedIp('2606:4700:4700::1111')).toBe(false)
    expect(isPrivateOrReservedIp('not-an-ip')).toBe(true)
  })
})

describe('isDeliverableUrl', () => {
  it('rejects literal private IPs and internal names without DNS', async () => {
    await expect(isDeliverableUrl('http://127.0.0.1/admin')).resolves.toBe(false)
    await expect(isDeliverableUrl('http://169.254.169.254/latest/meta-data')).resolves.toBe(false)
    await expect(isDeliverableUrl('http://localhost:3000/')).resolves.toBe(false)
    await expect(isDeliverableUrl('http://db.internal/')).resolves.toBe(false)
    await expect(isDeliverableUrl('not a url')).resolves.toBe(false)
  })

  it('accepts a literal public IP', async () => {
    await expect(isDeliverableUrl('https://8.8.8.8/hook')).resolves.toBe(true)
  })
})
