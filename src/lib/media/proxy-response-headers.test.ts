import { describe, expect, it } from 'vitest'
import { mediaProxyHeaders } from './proxy-response-headers'

describe('mediaProxyHeaders', () => {
  it('serves common image/audio/video inline with sandbox headers', () => {
    for (const type of ['image/jpeg', 'image/png', 'audio/ogg', 'video/mp4']) {
      const headers = mediaProxyHeaders('123', type)
      expect(headers['Content-Disposition']).toBe('inline')
      expect(headers['Content-Type']).toBe(type)
      expect(headers['X-Content-Type-Options']).toBe('nosniff')
      expect(headers['Content-Security-Policy']).toContain('sandbox')
      expect(headers['Cache-Control']).toBe('private, max-age=86400')
    }
  })

  it('forces active content to download as attachment', () => {
    for (const type of ['text/html', 'image/svg+xml', 'application/xhtml+xml', 'text/xml']) {
      const headers = mediaProxyHeaders('123', type)
      expect(headers['Content-Disposition']).toMatch(/^attachment/)
      expect(headers['X-Content-Type-Options']).toBe('nosniff')
    }
  })

  it('strips content-type parameters and normalizes case', () => {
    const headers = mediaProxyHeaders('123', 'Image/JPEG; charset=binary')
    expect(headers['Content-Type']).toBe('image/jpeg')
    expect(headers['Content-Disposition']).toBe('inline')
  })

  it('falls back to octet-stream attachment for garbage types', () => {
    const headers = mediaProxyHeaders('123', 'not a mime type')
    expect(headers['Content-Type']).toBe('application/octet-stream')
    expect(headers['Content-Disposition']).toBe('attachment')
  })

  it('names known document attachments after the media id', () => {
    expect(mediaProxyHeaders('456', 'application/pdf')['Content-Disposition'])
      .toBe('attachment; filename="456.pdf"')
  })
})
