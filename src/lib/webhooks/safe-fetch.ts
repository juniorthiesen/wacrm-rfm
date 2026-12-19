/**
 * Fetch a user-supplied URL without becoming an SSRF primitive.
 *
 * Two layers, both required:
 *  1. `isDeliverableUrl` rejects malformed URLs, internal names and
 *     hosts resolving to private/reserved addresses up front.
 *  2. `pinnedFetch` connects through an undici Agent whose
 *     connect-time lookup re-validates and pins the resolved
 *     addresses, so a DNS answer that flips between the up-front
 *     check and the request (rebinding) still can't reach internal
 *     hosts.
 *
 * Redirects are manual: each hop is re-checked with both layers, so
 * a public URL can't 3xx-bounce to an internal one. Callers that
 * must not follow redirects at all pass `maxRedirects: 0` and get
 * the 3xx response back.
 */

import { isDeliverableUrl } from './ssrf'
import { pinnedFetch, type PinnedFetchInit } from './pinned-fetch'

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

export class BlockedUrlError extends Error {
  constructor(url: string) {
    super(`Refusing to fetch non-public URL: ${url}`)
    this.name = 'BlockedUrlError'
  }
}

export interface SafeFetchOptions {
  maxRedirects?: number
}

export async function safeFetch(
  url: string,
  init: Omit<PinnedFetchInit, 'redirect'> = {},
  options: SafeFetchOptions = {},
): Promise<Response> {
  const maxRedirects = options.maxRedirects ?? 5
  let current = url
  let method = init.method ?? 'GET'
  let body = init.body
  let headers = init.headers

  for (let redirects = 0; ; redirects++) {
    let parsed: URL
    try {
      parsed = new URL(current)
    } catch {
      throw new BlockedUrlError(current)
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new BlockedUrlError(current)
    }
    if (!(await isDeliverableUrl(current))) {
      throw new BlockedUrlError(current)
    }

    const response = await pinnedFetch(current, {
      ...init,
      method,
      body,
      headers,
      redirect: 'manual',
    })

    if (!REDIRECT_STATUSES.has(response.status) || redirects >= maxRedirects) {
      // undici responses don't always carry the final URL; callers
      // (URL ingestion) report it, so stamp the hop we landed on.
      if (!response.url) {
        try {
          Object.defineProperty(response, 'url', { value: current })
        } catch {
          // Non-configurable in some runtimes — final_url is cosmetic.
        }
      }
      return response
    }
    const location = response.headers.get('location')
    await response.body?.cancel().catch(() => {})
    if (!location) return response
    const next = new URL(location, current)
    // Never forward credentials to a different origin on redirect.
    if (next.origin !== parsed.origin && headers) {
      headers = Object.fromEntries(
        Object.entries(headers).filter(
          ([name]) => !['authorization', 'cookie'].includes(name.toLowerCase()),
        ),
      )
    }
    current = next.toString()
    // 303 always becomes GET; 301/302 historically do for non-GET.
    if (response.status === 303 || ((response.status === 301 || response.status === 302) && method !== 'GET' && method !== 'HEAD')) {
      method = 'GET'
      body = undefined
    }
  }
}
