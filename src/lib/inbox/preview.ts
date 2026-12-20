/**
 * Rótulo amigável para o preview da última mensagem na lista de
 * conversas.
 *
 * O `last_message_text` gravado pode ser um marcador de bastidor —
 * "[template:nome]" (broadcast/automação), "[sticker]"/"[image]"
 * (webhook, quando a mídia não tem legenda) — que vazava cru para a
 * UI. A correção é na exibição: o dado gravado não muda e nenhuma
 * migration é necessária. Texto de verdade passa intacto.
 */

const LABELS: Record<string, { pt: string; en: string }> = {
  image: { pt: '📷 Foto', en: '📷 Photo' },
  video: { pt: '🎬 Vídeo', en: '🎬 Video' },
  audio: { pt: '🎵 Áudio', en: '🎵 Audio' },
  document: { pt: '📎 Documento', en: '📎 Document' },
  sticker: { pt: '😊 Figurinha', en: '😊 Sticker' },
  location: { pt: '📍 Localização', en: '📍 Location' },
  contacts: { pt: '👤 Contato', en: '👤 Contact' },
  contact: { pt: '👤 Contato', en: '👤 Contact' },
  reaction: { pt: '❤️ Reação', en: '❤️ Reaction' },
  interactive: { pt: '🔘 Resposta de botão', en: '🔘 Button reply' },
  button: { pt: '🔘 Resposta de botão', en: '🔘 Button reply' },
  order: { pt: '🛍️ Pedido', en: '🛍️ Order' },
  template: { pt: '📋 Modelo', en: '📋 Template' },
};

// Marcadores amigáveis já gravados por caminhos antigos (ex.: envio
// manual gravava "😊 Sticker"), normalizados para o idioma atual.
const STORED_LABELS: Record<string, string> = {
  '📷 Imagem': 'image',
  '🎵 Áudio': 'audio',
  '🎬 Vídeo': 'video',
  '📎 Documento': 'document',
  '😊 Sticker': 'sticker',
};

export function friendlyMessagePreview(
  text: string | null | undefined,
  locale: string
): string {
  if (!text) return '';
  const lang = locale.startsWith('pt') ? 'pt' : 'en';
  const trimmed = text.trim();

  const stored = STORED_LABELS[trimmed];
  if (stored) return LABELS[stored][lang];

  const template = trimmed.match(/^\[template:(.+)\]$/i);
  if (template) {
    const name = template[1].trim();
    return lang === 'pt' ? `📋 Modelo: ${name}` : `📋 Template: ${name}`;
  }

  const marker = trimmed.match(/^\[([a-z_]+)\]$/i);
  if (marker) {
    const label = LABELS[marker[1].toLowerCase()];
    if (label) return label[lang];
    // Tipo desconhecido: não vaza o marcador cru.
    return lang === 'pt' ? '💬 Mensagem' : '💬 Message';
  }

  return text;
}
