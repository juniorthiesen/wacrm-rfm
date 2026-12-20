import { describe, expect, it } from 'vitest';
import {
  buildContactSearchTerms,
  buildRecordResults,
  contactHref,
  conversationHref,
  escapeIlikeTerm,
  isSearchableRecordQuery,
  mergeContactRows,
  normalizeRecordQuery,
  type RecordSearchContact,
  type RecordSearchConversation,
} from './record-search';

describe('normalizeRecordQuery / isSearchableRecordQuery', () => {
  it('apara e colapsa espaços', () => {
    expect(normalizeRecordQuery('  maria   silva ')).toBe('maria silva');
  });

  it('só busca a partir de 2 caracteres úteis', () => {
    expect(isSearchableRecordQuery('')).toBe(false);
    expect(isSearchableRecordQuery(' m ')).toBe(false);
    expect(isSearchableRecordQuery('ma')).toBe(true);
    expect(isSearchableRecordQuery('41')).toBe(true);
  });
});

describe('escapeIlikeTerm', () => {
  it('escapa %, _ e barra invertida', () => {
    expect(escapeIlikeTerm('100%')).toBe('100\\%');
    expect(escapeIlikeTerm('a_b')).toBe('a\\_b');
    expect(escapeIlikeTerm('a\\b')).toBe('a\\\\b');
    expect(escapeIlikeTerm('maria')).toBe('maria');
  });
});

describe('buildContactSearchTerms', () => {
  it('nome vira padrão ilike escapado, sem busca por telefone', () => {
    expect(buildContactSearchTerms('Maria %')).toEqual({
      namePattern: '%Maria \\%%',
      phonePattern: null,
    });
  });

  it('telefone formatado busca pelos dígitos gravados', () => {
    expect(buildContactSearchTerms('(41) 99999-8888').phonePattern).toBe(
      '%41999998888%'
    );
    expect(buildContactSearchTerms('+55 41 99999').phonePattern).toBe(
      '%554199999%'
    );
  });

  it('termo com letras não vira busca por telefone', () => {
    expect(buildContactSearchTerms('loja 99').phonePattern).toBeNull();
  });

  it('vírgula/parêntese no nome ficam literais no padrão', () => {
    // Queries separadas (sem .or() interpolado): o padrão pode conter
    // vírgula sem virar separador de filtro do PostgREST.
    expect(buildContactSearchTerms('silva, maria').namePattern).toBe(
      '%silva, maria%'
    );
  });
});

describe('hrefs de deep-link', () => {
  it('conversa abre no inbox via ?c=', () => {
    expect(conversationHref('abc-123')).toBe('/inbox?c=abc-123');
  });

  it('contato abre o detalhe via ?contact=', () => {
    expect(contactHref('abc-123')).toBe('/contacts?contact=abc-123');
  });

  it('escapa ids com caracteres especiais', () => {
    expect(contactHref('a b&c')).toBe('/contacts?contact=a%20b%26c');
  });
});

describe('mergeContactRows', () => {
  const maria: RecordSearchContact = { id: '1', name: 'Maria', phone: '5541' };
  const joao: RecordSearchContact = { id: '2', name: 'João', phone: '5542' };
  const ana: RecordSearchContact = { id: '3', name: 'Ana', phone: '5543' };

  it('deduplica por id mantendo matches de nome na frente', () => {
    expect(mergeContactRows([maria, joao], [joao, ana])).toEqual([
      maria,
      joao,
      ana,
    ]);
  });

  it('respeita o limite', () => {
    expect(mergeContactRows([maria, joao], [ana], 2)).toEqual([maria, joao]);
  });
});

describe('buildRecordResults', () => {
  const contacts: RecordSearchContact[] = [
    { id: 'c1', name: 'Maria Silva', phone: '5541999998888' },
    { id: 'c2', name: null, phone: '554133334444' },
    { id: 'c3', name: 'Mariana', phone: null },
  ];
  const conversations: RecordSearchConversation[] = [
    {
      id: 'v-old',
      contact_id: 'c1',
      last_message_text: 'mensagem antiga',
      last_message_at: '2026-12-01T10:00:00Z',
    },
    {
      id: 'v-new',
      contact_id: 'c1',
      last_message_text: '  chegou meu pedido?  ',
      last_message_at: '2026-12-20T10:00:00Z',
    },
    {
      id: 'v-sem-data',
      contact_id: 'c2',
      last_message_text: null,
      last_message_at: null,
    },
    {
      id: 'v-orfa',
      contact_id: 'desconhecido',
      last_message_text: 'sem contato na busca',
      last_message_at: '2026-12-21T10:00:00Z',
    },
  ];

  it('agrupa conversas (recentes, 1 por contato) antes dos contatos', () => {
    const results = buildRecordResults(contacts, conversations);
    expect(results.map((r) => r.id)).toEqual([
      'conversation-v-new',
      'conversation-v-sem-data',
      'contact-c1',
      'contact-c2',
      'contact-c3',
    ]);
    expect(results[0]).toMatchObject({
      group: 'conversations',
      label: 'Maria Silva',
      sublabel: 'chegou meu pedido?',
      href: '/inbox?c=v-new',
    });
  });

  it('sem nome, label é o telefone formatado e sublabel não repete', () => {
    const results = buildRecordResults(contacts, conversations);
    const semNome = results.find((r) => r.id === 'contact-c2');
    expect(semNome).toMatchObject({
      label: '+55 (41) 3333-4444',
      sublabel: '',
      href: '/contacts?contact=c2',
    });
    // Conversa sem prévia usa o telefone formatado como sublabel.
    const conversa = results.find((r) => r.id === 'conversation-v-sem-data');
    expect(conversa?.sublabel).toBe('+55 (41) 3333-4444');
  });

  it('contato com nome mostra telefone formatado no sublabel', () => {
    const results = buildRecordResults(contacts, []);
    expect(results[0]).toMatchObject({
      label: 'Maria Silva',
      sublabel: '+55 (41) 99999-8888',
    });
  });

  it('limita cada grupo', () => {
    const many: RecordSearchContact[] = Array.from({ length: 10 }, (_, i) => ({
      id: `c${i}`,
      name: `Contato ${i}`,
      phone: null,
    }));
    const convs: RecordSearchConversation[] = many.map((c, i) => ({
      id: `v${i}`,
      contact_id: c.id,
      last_message_text: 'oi',
      last_message_at: `2026-12-${String(i + 1).padStart(2, '0')}T10:00:00Z`,
    }));
    const results = buildRecordResults(many, convs, 6);
    expect(results.filter((r) => r.group === 'conversations')).toHaveLength(6);
    expect(results.filter((r) => r.group === 'contacts')).toHaveLength(6);
    // Conversa mais recente primeiro.
    expect(results[0].id).toBe('conversation-v9');
  });

  it('preview de template/mídia vira rótulo amigável, sem marcador cru', () => {
    const results = buildRecordResults(
      [{ id: 'c1', name: 'Maria Silva', phone: null }],
      [
        {
          id: 'v1',
          contact_id: 'c1',
          last_message_text: '[template:boas_vindas]',
          last_message_at: '2026-12-20T10:00:00Z',
        },
      ]
    );
    expect(results[0].sublabel).toBe('📋 Modelo: boas_vindas');
  });

  it('sem registros, lista vazia', () => {
    expect(buildRecordResults([], [])).toEqual([]);
  });
});
