import { afterEach, describe, expect, it, vi } from 'vitest'

const pinnedFetchMock = vi.fn()
vi.mock('./pinned-fetch', () => ({
  pinnedFetch: (...args: unknown[]) => pinnedFetchMock(...args),
}))

import { BlockedUrlError, safeFetch } from './safe-fetch'

afterEach(() => {
  pinnedFetchMock.mockReset()
})

describe('safeFetch', () => {
  it('blocks private destinations before any request', async () => {
    await expect(safeFetch('http://127.0.0.1/admin')).rejects.toBeInstanceOf(BlockedUrlError)
    await expect(safeFetch('http://169.254.169.254/latest/meta-data')).rejects.toBeInstanceOf(BlockedUrlError)
    await expect(safeFetch('http://localhost:3000/')).rejects.toBeInstanceOf(BlockedUrlError)
    expect(pinnedFetchMock).not.toHaveBeenCalled()
  })

  it('blocks non-http(s) schemes', async () => {
    await expect(safeFetch('file:///etc/passwd')).rejects.toBeInstanceOf(BlockedUrlError)
    expect(pinnedFetchMock).not.toHaveBeenCalled()
  })

  it('fetches a public URL through the pinned agent', async () => {
    pinnedFetchMock.mockResolvedValueOnce(new Response('ok', { status: 200 }))
    const res = await safeFetch('https://8.8.8.8/hook', { method: 'POST', body: '{}' })
    expect(res.status).toBe(200)
    expect(pinnedFetchMock).toHaveBeenCalledTimes(1)
    const [, init] = pinnedFetchMock.mock.calls[0] as [string, { redirect: string }]
    expect(init.redirect).toBe('manual')
  })

  it('re-checks redirect hops and blocks a bounce to a private host', async () => {
    pinnedFetchMock.mockResolvedValueOnce(
      new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/admin' } }),
    )
    await expect(safeFetch('https://8.8.8.8/hook')).rejects.toBeInstanceOf(BlockedUrlError)
    expect(pinnedFetchMock).toHaveBeenCalledTimes(1)
  })

  it('strips credentials when a redirect crosses origins', async () => {
    pinnedFetchMock
      .mockResolvedValueOnce(
        new Response(null, { status: 302, headers: { location: 'https://1.1.1.1/other' } }),
      )
      .mockResolvedValueOnce(new Response('ok', { status: 200 }))
    await safeFetch('https://8.8.8.8/hook', {
      headers: { Authorization: 'Basic secret', Accept: 'application/json' },
    })
    const [, secondInit] = pinnedFetchMock.mock.calls[1] as [
      string,
      { headers: Record<string, string> },
    ]
    expect(secondInit.headers.Authorization).toBeUndefined()
    expect(secondInit.headers.Accept).toBe('application/json')
  })

  it('returns the 3xx untouched when maxRedirects is 0', async () => {
    pinnedFetchMock.mockResolvedValueOnce(
      new Response(null, { status: 302, headers: { location: 'https://8.8.8.8/elsewhere' } }),
    )
    const res = await safeFetch('https://8.8.8.8/hook', {}, { maxRedirects: 0 })
    expect(res.status).toBe(302)
    expect(pinnedFetchMock).toHaveBeenCalledTimes(1)
  })
})
