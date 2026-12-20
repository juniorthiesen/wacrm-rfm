import { describe, expect, it } from 'vitest'
import {
  mediaProxyUrl,
  normalizeMediaUrl,
  parseMediaObject,
  parseMediaUrl,
} from './media-ref'

const USER = '123e4567-e89b-12d3-a456-426614174000'
const OTHER = '123e4567-e89b-12d3-a456-426614174001'

describe('parseMediaObject', () => {
  it('accepts a per-user object in a private bucket', () => {
    expect(parseMediaObject('avatars', [USER, 'avatar-1.png'])).toEqual({
      bucket: 'avatars',
      path: `${USER}/avatar-1.png`,
      ownerId: USER,
    })
  })

  it('rejects unknown buckets and missing owner folders', () => {
    expect(parseMediaObject('public-files', [USER, 'a.png'])).toBeNull()
    expect(parseMediaObject('avatars', ['a.png'])).toBeNull()
    expect(parseMediaObject('avatars', [])).toBeNull()
  })

  it('rejects non-UUID owners and traversal', () => {
    expect(parseMediaObject('avatars', ['not-a-user', 'a.png'])).toBeNull()
    expect(parseMediaObject('avatars', [USER, '..', 'secret'])).toBeNull()
    expect(parseMediaObject('avatars', [USER, '%2e%2e'])).toBeNull()
    expect(parseMediaObject('avatars', [USER, 'a%2fb.png'])).toBeNull()
    expect(parseMediaObject('avatars', [USER, ''])).toBeNull()
  })
})

describe('mediaProxyUrl / parseMediaUrl', () => {
  it('round-trips through the authorized route', () => {
    const url = mediaProxyUrl('avatars', `${USER}/avatar 1.png`)
    expect(url).toBe(`/api/media/avatars/${USER}/avatar%201.png`)
    expect(parseMediaUrl(url)?.ownerId).toBe(USER)
  })

  it('recognises legacy public Storage URLs', () => {
    const legacy = `https://xyz.supabase.co/storage/v1/object/public/avatars/${OTHER}/avatar-9.jpg`
    expect(parseMediaUrl(legacy)).toEqual({
      bucket: 'avatars',
      path: `${OTHER}/avatar-9.jpg`,
      ownerId: OTHER,
    })
    expect(normalizeMediaUrl(legacy)).toBe(
      `/api/media/avatars/${OTHER}/avatar-9.jpg`,
    )
  })

  it('leaves external URLs untouched', () => {
    expect(parseMediaUrl('https://loja.example.com/logo.png')).toBeNull()
    expect(normalizeMediaUrl('https://loja.example.com/logo.png')).toBe(
      'https://loja.example.com/logo.png',
    )
    expect(normalizeMediaUrl(null)).toBeNull()
  })
})
