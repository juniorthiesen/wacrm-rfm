import { formatPhone } from '@/lib/contacts/phone';
import { friendlyMessagePreview } from '@/lib/inbox/preview';

/**
 * Lógica pura da busca de registros do Cmd+K (conversas + contatos).
 *
 * A busca em si (Supabase) vive no command-palette; aqui ficam as
 * decisões testáveis: quando buscar, como montar os padrões `ilike`
 * sem deixar o termo do usuário virar curinga, como deduplicar/
 * agrupar os resultados e quais hrefs de deep-link usar.
 */

/** Abaixo disso não vale uma ida ao banco (ruído demais). */
export const MIN_RECORD_QUERY_LENGTH = 2;
/** Debounce entre parar de digitar e disparar a busca. */
export const RECORD_SEARCH_DEBOUNCE_MS = 250;
/** Máximo exibido por grupo (Conversas / Contatos). */
export const RECORD_SEARCH_GROUP_LIMIT = 6;
/**
 * Contatos buscados de uma vez: exibimos só os primeiros
 * RECORD_SEARCH_GROUP_LIMIT, mas as conversas são procuradas entre
 * todos estes ids — senão uma conversa recente de um contato fora do
 * top-6 alfabético nunca apareceria.
 */
export const RECORD_SEARCH_CONTACT_LOOKUP_LIMIT = 25;
/**
 * Conversas buscadas antes do dedup por contato (um contato pode ter
 * mais de uma conversa; mostramos só a mais recente dele).
 */
export const RECORD_SEARCH_CONVERSATION_FETCH_LIMIT =
  RECORD_SEARCH_GROUP_LIMIT * 2;

export interface RecordSearchContact {
  id: string;
  name?: string | null;
  phone?: string | null;
}

export interface RecordSearchConversation {
  id: string;
  contact_id: string;
  last_message_text?: string | null;
  last_message_at?: string | null;
}

export type RecordSearchGroup = 'conversations' | 'contacts';

export interface RecordSearchResult {
  group: RecordSearchGroup;
  /** Id único p/ DOM/aria-activedescendant (ex.: "conversation-<uuid>"). */
  id: string;
  /** Id do registro (conversa ou contato). */
  recordId: string;
  label: string;
  sublabel: string;
  href: string;
}

/** Termo normalizado p/ decidir busca e comparar resultados velhos. */
export function normalizeRecordQuery(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ');
}

export function isSearchableRecordQuery(raw: string): boolean {
  return normalizeRecordQuery(raw).length >= MIN_RECORD_QUERY_LENGTH;
}

/**
 * Escapa os curingas do LIKE/ILIKE (`%`, `_` e o próprio `\`) para o
 * termo ser tratado como texto literal. Sem isso, digitar "%" listaria
 * a base inteira e "_" casaria qualquer caractere.
 */
export function escapeIlikeTerm(term: string): string {
  return term.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

export interface ContactSearchTerms {
  /** Padrão `%termo%` p/ `name ilike`. */
  namePattern: string;
  /**
   * Padrão `%dígitos%` p/ `phone ilike`, ou null quando o termo não
   * parece telefone. Telefones são gravados só com dígitos, então
   * "(41) 99999" precisa virar "4199999" para casar.
   */
  phonePattern: string | null;
}

export function buildContactSearchTerms(rawQuery: string): ContactSearchTerms {
  const query = normalizeRecordQuery(rawQuery);
  const digits = query.replace(/\D/g, '');
  // Só trata como telefone se o termo inteiro é feito de dígitos e
  // pontuação telefônica — "loja 99" não deve buscar telefone "99".
  const looksLikePhone =
    digits.length >= MIN_RECORD_QUERY_LENGTH && /^[\d\s()+.-]+$/.test(query);
  return {
    namePattern: `%${escapeIlikeTerm(query)}%`,
    phonePattern: looksLikePhone ? `%${digits}%` : null,
  };
}

export function conversationHref(conversationId: string): string {
  return `/inbox?c=${encodeURIComponent(conversationId)}`;
}

export function contactHref(contactId: string): string {
  return `/contacts?contact=${encodeURIComponent(contactId)}`;
}

/**
 * Junta as linhas das buscas por nome e por telefone (queries
 * separadas, sem `.or()` interpolado — assim vírgula/parêntese no
 * termo não quebra nem injeta filtro do PostgREST), deduplicando por
 * id e mantendo matches de nome na frente.
 */
export function mergeContactRows(
  nameRows: RecordSearchContact[],
  phoneRows: RecordSearchContact[],
  limit: number = RECORD_SEARCH_CONTACT_LOOKUP_LIMIT
): RecordSearchContact[] {
  const seen = new Set<string>();
  const merged: RecordSearchContact[] = [];
  for (const row of [...nameRows, ...phoneRows]) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    merged.push(row);
    if (merged.length >= limit) break;
  }
  return merged;
}

