import { afterEach, describe, expect, it, vi } from 'vitest'
import { downloadMedia, getMediaUrl, openMediaStream, MediaTooLargeError } from './meta-api'

const TOKEN = 'test-access-token'
const META_URL = 'https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=1'

function okResponse(body: string, headers: Record<string, string> = {}): Response {
  return new Response(body, { status: 200, headers })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('downloadMedia — token only goes to Meta media hosts', () => {
  it('refuses a non-Meta download URL without making a request', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    await expect(
      downloadMedia({ downloadUrl: 'https://evil.example.com/steal', accessToken: TOKEN }),
    ).rejects.toThrow(/not a Meta media host/)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('sends the token to a Meta host and returns the bytes', async () => {
    const fetchMock = vi.fn(async () => okResponse('jpeg-bytes', { 'content-type': 'image/jpeg' }))
    vi.stubGlobal('fetch', fetchMock)
    const { buffer, contentType } = await downloadMedia({ downloadUrl: META_URL, accessToken: TOKEN })
    expect(buffer.toString()).toBe('jpeg-bytes')
    expect(contentType).toBe('image/jpeg')
    const [, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit]
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`)
    expect(init.redirect).toBe('manual')
  })

  it('does not follow a redirect to a non-Meta host', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(null, { status: 302, headers: { location: 'https://evil.example.com/steal' } }),
    )
    vi.stubGlobal('fetch', fetchMock)
    await expect(
      downloadMedia({ downloadUrl: META_URL, accessToken: TOKEN }),
    ).rejects.toThrow(/not a Meta media host/)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('follows a redirect between Meta hosts', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(null, { status: 302, headers: { location: 'https://scontent.xx.fbcdn.net/v/t1' } }),
      )
      .mockResolvedValueOnce(okResponse('bytes'))
    vi.stubGlobal('fetch', fetchMock)
    const { buffer } = await downloadMedia({ downloadUrl: META_URL, accessToken: TOKEN })
    expect(buffer.toString()).toBe('bytes')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('caps the buffered body', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => okResponse('x'.repeat(64))))
    await expect(
      downloadMedia({ downloadUrl: META_URL, accessToken: TOKEN, maxBytes: 16 }),
    ).rejects.toBeInstanceOf(MediaTooLargeError)
  })
})

describe('openMediaStream', () => {
  it('streams the body and reports content length', async () => {
    vi.stubGlobal('fetch', vi.fn(async () =>
      okResponse('streamed', { 'content-type': 'audio/ogg', 'content-length': '8' }),
    ))
    const { stream, contentType, contentLength } = await openMediaStream({
      downloadUrl: META_URL,
      accessToken: TOKEN,
    })
    expect(contentType).toBe('audio/ogg')
    expect(contentLength).toBe(8)
    expect(await new Response(stream).text()).toBe('streamed')
  })

  it('errors the stream past the byte cap', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => okResponse('x'.repeat(64))))
    const { stream } = await openMediaStream({
      downloadUrl: META_URL,
      accessToken: TOKEN,
      maxBytes: 16,
    })
    await expect(new Response(stream).text()).rejects.toThrow(/exceeds 16 bytes/)
  })

  it('rejects up front when declared length exceeds the cap', async () => {
    vi.stubGlobal('fetch', vi.fn(async () =>
      okResponse('x', { 'content-length': '999999999' }),
    ))
    await expect(
      openMediaStream({ downloadUrl: META_URL, accessToken: TOKEN, maxBytes: 16 }),
    ).rejects.toBeInstanceOf(MediaTooLargeError)
  })
})

describe('getMediaUrl', () => {
  it('rejects non-numeric media ids before any request', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    await expect(getMediaUrl({ mediaId: '123/messages', accessToken: TOKEN })).rejects.toThrow(
      /Invalid media id/,
    )
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
