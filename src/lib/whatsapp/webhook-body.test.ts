import { describe, expect, it } from 'vitest'
import { MAX_WEBHOOK_BODY_BYTES, readCappedBody } from './webhook-body'

function requestWithBody(body: string, headers: Record<string, string> = {}): Request {
  return new Request('https://example.com/api/whatsapp/webhook', {
    method: 'POST',
    body,
    headers,
  })
}

describe('readCappedBody', () => {
  it('returns the body when under the cap', async () => {
    await expect(readCappedBody(requestWithBody('{"entry":[]}'), 1024)).resolves.toBe('{"entry":[]}')
  })

  it('rejects when Content-Length declares more than the cap', async () => {
    const req = requestWithBody('{}', { 'content-length': String(MAX_WEBHOOK_BODY_BYTES + 1) })
    await expect(readCappedBody(req)).resolves.toBeNull()
  })

  it('rejects a streamed body that grows past the cap', async () => {
    const req = requestWithBody('x'.repeat(2048))
    await expect(readCappedBody(req, 1024)).resolves.toBeNull()
  })

  it('cap is 4 MiB (Meta documents payloads up to 3 MB)', () => {
    expect(MAX_WEBHOOK_BODY_BYTES).toBe(4 * 1024 * 1024)
  })
})
