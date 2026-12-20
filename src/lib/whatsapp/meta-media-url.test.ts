import { describe, expect, it } from 'vitest'
import { isMetaMediaId, parseMetaGraphUrl, parseMetaMediaUrl } from './meta-media-url'

describe('isMetaMediaId', () => {
  it('accepts numeric ids', () => {
    expect(isMetaMediaId('123456789')).toBe(true)
  })
  it('rejects path/query injection and empty ids', () => {
    expect(isMetaMediaId('123/messages')).toBe(false)
    expect(isMetaMediaId('123?fields=url')).toBe(false)
    expect(isMetaMediaId('')).toBe(false)
    expect(isMetaMediaId('abc')).toBe(false)
  })
})

describe('parseMetaMediaUrl', () => {
  it('accepts Meta media hosts over plain https', () => {
    expect(parseMetaMediaUrl('https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=1').hostname)
      .toBe('lookaside.fbsbx.com')
    expect(parseMetaMediaUrl('https://scontent.xx.fbcdn.net/v/t1').hostname)
      .toBe('scontent.xx.fbcdn.net')
    expect(parseMetaMediaUrl('https://mmg.whatsapp.net/v/t62').hostname)
      .toBe('mmg.whatsapp.net')
  })

  it('rejects non-Meta hosts — the token must never go there', () => {
    expect(() => parseMetaMediaUrl('https://evil.example.com/x')).toThrow(/not a Meta media host/)
    expect(() => parseMetaMediaUrl('https://fbsbx.com.evil.example.com/x')).toThrow()
    expect(() => parseMetaMediaUrl('https://169.254.169.254/latest/meta-data')).toThrow()
  })

  it('rejects http, credentials and explicit ports', () => {
    expect(() => parseMetaMediaUrl('http://lookaside.fbsbx.com/x')).toThrow()
    expect(() => parseMetaMediaUrl('https://user:pass@lookaside.fbsbx.com/x')).toThrow()
    expect(() => parseMetaMediaUrl('https://lookaside.fbsbx.com:8443/x')).toThrow()
  })

  it('resolves relative redirects against the base and re-validates', () => {
    const base = 'https://lookaside.fbsbx.com/a'
    expect(parseMetaMediaUrl('/b', base).toString()).toBe('https://lookaside.fbsbx.com/b')
    expect(() => parseMetaMediaUrl('https://evil.example.com/b', base)).toThrow()
  })
})

describe('parseMetaGraphUrl', () => {
  it('accepts graph.facebook.com paging URLs', () => {
    expect(parseMetaGraphUrl('https://graph.facebook.com/v21.0/123/templates?after=abc').hostname)
      .toBe('graph.facebook.com')
  })
  it('rejects any other host', () => {
    expect(() => parseMetaGraphUrl('https://evil.example.com/v21.0/x')).toThrow()
    expect(() => parseMetaGraphUrl('http://graph.facebook.com/v21.0/x')).toThrow()
  })
})
