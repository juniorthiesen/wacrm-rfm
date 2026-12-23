/**
 * Anonymizer for learning-queue material (KB pilot).
 *
 * Masks Brazilian PII patterns in free text before anything derived
 * from a customer conversation is persisted (ai_learning_queue rows
 * and ai_agent_runs logs). Pure and dependency-free so it can run
 * centrally in createLearningCandidate as defense in depth, and in
 * the extractor's run log.
 *
 * Deliberately conservative on bare digit runs: prices
 * (R$ 1.299,90), dates (22/12/2026), sizes (42) and short quantities
 * (15 dias) must survive untouched, because they are exactly the
 * reusable facts the knowledge base exists to keep. A bare 8-digit
 * run is only masked as a CEP when the word "cep" precedes it, and a
 * bare 10-digit run only when it parses as DDD + landline.
 *
 * Known limits (documented in the pilot PR): landlines without DDD
 * (XXXX-XXXX) are too generic to mask safely; a street mention with
 * any number in the same segment ("Rua das Flores fica a 200 metros")
 * is masked whole — privacy over recall of the excerpt; names are
 * only masked when the caller supplies them (contact name lookup).
 */

// Valid Brazilian area codes (DDD). Used to tell a bare phone number
// apart from other 10/11-digit runs.
const VALID_DDD =
  /^(?:1[1-9]|2[12478]|3[1-578]|4[1-9]|5[13-5]|6[1-9]|7[13-579]|8[1-9]|9[1-9])$/

function isValidDdd(ddd: string): boolean {
  return VALID_DDD.test(ddd)
}

/**
 * Classify a digit-only string as a BR phone number.
 * Accepts optional country code 55. Mobile: DDD + 9 + 8 digits.
 * Landline: DDD + [2-5] + 7 digits.
 */
function isBrPhoneDigits(digits: string): boolean {
  let d = digits
  if ((d.length === 12 || d.length === 13) && d.startsWith('55')) {
    d = d.slice(2)
  }
  if (d.length === 11) return isValidDdd(d.slice(0, 2)) && d[2] === '9'
  if (d.length === 10) return isValidDdd(d.slice(0, 2)) && /[2-5]/.test(d[2])
  return false
}

const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g
const CNPJ_FORMATTED_RE = /\b\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}\b/g
const CPF_FORMATTED_RE = /\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/g
const CPF_SPACED_RE = /\b\d{3} \d{3} \d{3} \d{2}\b/g

// "Rua das Flores, 123" / "Av. Paulista 1000 - Bela Vista" /
// "Estrada Velha km 12". Consumes up to the next comma (plus an
// optional ", <number>" right after it) and only masks when the
// segment actually contains a number, so a bare street mention
// without a number survives.
const ADDRESS_RE =
  /\b(?:Rua|Avenida|Av\.|Estrada|Rodovia|Travessa|Alameda)(?=\s)[^,\n]*(?:,\s*(?:n[ºo°.]?\s*)?\d{1,6}\b)?/gi

const CEP_FORMATTED_RE = /\b\d{5}-\d{3}\b/g
const CEP_KEYWORD_RE = /\b(cep[:\s]*)\d{8}\b/gi

// "pedido #12345", "pedido 12345", "order 9876", "pedido nº 555".
const ORDER_KEYWORD_RE =
  /\b(pedido|order)(\s*(?:n[ºo°.]?\s*)?#?\s*)\d{3,}\b/gi
// Standalone "#12345" — require 4+ digits so "#42" (size/color
// shorthand) survives.
const ORDER_HASH_RE = /#\d{4,}\b/g

// Formatted phones: +55 (41) 99999-8888, (41) 99999 8888,
// 41 99999-8888, 41 3333-4444, 55 41 99999-8888. The replacement
// callback re-validates the digits (DDD + mobile/landline shape) so
// lookalikes with an invalid DDD are left alone.
const PHONE_FORMATTED_RE =
  /(?:\+55[\s-]?)?\(?\d{2}\)?[\s-]?9?\d{4}[-\s]\d{4}\b/g
// Mobile without DDD: 99999-8888.
const PHONE_MOBILE_NO_DDD_RE = /\b9\d{4}[-\s]\d{4}\b/g

// Bare digit runs: CNPJ (14), phone with country code (12/13),
// CPF or mobile (11), landline (10).
const BARE_DIGITS_RE = /\b\d{10,14}\b/g

// First names that are really labels in a CRM contact list; masking
// them would blank ordinary words out of every excerpt.
const NAME_STOPLIST = new Set([
  'cliente',
  'loja',
  'atendimento',
  'whatsapp',
  'contato',
  'numero',
  'número',
  'teste',
  'sem',
  'nome',
])

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function maskNames(text: string, names: string[]): string {
  const terms = new Set<string>()
  for (const raw of names) {
    const name = raw?.trim()
    if (!name) continue
    terms.add(name)
    const first = name.split(/\s+/)[0]
    if (
      first.length >= 3 &&
      !NAME_STOPLIST.has(first.toLowerCase())
    ) {
      terms.add(first)
    }
  }
  // Longest first so the full name is consumed before its first name.
  const sorted = [...terms].sort((a, b) => b.length - a.length)
  let out = text
  for (const term of sorted) {
    const re = new RegExp(
      `(?<![\\p{L}\\p{N}_])${escapeRegExp(term)}(?![\\p{L}\\p{N}_])`,
      'giu',
    )
    out = out.replace(re, '[nome]')
  }
  return out
}

/**
 * Mask PII in `text`. `names` is the optional list of known person
 * names (e.g. the contact's name) — full name and first name are
 * masked case-insensitively on word boundaries.
 */
export function anonymizeText(
  text: string,
  names: string[] = [],
): string {
  if (!text) return text
  let out = text
  out = out.replace(EMAIL_RE, '[e-mail]')
  out = out.replace(CNPJ_FORMATTED_RE, '[cnpj]')
  out = out.replace(CPF_FORMATTED_RE, '[cpf]')
  out = out.replace(CPF_SPACED_RE, '[cpf]')
  out = out.replace(ADDRESS_RE, (m) =>
    /\d/.test(m) ? '[endereço]' : m,
  )
  out = out.replace(CEP_FORMATTED_RE, '[cep]')
  out = out.replace(CEP_KEYWORD_RE, '$1[cep]')
  out = out.replace(
    ORDER_KEYWORD_RE,
    (_m, kw: string, sep: string) => `${kw}${sep}[pedido]`,
  )
  out = out.replace(ORDER_HASH_RE, '[pedido]')
  out = out.replace(PHONE_FORMATTED_RE, (m) =>
    isBrPhoneDigits(m.replace(/\D/g, '')) ? '[telefone]' : m,
  )
  out = out.replace(PHONE_MOBILE_NO_DDD_RE, '[telefone]')
  out = out.replace(BARE_DIGITS_RE, (m) => {
    if (m.length === 14) return '[cnpj]'
    if (m.length === 12 || m.length === 13) {
      return isBrPhoneDigits(m) ? '[telefone]' : m
    }
    if (m.length === 11) {
      return isBrPhoneDigits(m) ? '[telefone]' : '[cpf]'
    }
    // 10 digits: only a phone when DDD + landline shape matches;
    // anything else (timestamps, codes) is left untouched.
    return isBrPhoneDigits(m) ? '[telefone]' : m
  })
  if (names.length > 0) out = maskNames(out, names)
  return out
}

export function anonymizeNullable(
  text: string | null | undefined,
  names: string[] = [],
): string | null {
  if (text == null) return null
  return anonymizeText(text, names)
}
