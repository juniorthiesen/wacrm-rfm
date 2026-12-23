import { describe, expect, it } from 'vitest'
import { anonymizeNullable, anonymizeText } from './anonymize'

describe('anonymizeText — documents', () => {
  it('masks formatted CPF', () => {
    expect(anonymizeText('meu cpf é 123.456.789-09, pode emitir')).toBe(
      'meu cpf é [cpf], pode emitir',
    )
  })

  it('masks spaced CPF', () => {
    expect(anonymizeText('cpf 123 456 789 09')).toBe('cpf [cpf]')
  })

  it('masks bare 11-digit CPF (not phone-shaped)', () => {
    expect(anonymizeText('documento 12345678909 aqui')).toBe(
      'documento [cpf] aqui',
    )
  })

  it('masks formatted CNPJ', () => {
    expect(anonymizeText('cnpj 12.345.678/0001-90 da loja')).toBe(
      'cnpj [cnpj] da loja',
    )
  })

  it('masks bare 14-digit CNPJ', () => {
    expect(anonymizeText('cnpj 12345678000190')).toBe('cnpj [cnpj]')
  })
})

describe('anonymizeText — phones', () => {
  it.each([
    '+55 41 99999-8888',
    '+55 (41) 99999-8888',
    '(41) 99999-8888',
    '(41) 99999 8888',
    '41 99999-8888',
    '41 99999 8888',
    '5541999998888',
    '41999998888',
  ])('masks mobile %s', (phone) => {
    expect(anonymizeText(`me chama no ${phone} amanhã`)).toBe(
      'me chama no [telefone] amanhã',
    )
  })

  it.each(['(41) 3333-4444', '41 3333-4444', '4133334444', '554133334444'])(
    'masks landline %s',
    (phone) => {
      expect(anonymizeText(`fixo ${phone} da loja`)).toBe(
        'fixo [telefone] da loja',
      )
    },
  )

  it('masks mobile without DDD', () => {
    expect(anonymizeText('whats 99999-8888')).toBe('whats [telefone]')
  })

  it('still masks the mobile part after an invalid DDD', () => {
    // 20 is not a valid DDD, but 99999-8888 is a mobile number on
    // its own — privacy wins over the lookalike reading.
    expect(anonymizeText('código 20 99999-8888 interno')).toBe(
      'código 20 [telefone] interno',
    )
  })

  it('leaves an invalid-DDD landline lookalike alone', () => {
    expect(anonymizeText('ramal 20 3333-4444 interno')).toBe(
      'ramal 20 3333-4444 interno',
    )
  })
})

describe('anonymizeText — e-mail, CEP, order, address', () => {
  it('masks e-mail', () => {
    expect(anonymizeText('manda pra maria.silva+loja@gmail.com por favor')).toBe(
      'manda pra [e-mail] por favor',
    )
  })

  it('masks formatted CEP', () => {
    expect(anonymizeText('cep 80010-000, centro')).toBe('cep [cep], centro')
  })

  it('masks bare CEP after the cep keyword', () => {
    expect(anonymizeText('meu CEP: 80010000')).toBe('meu CEP: [cep]')
  })

  it.each([
    'pedido #12345 atrasou',
    'pedido 12345 atrasou',
    'pedido nº 12345 atrasou',
    'order 98765 shipped',
  ])('masks order number in "%s"', (text) => {
    expect(anonymizeText(text)).not.toMatch(/\d{4,}/)
    expect(anonymizeText(text)).toContain('[pedido]')
  })

  it('masks standalone #order', () => {
    expect(anonymizeText('rastreio do #123456')).toBe('rastreio do [pedido]')
  })

  it.each([
    'moro na Rua das Flores, 123, Curitiba',
    'entrega na Av. Paulista 1000 - Bela Vista',
    'fica na Avenida Brasil, nº 2500',
    'Estrada Velha km 12, sítio',
    'Rodovia BR-116, 4500',
  ])('masks address in "%s"', (text) => {
    expect(anonymizeText(text)).toContain('[endereço]')
  })

  it('keeps a street mention without a number', () => {
    expect(anonymizeText('a loja fica na Rua das Flores, no centro')).toBe(
      'a loja fica na Rua das Flores, no centro',
    )
  })
})

describe('anonymizeText — names', () => {
  it('masks full name and first name, case-insensitive', () => {
    const out = anonymizeText(
      'Oi, aqui é a Maria Silva. Maria, seu pedido saiu. Obrigado, MARIA!',
      ['Maria Silva'],
    )
    expect(out).toBe(
      'Oi, aqui é a [nome]. [nome], seu pedido saiu. Obrigado, [nome]!',
    )
  })

  it('does not mask a name inside another word', () => {
    expect(anonymizeText('a mariana chegou', ['Maria Silva'])).toBe(
      'a mariana chegou',
    )
  })

  it('does not mask CRM label first names', () => {
    expect(anonymizeText('o cliente pediu troca', ['Cliente Loja'])).toBe(
      'o cliente pediu troca',
    )
  })

  it('without a name list, names survive (caller must supply them)', () => {
    expect(anonymizeText('Oi Maria, tudo bem?')).toBe('Oi Maria, tudo bem?')
  })
})

describe('anonymizeText — false positives stay intact', () => {
  it.each([
    'o kit sai por R$ 1.299,90 no pix',
    'promoção válida até 22/12/2026',
    'tem no tamanho 42 e 44',
    'prazo de entrega de 15 dias úteis',
    'atendemos das 9h às 18h, de segunda a sexta',
    'pedido mínimo de 100 reais',
    'quero 3 peças do tamanho #42',
    'parcela em 12x de R$ 99,90',
    'código do produto 12345678 no catálogo',
    'garantia de 12 meses e troca em 30 dias',
  ])('keeps "%s"', (text) => {
    expect(anonymizeText(text)).toBe(text)
  })

  it('masks PII but keeps the reusable fact around it', () => {
    const out = anonymizeText(
      'Oi Maria, sou eu, (41) 99999-8888. O frete pra 80010-000 é R$ 19,90 e leva 3 dias.',
      ['Maria Souza'],
    )
    expect(out).toBe(
      'Oi [nome], sou eu, [telefone]. O frete pra [cep] é R$ 19,90 e leva 3 dias.',
    )
  })
})

describe('anonymizeNullable', () => {
  it('passes null/undefined through as null', () => {
    expect(anonymizeNullable(null)).toBeNull()
    expect(anonymizeNullable(undefined)).toBeNull()
    expect(anonymizeNullable('cpf 123.456.789-09')).toBe('cpf [cpf]')
  })
})