function contactLabel(contact: RecordSearchContact): string {
  return (
    contact.name?.trim() || formatPhone(contact.phone) || contact.phone || '—'
  );
}

/**
 * Monta os resultados agrupados na ordem exibida: Conversas (mais
 * recentes primeiro, uma por contato) e depois Contatos.
 *
 * `contacts` é a lista mesclada da busca (até o limite de lookup);
 * só os primeiros `groupLimit` viram resultado de contato, mas todos
 * servem para rotular as conversas.
 */
export function buildRecordResults(
  contacts: RecordSearchContact[],
  conversations: RecordSearchConversation[],
  groupLimit: number = RECORD_SEARCH_GROUP_LIMIT,
  locale: string = 'pt-BR'
): RecordSearchResult[] {
  const contactsById = new Map(contacts.map((c) => [c.id, c]));

  const sortedConversations = [...conversations].sort((a, b) => {
    const at = a.last_message_at ? Date.parse(a.last_message_at) : NaN;
    const bt = b.last_message_at ? Date.parse(b.last_message_at) : NaN;
    if (Number.isNaN(at) && Number.isNaN(bt)) return 0;
    if (Number.isNaN(at)) return 1; // sem data vai pro fim
    if (Number.isNaN(bt)) return -1;
    return bt - at;
  });

  const conversationResults: RecordSearchResult[] = [];
  const seenContactIds = new Set<string>();
  for (const conversation of sortedConversations) {
    if (conversationResults.length >= groupLimit) break;
    // Uma conversa por contato: a mais recente (lista já ordenada).
    if (seenContactIds.has(conversation.contact_id)) continue;
    const contact = contactsById.get(conversation.contact_id);
    if (!contact) continue;
    seenContactIds.add(conversation.contact_id);
    // Mesmo rótulo amigável da lista da inbox: marcador de bastidor
    // ("[template:nome]", "[sticker]") não vaza cru no Ctrl+K.
    const preview = friendlyMessagePreview(
      conversation.last_message_text,
      locale
    ).trim();
    conversationResults.push({
      group: 'conversations',
      id: `conversation-${conversation.id}`,
      recordId: conversation.id,
      label: contactLabel(contact),
      sublabel: preview ? preview.slice(0, 80) : formatPhone(contact.phone),
      href: conversationHref(conversation.id),
    });
  }

  const contactResults: RecordSearchResult[] = contacts
    .slice(0, groupLimit)
    .map((contact) => ({
      group: 'contacts' as const,
      id: `contact-${contact.id}`,
      recordId: contact.id,
      label: contactLabel(contact),
      // Telefone formatado como sublabel só quando o label é o nome;
      // senão o próprio label já é o telefone.
      sublabel: contact.name?.trim() ? formatPhone(contact.phone) : '',
      href: contactHref(contact.id),
    }));

  return [...conversationResults, ...contactResults];
}
