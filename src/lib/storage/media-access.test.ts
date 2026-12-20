import { describe, expect, it, vi } from 'vitest'
import { servePrivateMedia, type MediaAccessDeps } from './media-access'

const USER = '123e4567-e89b-12d3-a456-426614174000'
const OTHER = '123e4567-e89b-12d3-a456-426614174001'

function deps(overrides: Partial<MediaAccessDeps> = {}): MediaAccessDeps {
  return {
    getUserId: async () => USER,
    download: async () => ({
      body: new Blob(['png-bytes'], { type: 'image/png' }),
      contentType: 'image/png',
      size: 9,
    }),
    ...overrides,
  }
}

describe('servePrivateMedia', () => {
  it('serves the owner their object with anti-XSS headers', async () => {
    const res = await servePrivateMedia('avatars', [USER, 'a.png'], deps())
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/png')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(res.headers.get('content-security-policy')).toContain('sandbox')
    expect(res.headers.get('cache-control')).toContain('private')
    expect(await res.text()).toBe('png-bytes')
  })

  it('404s without a session and never downloads', async () => {
    const download = vi.fn(async () => null)
    const res = await servePrivateMedia(
      'avatars',
      [USER, 'a.png'],
      deps({ getUserId: async () => null, download }),
    )
    expect(res.status).toBe(404)
    expect(download).not.toHaveBeenCalled()
  })

  it("404s for another user's object and never downloads", async () => {
    const download = vi.fn(async () => null)
    const res = await servePrivateMedia(
      'avatars',
      [OTHER, 'a.png'],
      deps({ download }),
    )
    expect(res.status).toBe(404)
    expect(download).not.toHaveBeenCalled()
  })

  it('404s for unknown buckets, traversal and missing objects', async () => {
    expect(
      (await servePrivateMedia('nope', [USER, 'a.png'], deps())).status,
    ).toBe(404)
    expect(
      (await servePrivateMedia('avatars', [USER, '..'], deps())).status,
    ).toBe(404)
    expect(
      (
        await servePrivateMedia(
          'avatars',
          [USER, 'gone.png'],
          deps({ download: async () => null }),
        )
      ).status,
    ).toBe(404)
  })

  it('serves active content as attachment, never inline', async () => {
    const res = await servePrivateMedia(
      'chat-media',
      [USER, 'evil.html'],
      deps({
        download: async () => ({
          body: new Blob(['<script>1</script>'], { type: 'text/html' }),
          contentType: 'text/html',
          size: 17,
        }),
      }),
    )
    expect(res.status).toBe(200)
    expect(res.headers.get('content-disposition')).toContain('attachment')
  })
})
